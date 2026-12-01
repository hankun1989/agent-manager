import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import {
  closeAcpSessionsByPrefix,
  closeAllAcpSessions,
  discoverAgentModelCatalog,
  discoverLocalClis,
  expandHomePath,
  loadCustomYamlAdapters,
  probeExecutable,
  runAgent,
  testAgentConnectivity,
} from '@am/drivers';
import {
  extractJsonObject,
  type AgentConfig,
  type AttachmentItem,
  type CollaborationPlan,
  type CreateRoomInput,
  type CreateSkillInput,
  type MemoryEntry,
  type NegotiationMode,
  type ReasoningEffort,
  type Room,
  type RoomMemberModelChoice,
  type RoutineTask,
  type UpsertAgentInput,
  type UpsertMemoryInput,
  type UpsertRoutineInput,
} from '@am/shared';
import Fastify from 'fastify';
import { nanoid } from 'nanoid';
import YAML from 'yaml';
import { AttachmentStore, type UploadedFilePayload } from './attachments.js';
import { cleanupRoomCheckpoints, getCheckpointStepDiff } from './checkpoints.js';
import { AmDatabase } from './db.js';
import { EventHub } from './hub.js';
import { RoomOrchestrator } from './orchestrator.js';
import { buildSetupAssistantPrompt } from './prompts.js';
import { computeNextRunAt, RoutineScheduler } from './scheduler.js';
import {
  createCustomSkill,
  discoverAvailableSkills,
  getSkillDetailById,
  importSkillFromLocalPath,
  normalizeSkillSlug,
  removeAmManagedSkill,
} from './skills.js';
import {
  cleanupRoomWorktree,
  createRoomWorktree,
  getRoomGitStatus,
  mergeRoomWorktree,
} from './worktree.js';

/** 将新建输入标准化为完整的 AgentConfig */
async function buildAgentConfig(
  input: UpsertAgentInput,
  existing?: AgentConfig,
  isBuiltin = false,
): Promise<AgentConfig> {
  const now = new Date().toISOString();
  const cmd = expandHomePath(input.command.trim());
  const probe = await probeExecutable(cmd);
  const cleanSlug = input.slug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, '-');

  return {
    id: existing?.id ?? `agent_${nanoid(8)}`,
    name: input.name.trim(),
    slug: cleanSlug || `cli-${nanoid(4)}`,
    protocol: input.protocol,
    command: cmd,
    args: input.args,
    promptMode: input.promptMode,
    outputParser: input.outputParser,
    readOnlyArgs: input.readOnlyArgs,
    writeArgs: input.writeArgs,
    modelArgs: input.modelArgs ?? existing?.modelArgs,
    defaultModel: input.defaultModel?.trim() || undefined,
    preferredEffort: input.preferredEffort ?? existing?.preferredEffort,
    env: input.env,
    avatarColor: input.avatarColor ?? existing?.avatarColor ?? '#6366f1',
    icon: (input.icon ?? input.name.slice(0, 2)).toUpperCase(),
    capabilities: input.capabilities,
    enabled: input.enabled ?? existing?.enabled ?? true,
    isBuiltin: existing?.isBuiltin ?? isBuiltin,
    detected: probe.found,
    detectedPath: probe.resolvedPath,
    detectedVersion: existing?.detectedVersion,
    healthStatus: existing?.healthStatus ?? 'unknown',
    healthMessage: existing?.healthMessage,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

/** 首次启动时自动引导发现本机已安装的 CLI 与 ~/.am/adapters/*.yaml（不覆盖用户手动删除/隐藏的选择） */
async function bootstrapAgentsIfEmpty(db: AmDatabase) {
  if (db.listAgents().length > 0) return;

  const discovered = await discoverLocalClis(new Set());
  for (const cand of discovered) {
    const cfg = await buildAgentConfig(cand.preset, undefined, true);
    cfg.detectedVersion = cand.detectedVersion;
    db.saveAgent(cfg);
  }

  const yamlAdapters = await loadCustomYamlAdapters(path.join(db.dataDir, 'adapters'));
  for (const item of yamlAdapters) {
    if (db.getAgentBySlug(item.slug)) continue;
    const cfg = await buildAgentConfig(item, undefined, false);
    db.saveAgent(cfg);
  }
}

/** 仅允许本机环回 Origin，阻断公网任意网页跨域访问本地守护服务 */
function isAllowedLocalOrigin(origin?: string): boolean {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]')
    );
  } catch {
    return false;
  }
}

function safeTokenEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function createServer(options?: {
  dataDir?: string;
  enableScheduler?: boolean;
  authToken?: string;
}) {
  const db = new AmDatabase(options?.dataDir);
  const hub = new EventHub();
  const orchestrator = new RoomOrchestrator(db, hub);
  const attachments = new AttachmentStore(db.dataDir);
  const authToken = options?.authToken ?? (process.env.AM_AUTH_TOKEN?.trim() || undefined);

  await bootstrapAgentsIfEmpty(db);
  // 启动时自动对账上次进程异常退出遗留的僵尸运行状态
  orchestrator.reconcileStaleRooms();

  /** 统一的建群辅助方法（供用户手动建群与定时例行任务触发共同调用） */
  const createAndLaunchRoom = async (
    body: CreateRoomInput & { routineId?: string; autoApprove?: boolean },
  ): Promise<Room> => {
    const now = new Date().toISOString();
    const roomId = `room_${nanoid(8)}`;
    const workspaceDir = body.workspaceDir ? expandHomePath(body.workspaceDir.trim()) : '';

    let worktreeInfo: { worktreePath: string; worktreeBranch: string; baseBranch: string } | null = null;
    if (body.useWorktree) {
      if (!workspaceDir) {
        throw new Error('开启 Git Worktree 隔离前请先绑定本地项目 Git 目录');
      }
      // 显式抛错阻塞，绝不在隔离创建失败时静默回退直接修改原目录
      worktreeInfo = await createRoomWorktree(workspaceDir, roomId, db.dataDir);
    }

    const cleanSkillIds = Array.isArray(body.skillIds)
      ? Array.from(new Set(body.skillIds.map((s) => normalizeSkillSlug(String(s))).filter(Boolean)))
      : undefined;

    // 未显式指定方案主控时，默认优先挑选本群中的 Antigravity，其次回退首位成员
    const defaultFacilitatorId = (() => {
      if (body.facilitatorId && body.memberIds.includes(body.facilitatorId)) {
        return body.facilitatorId;
      }
      const agyId = body.memberIds.find((id) => {
        const a = db.getAgent(id);
        return a && (a.slug.toLowerCase() === 'antigravity' || a.name.toLowerCase().includes('antigravity'));
      });
      return agyId ?? body.memberIds[0];
    })();

    const room = db.saveRoom({
      id: roomId,
      title: body.title.trim(),
      objective: body.objective.trim(),
      workspaceDir,
      useWorktree: Boolean(body.useWorktree && worktreeInfo),
      worktreePath: worktreeInfo?.worktreePath,
      worktreeBranch: worktreeInfo?.worktreeBranch,
      baseBranch: worktreeInfo?.baseBranch,
      executionEffort: body.executionEffort,
      memberModelChoices: body.memberModelChoices,
      skillIds: cleanSkillIds && cleanSkillIds.length > 0 ? cleanSkillIds : undefined,
      syncMemory: body.syncMemory !== false,
      negotiationMode: body.negotiationMode === 'fast' ? 'fast' : 'roundtable',
      routineId: body.routineId,
      status: 'briefing',
      memberIds: body.memberIds,
      facilitatorId: defaultFacilitatorId,
      currentStepIndex: 0,
      createdAt: now,
      updatedAt: now,
    });

    const roomAttachments = Array.isArray(body.attachments) ? body.attachments : [];
    for (const att of roomAttachments) attachments.registerPreview(att);

    const introMsg = db.saveMessage({
      id: `msg_${nanoid(10)}`,
      roomId: room.id,
      senderType: 'user',
      senderId: 'user',
      senderName: body.routineId ? '定时例行任务' : '你',
      phase: 'briefing',
      kind: 'text',
      content: `**任务目标**：${room.title}\n\n${room.objective}${
        room.worktreePath
          ? `\n\n工作区隔离：已自动创建独立 Git Worktree 分支 \`${room.worktreeBranch}\`（基于 \`${room.baseBranch}\`），路径：\`${room.worktreePath}\``
          : room.workspaceDir
            ? `\n\n工作目录：\`${room.workspaceDir}\``
            : ''
      }`,
      metadata: roomAttachments.length > 0 ? { attachments: roomAttachments } : undefined,
      createdAt: now,
    });

    hub.broadcast({ type: 'room:updated', room });
    hub.broadcast({ type: 'message:created', message: introMsg });

    if (body.autoStartNegotiation !== false) {
      orchestrator.startNegotiation(room.id, undefined, Boolean(body.autoApprove));
    }
    return db.getRoom(room.id) ?? room;
  };

  // 启动定时例行任务调度器（传入房间运行态检测避免上一轮未结束时重复拉群）
  const scheduler = new RoutineScheduler(
    db,
    hub,
    async (routine) => {
      const validMembers = routine.memberIds.filter((id) => Boolean(db.getAgent(id)));
      const fallbackMembers = db
        .listAgents()
        .filter((a) => a.enabled)
        .slice(0, 2)
        .map((a) => a.id);
      const memberIds = validMembers.length > 0 ? validMembers : fallbackMembers;
      if (memberIds.length === 0) {
        throw new Error('例行任务未配置可用的本机 CLI 成员');
      }
      const stamp = new Date().toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
      return createAndLaunchRoom({
        title: `[例行] ${routine.name} (${stamp})`,
        objective: routine.objective,
        workspaceDir: routine.workspaceDir,
        useWorktree: routine.useWorktree,
        syncMemory: routine.syncMemory !== false,
        skillIds: routine.skillIds,
        memberIds,
        routineId: routine.id,
        autoStartNegotiation: true,
        autoApprove: routine.approvalPolicy === 'auto_execute',
      });
    },
    (roomId) => orchestrator.isRunning(roomId),
  );

  if (options?.enableScheduler !== false) {
    scheduler.start();
  }

  const app = Fastify({ logger: false, bodyLimit: 50 * 1024 * 1024 });
  app.addHook('onClose', async () => {
    scheduler.stop();
    closeAllAcpSessions();
  });

  await app.register(cors, {
    origin: (origin, cb) => {
      cb(null, isAllowedLocalOrigin(origin));
    },
  });
  await app.register(websocket);

  // 本机会话鉴权（Desktop 启动时自动注入随机 AM_AUTH_TOKEN，阻断跨站恶意请求本地 API/WS）
  if (authToken) {
    app.addHook('onRequest', async (req, reply) => {
      const pathname = req.url.split('?')[0];
      if (!pathname.startsWith('/api/') && pathname !== '/ws') return;
      if (pathname === '/api/health') return;
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      if (!isAllowedLocalOrigin(origin)) {
        return reply.code(403).send({ error: '禁止非本机来源访问控制接口' });
      }
      const headerToken =
        typeof req.headers['x-am-token'] === 'string' ? req.headers['x-am-token'].trim() : '';
      const queryObj = (req.query ?? {}) as Record<string, unknown>;
      const queryToken = typeof queryObj.token === 'string' ? queryObj.token.trim() : '';
      const supplied = headerToken || queryToken;
      if (!supplied || !safeTokenEquals(supplied, authToken)) {
        return reply.code(401).send({ error: '缺少或无效的本机会话凭证' });
      }
    });
  }

  // ==================== 健康检查 ====================
  app.get('/api/health', async () => ({
    ok: true,
    name: 'Agent Manager (AM)',
    version: '0.2.2',
    dataDir: db.dataDir,
    defaultWorkspaceDir:
      process.env.AM_DEFAULT_WORKSPACE !== undefined
        ? process.env.AM_DEFAULT_WORKSPACE
        : process.cwd() === '/'
          ? ''
          : process.cwd(),
  }));

  // ==================== WebSocket 实时事件流 & 增量游标回放 ====================
  app.get('/ws', { websocket: true }, (socket) => {
    hub.addClient(socket);
    socket.on('close', () => hub.removeClient(socket));
  });

  app.get<{ Querystring: { afterSeq?: string } }>('/api/events', async (req) => {
    const afterSeq = Number.parseInt(req.query.afterSeq ?? '', 10);
    return hub.replayAfter(afterSeq);
  });

  // ==================== Agent Registry ====================

  app.get('/api/agents', async () => ({ agents: db.listAgents() }));

  app.post<{ Body: UpsertAgentInput }>('/api/agents', async (req, reply) => {
    const body = req.body;
    if (!body?.name || !body?.slug || !body?.command) {
      return reply.code(400).send({ error: 'name、slug、command 不能为空' });
    }
    if (db.getAgentBySlug(body.slug.trim().toLowerCase())) {
      return reply.code(409).send({ error: `短标识 @${body.slug} 已被占用，请更换` });
    }
    const agent = await buildAgentConfig(body, undefined, false);
    db.saveAgent(agent);
    hub.broadcast({ type: 'agent:updated', agent });
    return reply.code(201).send({ agent });
  });

  app.patch<{ Params: { id: string }; Body: Partial<UpsertAgentInput> }>(
    '/api/agents/:id',
    async (req, reply) => {
      const existing = db.getAgent(req.params.id);
      if (!existing) return reply.code(404).send({ error: '未找到该 CLI 成员' });

      const mergedInput: UpsertAgentInput = {
        name: req.body.name ?? existing.name,
        slug: req.body.slug ?? existing.slug,
        protocol: req.body.protocol ?? existing.protocol,
        command: req.body.command ?? existing.command,
        args: req.body.args ?? existing.args,
        promptMode: req.body.promptMode ?? existing.promptMode,
        outputParser: req.body.outputParser ?? existing.outputParser,
        readOnlyArgs: req.body.readOnlyArgs ?? existing.readOnlyArgs,
        writeArgs: req.body.writeArgs ?? existing.writeArgs,
        modelArgs: req.body.modelArgs ?? existing.modelArgs,
        defaultModel:
          req.body.defaultModel !== undefined ? req.body.defaultModel : existing.defaultModel,
        preferredEffort:
          req.body.preferredEffort !== undefined ? req.body.preferredEffort : existing.preferredEffort,
        env: req.body.env ?? existing.env,
        avatarColor: req.body.avatarColor ?? existing.avatarColor,
        icon: req.body.icon ?? existing.icon,
        capabilities: req.body.capabilities ?? existing.capabilities,
        enabled: req.body.enabled ?? existing.enabled,
      };
      const updated = await buildAgentConfig(mergedInput, existing, existing.isBuiltin);
      db.saveAgent(updated);
      hub.broadcast({ type: 'agent:updated', agent: updated });
      return { agent: updated };
    },
  );

  app.delete<{ Params: { id: string } }>('/api/agents/:id', async (req, reply) => {
    const ok = db.deleteAgent(req.params.id);
    if (!ok) return reply.code(404).send({ error: '未找到该 CLI 成员' });
    hub.broadcast({ type: 'agent:deleted', agentId: req.params.id });
    return { deleted: true };
  });

  app.post('/api/agents/discover', async () => {
    const existing = db.listAgents();
    const existingSlugs = new Set(existing.map((a) => a.slug));

    for (const agent of existing) {
      const probe = await probeExecutable(agent.command);
      if (probe.found !== agent.detected || probe.resolvedPath !== agent.detectedPath) {
        const refreshed: AgentConfig = {
          ...agent,
          detected: probe.found,
          detectedPath: probe.resolvedPath,
          updatedAt: new Date().toISOString(),
        };
        db.saveAgent(refreshed);
        hub.broadcast({ type: 'agent:updated', agent: refreshed });
      }
    }

    const candidates = await discoverLocalClis(existingSlugs);
    const yamlAdapters = await loadCustomYamlAdapters(path.join(db.dataDir, 'adapters'));
    const yamlCandidates = [];
    for (const item of yamlAdapters) {
      if (existingSlugs.has(item.slug)) continue;
      const probe = await probeExecutable(item.command);
      yamlCandidates.push({
        presetId: `yaml_${item.slug}`,
        name: item.name,
        slug: item.slug,
        protocol: item.protocol,
        command: item.command,
        detectedPath: probe.resolvedPath ?? item.command,
        alreadyRegistered: false,
        preset: item,
      });
    }

    return {
      candidates: [...candidates, ...yamlCandidates],
      adaptersDir: path.join(db.dataDir, 'adapters'),
    };
  });

  app.get<{ Params: { id: string }; Querystring: { refresh?: string } }>(
    '/api/agents/:id/models',
    async (req, reply) => {
      const agent = db.getAgent(req.params.id);
      if (!agent) return reply.code(404).send({ error: '未找到该 CLI 成员' });
      const catalog = await discoverAgentModelCatalog(agent, req.query.refresh === 'true');
      return { catalog };
    },
  );

  app.post<{ Params: { id: string } }>('/api/agents/:id/test', async (req, reply) => {
    const agent = db.getAgent(req.params.id);
    if (!agent) return reply.code(404).send({ error: '未找到该 CLI 成员' });

    const res = await testAgentConnectivity(agent, process.cwd());
    const updated: AgentConfig = {
      ...agent,
      detected: res.ok ? true : agent.detected,
      healthStatus: res.ok ? 'ok' : 'error',
      healthMessage: res.message,
      updatedAt: new Date().toISOString(),
    };
    db.saveAgent(updated);
    hub.broadcast({ type: 'agent:updated', agent: updated });
    return { ...res, agent: updated };
  });

  app.post<{
    Body: { helperAgentId: string; description: string; helpText?: string; saveYaml?: boolean };
  }>('/api/agents/ai-configure', async (req, reply) => {
    const { helperAgentId, description, helpText, saveYaml } = req.body ?? {};
    const helper = db.getAgent(helperAgentId);
    if (!helper) {
      return reply.code(404).send({ error: '请选择一个已在线的主力 CLI 来协助生成配置' });
    }
    if (!description?.trim()) {
      return reply.code(400).send({ error: '请简单描述你想接入的 CLI 工具或粘贴命令说明' });
    }

    try {
      const prompt = buildSetupAssistantPrompt(description.trim(), helpText?.trim());
      const runRes = await runAgent({
        agent: helper,
        prompt,
        cwd: process.cwd(),
        accessMode: 'read_only',
        timeoutMs: 90_000,
      });

      const suggestion = extractJsonObject<UpsertAgentInput>(runRes.content);
      if (!suggestion || !suggestion.name || !suggestion.slug || !suggestion.command) {
        return reply.code(422).send({
          error: '助手返回的配置结构不够完整，请补充该工具的 --help 输出后重试',
          rawOutput: runRes.content,
        });
      }

      let yamlPath: string | undefined;
      if (saveYaml) {
        const dir = path.resolve(db.dataDir, 'adapters');
        await fs.mkdir(dir, { recursive: true });
        const safeSlug = String(suggestion.slug)
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9-_]/g, '-');
        if (!safeSlug) {
          return reply.code(422).send({ error: '生成的适配器 slug 不合法，无法写入 YAML' });
        }
        const candidatePath = path.resolve(dir, `${safeSlug}.yaml`);
        if (!candidatePath.startsWith(`${dir}${path.sep}`)) {
          return reply.code(400).send({ error: '检测到非法适配器文件路径' });
        }
        yamlPath = candidatePath;
        await fs.writeFile(yamlPath, YAML.stringify({ ...suggestion, slug: safeSlug }), 'utf8');
      }

      return { suggestion, yamlPath, rawOutput: runRes.content };
    } catch (err) {
      return reply.code(500).send({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // ==================== Attachments（拖放上传 / 粘贴截图 / 零拷贝路径引用） ====================

  app.post<{ Body: { scope?: string; files: UploadedFilePayload[] } }>(
    '/api/attachments/upload',
    async (req, reply) => {
      const files = req.body?.files;
      if (!Array.isArray(files) || files.length === 0) {
        return reply.code(400).send({ error: '请提供至少一个上传文件' });
      }
      try {
        const items = await attachments.saveUploadedBatch(req.body.scope ?? 'draft', files);
        return reply.code(201).send({ attachments: items });
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post<{ Body: { paths: string[] } }>('/api/attachments/reference', async (req, reply) => {
    const rawPaths = req.body?.paths;
    if (!Array.isArray(rawPaths) || rawPaths.length === 0) {
      return reply.code(400).send({ error: '请输入至少一个本机文件或文件夹路径' });
    }
    try {
      const items: AttachmentItem[] = [];
      for (const p of rawPaths) {
        if (!p?.trim()) continue;
        items.push(await attachments.referenceLocalPath(p));
      }
      return reply.code(201).send({ attachments: items });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get<{ Params: { id: string } }>('/api/attachments/preview/:id', async (req, reply) => {
    const target = attachments.getPreviewTarget(req.params.id);
    if (!target) return reply.code(404).send({ error: '附件预览不存在' });
    try {
      const buf = await fs.readFile(target.path);
      return reply
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Security-Policy', "default-src 'none'; sandbox")
        .type(target.mimeType)
        .send(buf);
    } catch {
      return reply.code(404).send({ error: '原文件已不存在' });
    }
  });

  // ==================== Skills（零拷贝多源技能发现、自定义创建与软链导入） ====================

  app.get<{ Querystring: { workspaceDir?: string; refresh?: string } }>(
    '/api/skills',
    async (req) => {
      const skills = await discoverAvailableSkills({
        workspaceDir: req.query.workspaceDir,
        dataDir: db.dataDir,
        refresh: req.query.refresh === 'true',
      });
      return {
        skills,
        managedDir: path.join(db.dataDir, 'skills'),
      };
    },
  );

  app.get<{ Params: { id: string }; Querystring: { workspaceDir?: string } }>(
    '/api/skills/:id',
    async (req, reply) => {
      const detail = await getSkillDetailById(req.params.id, {
        workspaceDir: req.query.workspaceDir,
        dataDir: db.dataDir,
      });
      if (!detail) return reply.code(404).send({ error: '未找到对应的技能文件' });
      return { skill: detail };
    },
  );

  app.post<{ Body: CreateSkillInput }>('/api/skills', async (req, reply) => {
    const body = req.body;
    if (!body?.name?.trim() || !body?.bodyMarkdown?.trim()) {
      return reply.code(400).send({ error: '技能名称和 SKILL.md 正文不能为空' });
    }
    try {
      const skill = await createCustomSkill(body, db.dataDir);
      return reply.code(201).send({ skill });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post<{ Body: { path: string } }>('/api/skills/import-path', async (req, reply) => {
    if (!req.body?.path?.trim()) {
      return reply.code(400).send({ error: '请提供本机技能目录或 SKILL.md 的路径' });
    }
    try {
      const skill = await importSkillFromLocalPath(req.body.path, db.dataDir);
      return reply.code(201).send({ skill });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete<{ Params: { id: string } }>('/api/skills/:id', async (req, reply) => {
    const deleted = await removeAmManagedSkill(req.params.id, db.dataDir);
    if (!deleted) {
      return reply.code(404).send({ error: '仅支持移除 AM 技能库下自建或导入的技能条目' });
    }
    return { deleted: true };
  });

  // ==================== Rooms & Git Worktree ====================

  app.get('/api/rooms', async () => ({ rooms: db.listRooms() }));

  app.post<{ Body: CreateRoomInput }>('/api/rooms', async (req, reply) => {
    const body = req.body;
    if (!body?.title?.trim() || !body?.objective?.trim()) {
      return reply.code(400).send({ error: '任务标题和任务需求不能为空' });
    }
    if (!Array.isArray(body.memberIds) || body.memberIds.length === 0) {
      return reply.code(400).send({ error: '请至少选择 1 位 CLI 成员进群' });
    }
    try {
      // 公开建群接口显式白名单字段，严禁透传例行任务专用的 autoApprove / routineId
      const room = await createAndLaunchRoom({
        title: body.title,
        objective: body.objective,
        workspaceDir: body.workspaceDir,
        useWorktree: Boolean(body.useWorktree),
        executionEffort: body.executionEffort,
        memberModelChoices: body.memberModelChoices,
        skillIds: body.skillIds,
        syncMemory: body.syncMemory !== false,
        negotiationMode: body.negotiationMode === 'fast' ? 'fast' : 'roundtable',
        memberIds: body.memberIds,
        facilitatorId: body.facilitatorId,
        autoStartNegotiation: body.autoStartNegotiation,
        attachments: body.attachments,
      });
      return reply.code(201).send({ room });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get<{ Params: { id: string } }>('/api/rooms/:id', async (req, reply) => {
    const room = db.getRoom(req.params.id);
    if (!room) return reply.code(404).send({ error: '任务群不存在' });
    const running = orchestrator.isRunning(room.id);
    const activities = orchestrator.getRoomActivities(room.id);
    const activeMsgIds = new Set(activities.map((a) => a.messageId).filter(Boolean));
    const messages = db.listMessages(room.id).map((m) => {
      const list = m.metadata?.attachments as AttachmentItem[] | undefined;
      if (Array.isArray(list)) {
        for (const att of list) attachments.registerPreview(att);
      }
      if (m.metadata?.streaming && (!running || !activeMsgIds.has(m.id))) {
        return { ...m, metadata: { ...m.metadata, streaming: false } };
      }
      return m;
    });
    return {
      room,
      messages,
      artifacts: db.listArtifacts(room.id),
      usage: db.getRoomUsageSummary(room.id),
      running,
      activities,
      pendingPermissions: orchestrator.getPendingPermissions(room.id),
      checkpoints: db.listCheckpoints(room.id),
      latestSeq: hub.getLatestSeq(),
    };
  });

  app.delete<{ Params: { id: string } }>('/api/rooms/:id', async (req, reply) => {
    const existing = db.getRoom(req.params.id);
    if (!existing) return reply.code(404).send({ error: '任务群不存在' });
    if (orchestrator.isRunning(req.params.id)) {
      await orchestrator.pauseRoom(req.params.id);
    }
    closeAcpSessionsByPrefix(`${req.params.id}:`);
    await cleanupRoomCheckpoints(existing);
    await cleanupRoomWorktree(existing);
    db.deleteRoom(req.params.id);
    hub.broadcast({ type: 'room:deleted', roomId: req.params.id });
    return { deleted: true };
  });

  app.get<{ Params: { id: string } }>('/api/rooms/:id/git', async (req, reply) => {
    const room = db.getRoom(req.params.id);
    if (!room) return reply.code(404).send({ error: '任务群不存在' });
    const git = await getRoomGitStatus(room);
    return {
      git: {
        ...git,
        checkpoints: db.listCheckpoints(room.id),
      },
    };
  });

  app.get<{ Params: { id: string; cpId: string } }>(
    '/api/rooms/:id/checkpoints/:cpId/diff',
    async (req, reply) => {
      const room = db.getRoom(req.params.id);
      if (!room) return reply.code(404).send({ error: '任务群不存在' });
      const cp = db.getCheckpoint(req.params.cpId);
      if (!cp || cp.roomId !== room.id) return reply.code(404).send({ error: '检查点不存在' });
      const diff = await getCheckpointStepDiff(room, cp);
      return { checkpoint: cp, ...diff };
    },
  );

  app.post<{ Params: { id: string; cpId: string } }>(
    '/api/rooms/:id/checkpoints/:cpId/rollback',
    async (req, reply) => {
      try {
        const res = await orchestrator.rollbackToCheckpoint(req.params.id, req.params.cpId);
        return res;
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post<{
    Params: { id: string; permId: string };
    Body: { decision: 'approve' | 'reject'; optionId?: string };
  }>('/api/rooms/:id/permissions/:permId/respond', async (req, reply) => {
    const decision = req.body?.decision === 'approve' ? 'approve' : 'reject';
    try {
      const request = orchestrator.respondToPermission(
        req.params.id,
        req.params.permId,
        decision,
        req.body?.optionId,
      );
      return { ok: true, request };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post<{ Params: { id: string }; Body: { commitMessage?: string } }>(
    '/api/rooms/:id/git/merge',
    async (req, reply) => {
      const room = db.getRoom(req.params.id);
      if (!room) return reply.code(404).send({ error: '任务群不存在' });
      if (orchestrator.isRunning(room.id)) {
        return reply.code(409).send({ error: '该任务群正在执行中，请先暂停后再执行合并' });
      }
      try {
        const result = await mergeRoomWorktree(room, req.body?.commitMessage);
        return result;
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.get<{ Params: { id: string } }>('/api/rooms/:id/usage', async (req, reply) => {
    const room = db.getRoom(req.params.id);
    if (!room) return reply.code(404).send({ error: '任务群不存在' });
    return { usage: db.getRoomUsageSummary(room.id) };
  });

  app.get('/api/usage/summary', async () => ({
    usage: db.getGlobalUsageSummary(),
  }));

  app.get<{ Querystring: { limit?: string } }>('/api/usage/analytics', async (req) => {
    const parsed = Number.parseInt(req.query.limit ?? '', 10);
    const limit = Number.isFinite(parsed) && parsed >= 0 ? Math.min(3000, parsed) : 1000;
    return db.getUsageAnalytics(limit);
  });

  app.patch<{ Params: { id: string }; Body: { executionEffort?: ReasoningEffort | null } }>(
    '/api/rooms/:id/effort',
    async (req, reply) => {
      const allowed = new Set(['auto', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
      const raw = req.body?.executionEffort;
      const nextEffort =
        raw && allowed.has(raw) ? (raw as ReasoningEffort) : undefined;
      const updated = db.updateRoomEffort(req.params.id, nextEffort);
      if (!updated) return reply.code(404).send({ error: '任务群不存在' });
      hub.broadcast({ type: 'room:updated', room: updated });
      return { ok: true, room: updated };
    },
  );

  app.patch<{
    Params: { id: string };
    Body: { memberModelChoices: Record<string, RoomMemberModelChoice | null> };
  }>('/api/rooms/:id/member-models', async (req, reply) => {
    const patch = req.body?.memberModelChoices;
    if (!patch || typeof patch !== 'object') {
      return reply.code(400).send({ error: '请提供有效的 memberModelChoices 映射' });
    }
    const updated = db.updateRoomMemberModels(req.params.id, patch);
    if (!updated) return reply.code(404).send({ error: '任务群不存在' });
    hub.broadcast({ type: 'room:updated', room: updated });
    return { ok: true, room: updated };
  });

  app.patch<{
    Params: { id: string };
    Body: { syncMemory: boolean };
  }>('/api/rooms/:id/memory-sync', async (req, reply) => {
    if (typeof req.body?.syncMemory !== 'boolean') {
      return reply.code(400).send({ error: '请提供布尔类型的 syncMemory 参数' });
    }
    const updated = db.updateRoomMemorySync(req.params.id, req.body.syncMemory);
    if (!updated) return reply.code(404).send({ error: '任务群不存在' });
    hub.broadcast({ type: 'room:updated', room: updated });
    return { ok: true, room: updated };
  });

  app.patch<{
    Params: { id: string };
    Body: { skillIds: string[] };
  }>('/api/rooms/:id/skills', async (req, reply) => {
    if (!Array.isArray(req.body?.skillIds)) {
      return reply.code(400).send({ error: '请提供数组类型的 skillIds 参数' });
    }
    const normalized = req.body.skillIds
      .map((s) => normalizeSkillSlug(String(s)))
      .filter(Boolean);
    const updated = db.updateRoomSkills(req.params.id, normalized);
    if (!updated) return reply.code(404).send({ error: '任务群不存在' });
    hub.broadcast({ type: 'room:updated', room: updated });
    return { ok: true, room: updated };
  });

  app.post<{
    Params: { id: string };
    Body: { feedback?: string; negotiationMode?: NegotiationMode; facilitatorId?: string };
  }>('/api/rooms/:id/negotiate', async (req, reply) => {
    try {
      const existing = db.getRoom(req.params.id);
      if (!existing) return reply.code(404).send({ error: '任务群不存在' });
      const patchMode =
        req.body?.negotiationMode === 'fast' || req.body?.negotiationMode === 'roundtable'
          ? req.body.negotiationMode
          : undefined;
      const patchFac =
        typeof req.body?.facilitatorId === 'string' && existing.memberIds.includes(req.body.facilitatorId)
          ? req.body.facilitatorId
          : undefined;
      if (patchMode || patchFac) {
        const updated = db.updateRoomIfExists({
          ...existing,
          negotiationMode: patchMode ?? existing.negotiationMode,
          facilitatorId: patchFac ?? existing.facilitatorId,
          updatedAt: new Date().toISOString(),
        });
        if (updated) hub.broadcast({ type: 'room:updated', room: updated });
      }
      orchestrator.startNegotiation(req.params.id, req.body?.feedback);
      return { ok: true, room: db.getRoom(req.params.id) };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch<{ Params: { id: string }; Body: { memberIds: string[]; renegotiate?: boolean } }>(
    '/api/rooms/:id/members',
    async (req, reply) => {
      if (!Array.isArray(req.body?.memberIds)) {
        return reply.code(400).send({ error: '请提供有效的成员列表 memberIds' });
      }
      try {
        const room = await orchestrator.updateMembers(
          req.params.id,
          req.body.memberIds,
          Boolean(req.body?.renegotiate),
        );
        return { ok: true, room };
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.patch<{ Params: { id: string }; Body: { workspaceDir?: string; useWorktree?: boolean } }>(
    '/api/rooms/:id/workspace',
    async (req, reply) => {
      if (typeof req.body?.workspaceDir !== 'string') {
        return reply.code(400).send({ error: '请提供有效的 workspaceDir 路径字符串（留空表示解绑）' });
      }
      try {
        const room = await orchestrator.updateWorkspace(
          req.params.id,
          req.body.workspaceDir,
          req.body.useWorktree,
        );
        return { ok: true, room };
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post<{
    Params: { id: string; stepId: string };
    Body: { action: 'approve_anyway' | 'skip' | 'retry' };
  }>('/api/rooms/:id/steps/:stepId/resolve', async (req, reply) => {
    const action = req.body?.action;
    if (action !== 'approve_anyway' && action !== 'skip' && action !== 'retry') {
      return reply.code(400).send({ error: '无效的步骤处理动作，支持 approve_anyway / skip / retry' });
    }
    try {
      const room = await orchestrator.resolveStep(req.params.id, req.params.stepId, action);
      return { ok: true, room };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch<{ Params: { id: string }; Body: { plan: CollaborationPlan } }>(
    '/api/rooms/:id/plan',
    async (req, reply) => {
      try {
        const room = orchestrator.updatePlan(req.params.id, req.body.plan);
        return { room };
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post<{ Params: { id: string }; Body: { plan?: CollaborationPlan } }>(
    '/api/rooms/:id/approve',
    async (req, reply) => {
      try {
        const room = orchestrator.approveAndExecute(req.params.id, req.body?.plan);
        return { ok: true, room };
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post<{ Params: { id: string } }>('/api/rooms/:id/pause', async (req, reply) => {
    try {
      const room = await orchestrator.pauseRoom(req.params.id);
      return { ok: true, room };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post<{ Params: { id: string } }>('/api/rooms/:id/resume', async (req, reply) => {
    try {
      const room = orchestrator.resumeRoom(req.params.id);
      return { ok: true, room };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post<{
    Params: { id: string };
    Body: {
      content?: string;
      renegotiate?: boolean;
      attachments?: AttachmentItem[];
      modelOverride?: string;
      effortOverride?: ReasoningEffort;
      skillIds?: string[];
    };
  }>('/api/rooms/:id/messages', async (req, reply) => {
    const text = req.body?.content?.trim() ?? '';
    const msgAttachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
    if (!text && msgAttachments.length === 0) {
      return reply.code(400).send({ error: '消息内容和附件不能同时为空' });
    }
    for (const att of msgAttachments) attachments.registerPreview(att);
    try {
      const message = await orchestrator.handleUserMessage(
        req.params.id,
        text,
        Boolean(req.body?.renegotiate),
        msgAttachments,
        {
          modelOverride: req.body?.modelOverride,
          effortOverride: req.body?.effortOverride,
          skillIds: Array.isArray(req.body?.skillIds)
            ? req.body.skillIds.map((s) => normalizeSkillSlug(String(s))).filter(Boolean)
            : undefined,
        },
      );
      return { message };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ==================== Long-Term Memories（跨任务长期记忆） ====================

  app.get<{ Querystring: { workspaceDir?: string } }>('/api/memories', async (req) => ({
    memories: db.listMemories(req.query.workspaceDir),
  }));

  app.post<{ Body: UpsertMemoryInput }>('/api/memories', async (req, reply) => {
    const body = req.body;
    if (!body?.title?.trim() || !body?.content?.trim()) {
      return reply.code(400).send({ error: '记忆标题和内容不能为空' });
    }
    const now = new Date().toISOString();
    const memory: MemoryEntry = {
      id: `mem_${nanoid(8)}`,
      workspaceDir: body.workspaceDir?.trim() ? expandHomePath(body.workspaceDir.trim()) : '__global__',
      category: body.category ?? 'context',
      title: body.title.trim(),
      content: body.content.trim(),
      source: 'manual',
      pinned: Boolean(body.pinned),
      createdAt: now,
      updatedAt: now,
    };
    db.saveMemory(memory);
    hub.broadcast({ type: 'memory:updated', memory });
    return reply.code(201).send({ memory });
  });

  app.patch<{ Params: { id: string }; Body: Partial<UpsertMemoryInput> }>(
    '/api/memories/:id',
    async (req, reply) => {
      const existing = db.getMemory(req.params.id);
      if (!existing) return reply.code(404).send({ error: '记忆条目不存在' });
      const updated: MemoryEntry = {
        ...existing,
        workspaceDir: req.body.workspaceDir !== undefined
          ? req.body.workspaceDir.trim() || '__global__'
          : existing.workspaceDir,
        category: req.body.category ?? existing.category,
        title: req.body.title?.trim() ?? existing.title,
        content: req.body.content?.trim() ?? existing.content,
        pinned: req.body.pinned ?? existing.pinned,
        updatedAt: new Date().toISOString(),
      };
      db.saveMemory(updated);
      hub.broadcast({ type: 'memory:updated', memory: updated });
      return { memory: updated };
    },
  );

  app.delete<{ Params: { id: string } }>('/api/memories/:id', async (req, reply) => {
    const ok = db.deleteMemory(req.params.id);
    if (!ok) return reply.code(404).send({ error: '记忆条目不存在' });
    hub.broadcast({ type: 'memory:deleted', memoryId: req.params.id });
    return { deleted: true };
  });

  // ==================== Routines（定时例行任务） ====================

  app.get('/api/routines', async () => ({ routines: db.listRoutines() }));

  app.post<{ Body: UpsertRoutineInput }>('/api/routines', async (req, reply) => {
    const body = req.body;
    if (!body?.name?.trim() || !body?.objective?.trim()) {
      return reply.code(400).send({ error: '例行任务名称和说明不能为空' });
    }
    if (!Array.isArray(body.memberIds) || body.memberIds.length === 0) {
      return reply.code(400).send({ error: '请至少选择 1 位 CLI 成员' });
    }
    const now = new Date().toISOString();
    const routine: RoutineTask = {
      id: `rtn_${nanoid(8)}`,
      name: body.name.trim(),
      objective: body.objective.trim(),
      workspaceDir: body.workspaceDir ? expandHomePath(body.workspaceDir.trim()) : '',
      useWorktree: Boolean(body.useWorktree),
      syncMemory: body.syncMemory !== false,
      skillIds: Array.isArray(body.skillIds)
        ? body.skillIds.map((s) => normalizeSkillSlug(String(s))).filter(Boolean)
        : undefined,
      memberIds: body.memberIds,
      scheduleKind: body.scheduleKind,
      scheduleValue: body.scheduleValue,
      approvalPolicy: body.approvalPolicy ?? 'wait_approval',
      enabled: body.enabled ?? true,
      nextRunAt: computeNextRunAt(body.scheduleKind, body.scheduleValue),
      createdAt: now,
      updatedAt: now,
    };
    db.saveRoutine(routine);
    hub.broadcast({ type: 'routine:updated', routine });
    return reply.code(201).send({ routine });
  });

  app.patch<{ Params: { id: string }; Body: Partial<UpsertRoutineInput> }>(
    '/api/routines/:id',
    async (req, reply) => {
      const existing = db.getRoutine(req.params.id);
      if (!existing) return reply.code(404).send({ error: '例行任务不存在' });
      const scheduleKind = req.body.scheduleKind ?? existing.scheduleKind;
      const scheduleValue = req.body.scheduleValue ?? existing.scheduleValue;
      const updated: RoutineTask = {
        ...existing,
        name: req.body.name?.trim() ?? existing.name,
        objective: req.body.objective?.trim() ?? existing.objective,
        workspaceDir:
          req.body.workspaceDir !== undefined
            ? expandHomePath(req.body.workspaceDir.trim())
            : existing.workspaceDir,
        useWorktree: req.body.useWorktree ?? existing.useWorktree,
        syncMemory: req.body.syncMemory ?? existing.syncMemory,
        skillIds:
          req.body.skillIds !== undefined
            ? req.body.skillIds.map((s) => normalizeSkillSlug(String(s))).filter(Boolean)
            : existing.skillIds,
        memberIds: req.body.memberIds ?? existing.memberIds,
        scheduleKind,
        scheduleValue,
        approvalPolicy: req.body.approvalPolicy ?? existing.approvalPolicy,
        enabled: req.body.enabled ?? existing.enabled,
        nextRunAt: computeNextRunAt(scheduleKind, scheduleValue),
        updatedAt: new Date().toISOString(),
      };
      db.saveRoutine(updated);
      hub.broadcast({ type: 'routine:updated', routine: updated });
      return { routine: updated };
    },
  );

  app.delete<{ Params: { id: string } }>('/api/routines/:id', async (req, reply) => {
    const ok = db.deleteRoutine(req.params.id);
    if (!ok) return reply.code(404).send({ error: '例行任务不存在' });
    hub.broadcast({ type: 'routine:deleted', routineId: req.params.id });
    return { deleted: true };
  });

  app.post<{ Params: { id: string } }>('/api/routines/:id/run', async (req, reply) => {
    try {
      const res = await scheduler.triggerNow(req.params.id);
      return res;
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // 生产模式或 Electron 桌面打包模式下自动托管前端静态资源（支持 AM_WEB_DIST 指定路径）
  const webDistDir = process.env.AM_WEB_DIST
    ? path.resolve(process.env.AM_WEB_DIST)
    : path.resolve(process.cwd(), 'apps/web/dist');
  try {
    await fs.access(webDistDir);
    await app.register(fastifyStatic, { root: webDistDir, prefix: '/' });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/ws')) {
        return reply.code(404).send({ error: 'Not Found' });
      }
      return reply.sendFile('index.html');
    });
  } catch {
    // 开发模式由 Vite Dev Server 托管前端
  }

  return { app, db, hub, orchestrator, scheduler };
}

const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('/index.ts') || process.argv[1].endsWith('/index.js'));

if (isDirectRun) {
  const port = Number(process.env.AM_PORT ?? 4310);
  const host = process.env.AM_HOST ?? '127.0.0.1';
  createServer()
    .then(async ({ app, db }) => {
      await app.listen({ port, host });
      console.log(`\n🚀 Agent Manager (AM) Server running at http://${host}:${port}`);
      console.log(`📦 SQLite DB: ${path.join(db.dataDir, 'am.db')}`);
      console.log(`🧩 Custom Adapters Dir: ${path.join(db.dataDir, 'adapters')}\n`);
    })
    .catch((err) => {
      console.error('Failed to start AM server:', err);
      process.exit(1);
    });
}
