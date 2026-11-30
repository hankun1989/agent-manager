import type { AgentConfig, AttachmentItem, PermissionOptionItem, ReasoningEffort } from '@am/shared';

export type DriverPhaseHint = 'negotiate' | 'execute' | 'review' | 'chat';

/** 驱动层向编排器抛出的敏感操作交互式授权请求 */
export interface DriverPermissionPrompt {
  toolTitle: string;
  detail: string;
  riskLevel: 'medium' | 'high';
  options: PermissionOptionItem[];
}

/** 单次调用本地 CLI / ACP 成员的运行参数 */
export interface DriverRunOptions {
  agent: AgentConfig;
  prompt: string;
  cwd: string;
  /** 本次运行的文件写权限模式：协商/审查固定 read_only，执行期按方案授予 */
  accessMode: 'read_only' | 'workspace_write';
  /** 当前所处协作阶段提示（用于协商期降延迟、执行/审查期拉升推理深度） */
  phaseHint?: DriverPhaseHint;
  /** 任务群、单步或单条消息显式指定的模型覆盖（留空则走 agent.defaultModel 或 CLI 原生默认） */
  modelOverride?: string;
  /** 任务群或单步指定的推理强度覆盖 */
  effortOverride?: ReasoningEffort;
  /** 可选：ACP 房间级热会话池作用域键（如 roomId:agentId:cwd），提供则在房间生命周期内复用热进程与 sessionId */
  sessionScopeKey?: string;
  /** 可选：CLI 延续已有会话 ID（如 Codex exec resume <thread_id>） */
  resumeSessionId?: string;
  /** 附带给本次调用的文件/照片/表格/文件夹（CLI 会自动注入图片参数，ACP 会以多模态块发送） */
  attachments?: AttachmentItem[];
  /** 单次调用超时时间（毫秒），默认 15 分钟 */
  timeoutMs?: number;
  /** 外部中止信号（用户点暂停/停止时立刻终止子进程） */
  signal?: AbortSignal;
  /** 实时流式增量回调 */
  onDelta?: (delta: { contentDelta?: string; thinkingDelta?: string }) => void;
  /** 当 ACP 触发高危或跨目录敏感操作权限请求时，交由上层挂起等待人类拍板 */
  onPermissionRequest?: (
    req: DriverPermissionPrompt,
  ) => Promise<{ outcome: 'selected' | 'cancelled'; optionId?: string }>;
}

/** 单次调用提取或估算的 Token 用量 */
export interface DriverUsageInfo {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  /** true 表示直接来自 CLI/ACP 返回的精确 usage；false 表示字符估算值 */
  exact: boolean;
}

/** 驱动层单次运行结果 */
export interface DriverRunResult {
  content: string;
  thinking: string;
  exitCode: number;
  durationMs: number;
  rawEventsCount: number;
  usage: DriverUsageInfo;
  /** 本轮产生或复用的底层会话标识（如 ACP sessionId 或 Codex thread_id） */
  sessionId?: string;
  /** 是否命中并复用了房间内已有的热会话 */
  reusedSession?: boolean;
  /** 本轮实际传入或会话回报的模型标识 */
  effectiveModel?: string;
  /** 本轮实际应用的推理档位 */
  effectiveEffort?: string;
}

/** 当某些纯文本 CLI 不返回官方 usage 时，按中英混合文本做保守 Token 估算 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) cjkCount += 1;
  }
  const otherCount = text.length - cjkCount;
  // 中文约 1.4 字 ≈ 1 token，英文/代码约 3.8 字符 ≈ 1 token
  return Math.max(1, Math.round(cjkCount / 1.4 + otherCount / 3.8));
}
