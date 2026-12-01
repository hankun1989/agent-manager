import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseStreamLine, stripAnsi } from './parsers.js';
import { estimateTokens, type DriverRunOptions, type DriverRunResult, type DriverUsageInfo } from './types.js';

/** 判断 Windows 下是否需要通过 cmd shell 拉起（npm 全局安装的 .cmd/.bat CLI 必须走 shell，且禁止弹出黑窗） */
export function needsWindowsShell(command: string): boolean {
  if (process.platform !== 'win32') return false;
  if (/\.(cmd|bat)$/i.test(command)) return true;
  // 无扩展名的短命令名（如 codex / claude / grok）在 Windows 上通常指向 .cmd 包装脚本
  if (!command.includes('\\') && !command.includes('/') && !/\.exe$/i.test(command)) {
    return true;
  }
  return false;
}

/**
 * 终止整个子进程树（Unix 下通过独立进程组 -pid 清理孙进程；Windows 下调用 taskkill /T /F 递归清理），并以真实退出态判断兜底
 */
export function terminateProcessTree(
  child: ChildProcess,
  isExited: () => boolean,
  graceMs = 1200,
): void {
  if (isExited()) return;
  const pid = child.pid;
  const sendSignal = (sig: NodeJS.Signals) => {
    if (pid && process.platform === 'win32') {
      try {
        const killer = spawn(
          'taskkill',
          sig === 'SIGKILL' ? ['/pid', String(pid), '/T', '/F'] : ['/pid', String(pid), '/T'],
          { windowsHide: true, stdio: 'ignore' },
        );
        killer.unref();
        return;
      } catch {
        // 回退到默认 child.kill
      }
    }
    if (pid && process.platform !== 'win32') {
      try {
        process.kill(-pid, sig);
        return;
      } catch {
        // 若进程组已不存在或非组长，回退直接向子进程发信号
      }
    }
    try {
      child.kill(sig);
    } catch {
      // 忽略已退出进程
    }
  };

  sendSignal('SIGTERM');
  const killTimer = setTimeout(() => {
    if (!isExited()) {
      sendSignal('SIGKILL');
    }
  }, graceMs);
  killTimer.unref();
}

const DEFAULT_LOCAL_NO_PROXY = ['127.0.0.1', 'localhost', '::1'];

/** 合并并去重 NO_PROXY 列表，确保本机回环地址始终直连（防止 macOS 系统 SOCKS 代理导致本地 ACP WebSocket 报缺 python-socks） */
function mergeNoProxyList(...values: Array<string | undefined>): string {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of [...values, DEFAULT_LOCAL_NO_PROXY.join(',')]) {
    if (!raw) continue;
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(trimmed);
    }
  }
  return result.join(',');
}

/** 构造带常见本机 CLI 目录的完整 PATH（自动兼容 macOS/Linux 冒号与 Windows 分号分隔符），并剥离外部宿主可能注入的私有凭据隔离变量 */
export function buildAugmentedEnv(extraEnv?: Record<string, string>): NodeJS.ProcessEnv {
  const home = os.homedir();
  const isWin = process.platform === 'win32';
  const extraPaths = isWin
    ? [
        path.join(home, '.local', 'bin'),
        process.env.APPDATA ? path.join(process.env.APPDATA, 'npm') : '',
        path.join(home, 'AppData', 'Roaming', 'npm'),
        path.join(home, 'scoop', 'shims'),
        path.join(home, '.cargo', 'bin'),
      ].filter(Boolean)
    : [
        path.join(home, '.local', 'bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        '/usr/bin',
        '/bin',
      ];
  const currentPath = process.env.PATH ?? process.env.Path ?? '';
  const mergedPath = Array.from(
    new Set([...extraPaths, ...currentPath.split(path.delimiter).filter(Boolean)]),
  ).join(path.delimiter);
  const cleanBase: NodeJS.ProcessEnv = { ...process.env };
  // 防止从外部容器/宿主启动时，宿主私有的临时目录覆盖用户本机真实的 Antigravity 登录态
  delete cleanBase.AGY_ACP_FORCE_FILE_STORAGE;
  if (typeof cleanBase.GEMINI_HOME === 'string' && cleanBase.GEMINI_HOME.includes('.t3/userdata')) {
    delete cleanBase.GEMINI_HOME;
  }
  const mergedNoProxy = mergeNoProxyList(
    cleanBase.NO_PROXY,
    cleanBase.no_proxy,
    extraEnv?.NO_PROXY,
    extraEnv?.no_proxy,
  );
  return {
    ...cleanBase,
    PATH: mergedPath,
    ...(isWin ? { Path: mergedPath } : {}),
    NO_COLOR: '1',
    TERM: 'dumb',
    ...(extraEnv ?? {}),
    NO_PROXY: mergedNoProxy,
    no_proxy: mergedNoProxy,
  };
}

/**
 * 渲染参数模板中的占位符（{{prompt}} / {{cwd}} / {{promptFile}} / {{model}}）
 */
export function buildCliArgs(
  rawArgs: string[],
  vars: { prompt: string; cwd: string; promptFile?: string; model?: string },
  modeArgs?: string[],
): string[] {
  const replaceOne = (arg: string): string =>
    arg
      .replaceAll('{{prompt}}', vars.prompt)
      .replaceAll('{{cwd}}', vars.cwd)
      .replaceAll('{{promptFile}}', vars.promptFile ?? '')
      .replaceAll('{{model}}', vars.model ?? '');

  const combined = [...rawArgs];
  // 将只读/写权限附加参数插在最前或 {{modeArgs}} 位置
  const modeSlot = combined.indexOf('{{modeArgs}}');
  if (modeSlot !== -1) {
    combined.splice(modeSlot, 1, ...(modeArgs ?? []));
  } else if (modeArgs && modeArgs.length > 0) {
    // 若首参数是子命令（如 exec），则插在子命令之后；否则插在最前
    const insertIdx = combined.length > 0 && !combined[0].startsWith('-') ? 1 : 0;
    combined.splice(insertIdx, 0, ...modeArgs);
  }

  return combined.map(replaceOne);
}

function formatCliFailureMessage(agentName: string, exitCode: number, rawStderr: string): string {
  const clean = stripAnsi(rawStderr).trim();
  if (/missing meta credentials|muse login/i.test(clean)) {
    return '尚未登录 Muse：请在终端执行 `muse login` 完成登录（或配置 ~/.config/muse/auth.json）';
  }
  if (/Use grok\.com to log in|尚未登录 Grok|unauthorized|missing authentication|not authenticated/i.test(clean)) {
    return '尚未登录 Grok：请在终端运行 `grok` 完成网页授权登录（或配置 ~/.grok/auth.json）';
  }
  return `${agentName} 退出码 ${exitCode}${clean ? `：${clean.slice(0, 400)}` : ''}`;
}

/**
 * Headless CLI 统一驱动：支持 arg / stdin / file 传参，支持 Codex 会话恢复（exec resume）与 JSONL/纯文本流式解析
 */
export async function runCliDriver(options: DriverRunOptions): Promise<DriverRunResult> {
  if (options.resumeSessionId) {
    const cmdName = path.basename(options.agent.command).toLowerCase();
    if (cmdName.includes('codex')) {
      let progressed = false;
      try {
        return await runCliDriverOnce(
          {
            ...options,
            onDelta: (d) => {
              progressed = true;
              options.onDelta?.(d);
            },
          },
          options.resumeSessionId,
        );
      } catch (err) {
        // 仅在尚未产生任何流式进展且非用户主动中止时，视为旧会话无法恢复并降级新开会话（避免半途失败重复执行副作用）
        if (options.signal?.aborted || progressed) throw err;
        options.onDelta?.({
          thinkingDelta: '[会话提示] 历史 CLI 会话无法直接恢复，已自动新建会话继续执行…\n',
        });
      }
    }
  }
  return runCliDriverOnce(options, undefined);
}

async function runCliDriverOnce(
  options: DriverRunOptions,
  codexResumeId?: string,
): Promise<DriverRunResult> {
  const { agent, prompt, cwd, accessMode, onDelta, signal } = options;
  const timeoutMs = options.timeoutMs ?? 15 * 60 * 1000;
  const start = Date.now();

  let tempPromptFile: string | undefined;
  if (agent.promptMode === 'file') {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'am-prompt-'));
    tempPromptFile = path.join(tmpDir, 'prompt.txt');
    await fs.writeFile(tempPromptFile, prompt, 'utf8');
  }

  const cmdName = path.basename(agent.command).toLowerCase();
  const baseModeArgs = [...(accessMode === 'read_only' ? agent.readOnlyArgs ?? [] : agent.writeArgs ?? [])];

  // 计算本次调用的目标推理强度：协商期优先低延迟，执行/审查期尊重任务群与成员的高推理设置
  const resolvedEffort = (() => {
    if (options.phaseHint === 'negotiate') return 'low';
    if (options.effortOverride && options.effortOverride !== 'auto') return options.effortOverride;
    if (agent.preferredEffort && agent.preferredEffort !== 'auto') return agent.preferredEffort;
    return undefined;
  })();

  // 若旧库中的 Codex readOnlyArgs 硬编码了 model_reasoning_effort="low"，在正式审查/高推理阶段自动替换
  const filteredModeArgs: string[] = [];
  for (let i = 0; i < baseModeArgs.length; i += 1) {
    if (
      cmdName.includes('codex') &&
      resolvedEffort &&
      resolvedEffort !== 'low' &&
      baseModeArgs[i] === '-c' &&
      typeof baseModeArgs[i + 1] === 'string' &&
      baseModeArgs[i + 1].includes('model_reasoning_effort=')
    ) {
      i += 1;
      continue;
    }
    filteredModeArgs.push(baseModeArgs[i]);
  }

  const extraRuntimeArgs: string[] = [];
  const modelId = (options.modelOverride ?? agent.defaultModel)?.trim() || undefined;
  const hasExplicitModelFlag = agent.args.some(
    (a) => a === '-m' || a === '--model' || a.startsWith('--model=') || a.includes('{{model}}'),
  );
  if (modelId && !hasExplicitModelFlag) {
    if (Array.isArray(agent.modelArgs) && agent.modelArgs.length > 0) {
      extraRuntimeArgs.push(...agent.modelArgs.map((a) => a.replaceAll('{{model}}', modelId)));
    } else if (cmdName.includes('codex') || cmdName.includes('grok')) {
      extraRuntimeArgs.push('-m', modelId);
    } else if (
      cmdName.includes('claude') ||
      cmdName.includes('gemini') ||
      cmdName.includes('muse') ||
      cmdName.includes('qwen') ||
      cmdName.includes('opencode') ||
      cmdName.includes('aider')
    ) {
      // 仅对已知原生支持 --model 的 AI CLI 自动注入，避免未知自定义脚本因陌生 flag 报错退出
      extraRuntimeArgs.push('--model', modelId);
    }
  }
  if (resolvedEffort) {
    if (cmdName.includes('codex')) {
      extraRuntimeArgs.push('-c', `model_reasoning_effort="${resolvedEffort}"`);
    } else if (
      (cmdName.includes('muse') || cmdName.includes('grok')) &&
      !filteredModeArgs.includes('--reasoning-effort')
    ) {
      extraRuntimeArgs.push('--reasoning-effort', resolvedEffort);
    }
  }

  // 为原生支持图片参数的 CLI（如 Codex -i、Muse --image）自动附加照片路径
  const imageFiles = (options.attachments ?? [])
    .filter((a) => a.kind === 'image' && a.storedPath)
    .map((a) => a.storedPath);
  const extraImageArgs: string[] = [];
  if (imageFiles.length > 0) {
    if (cmdName.includes('codex')) {
      for (const img of imageFiles) extraImageArgs.push('-i', img);
    } else if (cmdName.includes('muse')) {
      for (const img of imageFiles) extraImageArgs.push('--image', img);
    }
  }

  // Codex 防 ARG_MAX 升级与同房间同权限会话复用（codex exec resume <sessionId> -）
  let effectivePromptMode = agent.promptMode;
  let args: string[];
  if (cmdName.includes('codex') && codexResumeId) {
    const sandboxVal = accessMode === 'workspace_write' ? 'workspace-write' : 'read-only';
    args = [
      'exec',
      'resume',
      '--json',
      '--skip-git-repo-check',
      '-c',
      `sandbox_mode="${sandboxVal}"`,
      ...extraRuntimeArgs,
      ...extraImageArgs,
      codexResumeId,
      '-',
    ];
    effectivePromptMode = 'stdin';
  } else {
    let templateArgs = agent.args;
    if (cmdName.includes('codex') && effectivePromptMode === 'arg' && templateArgs.includes('{{prompt}}')) {
      templateArgs = templateArgs.map((a) => (a === '{{prompt}}' ? '-' : a));
      effectivePromptMode = 'stdin';
    }
    const combinedModeArgs = [...filteredModeArgs, ...extraRuntimeArgs, ...extraImageArgs];
    args = buildCliArgs(
      templateArgs,
      { prompt, cwd, promptFile: tempPromptFile, model: modelId },
      combinedModeArgs,
    );
  }

  try {
    return await new Promise<DriverRunResult>((resolve, reject) => {
      const child = spawn(agent.command, args, {
        cwd: cwd && cwd !== '/' ? cwd : os.homedir(),
        env: buildAugmentedEnv(agent.env),
        stdio: [effectivePromptMode === 'stdin' ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        shell: needsWindowsShell(agent.command),
        windowsHide: true,
      });

      let content = '';
      let thinking = '';
      let lastSnapshot = '';
      let accumulatedSnapshots = '';
      let rawStdoutFallback = '';
      let stderrBuf = '';
      let stdoutLineBuf = '';
      let rawEventsCount = 0;
      let exactUsage: DriverUsageInfo | undefined;
      let capturedSessionId: string | undefined = codexResumeId;
      let fatalStreamError: string | undefined;
      let exited = false;
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      child.on('exit', () => {
        exited = true;
      });

      const finish = (err?: Error, code = 0) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        if (err) {
          reject(err);
          return;
        }
        // 优先使用结构化流内容 / 多段快照拼接，否则优雅回退到清洗后的纯文本 stdout
        const finalContent = (
          content.trim() ||
          accumulatedSnapshots.trim() ||
          lastSnapshot.trim() ||
          stripAnsi(rawStdoutFallback).trim()
        );
        const resolvedContent =
          finalContent || (stderrBuf.trim() ? `[无正文输出，stderr 摘要]\n${stripAnsi(stderrBuf).trim()}` : '');
        resolve({
          content: resolvedContent,
          thinking: thinking.trim(),
          exitCode: code,
          durationMs: Date.now() - start,
          rawEventsCount,
          usage: exactUsage ?? {
            inputTokens: estimateTokens(prompt),
            outputTokens: estimateTokens(resolvedContent + thinking),
            cachedInputTokens: 0,
            exact: false,
          },
          sessionId: capturedSessionId,
          reusedSession: Boolean(codexResumeId),
          effectiveModel: modelId,
          effectiveEffort: resolvedEffort,
        });
      };

      const onAbort = () => {
        terminateProcessTree(child, () => exited, 1200);
        finish(new Error('任务已被用户中止'));
      };

      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      timer = setTimeout(() => {
        terminateProcessTree(child, () => exited, 1200);
        finish(new Error(`${agent.name} 执行超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`));
      }, timeoutMs);

      const processLine = (line: string) => {
        if (!line.trim()) return;
        rawEventsCount += 1;
        const parsed = parseStreamLine(agent.outputParser, line);
        if (parsed.thinkingDelta) {
          thinking += parsed.thinkingDelta;
          onDelta?.({ thinkingDelta: parsed.thinkingDelta });
        }
        if (parsed.fatalError) {
          fatalStreamError = parsed.fatalError;
        }
        if (parsed.sessionId) {
          capturedSessionId = parsed.sessionId;
        }
        if (parsed.usage) {
          if (!exactUsage) {
            exactUsage = { ...parsed.usage };
          } else {
            // Codex/Muse 在多轮 tool call 时每个 turn.completed 报告本轮增量，需累加统计
            exactUsage = {
              inputTokens: exactUsage.inputTokens + parsed.usage.inputTokens,
              outputTokens: exactUsage.outputTokens + parsed.usage.outputTokens,
              cachedInputTokens: exactUsage.cachedInputTokens + parsed.usage.cachedInputTokens,
              exact: true,
            };
          }
        }
        if (parsed.contentDelta) {
          content += parsed.contentDelta;
          onDelta?.({ contentDelta: parsed.contentDelta });
        }
        if (parsed.finalSnapshot) {
          // 支持渐进式同段快照与多轮工具调用间的多段独立消息拼接（如 Codex 前言 + 最终结论）
          if (!content.trim() && parsed.finalSnapshot !== lastSnapshot) {
            if (lastSnapshot && parsed.finalSnapshot.startsWith(lastSnapshot)) {
              const deltaText = parsed.finalSnapshot.slice(lastSnapshot.length);
              if (deltaText) onDelta?.({ contentDelta: deltaText });
              accumulatedSnapshots = accumulatedSnapshots
                ? accumulatedSnapshots.slice(0, accumulatedSnapshots.length - lastSnapshot.length) +
                  parsed.finalSnapshot
                : parsed.finalSnapshot;
            } else {
              const prefix = accumulatedSnapshots ? '\n\n' : '';
              const deltaText = `${prefix}${parsed.finalSnapshot}`;
              onDelta?.({ contentDelta: deltaText });
              accumulatedSnapshots += deltaText;
            }
          }
          lastSnapshot = parsed.finalSnapshot;
        }
        if (!parsed.recognized) {
          rawStdoutFallback += `${line}\n`;
        }
      };

      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        if (agent.outputParser === 'plain_text') {
          const clean = stripAnsi(chunk);
          content += clean;
          rawEventsCount += 1;
          onDelta?.({ contentDelta: clean });
          return;
        }

        stdoutLineBuf += chunk;
        const lines = stdoutLineBuf.split('\n');
        stdoutLineBuf = lines.pop() ?? '';
        for (const line of lines) {
          processLine(line);
        }
      });

      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        stderrBuf += chunk;
      });

      child.on('error', (err) => {
        exited = true;
        finish(new Error(`启动 ${agent.name} (${agent.command}) 失败：${err.message}`));
      });

      child.on('close', (code, exitSignal) => {
        exited = true;
        if (stdoutLineBuf.trim() && agent.outputParser !== 'plain_text') {
          processLine(stdoutLineBuf);
        }
        if (exitSignal) {
          finish(new Error(`${agent.name} 进程被信号 ${exitSignal} 意外终止`));
          return;
        }
        const exitCode = code ?? -1;
        // 只要进程非零退出或流中显式上报了 turn.failed / error，绝不因已有部分正文而误判成功
        if (exitCode !== 0) {
          const detail = fatalStreamError
            ? `${formatCliFailureMessage(agent.name, exitCode, stderrBuf)}（${fatalStreamError}）`
            : formatCliFailureMessage(agent.name, exitCode, stderrBuf || rawStdoutFallback);
          finish(new Error(detail), exitCode);
          return;
        }
        if (fatalStreamError) {
          finish(new Error(`${agent.name} 执行失败：${fatalStreamError}`), 1);
          return;
        }
        finish(undefined, exitCode);
      });

      // stdin 模式写入提示词后关闭输入流；其余模式已在 spawn 中使用 ignore 避免 CLI 误判管道输入
      if (effectivePromptMode === 'stdin' && child.stdin) {
        child.stdin.write(prompt, 'utf8');
        child.stdin.end();
      }
    });
  } finally {
    if (tempPromptFile) {
      await fs.rm(path.dirname(tempPromptFile), { recursive: true, force: true }).catch(() => {});
    }
  }
}
