import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AgentConfig,
  AgentUsageAggregate,
  ArtifactItem,
  CacheDiagnosticKind,
  ChatMessage,
  CollaborationPlan,
  MemoryEntry,
  ReasoningEffort,
  Room,
  RoomCheckpoint,
  RoomMemberModelChoice,
  RoomStatus,
  RoutineTask,
  UsageAnalyticsResponse,
  UsageDailyBucket,
  UsageRecord,
  UsageRecordDetail,
  UsageSummary,
} from '@am/shared';

/** 本地 SQLite 持久化层（基于 Node 内置 node:sqlite，零原生编译依赖） */
export class AmDatabase {
  private db: DatabaseSync;
  public readonly dataDir: string;

  constructor(customDataDir?: string) {
    this.dataDir = customDataDir ?? process.env.AM_DATA_DIR ?? path.join(os.homedir(), '.am');
    fs.mkdirSync(this.dataDir, { recursive: true });
    const dbPath = path.join(this.dataDir, 'am.db');
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private ensureColumn(table: string, column: string, definition: string) {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  private migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        protocol TEXT NOT NULL,
        command TEXT NOT NULL,
        args_json TEXT NOT NULL,
        prompt_mode TEXT NOT NULL,
        output_parser TEXT NOT NULL,
        read_only_args_json TEXT,
        write_args_json TEXT,
        env_json TEXT,
        avatar_color TEXT NOT NULL,
        icon TEXT NOT NULL,
        capabilities_json TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        is_builtin INTEGER NOT NULL DEFAULT 0,
        detected INTEGER NOT NULL DEFAULT 0,
        detected_path TEXT,
        detected_version TEXT,
        health_status TEXT NOT NULL DEFAULT 'unknown',
        health_message TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS rooms (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        objective TEXT NOT NULL,
        workspace_dir TEXT NOT NULL,
        use_worktree INTEGER NOT NULL DEFAULT 0,
        worktree_path TEXT,
        worktree_branch TEXT,
        base_branch TEXT,
        routine_id TEXT,
        status TEXT NOT NULL,
        member_ids_json TEXT NOT NULL,
        facilitator_id TEXT,
        current_step_index INTEGER NOT NULL DEFAULT 0,
        plan_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        sender_type TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        role_badge TEXT,
        phase TEXT NOT NULL,
        kind TEXT NOT NULL,
        content TEXT NOT NULL,
        thinking TEXT,
        metadata_json TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        step_id TEXT,
        author_agent_id TEXT NOT NULL,
        author_name TEXT NOT NULL,
        title TEXT NOT NULL,
        kind TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        workspace_dir TEXT NOT NULL,
        category TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'manual',
        source_room_id TEXT,
        pinned INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS routines (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        objective TEXT NOT NULL,
        workspace_dir TEXT NOT NULL,
        use_worktree INTEGER NOT NULL DEFAULT 0,
        member_ids_json TEXT NOT NULL,
        schedule_kind TEXT NOT NULL,
        schedule_value TEXT NOT NULL,
        approval_policy TEXT NOT NULL DEFAULT 'wait_approval',
        enabled INTEGER NOT NULL DEFAULT 1,
        last_run_at TEXT,
        last_room_id TEXT,
        next_run_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS usage_records (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        agent_name TEXT NOT NULL,
        phase TEXT NOT NULL,
        duration_ms INTEGER NOT NULL,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        cached_input_tokens INTEGER NOT NULL DEFAULT 0,
        exact INTEGER NOT NULL DEFAULT 0,
        prompt_chars INTEGER NOT NULL DEFAULT 0,
        output_chars INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_artifacts_room ON artifacts(room_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_memories_ws ON memories(workspace_dir, pinned DESC, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_usage_room ON usage_records(room_id, created_at);

      CREATE TABLE IF NOT EXISTS checkpoints (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        step_id TEXT,
        step_order INTEGER,
        label TEXT NOT NULL,
        tree_sha TEXT NOT NULL,
        commit_sha TEXT NOT NULL,
        ref_name TEXT NOT NULL,
        parent_tree_sha TEXT,
        changed_files_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS room_sessions (
        room_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        cwd TEXT NOT NULL,
        access_mode TEXT NOT NULL,
        provider_session_id TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (room_id, agent_id, cwd, access_mode),
        FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_checkpoints_room ON checkpoints(room_id, created_at);
    `);

    // 兼容旧版库文件的平滑增量迁移
    this.ensureColumn('agents', 'model_args_json', 'TEXT');
    this.ensureColumn('agents', 'default_model', 'TEXT');
    this.ensureColumn('agents', 'preferred_effort', 'TEXT');
    this.ensureColumn('rooms', 'use_worktree', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('rooms', 'worktree_path', 'TEXT');
    this.ensureColumn('rooms', 'worktree_branch', 'TEXT');
    this.ensureColumn('rooms', 'base_branch', 'TEXT');
    this.ensureColumn('rooms', 'execution_effort', 'TEXT');
    this.ensureColumn('rooms', 'member_models_json', 'TEXT');
    this.ensureColumn('rooms', 'skill_ids_json', 'TEXT');
    this.ensureColumn('rooms', 'sync_memory', 'INTEGER NOT NULL DEFAULT 1');
    this.ensureColumn('rooms', 'negotiation_mode', "TEXT DEFAULT 'roundtable'");
    this.ensureColumn('rooms', 'routine_id', 'TEXT');
    this.ensureColumn('routines', 'sync_memory', 'INTEGER NOT NULL DEFAULT 1');
    this.ensureColumn('routines', 'skill_ids_json', 'TEXT');
    this.ensureColumn('usage_records', 'model_id', 'TEXT');
    this.ensureColumn('usage_records', 'effort', 'TEXT');
  }

  close() {
    this.db.close();
  }

  // ==================== Agents ====================

  private mapAgentRow(row: Record<string, unknown>): AgentConfig {
    return {
      id: String(row.id),
      name: String(row.name),
      slug: String(row.slug),
      protocol: row.protocol as AgentConfig['protocol'],
      command: String(row.command),
      args: JSON.parse(String(row.args_json)) as string[],
      promptMode: row.prompt_mode as AgentConfig['promptMode'],
      outputParser: row.output_parser as AgentConfig['outputParser'],
      readOnlyArgs: row.read_only_args_json ? (JSON.parse(String(row.read_only_args_json)) as string[]) : undefined,
      writeArgs: row.write_args_json ? (JSON.parse(String(row.write_args_json)) as string[]) : undefined,
      modelArgs: row.model_args_json ? (JSON.parse(String(row.model_args_json)) as string[]) : undefined,
      defaultModel: row.default_model ? String(row.default_model) : undefined,
      preferredEffort: row.preferred_effort
        ? (String(row.preferred_effort) as AgentConfig['preferredEffort'])
        : undefined,
      env: row.env_json ? (JSON.parse(String(row.env_json)) as Record<string, string>) : undefined,
      avatarColor: String(row.avatar_color),
      icon: String(row.icon),
      capabilities: JSON.parse(String(row.capabilities_json)) as AgentConfig['capabilities'],
      enabled: Boolean(row.enabled),
      isBuiltin: Boolean(row.is_builtin),
      detected: Boolean(row.detected),
      detectedPath: row.detected_path ? String(row.detected_path) : undefined,
      detectedVersion: row.detected_version ? String(row.detected_version) : undefined,
      healthStatus: row.health_status as AgentConfig['healthStatus'],
      healthMessage: row.health_message ? String(row.health_message) : undefined,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  listAgents(): AgentConfig[] {
    const rows = this.db
      .prepare('SELECT * FROM agents ORDER BY enabled DESC, created_at ASC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapAgentRow(r));
  }

  getAgent(id: string): AgentConfig | undefined {
    const row = this.db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapAgentRow(row) : undefined;
  }

  getAgentBySlug(slug: string): AgentConfig | undefined {
    const row = this.db.prepare('SELECT * FROM agents WHERE slug = ?').get(slug) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapAgentRow(row) : undefined;
  }

  saveAgent(agent: AgentConfig): AgentConfig {
    this.db
      .prepare(
        `INSERT INTO agents (
          id, name, slug, protocol, command, args_json, prompt_mode, output_parser,
          read_only_args_json, write_args_json, model_args_json, default_model, preferred_effort, env_json, avatar_color, icon,
          capabilities_json, enabled, is_builtin, detected, detected_path, detected_version,
          health_status, health_message, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name=excluded.name,
          slug=excluded.slug,
          protocol=excluded.protocol,
          command=excluded.command,
          args_json=excluded.args_json,
          prompt_mode=excluded.prompt_mode,
          output_parser=excluded.output_parser,
          read_only_args_json=excluded.read_only_args_json,
          write_args_json=excluded.write_args_json,
          model_args_json=excluded.model_args_json,
          default_model=excluded.default_model,
          preferred_effort=excluded.preferred_effort,
          env_json=excluded.env_json,
          avatar_color=excluded.avatar_color,
          icon=excluded.icon,
          capabilities_json=excluded.capabilities_json,
          enabled=excluded.enabled,
          is_builtin=excluded.is_builtin,
          detected=excluded.detected,
          detected_path=excluded.detected_path,
          detected_version=excluded.detected_version,
          health_status=excluded.health_status,
          health_message=excluded.health_message,
          updated_at=excluded.updated_at`,
      )
      .run(
        agent.id,
        agent.name,
        agent.slug,
        agent.protocol,
        agent.command,
        JSON.stringify(agent.args),
        agent.promptMode,
        agent.outputParser,
        agent.readOnlyArgs ? JSON.stringify(agent.readOnlyArgs) : null,
        agent.writeArgs ? JSON.stringify(agent.writeArgs) : null,
        agent.modelArgs ? JSON.stringify(agent.modelArgs) : null,
        agent.defaultModel ?? null,
        agent.preferredEffort ?? null,
        agent.env ? JSON.stringify(agent.env) : null,
        agent.avatarColor,
        agent.icon,
        JSON.stringify(agent.capabilities),
        agent.enabled ? 1 : 0,
        agent.isBuiltin ? 1 : 0,
        agent.detected ? 1 : 0,
        agent.detectedPath ?? null,
        agent.detectedVersion ?? null,
        agent.healthStatus,
        agent.healthMessage ?? null,
        agent.createdAt,
        agent.updatedAt,
      );
    return agent;
  }

  deleteAgent(id: string): boolean {
    const res = this.db.prepare('DELETE FROM agents WHERE id = ?').run(id);
    return res.changes > 0;
  }

  // ==================== Rooms ====================

  private mapRoomRow(row: Record<string, unknown>): Room {
    return {
      id: String(row.id),
      title: String(row.title),
      objective: String(row.objective),
      workspaceDir: String(row.workspace_dir),
      useWorktree: Boolean(row.use_worktree),
      worktreePath: row.worktree_path ? String(row.worktree_path) : undefined,
      worktreeBranch: row.worktree_branch ? String(row.worktree_branch) : undefined,
      baseBranch: row.base_branch ? String(row.base_branch) : undefined,
      executionEffort: row.execution_effort
        ? (String(row.execution_effort) as Room['executionEffort'])
        : undefined,
      memberModelChoices: row.member_models_json
        ? (JSON.parse(String(row.member_models_json)) as Record<string, RoomMemberModelChoice>)
        : undefined,
      skillIds: row.skill_ids_json
        ? (JSON.parse(String(row.skill_ids_json)) as string[])
        : undefined,
      syncMemory: row.sync_memory === undefined || row.sync_memory === null ? true : Boolean(row.sync_memory),
      negotiationMode: row.negotiation_mode === 'fast' ? 'fast' : 'roundtable',
      routineId: row.routine_id ? String(row.routine_id) : undefined,
      status: row.status as RoomStatus,
      memberIds: JSON.parse(String(row.member_ids_json)) as string[],
      facilitatorId: row.facilitator_id ? String(row.facilitator_id) : undefined,
      currentStepIndex: Number(row.current_step_index ?? 0),
      plan: row.plan_json ? (JSON.parse(String(row.plan_json)) as CollaborationPlan) : undefined,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  listRooms(): Room[] {
    const rows = this.db
      .prepare('SELECT * FROM rooms ORDER BY updated_at DESC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapRoomRow(r));
  }

  getRoom(id: string): Room | undefined {
    const row = this.db.prepare('SELECT * FROM rooms WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapRoomRow(row) : undefined;
  }

  saveRoom(room: Room): Room {
    this.db
      .prepare(
        `INSERT INTO rooms (
          id, title, objective, workspace_dir, use_worktree, worktree_path, worktree_branch,
          base_branch, execution_effort, member_models_json, skill_ids_json, sync_memory, negotiation_mode, routine_id, status, member_ids_json,
          facilitator_id, current_step_index, plan_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title=excluded.title,
          objective=excluded.objective,
          workspace_dir=excluded.workspace_dir,
          use_worktree=excluded.use_worktree,
          worktree_path=excluded.worktree_path,
          worktree_branch=excluded.worktree_branch,
          base_branch=excluded.base_branch,
          execution_effort=excluded.execution_effort,
          member_models_json=excluded.member_models_json,
          skill_ids_json=excluded.skill_ids_json,
          sync_memory=excluded.sync_memory,
          negotiation_mode=excluded.negotiation_mode,
          routine_id=excluded.routine_id,
          status=excluded.status,
          member_ids_json=excluded.member_ids_json,
          facilitator_id=excluded.facilitator_id,
          current_step_index=excluded.current_step_index,
          plan_json=excluded.plan_json,
          updated_at=excluded.updated_at`,
      )
      .run(
        room.id,
        room.title,
        room.objective,
        room.workspaceDir,
        room.useWorktree ? 1 : 0,
        room.worktreePath ?? null,
        room.worktreeBranch ?? null,
        room.baseBranch ?? null,
        room.executionEffort ?? null,
        room.memberModelChoices ? JSON.stringify(room.memberModelChoices) : null,
        room.skillIds && room.skillIds.length > 0 ? JSON.stringify(room.skillIds) : null,
        room.syncMemory === false ? 0 : 1,
        room.negotiationMode === 'fast' ? 'fast' : 'roundtable',
        room.routineId ?? null,
        room.status,
        JSON.stringify(room.memberIds),
        room.facilitatorId ?? null,
        room.currentStepIndex,
        room.plan ? JSON.stringify(room.plan) : null,
        room.createdAt,
        room.updatedAt,
      );
    return room;
  }

  /** 更新房间挂载的常驻技能列表 */
  updateRoomSkills(id: string, skillIds: string[]): Room | null {
    const existing = this.getRoom(id);
    if (!existing) return null;
    const clean = Array.from(new Set(skillIds.map((s) => s.trim()).filter(Boolean)));
    return this.updateRoomIfExists({
      ...existing,
      skillIds: clean.length > 0 ? clean : undefined,
      updatedAt: new Date().toISOString(),
    });
  }

  /** 切换房间是否与 Codex / Antigravity / T3 同步共享记忆 */
  updateRoomMemorySync(id: string, syncMemory: boolean): Room | null {
    const existing = this.getRoom(id);
    if (!existing) return null;
    return this.updateRoomIfExists({
      ...existing,
      syncMemory,
      updatedAt: new Date().toISOString(),
    });
  }

  /** 仅在房间仍存在时更新（防止删除房间后，迟到的后台异步回调把已删房间重新插回数据库） */
  updateRoomIfExists(room: Room): Room | null {
    const res = this.db
      .prepare(
        `UPDATE rooms SET
          title=?,
          objective=?,
          workspace_dir=?,
          use_worktree=?,
          worktree_path=?,
          worktree_branch=?,
          base_branch=?,
          execution_effort=?,
          member_models_json=?,
          skill_ids_json=?,
          sync_memory=?,
          negotiation_mode=?,
          routine_id=?,
          status=?,
          member_ids_json=?,
          facilitator_id=?,
          current_step_index=?,
          plan_json=?,
          updated_at=?
        WHERE id=?`,
      )
      .run(
        room.title,
        room.objective,
        room.workspaceDir,
        room.useWorktree ? 1 : 0,
        room.worktreePath ?? null,
        room.worktreeBranch ?? null,
        room.baseBranch ?? null,
        room.executionEffort ?? null,
        room.memberModelChoices ? JSON.stringify(room.memberModelChoices) : null,
        room.skillIds && room.skillIds.length > 0 ? JSON.stringify(room.skillIds) : null,
        room.syncMemory === false ? 0 : 1,
        room.negotiationMode === 'fast' ? 'fast' : 'roundtable',
        room.routineId ?? null,
        room.status,
        JSON.stringify(room.memberIds),
        room.facilitatorId ?? null,
        room.currentStepIndex,
        room.plan ? JSON.stringify(room.plan) : null,
        room.updatedAt,
        room.id,
      );
    return res.changes > 0 ? room : null;
  }

  deleteRoom(id: string): boolean {
    const res = this.db.prepare('DELETE FROM rooms WHERE id = ?').run(id);
    return res.changes > 0;
  }

  // ==================== Messages ====================

  private mapMessageRow(row: Record<string, unknown>): ChatMessage {
    return {
      id: String(row.id),
      roomId: String(row.room_id),
      senderType: row.sender_type as ChatMessage['senderType'],
      senderId: String(row.sender_id),
      senderName: String(row.sender_name),
      roleBadge: row.role_badge ? String(row.role_badge) : undefined,
      phase: row.phase as RoomStatus,
      kind: row.kind as ChatMessage['kind'],
      content: String(row.content),
      thinking: row.thinking ? String(row.thinking) : undefined,
      metadata: row.metadata_json
        ? (JSON.parse(String(row.metadata_json)) as Record<string, unknown>)
        : undefined,
      createdAt: String(row.created_at),
    };
  }

  listMessages(roomId: string): ChatMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE room_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(roomId) as Record<string, unknown>[];
    return rows.map((r) => this.mapMessageRow(r));
  }

  saveMessage(msg: ChatMessage): ChatMessage {
    this.db
      .prepare(
        `INSERT INTO messages (
          id, room_id, sender_type, sender_id, sender_name, role_badge,
          phase, kind, content, thinking, metadata_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          content=excluded.content,
          thinking=excluded.thinking,
          kind=excluded.kind,
          role_badge=excluded.role_badge,
          metadata_json=excluded.metadata_json`,
      )
      .run(
        msg.id,
        msg.roomId,
        msg.senderType,
        msg.senderId,
        msg.senderName,
        msg.roleBadge ?? null,
        msg.phase,
        msg.kind,
        msg.content,
        msg.thinking ?? null,
        msg.metadata ? JSON.stringify(msg.metadata) : null,
        msg.createdAt,
      );
    return msg;
  }

  // ==================== Artifacts ====================

  private mapArtifactRow(row: Record<string, unknown>): ArtifactItem {
    return {
      id: String(row.id),
      roomId: String(row.room_id),
      stepId: row.step_id ? String(row.step_id) : undefined,
      authorAgentId: String(row.author_agent_id),
      authorName: String(row.author_name),
      title: String(row.title),
      kind: row.kind as ArtifactItem['kind'],
      content: String(row.content),
      createdAt: String(row.created_at),
    };
  }

  listArtifacts(roomId: string): ArtifactItem[] {
    const rows = this.db
      .prepare('SELECT * FROM artifacts WHERE room_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(roomId) as Record<string, unknown>[];
    return rows.map((r) => this.mapArtifactRow(r));
  }

  saveArtifact(art: ArtifactItem): ArtifactItem {
    this.db
      .prepare(
        `INSERT INTO artifacts (
          id, room_id, step_id, author_agent_id, author_name, title, kind, content, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        art.id,
        art.roomId,
        art.stepId ?? null,
        art.authorAgentId,
        art.authorName,
        art.title,
        art.kind,
        art.content,
        art.createdAt,
      );
    return art;
  }

  // ==================== Long-Term Memories（跨任务长期记忆） ====================

  private mapMemoryRow(row: Record<string, unknown>): MemoryEntry {
    return {
      id: String(row.id),
      workspaceDir: String(row.workspace_dir),
      category: row.category as MemoryEntry['category'],
      title: String(row.title),
      content: String(row.content),
      source: row.source as MemoryEntry['source'],
      sourceRoomId: row.source_room_id ? String(row.source_room_id) : undefined,
      pinned: Boolean(row.pinned),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  listMemories(workspaceDir?: string): MemoryEntry[] {
    if (workspaceDir) {
      const rows = this.db
        .prepare(
          `SELECT * FROM memories
           WHERE workspace_dir = ? OR workspace_dir = '__global__'
           ORDER BY pinned DESC, updated_at DESC`,
        )
        .all(workspaceDir) as Record<string, unknown>[];
      return rows.map((r) => this.mapMemoryRow(r));
    }
    const rows = this.db
      .prepare('SELECT * FROM memories ORDER BY pinned DESC, updated_at DESC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapMemoryRow(r));
  }

  getMemory(id: string): MemoryEntry | undefined {
    const row = this.db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapMemoryRow(row) : undefined;
  }

  saveMemory(mem: MemoryEntry): MemoryEntry {
    this.db
      .prepare(
        `INSERT INTO memories (
          id, workspace_dir, category, title, content, source, source_room_id, pinned, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          workspace_dir=excluded.workspace_dir,
          category=excluded.category,
          title=excluded.title,
          content=excluded.content,
          pinned=excluded.pinned,
          updated_at=excluded.updated_at`,
      )
      .run(
        mem.id,
        mem.workspaceDir,
        mem.category,
        mem.title,
        mem.content,
        mem.source,
        mem.sourceRoomId ?? null,
        mem.pinned ? 1 : 0,
        mem.createdAt,
        mem.updatedAt,
      );
    return mem;
  }

  deleteMemory(id: string): boolean {
    const res = this.db.prepare('DELETE FROM memories WHERE id = ?').run(id);
    return res.changes > 0;
  }

  // ==================== Routines（定时例行任务） ====================

  private mapRoutineRow(row: Record<string, unknown>): RoutineTask {
    return {
      id: String(row.id),
      name: String(row.name),
      objective: String(row.objective),
      workspaceDir: String(row.workspace_dir),
      useWorktree: Boolean(row.use_worktree),
      syncMemory: row.sync_memory === undefined || row.sync_memory === null ? true : Boolean(row.sync_memory),
      skillIds: row.skill_ids_json
        ? (JSON.parse(String(row.skill_ids_json)) as string[])
        : undefined,
      memberIds: JSON.parse(String(row.member_ids_json)) as string[],
      scheduleKind: row.schedule_kind as RoutineTask['scheduleKind'],
      scheduleValue: String(row.schedule_value),
      approvalPolicy: row.approval_policy as RoutineTask['approvalPolicy'],
      enabled: Boolean(row.enabled),
      lastRunAt: row.last_run_at ? String(row.last_run_at) : undefined,
      lastRoomId: row.last_room_id ? String(row.last_room_id) : undefined,
      nextRunAt: row.next_run_at ? String(row.next_run_at) : undefined,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  listRoutines(): RoutineTask[] {
    const rows = this.db
      .prepare('SELECT * FROM routines ORDER BY enabled DESC, created_at DESC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapRoutineRow(r));
  }

  getRoutine(id: string): RoutineTask | undefined {
    const row = this.db.prepare('SELECT * FROM routines WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapRoutineRow(row) : undefined;
  }

  saveRoutine(routine: RoutineTask): RoutineTask {
    this.db
      .prepare(
        `INSERT INTO routines (
          id, name, objective, workspace_dir, use_worktree, sync_memory, skill_ids_json, member_ids_json,
          schedule_kind, schedule_value, approval_policy, enabled,
          last_run_at, last_room_id, next_run_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name=excluded.name,
          objective=excluded.objective,
          workspace_dir=excluded.workspace_dir,
          use_worktree=excluded.use_worktree,
          sync_memory=excluded.sync_memory,
          skill_ids_json=excluded.skill_ids_json,
          member_ids_json=excluded.member_ids_json,
          schedule_kind=excluded.schedule_kind,
          schedule_value=excluded.schedule_value,
          approval_policy=excluded.approval_policy,
          enabled=excluded.enabled,
          last_run_at=excluded.last_run_at,
          last_room_id=excluded.last_room_id,
          next_run_at=excluded.next_run_at,
          updated_at=excluded.updated_at`,
      )
      .run(
        routine.id,
        routine.name,
        routine.objective,
        routine.workspaceDir,
        routine.useWorktree ? 1 : 0,
        routine.syncMemory === false ? 0 : 1,
        routine.skillIds && routine.skillIds.length > 0 ? JSON.stringify(routine.skillIds) : null,
        JSON.stringify(routine.memberIds),
        routine.scheduleKind,
        routine.scheduleValue,
        routine.approvalPolicy,
        routine.enabled ? 1 : 0,
        routine.lastRunAt ?? null,
        routine.lastRoomId ?? null,
        routine.nextRunAt ?? null,
        routine.createdAt,
        routine.updatedAt,
      );
    return routine;
  }

  deleteRoutine(id: string): boolean {
    const res = this.db.prepare('DELETE FROM routines WHERE id = ?').run(id);
    return res.changes > 0;
  }

  // ==================== CLI Usage Records（每次调用与单任务/全局用量统计） ====================

  saveUsageRecord(rec: UsageRecord): UsageRecord {
    this.db
      .prepare(
        `INSERT INTO usage_records (
          id, room_id, agent_id, agent_name, phase, model_id, effort, duration_ms,
          input_tokens, output_tokens, cached_input_tokens, exact,
          prompt_chars, output_chars, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rec.id,
        rec.roomId,
        rec.agentId,
        rec.agentName,
        rec.phase,
        rec.modelId ?? null,
        rec.effort ?? null,
        rec.durationMs,
        rec.inputTokens,
        rec.outputTokens,
        rec.cachedInputTokens,
        rec.exact ? 1 : 0,
        rec.promptChars,
        rec.outputChars,
        rec.createdAt,
      );
    return rec;
  }

  private aggregateUsageRows(
    rows: Record<string, unknown>[],
    scope: 'room' | 'global',
    roomId?: string,
  ): UsageSummary {
    const byMap = new Map<string, AgentUsageAggregate>();
    let totalCalls = 0;
    let totalDurationMs = 0;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalCachedInputTokens = 0;

    for (const r of rows) {
      const agentId = String(r.agent_id);
      const agentName = String(r.agent_name);
      const durationMs = Number(r.duration_ms ?? 0);
      const inputTokens = Number(r.input_tokens ?? 0);
      const outputTokens = Number(r.output_tokens ?? 0);
      const cachedInputTokens = Number(r.cached_input_tokens ?? 0);
      const exact = Boolean(r.exact);
      const promptChars = Number(r.prompt_chars ?? 0);
      const outputChars = Number(r.output_chars ?? 0);

      totalCalls += 1;
      totalDurationMs += durationMs;
      totalInputTokens += inputTokens;
      totalOutputTokens += outputTokens;
      totalCachedInputTokens += cachedInputTokens;

      const cur = byMap.get(agentId) ?? {
        agentId,
        agentName,
        calls: 0,
        durationMs: 0,
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        totalTokens: 0,
        hasExactTokens: false,
        allExactTokens: true,
        promptChars: 0,
        outputChars: 0,
      };
      cur.calls += 1;
      cur.durationMs += durationMs;
      cur.inputTokens += inputTokens;
      cur.outputTokens += outputTokens;
      cur.cachedInputTokens += cachedInputTokens;
      cur.totalTokens = cur.inputTokens + cur.outputTokens;
      cur.hasExactTokens = cur.hasExactTokens || exact;
      cur.allExactTokens = cur.allExactTokens && exact;
      cur.promptChars += promptChars;
      cur.outputChars += outputChars;
      byMap.set(agentId, cur);
    }

    const byAgent = Array.from(byMap.values()).sort((a, b) => b.totalTokens - a.totalTokens);
    return {
      scope,
      roomId,
      totalCalls,
      totalDurationMs,
      totalInputTokens,
      totalOutputTokens,
      totalCachedInputTokens,
      totalTokens: totalInputTokens + totalOutputTokens,
      byAgent,
    };
  }

  getRoomUsageSummary(roomId: string): UsageSummary {
    const rows = this.db
      .prepare('SELECT * FROM usage_records WHERE room_id = ? ORDER BY created_at ASC')
      .all(roomId) as Record<string, unknown>[];
    return this.aggregateUsageRows(rows, 'room', roomId);
  }

  getGlobalUsageSummary(): UsageSummary {
    const rows = this.db
      .prepare('SELECT * FROM usage_records ORDER BY created_at DESC')
      .all() as Record<string, unknown>[];
    return this.aggregateUsageRows(rows, 'global');
  }

  /** 更新指定房间的执行阶段推理强度偏好 */
  updateRoomEffort(roomId: string, effort?: ReasoningEffort): Room | undefined {
    const existing = this.getRoom(roomId);
    if (!existing) return undefined;
    const updated: Room = {
      ...existing,
      executionEffort: effort,
      updatedAt: new Date().toISOString(),
    };
    return this.saveRoom(updated);
  }

  /** 更新指定房间内某成员或整组的模型/推理覆盖 */
  updateRoomMemberModels(
    roomId: string,
    patch: Record<string, RoomMemberModelChoice | null>,
  ): Room | undefined {
    const existing = this.getRoom(roomId);
    if (!existing) return undefined;
    const memberSet = new Set(existing.memberIds);
    const nextMap: Record<string, RoomMemberModelChoice> = {
      ...(existing.memberModelChoices ?? {}),
    };
    for (const [agentId, choice] of Object.entries(patch)) {
      if (!memberSet.has(agentId)) continue;
      if (!choice || (!choice.modelId?.trim() && (!choice.effort || choice.effort === 'auto'))) {
        delete nextMap[agentId];
      } else {
        nextMap[agentId] = {
          modelId: choice.modelId?.trim() || undefined,
          effort: choice.effort && choice.effort !== 'auto' ? choice.effort : undefined,
        };
      }
    }
    const updated: Room = {
      ...existing,
      memberModelChoices: Object.keys(nextMap).length > 0 ? nextMap : undefined,
      updatedAt: new Date().toISOString(),
    };
    return this.saveRoom(updated);
  }

  /**
   * 生成全屏光学用量洞察大盘所需的只读聚合统计、53 周自然日分桶与缓存异常流水诊断
   */
  getUsageAnalytics(limitRecords = 1000): UsageAnalyticsResponse {
    const rows = this.db
      .prepare(
        `SELECT u.*, r.title AS room_title
         FROM usage_records u
         LEFT JOIN rooms r ON r.id = u.room_id
         ORDER BY u.created_at ASC, u.rowid ASC`,
      )
      .all() as Record<string, unknown>[];

    const globalSummary = this.aggregateUsageRows(rows, 'global');
    const dailyMap = new Map<string, UsageDailyBucket>();
    const prevCacheByKey = new Map<string, { cached: number; hitRate: number }>();
    const detailsAsc: UsageRecordDetail[] = [];

    const nowMs = Date.now();
    const fiveHoursAgoMs = nowMs - 5 * 3600 * 1000;
    const earliestBucketDate = new Date(nowMs - 375 * 24 * 3600 * 1000);
    const earliestKey = `${earliestBucketDate.getFullYear()}-${String(earliestBucketDate.getMonth() + 1).padStart(2, '0')}-${String(earliestBucketDate.getDate()).padStart(2, '0')}`;

    let recent5hTokens = 0;
    let recent5hCalls = 0;
    let recent5hDurationMs = 0;

    for (const r of rows) {
      const id = String(r.id);
      const roomId = String(r.room_id);
      const roomTitle = r.room_title ? String(r.room_title) : undefined;
      const agentId = String(r.agent_id);
      const agentName = String(r.agent_name);
      const phase = r.phase as RoomStatus;
      const durationMs = Math.max(0, Number(r.duration_ms ?? 0));
      const inputTokens = Math.max(0, Number(r.input_tokens ?? 0));
      const outputTokens = Math.max(0, Number(r.output_tokens ?? 0));
      const cachedInputTokens = Math.max(0, Math.min(inputTokens, Number(r.cached_input_tokens ?? 0)));
      const exact = Boolean(r.exact);
      const promptChars = Number(r.prompt_chars ?? 0);
      const outputChars = Number(r.output_chars ?? 0);
      const createdAt = String(r.created_at);
      const totalTokens = inputTokens + outputTokens;

      const createdDate = new Date(createdAt);
      const createdMs = createdDate.getTime();
      if (Number.isFinite(createdMs) && createdMs >= fiveHoursAgoMs) {
        recent5hTokens += totalTokens;
        recent5hCalls += 1;
        recent5hDurationMs += durationMs;
      }

      if (Number.isFinite(createdMs)) {
        const dateKey = `${createdDate.getFullYear()}-${String(createdDate.getMonth() + 1).padStart(2, '0')}-${String(createdDate.getDate()).padStart(2, '0')}`;
        if (dateKey >= earliestKey) {
          const curDay = dailyMap.get(dateKey) ?? {
            date: dateKey,
            calls: 0,
            durationMs: 0,
            inputTokens: 0,
            outputTokens: 0,
            cachedInputTokens: 0,
            totalTokens: 0,
          };
          curDay.calls += 1;
          curDay.durationMs += durationMs;
          curDay.inputTokens += inputTokens;
          curDay.outputTokens += outputTokens;
          curDay.cachedInputTokens += cachedInputTokens;
          curDay.totalTokens += totalTokens;
          dailyMap.set(dateKey, curDay);
        }
      }

      const cacheHitRate =
        inputTokens > 0 ? Math.round((cachedInputTokens / inputTokens) * 1000) / 10 : 0;
      const sec = Math.max(0.2, durationMs / 1000);
      const tokensPerSec =
        Math.round(((outputTokens > 0 ? outputTokens : totalTokens) / sec) * 10) / 10;

      if (limitRecords > 0) {
        const streamKey = `${roomId}::${agentId}`;
        const prev = prevCacheByKey.get(streamKey);
        let diagnostic: CacheDiagnosticKind = 'ok';
        if (prev && prev.cached >= 2000 && cachedInputTokens === 0 && inputTokens >= 2000) {
          diagnostic = 'cache_cleared';
        } else if (
          prev &&
          prev.hitRate >= 60 &&
          inputTokens >= 3000 &&
          prev.hitRate - cacheHitRate >= 35
        ) {
          diagnostic = 'cache_dropped';
        } else if (inputTokens >= 8000 && cacheHitRate < 5) {
          diagnostic = 'cache_missed';
        }
        prevCacheByKey.set(streamKey, { cached: cachedInputTokens, hitRate: cacheHitRate });

        detailsAsc.push({
          id,
          roomId,
          roomTitle,
          agentId,
          agentName,
          phase,
          modelId: r.model_id ? String(r.model_id) : undefined,
          effort: r.effort ? String(r.effort) : undefined,
          durationMs,
          inputTokens,
          outputTokens,
          cachedInputTokens,
          exact,
          promptChars,
          outputChars,
          createdAt,
          totalTokens,
          cacheHitRate,
          tokensPerSec,
          diagnostic,
        });
      }
    }

    const records =
      limitRecords > 0 ? detailsAsc.reverse().slice(0, Math.max(1, limitRecords)) : [];
    const dailyBuckets = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));

    return {
      globalSummary,
      dailyBuckets,
      records,
      recent5hTokens,
      recent5hCalls,
      recent5hDurationMs,
    };
  }

  // ==================== Git Checkpoints & Provider Sessions ====================

  private mapCheckpointRow(row: Record<string, unknown>): RoomCheckpoint {
    return {
      id: String(row.id),
      roomId: String(row.room_id),
      stepId: row.step_id ? String(row.step_id) : undefined,
      stepOrder: typeof row.step_order === 'number' ? row.step_order : undefined,
      label: String(row.label),
      treeSha: String(row.tree_sha),
      commitSha: String(row.commit_sha),
      refName: String(row.ref_name),
      parentTreeSha: row.parent_tree_sha ? String(row.parent_tree_sha) : undefined,
      changedFilesCount: Number(row.changed_files_count ?? 0),
      createdAt: String(row.created_at),
    };
  }

  saveCheckpoint(cp: RoomCheckpoint): RoomCheckpoint {
    this.db
      .prepare(
        `INSERT INTO checkpoints (
          id, room_id, step_id, step_order, label, tree_sha, commit_sha,
          ref_name, parent_tree_sha, changed_files_count, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        cp.id,
        cp.roomId,
        cp.stepId ?? null,
        cp.stepOrder ?? null,
        cp.label,
        cp.treeSha,
        cp.commitSha,
        cp.refName,
        cp.parentTreeSha ?? null,
        cp.changedFilesCount,
        cp.createdAt,
      );
    return cp;
  }

  listCheckpoints(roomId: string): RoomCheckpoint[] {
    const rows = this.db
      .prepare('SELECT * FROM checkpoints WHERE room_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(roomId) as Record<string, unknown>[];
    return rows.map((r) => this.mapCheckpointRow(r));
  }

  getCheckpoint(id: string): RoomCheckpoint | undefined {
    const row = this.db.prepare('SELECT * FROM checkpoints WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapCheckpointRow(row) : undefined;
  }

  getRoomSession(
    roomId: string,
    agentId: string,
    cwd: string,
    accessMode: 'read_only' | 'workspace_write',
  ): string | undefined {
    const row = this.db
      .prepare(
        `SELECT provider_session_id FROM room_sessions
         WHERE room_id = ? AND agent_id = ? AND cwd = ? AND access_mode = ?`,
      )
      .get(roomId, agentId, cwd, accessMode) as { provider_session_id?: string } | undefined;
    return row?.provider_session_id ? String(row.provider_session_id) : undefined;
  }

  saveRoomSession(
    roomId: string,
    agentId: string,
    cwd: string,
    accessMode: 'read_only' | 'workspace_write',
    providerSessionId: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO room_sessions (
          room_id, agent_id, cwd, access_mode, provider_session_id, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(room_id, agent_id, cwd, access_mode) DO UPDATE SET
          provider_session_id=excluded.provider_session_id,
          updated_at=excluded.updated_at`,
      )
      .run(roomId, agentId, cwd, accessMode, providerSessionId, new Date().toISOString());
  }

  clearRoomSessions(roomId: string): void {
    this.db.prepare('DELETE FROM room_sessions WHERE room_id = ?').run(roomId);
  }
}
