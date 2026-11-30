import type { AgentConfig } from '@am/shared';

/** 单次调用本地 CLI / ACP 成员的运行参数 */
export interface DriverRunOptions {
  agent: AgentConfig;
  prompt: string;
  cwd: string;
  /** 本次运行的文件写权限模式：协商/审查固定 read_only，执行期按方案授予 */
  accessMode: 'read_only' | 'workspace_write';
  /** 单次调用超时时间（毫秒），默认 5 分钟 */
  timeoutMs?: number;
  /** 外部中止信号（用户点暂停/停止时立刻终止子进程） */
  signal?: AbortSignal;
  /** 实时流式增量回调 */
  onDelta?: (delta: { contentDelta?: string; thinkingDelta?: string }) => void;
}

/** 驱动层单次运行结果 */
export interface DriverRunResult {
  content: string;
  thinking: string;
  exitCode: number;
  durationMs: number;
  rawEventsCount: number;
}
