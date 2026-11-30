import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import {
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
  type CollaborationPlan,
  type CreateRoomInput,
  type UpsertAgentInput,
} from '@am/shared';
import Fastify from 'fastify';
import { nanoid } from 'nanoid';
import YAML from 'yaml';
import { AmDatabase } from './db.js';
import { EventHub } from './hub.js';
import { RoomOrchestrator } from './orchestrator.js';
import { buildSetupAssistantPrompt } from './prompts.js';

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

export async function createServer(options?: { dataDir?: string }) {
  const db = new AmDatabase(options?.dataDir);
  const hub = new EventHub();
  const orchestrator = new RoomOrchestrator(db, hub);

  await bootstrapAgentsIfEmpty(db);

  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });
  await app.register(websocket);

  // ==================== 健康检查 ====================
  app.get('/api/health', async () => ({
    ok: true,
    name: 'Agent Manager (AM)',
    version: '0.1.0',
    dataDir: db.dataDir,
    defaultWorkspaceDir: process.cwd(),
  }));

  // ==================== WebSocket 实时事件流 ====================
  app.get('/ws', { websocket: true }, (socket) => {
    hub.addClient(socket);
    socket.on('close', () => hub.removeClient(socket));
  });

  // ==================== Agent Registry（自由增删 / 隐藏 / 扫描 / AI 帮配） ====================

  app.get('/api/agents', async () => {
    return { agents: db.listAgents() };
  });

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

  /** 扫描本机已安装的 CLI 候选项与 ~/.am/adapters/*.yaml（只返回候选，由用户决定是否加入） */
  app.post('/api/agents/discover', async () => {
    const existing = db.listAgents();
    const existingSlugs = new Set(existing.map((a) => a.slug));

    // 同时刷新已注册成员的探测状态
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

  /** 一键连通性自检（Dry-run Ping） */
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

  /**
   * 「AI 帮配 AI」向导接口：让已在线的主力 CLI 帮助不会配置的同学生成新 CLI 适配器配置
   */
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

      // 可选：同步落盘一份 YAML 到 ~/.am/adapters/ 便于分享与备份
      let yamlPath: string | undefined;
      if (saveYaml) {
        const dir = path.join(db.dataDir, 'adapters');
        await fs.mkdir(dir, { recursive: true });
        yamlPath = path.join(dir, `${suggestion.slug}.yaml`);
        await fs.writeFile(yamlPath, YAML.stringify(suggestion), 'utf8');
      }

      return { suggestion, yamlPath, rawOutput: runRes.content };
    } catch (err) {
      return reply.code(500).send({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // ==================== Rooms（任务群与 4 阶段状态机） ====================

  app.get('/api/rooms', async () => ({
    rooms: db.listRooms(),
  }));

  app.post<{ Body: CreateRoomInput }>('/api/rooms', async (req, reply) => {
    const body = req.body;
    if (!body?.title?.trim() || !body?.objective?.trim()) {
      return reply.code(400).send({ error: '任务标题和任务需求不能为空' });
    }
    if (!Array.isArray(body.memberIds) || body.memberIds.length === 0) {
      return reply.code(400).send({ error: '请至少选择 1 位 CLI 成员进群' });
    }

    const now = new Date().toISOString();
    const room = db.saveRoom({
      id: `room_${nanoid(8)}`,
      title: body.title.trim(),
      objective: body.objective.trim(),
      workspaceDir: body.workspaceDir ? expandHomePath(body.workspaceDir.trim()) : '',
      status: 'briefing',
      memberIds: body.memberIds,
      facilitatorId: body.facilitatorId ?? body.memberIds[0],
      currentStepIndex: 0,
      createdAt: now,
      updatedAt: now,
    });

    // 记录首条任务需求消息
    const introMsg = db.saveMessage({
      id: `msg_${nanoid(10)}`,
      roomId: room.id,
      senderType: 'user',
      senderId: 'user',
      senderName: '你',
      phase: 'briefing',
      kind: 'text',
      content: `**任务目标**：${room.title}\n\n${room.objective}${
        room.workspaceDir ? `\n\n工作目录：\`${room.workspaceDir}\`` : ''
      }`,
      createdAt: now,
    });

    hub.broadcast({ type: 'room:updated', room });
    hub.broadcast({ type: 'message:created', message: introMsg });

    if (body.autoStartNegotiation !== false) {
      orchestrator.startNegotiation(room.id);
    }

    return reply.code(201).send({ room: db.getRoom(room.id) ?? room });
  });

  app.get<{ Params: { id: string } }>('/api/rooms/:id', async (req, reply) => {
    const room = db.getRoom(req.params.id);
    if (!room) return reply.code(404).send({ error: '任务群不存在' });
    return {
      room,
      messages: db.listMessages(room.id),
      artifacts: db.listArtifacts(room.id),
      running: orchestrator.isRunning(room.id),
    };
  });

  app.delete<{ Params: { id: string } }>('/api/rooms/:id', async (req, reply) => {
    if (orchestrator.isRunning(req.params.id)) {
      orchestrator.pauseRoom(req.params.id);
    }
    const ok = db.deleteRoom(req.params.id);
    if (!ok) return reply.code(404).send({ error: '任务群不存在' });
    hub.broadcast({ type: 'room:deleted', roomId: req.params.id });
    return { deleted: true };
  });

  app.post<{ Params: { id: string }; Body: { feedback?: string } }>(
    '/api/rooms/:id/negotiate',
    async (req, reply) => {
      try {
        orchestrator.startNegotiation(req.params.id, req.body?.feedback);
        return { ok: true, room: db.getRoom(req.params.id) };
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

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
      const room = orchestrator.pauseRoom(req.params.id);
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

  app.post<{ Params: { id: string }; Body: { content: string; renegotiate?: boolean } }>(
    '/api/rooms/:id/messages',
    async (req, reply) => {
      if (!req.body?.content?.trim()) {
        return reply.code(400).send({ error: '消息内容不能为空' });
      }
      try {
        const message = await orchestrator.handleUserMessage(
          req.params.id,
          req.body.content,
          Boolean(req.body.renegotiate),
        );
        return { message };
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  // 生产模式或 Electron 模式下自动托管已编译的 apps/web/dist
  const webDistDir = path.resolve(import.meta.dirname, '../../web/dist');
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

  return { app, db, hub, orchestrator };
}

// 直接运行入口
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
