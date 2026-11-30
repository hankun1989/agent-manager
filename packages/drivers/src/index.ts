import type { AgentConfig } from '@am/shared';
import { runAcpDriver } from './acp-driver.js';
import { runCliDriver } from './cli-driver.js';
import { expandHomePath, probeExecutable } from './presets.js';
import type { DriverRunOptions, DriverRunResult } from './types.js';

export * from './types.js';
export * from './parsers.js';
export * from './cli-driver.js';
export * from './acp-driver.js';
export * from './presets.js';
export * from './model-discovery.js';

/**
 * 统一执行入口：按成员配置的协议自动路由至 Headless CLI 或 ACP 驱动
 */
export async function runAgent(options: DriverRunOptions): Promise<DriverRunResult> {
  const normalizedAgent: AgentConfig = {
    ...options.agent,
    command: expandHomePath(options.agent.command),
  };

  if (normalizedAgent.protocol === 'acp') {
    return runAcpDriver({ ...options, agent: normalizedAgent });
  }
  return runCliDriver({ ...options, agent: normalizedAgent });
}

/**
 * 一键连通性自检（Dry-run Ping）：先检查可执行文件，再发一条极短只读探活指令
 */
export async function testAgentConnectivity(
  agent: AgentConfig,
  cwd: string,
): Promise<{ ok: boolean; message: string; durationMs: number; sampleOutput?: string }> {
  const start = Date.now();
  const cmd = expandHomePath(agent.command);
  const probe = await probeExecutable(cmd);
  if (!probe.found) {
    return {
      ok: false,
      message: `本机未找到可执行命令：${cmd}`,
      durationMs: Date.now() - start,
    };
  }

  try {
    const res = await runAgent({
      agent: { ...agent, command: probe.resolvedPath ?? cmd },
      prompt: '请只回复两个字母 OK，不要执行任何文件修改或命令。',
      cwd,
      accessMode: 'read_only',
      timeoutMs: 45_000,
    });
    const sample = res.content.trim().slice(0, 120);
    return {
      ok: Boolean(sample),
      message: sample ? `连通正常（${Math.round(res.durationMs / 1000)}s）：${sample}` : '进程正常退出但未返回正文输出',
      durationMs: res.durationMs,
      sampleOutput: sample,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - start,
    };
  }
}
