import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AgentConfig,
  ArtifactItem,
  ChatMessage,
  CollaborationPlan,
  Room,
  RoomStatus,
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

      CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_artifacts_room ON artifacts(room_id, created_at);
    `);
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
          read_only_args_json, write_args_json, env_json, avatar_color, icon,
          capabilities_json, enabled, is_builtin, detected, detected_path, detected_version,
          health_status, health_message, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
          id, title, objective, workspace_dir, status, member_ids_json,
          facilitator_id, current_step_index, plan_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title=excluded.title,
          objective=excluded.objective,
          workspace_dir=excluded.workspace_dir,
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
}
