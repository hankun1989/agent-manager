import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseStreamLine, stripAnsi } from './parsers.js';
import { estimateTokens, type DriverRunOptions, type DriverRunResult, type DriverUsageInfo } from './types.js';

/** 构造带常见本机 CLI 目录的完整 PATH，确保守护进程/Electron 下总能找到本机工具 */
export function buildAugmentedEnv(extraEnv?: Record<string, string>): NodeJS.ProcessEnv {
  const home = os.homedir();
  const extraPaths = [
    path.join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ];
  const currentPath = process.env.PATH ?? '';
  const mergedPath = Array.from(new Set([...extraPaths, ...currentPath.split(':').filter(Boolean)])).join(':');
  return {
    ...process.env,
    PATH: mergedPath,
    NO_COLOR: '1',
    TERM: 'dumb',
    ...(extraEnv ?? {}),
  };
}

/**
 * 渲染参数模板中的占位符（{{prompt}} / {{cwd}} / {{promptFile}}）
 */
export function buildCliArgs(
  rawArgs: string[],
  vars: { prompt: string; cwd: string; promptFile?: string },
  modeArgs?: string[],
): string[] {
  const replaceOne = (arg: string): string =>
    arg
      .replaceAll('{{prompt}}', vars.prompt)
      .replaceAll('{{cwd}}', vars.cwd)
      .replaceAll('{{promptFile}}', vars.promptFile ?? '');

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

const GROK_PTY_BRIDGE_PY = `
import fcntl, os, pty, re, select, struct, subprocess, sys, termios, time
cmd = sys.argv[1:]
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
env = os.environ.copy()
env["TERM"] = "xterm-256color"
env.pop("NO_COLOR", None)
p = subprocess.Popen(cmd, stdin=slave, stdout=slave, stderr=slave, close_fds=True, env=env)
os.close(slave)
buf = b""
while True:
    r, _, _ = select.select([master], [], [], 0.25)
    if r:
        try:
            chunk = os.read(master, 4096)
            if not chunk:
                break
            buf += chunk
            if b"\\x1b[6n" in chunk:
                os.write(master, b"\\x1b[1;1R")
            if b"Use grok.com to log in" in buf:
                p.terminate()
                sys.stderr.write("尚未登录 Grok：请在终端运行 grok，选择 \\"1) Use grok.com to log in\\" 完成授权登录\\n")
                sys.exit(2)
        except OSError:
            break
    if p.poll() is not None:
        break
clean = re.sub(rb"\\x1b\\[[0-9;?]*[a-zA-Z]|\\x1b\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)", b"", buf)
sys.stdout.write(clean.decode("utf-8", "ignore"))
sys.exit(p.returncode or 0)
`;

function formatCliFailureMessage(agentName: string, exitCode: number, rawStderr: string): string {
  const clean = stripAnsi(rawStderr).trim();
  if (/missing meta credentials|muse login/i.test(clean)) {
    return '尚未登录 Muse：请在终端执行 `muse login` 完成登录（或配置 ~/.config/muse/auth.json）';
  }
  if (/Use grok\.com to log in|尚未登录 Grok/i.test(clean)) {
    return '尚未登录 Grok：请在终端运行 `grok`，选择 "1) Use grok.com to log in" 完成网页授权登录';
  }
  return `${agentName} 退出码 ${exitCode}${clean ? `：${clean.slice(0, 400)}` : ''}`;
}

/**
 * Headless CLI 统一驱动：支持 arg / stdin / file 传参，支持 JSONL 与纯文本实时流式解析
 */
export async function runCliDriver(options: DriverRunOptions): Promise<DriverRunResult> {
  const { agent, prompt, cwd, accessMode, onDelta, signal } = options;
  const timeoutMs = options.timeoutMs ?? 15 * 60 * 1000;
  const start = Date.now();

  let tempPromptFile: string | undefined;
  if (agent.promptMode === 'file') {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'am-prompt-'));
    tempPromptFile = path.join(tmpDir, 'prompt.txt');
    await fs.writeFile(tempPromptFile, prompt, 'utf8');
  }

  const modeArgs = accessMode === 'read_only' ? agent.readOnlyArgs : agent.writeArgs;
  // 为原生支持图片参数的 CLI（如 Codex -i、Muse --image）自动附加照片路径
  const imageFiles = (options.attachments ?? [])
    .filter((a) => a.kind === 'image' && a.storedPath)
    .map((a) => a.storedPath);
  const extraImageArgs: string[] = [];
  if (imageFiles.length > 0) {
    const cmdName = path.basename(agent.command).toLowerCase();
    if (cmdName.includes('codex')) {
      for (const img of imageFiles) extraImageArgs.push('-i', img);
    } else if (cmdName.includes('muse')) {
      for (const img of imageFiles) extraImageArgs.push('--image', img);
    }
  }
  const combinedModeArgs = [...(modeArgs ?? []), ...extraImageArgs];
  const args = buildCliArgs(agent.args, { prompt, cwd, promptFile: tempPromptFile }, combinedModeArgs);

  try {
    return await new Promise<DriverRunResult>((resolve, reject) => {
      const isGrokTui = path.basename(agent.command).toLowerCase() === 'grok';
      const spawnCmd = isGrokTui ? 'python3' : agent.command;
      const spawnArgs = isGrokTui ? ['-c', GROK_PTY_BRIDGE_PY, agent.command, ...args] : args;
      const child = spawn(spawnCmd, spawnArgs, {
        cwd: cwd && cwd !== '/' ? cwd : os.homedir(),
        env: buildAugmentedEnv(agent.env),
        stdio: [agent.promptMode === 'stdin' && !isGrokTui ? 'pipe' : 'ignore', 'pipe', 'pipe'],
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
      let settled = false;

      const finish = (err?: Error, code = 0) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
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
        });
      };

      const onAbort = () => {
        child.kill('SIGTERM');
        setTimeout(() => {
          if (!child.killed) child.kill('SIGKILL');
        }, 1500);
        finish(new Error('任务已被用户中止'));
      };

      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      const timer = setTimeout(() => {
        child.kill('SIGTERM');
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
        finish(new Error(`启动 ${agent.name} (${agent.command}) 失败：${err.message}`));
      });

      child.on('close', (code) => {
        if (stdoutLineBuf.trim() && agent.outputParser !== 'plain_text') {
          processLine(stdoutLineBuf);
        }
        const exitCode = code ?? 0;
        if (exitCode !== 0 && !content.trim() && !lastSnapshot.trim() && !rawStdoutFallback.trim()) {
          finish(new Error(formatCliFailureMessage(agent.name, exitCode, stderrBuf)), exitCode);
          return;
        }
        finish(undefined, exitCode);
      });

      // stdin 模式写入提示词后关闭输入流；其余模式已在 spawn 中使用 ignore 避免 CLI 误判管道输入
      if (agent.promptMode === 'stdin' && child.stdin) {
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
