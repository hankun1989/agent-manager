import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { PermissionOptionItem } from '@am/shared';
import { buildAugmentedEnv, terminateProcessTree } from './cli-driver.js';
import { parseAcpSessionMeta, recordAcpSessionCatalog } from './model-discovery.js';
import { extractUsageObject, stripAnsi } from './parsers.js';
import {
  estimateTokens,
  type DriverPermissionPrompt,
  type DriverRunOptions,
  type DriverRunResult,
  type DriverUsageInfo,
} from './types.js';

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
}

interface PooledAcpSession {
  key: string;
  agentCommand: string;
  safeCwd: string;
  child: ChildProcess;
  sessionId: string;
  initialModelId?: string;
  currentModelId?: string;
  modelConfigId?: string;
  thoughtConfigId: string;
  initialEffort?: string;
  currentEffort?: string;
  nextId: number;
  exited: boolean;
  stderrBuf: string;
  stdoutBuf: string;
  pending: Map<
    number,
    { resolve: (res: Record<string, unknown>) => void; reject: (err: Error) => void }
  >;
  turnNotificationHandler: ((msg: JsonRpcMessage) => void) | null;
  idleTimer?: ReturnType<typeof setTimeout>;
  mutex: Promise<void>;
}

const ACP_IDLE_TTL_MS = 20 * 60 * 1000;
const acpSessionPool = new Map<string, PooledAcpSession>();

/** 评估 ACP 权限请求是否属于敏感/高危/跨目录操作（需要挂起弹出卡片请人类拍板） */
export function classifyAcpPermissionRisk(
  params: Record<string, unknown> | undefined,
  safeCwd: string,
): DriverPermissionPrompt | null {
  const optionsRaw = (params?.options as Array<Record<string, unknown>> | undefined) ?? [];
  const options: PermissionOptionItem[] = optionsRaw
    .filter((o) => o && o.optionId)
    .map((o) => ({
      optionId: String(o.optionId),
      label: String(o.name ?? o.label ?? o.kind ?? o.optionId),
      kind: String(o.kind ?? ''),
    }));

  const toolCall = (params?.toolCall as Record<string, unknown> | undefined) ?? {};
  const toolTitle = String(toolCall.title ?? params?.title ?? toolCall.kind ?? '敏感工具操作').trim();
  const serialized = JSON.stringify(params ?? {});

  const highRiskPattern =
    /\b(?:rm\s+-[a-zA-Z]*r[a-zA-Z]*f?\b|sudo\s+|mkfs\.|dd\s+if=|shutdown\b|reboot\b|git\s+reset\s+--hard|git\s+clean\s+-[a-zA-Z]*f|git\s+push\b|npm\s+publish\b|curl\s+[^|]+\|\s*(?:ba)?sh|chmod\s+777|kill\s+-9)/i;

  if (highRiskPattern.test(serialized)) {
    return {
      toolTitle,
      detail: extractPermissionDetail(toolCall, serialized),
      riskLevel: 'high',
      options,
    };
  }

  // 检测是否明显访问当前工作目录之外的敏感系统/主目录配置路径
  const resolvedCwd = path.resolve(safeCwd);
  const absPathMatches = serialized.match(/\/(?:Users|home|etc|var|System|Library)\/[^\s"'`\\,}\]]+/g) ?? [];
  for (const rawP of absPathMatches) {
    const candidate = path.resolve(rawP);
    if (
      candidate !== resolvedCwd &&
      !candidate.startsWith(`${resolvedCwd}${path.sep}`) &&
      !candidate.startsWith('/tmp/') &&
      !candidate.startsWith('/private/tmp/')
    ) {
      return {
        toolTitle,
        detail: `涉及工作区外路径 (${candidate})：${extractPermissionDetail(toolCall, serialized)}`,
        riskLevel: 'medium',
        options,
      };
    }
  }

  return null;
}

function extractPermissionDetail(toolCall: Record<string, unknown>, fallbackSerialized: string): string {
  const rawInput = toolCall.rawInput ?? toolCall.input ?? toolCall.locations;
  if (typeof rawInput === 'string' && rawInput.trim()) {
    return rawInput.trim().slice(0, 360);
  }
  if (rawInput && typeof rawInput === 'object') {
    const text = JSON.stringify(rawInput);
    if (text && text !== '{}') return text.slice(0, 360);
  }
  const title = typeof toolCall.title === 'string' ? toolCall.title : '';
  return (title || fallbackSerialized).slice(0, 360);
}

function destroyPooledSession(entry: PooledAcpSession, reason?: Error) {
  acpSessionPool.delete(entry.key);
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  const err = reason ?? new Error('ACP 会话已关闭');
  for (const [, waiter] of entry.pending) {
    waiter.reject(err);
  }
  entry.pending.clear();
  entry.turnNotificationHandler = null;
  try {
    entry.child.stdin?.end();
  } catch {
    // ignore
  }
  terminateProcessTree(entry.child, () => entry.exited, 1200);
}

/** 按前缀关闭某任务群关联的全部热 ACP 会话（在删除房间时调用） */
export function closeAcpSessionsByPrefix(prefix: string): number {
  let count = 0;
  for (const [key, entry] of acpSessionPool.entries()) {
    if (key.startsWith(prefix)) {
      destroyPooledSession(entry);
      count += 1;
    }
  }
  return count;
}

/** 关闭当前进程维护的全部热 ACP 会话（在服务退出时调用） */
export function closeAllAcpSessions(): void {
  for (const entry of acpSessionPool.values()) {
    destroyPooledSession(entry);
  }
  acpSessionPool.clear();
}

function refreshIdleTimer(entry: PooledAcpSession) {
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  entry.idleTimer = setTimeout(() => {
    if (!entry.turnNotificationHandler) {
      destroyPooledSession(entry);
    }
  }, ACP_IDLE_TTL_MS);
  entry.idleTimer.unref();
}

/** 提取 ACP JSON-RPC 错误里的详细原因（如 data.details），避免界面只看到泛化的 Internal error */
function formatAcpRpcError(err: NonNullable<JsonRpcMessage['error']>): string {
  const base = err.message?.trim() || `ACP RPC 错误 (${err.code ?? 'unknown'})`;
  let detail = '';
  if (typeof err.data === 'string') {
    detail = err.data.trim();
  } else if (err.data && typeof err.data === 'object') {
    const record = err.data as Record<string, unknown>;
    if (typeof record.details === 'string') {
      detail = record.details.trim();
    } else if (typeof record.message === 'string') {
      detail = record.message.trim();
    }
  }
  if (detail && !base.includes(detail)) {
    return `${base}: ${detail}`;
  }
  return base;
}

function sendJsonRpc(child: ChildProcess, payload: Record<string, unknown>) {
  if (child.killed || !child.stdin?.writable) return;
  child.stdin.write(`${JSON.stringify(payload)}\n`, 'utf8');
}

async function createPooledSession(
  key: string,
  options: DriverRunOptions,
  safeCwd: string,
): Promise<PooledAcpSession> {
  const { agent } = options;
  const child = spawn(agent.command, agent.args, {
    cwd: safeCwd,
    env: buildAugmentedEnv(agent.env),
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(agent.command),
    windowsHide: true,
  });

  const entry: PooledAcpSession = {
    key,
    agentCommand: agent.command,
    safeCwd,
    child,
    sessionId: '',
    thoughtConfigId: 'thought_level',
    nextId: 1,
    exited: false,
    stderrBuf: '',
    stdoutBuf: '',
    pending: new Map(),
    turnNotificationHandler: null,
    mutex: Promise.resolve(),
  };

  const sendRequest = (method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const id = entry.nextId++;
    return new Promise((res, rej) => {
      if (entry.exited) {
        rej(new Error(`${agent.name} ACP 进程已退出`));
        return;
      }
      entry.pending.set(id, { resolve: res, reject: rej });
      sendJsonRpc(child, { jsonrpc: '2.0', id, method, params });
    });
  };

  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    entry.stdoutBuf += chunk;
    const lines = entry.stdoutBuf.split('\n');
    entry.stdoutBuf = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) continue;
      let msg: JsonRpcMessage;
      try {
        msg = JSON.parse(trimmed) as JsonRpcMessage;
      } catch {
        continue;
      }
      if (msg.id !== undefined && msg.method === undefined) {
        const waiter = entry.pending.get(Number(msg.id));
        if (waiter) {
          entry.pending.delete(Number(msg.id));
          if (msg.error) {
            waiter.reject(new Error(formatAcpRpcError(msg.error)));
          } else {
            waiter.resolve(msg.result ?? {});
          }
        }
        continue;
      }
      if (entry.turnNotificationHandler) {
        entry.turnNotificationHandler(msg);
      } else if (msg.method && msg.id !== undefined) {
        sendJsonRpc(child, {
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: `No active turn for method: ${msg.method}` },
        });
      }
    }
  });

  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    entry.stderrBuf = (entry.stderrBuf + chunk).slice(-4000);
  });

  child.on('exit', () => {
    entry.exited = true;
  });

  child.on('error', (err) => {
    entry.exited = true;
    destroyPooledSession(
      entry,
      new Error(`启动 ACP 进程 ${agent.name} (${agent.command}) 失败：${err.message}`),
    );
  });

  child.on('close', (code, exitSignal) => {
    entry.exited = true;
    destroyPooledSession(
      entry,
      new Error(
        `${agent.name} ACP 进程退出 (${exitSignal ? `signal=${exitSignal}` : `code=${code ?? -1}`})${
          entry.stderrBuf.trim() ? `：${stripAnsi(entry.stderrBuf).trim().slice(0, 400)}` : ''
        }`,
      ),
    );
  });

  try {
    await sendRequest('initialize', {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: { name: 'agent-manager', version: '0.2.0' },
    });

    const sessionRes = await sendRequest('session/new', {
      cwd: safeCwd,
      mcpServers: [],
    });
    const sid = String(sessionRes.sessionId ?? '');
    if (!sid) {
      throw new Error('ACP session/new 未返回有效的 sessionId');
    }
    const meta = parseAcpSessionMeta(sessionRes);
    recordAcpSessionCatalog(agent.id, meta);
    entry.sessionId = sid;
    entry.initialModelId = meta.currentModelId;
    entry.currentModelId = meta.currentModelId;
    entry.modelConfigId = meta.modelConfigId;
    entry.thoughtConfigId = meta.thoughtConfigId || 'thought_level';
    entry.initialEffort = meta.currentEffort;
    entry.currentEffort = meta.currentEffort;
    return entry;
  } catch (err) {
    // 握手或建会话失败时必须立即回收子进程，避免残留孤儿 ACP 进程
    destroyPooledSession(entry, err instanceof Error ? err : undefined);
    throw err;
  }
}

/**
 * 标准 ACP (Agent Client Protocol) over stdio JSON-RPC 2.0 驱动
 * 支持房间级长连接热会话复用（AcpSessionPool）与高危操作交互式人工审批卡
 */
export async function runAcpDriver(options: DriverRunOptions): Promise<DriverRunResult> {
  const { agent, prompt, cwd, accessMode, onDelta, signal, sessionScopeKey } = options;
  const timeoutMs = options.timeoutMs ?? 15 * 60 * 1000;
  const safeCwd = cwd && cwd !== '/' ? cwd : os.homedir();

  if (signal?.aborted) {
    throw new Error('任务已被用户中止');
  }

  const persistent = Boolean(sessionScopeKey);
  const poolKey = sessionScopeKey ?? `__oneshot__:${Date.now()}:${Math.random()}`;

  const existing = persistent ? acpSessionPool.get(poolKey) : undefined;
  const reuseCandidate =
    existing && !existing.exited && existing.agentCommand === agent.command && existing.safeCwd === safeCwd
      ? existing
      : undefined;

  if (existing && !reuseCandidate) {
    destroyPooledSession(existing);
  }

  // 在同一热会话上通过 Promise 互斥串行推进回合
  const prevMutex = reuseCandidate?.mutex ?? Promise.resolve();
  let releaseMutex!: () => void;
  const currentMutex = new Promise<void>((resolve) => {
    releaseMutex = resolve;
  });
  if (reuseCandidate) {
    reuseCandidate.mutex = prevMutex.then(() => currentMutex);
  }

  await prevMutex.catch(() => {});

  const start = Date.now();
  let entry: PooledAcpSession | undefined;
  let reusedSession = false;

  try {
    if (
      reuseCandidate &&
      !reuseCandidate.exited &&
      reuseCandidate.child.stdin?.writable
    ) {
      entry = reuseCandidate;
      reusedSession = true;
    } else {
      entry = await createPooledSession(poolKey, options, safeCwd);
      if (persistent) {
        acpSessionPool.set(poolKey, entry);
      }
    }

    if (entry.idleTimer) clearTimeout(entry.idleTimer);

    const activeEntry = entry;
    const sendRequest = (method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const id = activeEntry.nextId++;
      return new Promise((res, rej) => {
        if (activeEntry.exited) {
          rej(new Error(`${agent.name} ACP 进程已退出`));
          return;
        }
        activeEntry.pending.set(id, { resolve: res, reject: rej });
        sendJsonRpc(activeEntry.child, { jsonrpc: '2.0', id, method, params });
      });
    };

    // 按需精准同步模型与推理强度（值未变则 0 额外 RPC；切回默认时自动还原会话初始模型）
    const explicitModel = (options.modelOverride ?? agent.defaultModel)?.trim() || undefined;
    const desiredModel = explicitModel ?? activeEntry.initialModelId;
    if (desiredModel && desiredModel !== activeEntry.currentModelId) {
      let switched = false;
      try {
        await sendRequest('session/set_model', {
          sessionId: activeEntry.sessionId,
          modelId: desiredModel,
        });
        switched = true;
      } catch {
        try {
          await sendRequest('session/set_config_option', {
            sessionId: activeEntry.sessionId,
            configId: activeEntry.modelConfigId || 'model',
            value: desiredModel,
          });
          switched = true;
        } catch {
          switched = false;
        }
      }
      if (switched) {
        activeEntry.currentModelId = desiredModel;
      }
    }

    const acpEffort = (() => {
      if (options.phaseHint === 'negotiate') return 'low';
      if (options.effortOverride && options.effortOverride !== 'auto') return options.effortOverride;
      if (agent.preferredEffort && agent.preferredEffort !== 'auto') return agent.preferredEffort;
      return activeEntry.initialEffort;
    })();
    if (acpEffort && acpEffort !== activeEntry.currentEffort) {
      const okEffort = await sendRequest('session/set_config_option', {
        sessionId: activeEntry.sessionId,
        configId: activeEntry.thoughtConfigId || 'thought_level',
        value: acpEffort,
      })
        .then(() => true)
        .catch(() => false);
      if (okEffort) {
        activeEntry.currentEffort = acpEffort;
      }
    }

    // 构造多模态提示词内容块
    const promptBlocks: Array<Record<string, unknown>> = [{ type: 'text', text: prompt }];
    const imageAttachments = (options.attachments ?? []).filter(
      (a) => a.kind === 'image' && a.storedPath,
    );
    for (const img of imageAttachments.slice(0, 6)) {
      try {
        const buf = await fs.readFile(img.storedPath);
        if (buf.byteLength <= 10 * 1024 * 1024) {
          promptBlocks.push({
            type: 'image',
            mimeType: img.mimeType || 'image/png',
            data: buf.toString('base64'),
          });
        }
      } catch {
        // 忽略单张图片读取失败
      }
    }

    let content = '';
    let thinking = '';
    let rawEventsCount = 0;
    let exactUsage: DriverUsageInfo | undefined;
    const pendingPermRpcIds = new Set<number | string>();

    if (reusedSession) {
      const reuseNote = '[会话复用] 已直接复用本群热 ACP 会话上下文\n';
      thinking += reuseNote;
      onDelta?.({ thinkingDelta: reuseNote });
    }

    const result = await new Promise<DriverRunResult>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const cancelPendingPermissions = () => {
        for (const rpcId of pendingPermRpcIds) {
          sendJsonRpc(activeEntry.child, {
            jsonrpc: '2.0',
            id: rpcId,
            result: { outcome: { outcome: 'cancelled' } },
          });
        }
        pendingPermRpcIds.clear();
      };

      const finishTurn = (err?: Error, promptRes?: Record<string, unknown>) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        activeEntry.turnNotificationHandler = null;
        cancelPendingPermissions();

        if (err) {
          reject(err);
          return;
        }

        const promptUsage = extractUsageObject(promptRes?.usage);
        if (promptUsage) exactUsage = promptUsage;
        if (!content.trim() && typeof promptRes?.text === 'string') {
          content = promptRes.text;
        }

        const stopReason =
          typeof promptRes?.stopReason === 'string' ? promptRes.stopReason.toLowerCase() : '';
        if (
          stopReason &&
          ['cancelled', 'canceled', 'refused', 'error', 'failed', 'aborted'].includes(stopReason)
        ) {
          reject(new Error(`${agent.name} (ACP) 回合未正常完成（stopReason=${stopReason}）`));
          return;
        }

        const finalContent = content.trim();
        const finalThinking = thinking.trim();
        if (!finalContent && /failed to initialize:/i.test(finalThinking)) {
          reject(new Error(finalThinking.replace(/^\[系统提示\]\s*/m, '').trim()));
          return;
        }

        resolve({
          content: finalContent,
          thinking: finalThinking,
          exitCode: 0,
          durationMs: Date.now() - start,
          rawEventsCount,
          usage: exactUsage ?? {
            inputTokens: estimateTokens(prompt),
            outputTokens: estimateTokens(finalContent + finalThinking),
            cachedInputTokens: 0,
            exact: false,
          },
          sessionId: activeEntry.sessionId,
          reusedSession,
          effectiveModel: activeEntry.currentModelId ?? explicitModel,
          effectiveEffort: activeEntry.currentEffort ?? acpEffort,
        });
      };

      const onAbort = () => {
        cancelPendingPermissions();
        sendJsonRpc(activeEntry.child, {
          jsonrpc: '2.0',
          method: 'session/cancel',
          params: { sessionId: activeEntry.sessionId },
        });
        // 为保证取消后无悬空子工具副作用，安全销毁该热进程（下次调用会自动透明重建）
        destroyPooledSession(activeEntry, new Error('任务已被用户中止'));
        finishTurn(new Error('任务已被用户中止'));
      };

      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      timer = setTimeout(() => {
        destroyPooledSession(activeEntry, new Error('ACP 执行超时'));
        finishTurn(new Error(`${agent.name} (ACP) 执行超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`));
      }, timeoutMs);

      activeEntry.turnNotificationHandler = (msg: JsonRpcMessage) => {
        rawEventsCount += 1;

        if (msg.method === 'session/update' && msg.params) {
          const update = (msg.params.update ?? msg.params) as Record<string, unknown>;
          const updateType = String(update.sessionUpdate ?? update.type ?? '');

          const updateUsage = extractUsageObject(update.usage);
          if (updateUsage) {
            exactUsage = exactUsage
              ? {
                  inputTokens: exactUsage.inputTokens + updateUsage.inputTokens,
                  outputTokens: exactUsage.outputTokens + updateUsage.outputTokens,
                  cachedInputTokens: exactUsage.cachedInputTokens + updateUsage.cachedInputTokens,
                  exact: true,
                }
              : { ...updateUsage };
          }

          if (updateType === 'agent_message_chunk') {
            const chunkObj = update.content as Record<string, unknown> | undefined;
            const text = typeof chunkObj?.text === 'string' ? chunkObj.text : '';
            if (text) {
              if (/^\s*The MCP server ['"].*?['"] failed to initialize:/i.test(text)) {
                const note = `[系统提示] ${text.trim()}\n`;
                thinking += note;
                onDelta?.({ thinkingDelta: note });
              } else {
                content += text;
                onDelta?.({ contentDelta: text });
              }
            }
            return;
          }

          if (updateType === 'agent_thought_chunk') {
            const chunkObj = update.content as Record<string, unknown> | undefined;
            const text = typeof chunkObj?.text === 'string' ? chunkObj.text : '';
            if (text) {
              thinking += text;
              onDelta?.({ thinkingDelta: text });
            }
            return;
          }

          if (updateType === 'tool_call' || updateType === 'tool_call_update') {
            const title = typeof update.title === 'string' ? update.title : String(update.toolCallId ?? '');
            const status = typeof update.status === 'string' ? update.status : '';
            if (title) {
              const note = `[工具] ${title}${status ? ` (${status})` : ''}\n`;
              thinking += note;
              onDelta?.({ thinkingDelta: note });
            }
          }
          return;
        }

        if (msg.method === 'session/request_permission' && msg.id !== undefined) {
          const rpcId = msg.id;
          const optionsList = (msg.params?.options as Array<Record<string, unknown>> | undefined) ?? [];
          const allowOpt = optionsList.find((o) => String(o.kind ?? '').includes('allow'));
          const rejectOpt = optionsList.find((o) => String(o.kind ?? '').includes('reject'));

          // 1. 只读阶段或无写能力成员一律自动拒绝
          if (accessMode !== 'workspace_write' || !agent.capabilities.canEditFiles) {
            sendJsonRpc(activeEntry.child, {
              jsonrpc: '2.0',
              id: rpcId,
              result: rejectOpt?.optionId
                ? { outcome: { outcome: 'selected', optionId: String(rejectOpt.optionId) } }
                : { outcome: { outcome: 'cancelled' } },
            });
            return;
          }

          // 2. 写模式下检测高危命令或工作区外路径：若有交互回调则挂起等待人类拍板！
          const sensitive = classifyAcpPermissionRisk(msg.params, safeCwd);
          if (sensitive) {
            if (options.onPermissionRequest) {
              pendingPermRpcIds.add(rpcId);
              const askNote = `[等待授权] 敏感操作「${sensitive.toolTitle}」正在等待你在群聊卡片中确认…\n`;
              thinking += askNote;
              onDelta?.({ thinkingDelta: askNote });

              void options
                .onPermissionRequest(sensitive)
                .then((decision) => {
                  if (!pendingPermRpcIds.has(rpcId)) return;
                  pendingPermRpcIds.delete(rpcId);
                  if (decision.outcome === 'selected' && decision.optionId) {
                    sendJsonRpc(activeEntry.child, {
                      jsonrpc: '2.0',
                      id: rpcId,
                      result: { outcome: { outcome: 'selected', optionId: decision.optionId } },
                    });
                  } else if (rejectOpt?.optionId) {
                    sendJsonRpc(activeEntry.child, {
                      jsonrpc: '2.0',
                      id: rpcId,
                      result: { outcome: { outcome: 'selected', optionId: String(rejectOpt.optionId) } },
                    });
                  } else {
                    sendJsonRpc(activeEntry.child, {
                      jsonrpc: '2.0',
                      id: rpcId,
                      result: { outcome: { outcome: 'cancelled' } },
                    });
                  }
                })
                .catch(() => {
                  if (!pendingPermRpcIds.has(rpcId)) return;
                  pendingPermRpcIds.delete(rpcId);
                  sendJsonRpc(activeEntry.child, {
                    jsonrpc: '2.0',
                    id: rpcId,
                    result: { outcome: { outcome: 'cancelled' } },
                  });
                });
              return;
            }

            // 无交互审批回调时安全拦截高危操作
            const warn = `[安全拦截] 已拒绝未授权的敏感操作：${sensitive.toolTitle}\n`;
            thinking += warn;
            onDelta?.({ thinkingDelta: warn });
            sendJsonRpc(activeEntry.child, {
              jsonrpc: '2.0',
              id: rpcId,
              result: rejectOpt?.optionId
                ? { outcome: { outcome: 'selected', optionId: String(rejectOpt.optionId) } }
                : { outcome: { outcome: 'cancelled' } },
            });
            return;
          }

          // 3. 工作区内的常规文件读写与验证命令自动放行
          sendJsonRpc(activeEntry.child, {
            jsonrpc: '2.0',
            id: rpcId,
            result: allowOpt?.optionId
              ? { outcome: { outcome: 'selected', optionId: String(allowOpt.optionId) } }
              : { outcome: { outcome: 'cancelled' } },
          });
          return;
        }

        if (msg.method && msg.id !== undefined) {
          sendJsonRpc(activeEntry.child, {
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32601, message: `Method not implemented by AM client: ${msg.method}` },
          });
        }
      };

      sendRequest('session/prompt', {
        sessionId: activeEntry.sessionId,
        prompt: promptBlocks,
      })
        .then((promptRes) => finishTurn(undefined, promptRes))
        .catch((err) => finishTurn(err instanceof Error ? err : new Error(String(err))));
    });

    if (persistent && !entry.exited) {
      refreshIdleTimer(entry);
    } else if (!persistent) {
      destroyPooledSession(entry);
    }

    return result;
  } catch (err) {
    if (entry && (!persistent || entry.exited)) {
      destroyPooledSession(entry);
    }
    throw err;
  } finally {
    releaseMutex();
  }
}
