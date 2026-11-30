import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import { buildAugmentedEnv, terminateProcessTree } from './cli-driver.js';
import { extractUsageObject, stripAnsi } from './parsers.js';
import { estimateTokens, type DriverRunOptions, type DriverRunResult, type DriverUsageInfo } from './types.js';

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
}

/**
 * 标准 ACP (Agent Client Protocol) over stdio JSON-RPC 2.0 驱动
 * 原生支持 Antigravity (`agy_acp_server.par`)、Muse (`muse acp`)、Grok (`grok acp`) 等所有 ACP 兼容 Agent
 */
export async function runAcpDriver(options: DriverRunOptions): Promise<DriverRunResult> {
  const { agent, prompt, cwd, accessMode, onDelta, signal } = options;
  const timeoutMs = options.timeoutMs ?? 15 * 60 * 1000;
  const start = Date.now();

  const safeCwd = cwd && cwd !== '/' ? cwd : os.homedir();

  return await new Promise<DriverRunResult>((resolve, reject) => {
    const child = spawn(agent.command, agent.args, {
      cwd: safeCwd,
      env: buildAugmentedEnv(agent.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });

    let nextId = 1;
    let sessionId = '';
    let content = '';
    let thinking = '';
    let stderrBuf = '';
    let stdoutBuf = '';
    let rawEventsCount = 0;
    let exactUsage: DriverUsageInfo | undefined;
    let exited = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    child.on('exit', () => {
      exited = true;
    });

    const pending = new Map<
      number,
      { resolve: (res: Record<string, unknown>) => void; reject: (err: Error) => void }
    >();

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      try {
        child.stdin.end();
      } catch {
        // 忽略已关闭管道
      }
      terminateProcessTree(child, () => exited, 1200);
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      for (const [, waiter] of pending) {
        waiter.reject(err);
      }
      pending.clear();
      cleanup();
      reject(err);
    };

    const succeed = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const finalContent = content.trim();
      const finalThinking = thinking.trim();
      // 若服务端因本机失效 MCP 配置中止会话且未返回正文，则把原始原因显式抛给上层方便用户排查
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
      });
    };

    const sendRaw = (payload: Record<string, unknown>) => {
      if (child.killed || !child.stdin.writable) return;
      child.stdin.write(`${JSON.stringify(payload)}\n`, 'utf8');
    };

    const sendRequest = (method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const id = nextId++;
      return new Promise((res, rej) => {
        pending.set(id, { resolve: res, reject: rej });
        sendRaw({ jsonrpc: '2.0', id, method, params });
      });
    };

    const sendResponse = (id: number | string, result: Record<string, unknown>) => {
      sendRaw({ jsonrpc: '2.0', id, result });
    };

    const onAbort = () => {
      if (sessionId) {
        sendRaw({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
      }
      fail(new Error('任务已被用户中止'));
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    timer = setTimeout(() => {
      fail(new Error(`${agent.name} (ACP) 执行超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`));
    }, timeoutMs);

    /** 处理服务端下发的通知和权限回调 */
    const handleInboundMessage = (msg: JsonRpcMessage) => {
      rawEventsCount += 1;

      // 1. 响应我们发出的请求
      if (msg.id !== undefined && msg.method === undefined) {
        const waiter = pending.get(Number(msg.id));
        if (waiter) {
          pending.delete(Number(msg.id));
          if (msg.error) {
            waiter.reject(new Error(msg.error.message || `ACP RPC 错误 (${msg.error.code})`));
          } else {
            waiter.resolve(msg.result ?? {});
          }
        }
        return;
      }

      // 2. 服务端推送的流式 session/update 通知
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
            // 将本机失效 MCP 服务的初始化告警归类至思考/日志折叠区，保持群聊正文干净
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

      // 3. 服务端请求的权限审批：只读模式或无写能力成员一律拒绝；写模式亦拦截高危命令
      if (msg.method === 'session/request_permission' && msg.id !== undefined) {
        const optionsList = (msg.params?.options as Array<Record<string, unknown>> | undefined) ?? [];
        const allowOpt = optionsList.find((o) => String(o.kind ?? '').includes('allow'));
        const rejectOpt = optionsList.find((o) => String(o.kind ?? '').includes('reject'));
        const reqSummary = JSON.stringify(msg.params?.toolCall ?? msg.params ?? '');
        const isHighRiskCmd =
          /\b(?:rm\s+-rf\s+(?:\/|~|\$HOME)|sudo\s+|mkfs\.|dd\s+if=|shutdown\b|reboot\b)/i.test(reqSummary);

        const allowWrite =
          accessMode === 'workspace_write' && agent.capabilities.canEditFiles && !isHighRiskCmd;

        if (allowWrite && allowOpt?.optionId) {
          sendResponse(msg.id, {
            outcome: { outcome: 'selected', optionId: String(allowOpt.optionId) },
          });
        } else {
          if (isHighRiskCmd) {
            const warn = '[安全拦截] 已拒绝高危系统命令的自动授权请求\n';
            thinking += warn;
            onDelta?.({ thinkingDelta: warn });
          }
          if (rejectOpt?.optionId) {
            sendResponse(msg.id, {
              outcome: { outcome: 'selected', optionId: String(rejectOpt.optionId) },
            });
          } else {
            sendResponse(msg.id, { outcome: { outcome: 'cancelled' } });
          }
        }
        return;
      }

      // 4. 其他未实现的服务端回呼方法返回安全错误避免阻塞
      if (msg.method && msg.id !== undefined) {
        sendRaw({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: `Method not implemented by AM client: ${msg.method}` },
        });
      }
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdoutBuf += chunk;
      const lines = stdoutBuf.split('\n');
      stdoutBuf = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        try {
          handleInboundMessage(JSON.parse(trimmed) as JsonRpcMessage);
        } catch {
          // 忽略非 JSON 日志行
        }
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderrBuf += chunk;
    });

    child.on('error', (err) => {
      exited = true;
      fail(new Error(`启动 ACP 进程 ${agent.name} (${agent.command}) 失败：${err.message}`));
    });

    child.on('close', (code, exitSignal) => {
      exited = true;
      if (!settled) {
        fail(
          new Error(
            `${agent.name} ACP 进程意外退出 (${exitSignal ? `signal=${exitSignal}` : `code=${code ?? -1}`})${
              stderrBuf.trim() ? `：${stripAnsi(stderrBuf).trim().slice(0, 400)}` : ''
            }`,
          ),
        );
      }
    });

    // 按标准 ACP 协议顺序握手并执行单轮任务
    void (async () => {
      try {
        await sendRequest('initialize', {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
          },
          clientInfo: { name: 'agent-manager', version: '0.1.0' },
        });

        const sessionRes = await sendRequest('session/new', {
          cwd: safeCwd,
          mcpServers: [],
        });

        sessionId = String(sessionRes.sessionId ?? '');
        if (!sessionId) {
          throw new Error('ACP session/new 未返回有效的 sessionId');
        }

        // 按需设置 ACP 会话的模型与推理档位（容错调用：若某 ACP 实现不支持对应方法则静默忽略）
        if (agent.defaultModel?.trim()) {
          await sendRequest('session/set_model', {
            sessionId,
            modelId: agent.defaultModel.trim(),
          }).catch(() => {});
        }
        const acpEffort = (() => {
          if (options.phaseHint === 'negotiate') return 'low';
          if (options.effortOverride && options.effortOverride !== 'auto') return options.effortOverride;
          if (agent.preferredEffort && agent.preferredEffort !== 'auto') return agent.preferredEffort;
          return undefined;
        })();
        if (acpEffort) {
          await sendRequest('session/set_config_option', {
            sessionId,
            configId: 'thought_level',
            value: acpEffort,
          }).catch(() => {});
        }

        // 构造 ACP 多模态 prompt（正文 + 图片 base64 内容块，支持 Antigravity 直接看图）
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
            // 读取单张图片失败时仍保留正文中的绝对路径供工具读取
          }
        }

        const promptRes = await sendRequest('session/prompt', {
          sessionId,
          prompt: promptBlocks,
        });

        const promptUsage = extractUsageObject(promptRes.usage);
        if (promptUsage) {
          exactUsage = promptUsage;
        }

        // 某些 ACP 服务端会在 session/prompt 结果里补充最终文本
        if (!content.trim() && typeof promptRes.text === 'string') {
          content = promptRes.text;
        }

        // 校验 ACP 回合终态，避免把 cancelled / refused / error 误判为成功完成
        const stopReason = typeof promptRes.stopReason === 'string' ? promptRes.stopReason.toLowerCase() : '';
        if (
          stopReason &&
          ['cancelled', 'canceled', 'refused', 'error', 'failed', 'aborted'].includes(stopReason)
        ) {
          fail(new Error(`${agent.name} (ACP) 回合未正常完成（stopReason=${stopReason}）`));
          return;
        }

        succeed();
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)));
      }
    })();
  });
}
