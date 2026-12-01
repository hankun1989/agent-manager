/**
 * Agent Manager (AM) 前后端共享领域模型与事件协议
 */

/** 支持的纯本地接入协议（100% CLI-First，无 API 计费依赖） */
export type AgentProtocol = 'cli' | 'acp';

/** Headless CLI 传入提示词的方式 */
export type PromptMode = 'arg' | 'stdin' | 'file' | 'acp';

/** 输出流解析器类型 */
export type OutputParser = 'codex_jsonl' | 'muse_jsonl' | 'plain_text' | 'acp_rpc';

/** 响应速度/深度档位 */
export type SpeedTier = 'fast' | 'balanced' | 'deep';

/** 成员健康状态 */
export type HealthStatus = 'unknown' | 'ok' | 'error';

/** 成员能力画像（供群内动态协商分工参考） */
export interface AgentCapabilities {
  summary: string;
  strengths: string[];
  canEditFiles: boolean;
  canRunCommands: boolean;
  speedTier: SpeedTier;
}

/** 推理深度档位（供支持推理强度的 CLI/ACP 动态调配，兼容 Codex max/ultra） */
export type ReasoningEffort = 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';

/** 本机自动发现或推荐的单个可选模型条目 */
export interface ModelOptionItem {
  id: string;
  label: string;
  source: 'acp' | 'cli' | 'cache' | 'config' | 'preset';
  description?: string;
  efforts?: ReasoningEffort[];
  defaultEffort?: ReasoningEffort;
}

/** 某个本机 CLI / ACP 成员的可用模型目录快照 */
export interface AgentModelCatalog {
  agentId: string;
  /** 本机配置中识别到的当前原生默认模型（如 ~/.codex/config.toml 或 ACP session/new 返回值） */
  nativeDefaultModel?: string;
  nativeDefaultEffort?: ReasoningEffort;
  sourceLabel: string;
  supportsModelOverride: boolean;
  models: ModelOptionItem[];
  fetchedAt: string;
}

/** 房间内针对单个成员的模型与推理强度覆盖 */
export interface RoomMemberModelChoice {
  modelId?: string;
  effort?: ReasoningEffort;
}

/** 技能来源分类（零拷贝索引本机已有技能目录与项目技能目录） */
export type SkillSourceKind = 'workspace' | 'am' | 'agents' | 'codex' | 'claude';

/** 本机或项目已安装的单个 Skill 摘要信息 */
export interface SkillSummary {
  /** 技能唯一短标识（用于房间绑定与群内 $slug 点名调用） */
  id: string;
  name: string;
  description: string;
  source: SkillSourceKind;
  sourceLabel: string;
  /** SKILL.md 真实绝对路径 */
  skillFilePath: string;
  /** 技能所在目录绝对路径（供各 CLI 按需读取 scripts/ 或 references/） */
  skillDirPath: string;
  hasScripts: boolean;
  hasReferences: boolean;
}

/** 单个 Skill 的完整详情（含 SKILL.md 原文） */
export interface SkillDetail extends SkillSummary {
  content: string;
}

/** 在 AM 中新建或保存自定义 Skill 的输入 */
export interface CreateSkillInput {
  slug: string;
  name: string;
  description: string;
  /** SKILL.md 正文 Markdown（不含 frontmatter 亦可，服务端自动规范化） */
  bodyMarkdown: string;
  /** 可选：同步创建软链接或写入 ~/.agents/skills 以供本机三端共享 */
  shareToGlobalAgents?: boolean;
}

/** 单个本地 CLI / ACP 成员配置 */
export interface AgentConfig {
  id: string;
  name: string;
  slug: string;
  protocol: AgentProtocol;
  command: string;
  args: string[];
  promptMode: PromptMode;
  outputParser: OutputParser;
  readOnlyArgs?: string[];
  writeArgs?: string[];
  /** 可选：自定义 CLI 传递模型名称的参数模板，如 ["--model", "{{model}}"] */
  modelArgs?: string[];
  /** 可选：显式指定的模型标识（留空则沿用本机 CLI 默认配置） */
  defaultModel?: string;
  /** 可选：该成员在正式执行环节偏好的推理强度 */
  preferredEffort?: ReasoningEffort;
  env?: Record<string, string>;
  avatarColor: string;
  icon: string;
  capabilities: AgentCapabilities;
  enabled: boolean;
  isBuiltin: boolean;
  detected: boolean;
  detectedPath?: string;
  detectedVersion?: string;
  healthStatus: HealthStatus;
  healthMessage?: string;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertAgentInput {
  name: string;
  slug: string;
  protocol: AgentProtocol;
  command: string;
  args: string[];
  promptMode: PromptMode;
  outputParser: OutputParser;
  readOnlyArgs?: string[];
  writeArgs?: string[];
  modelArgs?: string[];
  defaultModel?: string;
  preferredEffort?: ReasoningEffort;
  env?: Record<string, string>;
  avatarColor?: string;
  icon?: string;
  capabilities: AgentCapabilities;
  enabled?: boolean;
}

/** 任务群 4 阶段状态机 */
export type RoomStatus =
  | 'briefing'
  | 'negotiating'
  | 'pending_approval'
  | 'executing'
  | 'paused'
  | 'completed';

export interface RoleAssignment {
  agentId: string;
  agentName: string;
  roleTitle: string;
  responsibilities: string;
  writeAccess: 'read_only' | 'workspace_write';
}

export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

export type ReviewVerdict = 'pass' | 'request_changes' | 'blocked';

/** 步骤暂停/阻塞的结构化归因，便于界面直接给出精准恢复动作 */
export type StepBlockedReason =
  | 'missing_workspace'
  | 'review_blocked'
  | 'review_changes'
  | 'runtime_error';

export interface WorkflowStep {
  id: string;
  order: number;
  title: string;
  description: string;
  assigneeAgentId: string;
  reviewerAgentId?: string;
  /** 可选：为该步骤负责人单独指定或拍板固化的模型标识 */
  assigneeModelId?: string;
  /** 可选：为该步骤审查员单独指定或拍板固化的模型标识 */
  reviewerModelId?: string;
  /** 可选：步骤级细粒度权限覆盖（如实现工程师在前期调研步骤保持 read_only） */
  writeAccess?: 'read_only' | 'workspace_write';
  expectedDeliverable: string;
  /** 可选：依赖的前置步骤序号（为空时表示仅按需依赖前序写步骤，无冲突的连续只读步骤可并行） */
  dependsOnOrders?: number[];
  status: StepStatus;
  reviewVerdict?: ReviewVerdict;
  /** 最近一次审查意见或失败原因摘要（持久化后重试不再失忆，并供前端阻塞决策条展示） */
  reviewSummary?: string;
  /** 最近一次审查员给出的结构化必改/阻塞项清单 */
  reviewMustFix?: string[];
  /** 步骤进入 failed/paused 的结构化归因 */
  blockedReason?: StepBlockedReason;
  reworkCount?: number;
  startedAt?: string;
  finishedAt?: string;
  artifactId?: string;
}

export interface CollaborationPlan {
  version: number;
  summary: string;
  rationale: string;
  /** 互评收敛要点或权限边界说明（展示在拍板卡片帮助用户决策） */
  consensusNotes?: string;
  roles: RoleAssignment[];
  steps: WorkflowStep[];
  approved: boolean;
  approvedAt?: string;
}

/** 开场分工协商模式：roundtable=全员自荐+交叉互评；fast=跳过开场互评，由指定方案主控一步出草案 */
export type NegotiationMode = 'roundtable' | 'fast';

/** 任务工作群实体（支持独立 Git Worktree 分支隔离） */
export interface Room {
  id: string;
  title: string;
  objective: string;
  /** 原始绑定工作区目录 */
  workspaceDir: string;
  /** 是否开启独立 Git Worktree 隔离 */
  useWorktree?: boolean;
  /** 独立 Worktree 实际路径（开启隔离时由系统自动创建） */
  worktreePath?: string;
  /** 独立 Worktree 分支名 */
  worktreeBranch?: string;
  /** 独立 Worktree 基于哪个基础分支创建 */
  baseBranch?: string;
  /** 本任务群在正式执行与审查阶段的推理档位偏好（例如开启深度攻坚拉满高推理） */
  executionEffort?: ReasoningEffort;
  /** 本任务群内针对各入座成员单独指定的模型/推理覆盖（agentId -> 选择） */
  memberModelChoices?: Record<string, RoomMemberModelChoice>;
  /** 本任务群挂载的常驻技能 ID 列表（全群成员在协商分工、执行与审查阶段共享该组 Skill SOP） */
  skillIds?: string[];
  /** 是否与 Codex / Antigravity / T3 Code 互通共享记忆（docs/memory/STATE.md 与长期记忆本，默认 true；设为 false 则无痕不同步） */
  syncMemory?: boolean;
  /** 开场分工协商模式（默认 roundtable；设为 fast 时跳过开场自荐与互评，直接由 facilitatorId 一步出方案） */
  negotiationMode?: NegotiationMode;
  /** 若由定时例行任务触发，记录来源 routineId */
  routineId?: string;
  status: RoomStatus;
  memberIds: string[];
  facilitatorId?: string;
  currentStepIndex: number;
  plan?: CollaborationPlan;
  createdAt: string;
  updatedAt: string;
}

/** 群聊与建群支持的附件类型（文件 / 照片 / 表格 / 文件夹） */
export type AttachmentKind = 'image' | 'spreadsheet' | 'folder' | 'file';

/** 已落盘的本地附件元数据 */
export interface AttachmentItem {
  id: string;
  name: string;
  kind: AttachmentKind;
  mimeType: string;
  size: number;
  /** 落盘在本地的绝对路径（文件夹为目录路径，单文件为文件路径，所有本机 CLI 可直接读取） */
  storedPath: string;
  /** 若为图片，可供前端直接渲染缩略图的本地 API URL */
  previewUrl?: string;
  /** 若为文件夹，记录包含的文件数量与前若干个相对路径 */
  fileCount?: number;
  sampleFiles?: string[];
  /** 若为 CSV/TSV/文本/代码，提取的轻量预览片段（方便只读协商时秒懂内容） */
  textSnippet?: string;
}

export interface CreateRoomInput {
  title: string;
  objective: string;
  workspaceDir?: string;
  /** 是否为该任务群自动创建独立 Git Worktree 分支（防止多任务改动冲突） */
  useWorktree?: boolean;
  /** 本群执行阶段推理强度偏好（如 high / xhigh 开启深度攻坚） */
  executionEffort?: ReasoningEffort;
  /** 建群时按成员单独指定的本群模型覆盖 */
  memberModelChoices?: Record<string, RoomMemberModelChoice>;
  /** 建群时挂载的常驻技能 ID 列表 */
  skillIds?: string[];
  /** 是否同步共享记忆（默认 true；false 时本次任务不读取/写入跨会话记忆，也不改动 docs/memory/STATE.md） */
  syncMemory?: boolean;
  /** 开场分工协商模式：roundtable（默认全员互评）或 fast（跳过开场自荐互评，由主控一步出方案） */
  negotiationMode?: NegotiationMode;
  memberIds: string[];
  facilitatorId?: string;
  autoStartNegotiation?: boolean;
  /** 建群时附带的初始文件/照片/表格/文件夹 */
  attachments?: AttachmentItem[];
}

export type MessageKind =
  | 'text'
  | 'proposal'
  | 'plan_card'
  | 'permission_card'
  | 'step_start'
  | 'step_output'
  | 'usage_card'
  | 'status'
  | 'error';

export interface ChatMessage {
  id: string;
  roomId: string;
  senderType: 'user' | 'agent' | 'system';
  senderId: string;
  senderName: string;
  roleBadge?: string;
  phase: RoomStatus;
  kind: MessageKind;
  content: string;
  thinking?: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface ArtifactItem {
  id: string;
  roomId: string;
  stepId?: string;
  authorAgentId: string;
  authorName: string;
  title: string;
  kind: 'markdown' | 'plan' | 'diff' | 'report';
  content: string;
  createdAt: string;
}

export interface DiscoveredCliCandidate {
  presetId: string;
  name: string;
  slug: string;
  protocol: AgentProtocol;
  command: string;
  detectedPath: string;
  detectedVersion?: string;
  alreadyRegistered: boolean;
  preset: UpsertAgentInput;
}

// ==================== 借鉴 OpenBot 的扩展能力模型 ====================

/** Git 变更文件条目 */
export interface GitChangedFile {
  status: string;
  path: string;
}

/** 步骤级 Git Checkpoint 快照（基于隐藏 Git ref 与临时索引，零污染 git log，支持单步 Diff 与一键回滚） */
export interface RoomCheckpoint {
  id: string;
  roomId: string;
  stepId?: string;
  stepOrder?: number;
  label: string;
  treeSha: string;
  commitSha: string;
  refName: string;
  parentTreeSha?: string;
  changedFilesCount: number;
  createdAt: string;
}

/** 敏感/高危工具操作的交互式人工授权请求（借鉴 T3 Code session/request_permission） */
export interface PermissionOptionItem {
  optionId: string;
  label: string;
  kind: string;
}

export interface PendingPermissionRequest {
  id: string;
  roomId: string;
  agentId: string;
  agentName: string;
  messageId?: string;
  toolTitle: string;
  detail: string;
  riskLevel: 'medium' | 'high';
  options: PermissionOptionItem[];
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  selectedOptionId?: string;
  createdAt: string;
  resolvedAt?: string;
}

/** 工作群 Git 状态与 Diff 快照 */
export interface RoomGitStatus {
  isGitRepo: boolean;
  effectiveDir: string;
  usingWorktree: boolean;
  branch?: string;
  baseBranch?: string;
  worktreePath?: string;
  changedFiles: GitChangedFile[];
  diffText: string;
  aheadCommits: number;
  checkpoints?: RoomCheckpoint[];
}

/** 跨任务长期记忆分类 */
export type MemoryCategory = 'preference' | 'architecture' | 'lesson' | 'context';

/** 跨任务长期记忆条目（按工作区或全局沉淀，自动注入新任务群） */
export interface MemoryEntry {
  id: string;
  /** 绑定工作区路径；'__global__' 表示全局跨项目记忆 */
  workspaceDir: string;
  category: MemoryCategory;
  title: string;
  content: string;
  /** 来源：手动录入或任务群自动复盘 */
  source: 'manual' | 'auto_room';
  sourceRoomId?: string;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertMemoryInput {
  workspaceDir: string;
  category: MemoryCategory;
  title: string;
  content: string;
  pinned?: boolean;
}

/** 定时例行任务（Routines）：周期性自动拉群执行，可选自动执行或等待拍板 */
export interface RoutineTask {
  id: string;
  name: string;
  objective: string;
  workspaceDir: string;
  useWorktree: boolean;
  /** 是否同步共享记忆（默认 true） */
  syncMemory?: boolean;
  /** 例行任务默认挂载的技能 ID 列表 */
  skillIds?: string[];
  memberIds: string[];
  /** 触发频率（支持预设间隔或每日定点 HH:MM） */
  scheduleKind: 'interval_minutes' | 'daily_time';
  /** interval_minutes 时为分钟数字符串（如 "60"）；daily_time 时为 "09:00" */
  scheduleValue: string;
  /**
   * 审批策略：
   * - wait_approval：自动协商完停在「待你拍板」，安全可控（默认）
   * - auto_execute：自动协商并立即按方案执行（适合只读巡检/日报）
   */
  approvalPolicy: 'wait_approval' | 'auto_execute';
  enabled: boolean;
  lastRunAt?: string;
  lastRoomId?: string;
  nextRunAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertRoutineInput {
  name: string;
  objective: string;
  workspaceDir?: string;
  useWorktree?: boolean;
  syncMemory?: boolean;
  skillIds?: string[];
  memberIds: string[];
  scheduleKind: 'interval_minutes' | 'daily_time';
  scheduleValue: string;
  approvalPolicy?: 'wait_approval' | 'auto_execute';
  enabled?: boolean;
}

/** 单次 CLI / ACP 调用的资源与用量记录 */
export interface UsageRecord {
  id: string;
  roomId: string;
  agentId: string;
  agentName: string;
  phase: RoomStatus;
  /** 本次调用实际请求或识别到的模型标识 */
  modelId?: string;
  /** 本次调用生效的推理强度档位 */
  effort?: string;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  /** true 表示来自 CLI 原生 JSONL/ACP 返回的精确 Token，false 表示基于字符数的估算值 */
  exact: boolean;
  promptChars: number;
  outputChars: number;
  createdAt: string;
}

/** 单个 CLI 在某任务或全局维度上的聚合用量 */
export interface AgentUsageAggregate {
  agentId: string;
  agentName: string;
  calls: number;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  totalTokens: number;
  hasExactTokens: boolean;
  allExactTokens: boolean;
  promptChars: number;
  outputChars: number;
}

/** 任务群或全局的 CLI 用量汇总报告 */
export interface UsageSummary {
  scope: 'room' | 'global';
  roomId?: string;
  totalCalls: number;
  totalDurationMs: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCachedInputTokens: number;
  totalTokens: number;
  byAgent: AgentUsageAggregate[];
}

/** 单次调用的缓存健康度诊断分类（借鉴 Prism 请求与缓存异常诊断） */
export type CacheDiagnosticKind = 'ok' | 'cache_cleared' | 'cache_dropped' | 'cache_missed';

/** 带房间标题、吞吐速率与缓存异常诊断的单次调用明细 */
export interface UsageRecordDetail extends UsageRecord {
  roomTitle?: string;
  totalTokens: number;
  /** 缓存命中率（0 ~ 100） */
  cacheHitRate: number;
  /** 估算吞吐速率（tokens / sec） */
  tokensPerSec: number;
  diagnostic: CacheDiagnosticKind;
}

/** 按本地自然日聚合的用量桶（用于 53 周热力图与长期趋势图） */
export interface UsageDailyBucket {
  /** 本地日期 YYYY-MM-DD */
  date: string;
  calls: number;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  totalTokens: number;
}

/** 全屏用量洞察大盘只读数据包 */
export interface UsageAnalyticsResponse {
  globalSummary: UsageSummary;
  dailyBuckets: UsageDailyBucket[];
  records: UsageRecordDetail[];
  recent5hTokens: number;
  recent5hCalls: number;
  recent5hDurationMs: number;
}

/** 房间内正在活跃思考或执行工具的成员实时状态（用于渲染实时工作进度与当前动作反馈） */
export interface RoomActivityItem {
  key: string;
  roomId: string;
  agentId: string;
  agentName: string;
  roleBadge?: string;
  /** 当前所处阶段，如 "第 1/3 步 · 本机 CLI 现状盘点" */
  stageLabel: string;
  /** 当前正在执行的具体动作摘要，如 "执行命令: which grok" */
  detail: string;
  messageId?: string;
  startedAt: string;
  updatedAt: string;
}

/** 带单调递增事件序号的服务端信封（供 WebSocket 断线游标补拉与去重） */
export type SequencedServerEvent = ServerEvent & { _seq?: number };
export type ServerEvent =
  | { type: 'room:updated'; room: Room }
  | { type: 'room:deleted'; roomId: string }
  | { type: 'room:activity'; roomId: string; activities: RoomActivityItem[] }
  | { type: 'message:created'; message: ChatMessage }
  | {
      type: 'message:delta';
      roomId: string;
      messageId: string;
      contentDelta?: string;
      thinkingDelta?: string;
    }
  | { type: 'message:completed'; message: ChatMessage }
  | { type: 'artifact:created'; artifact: ArtifactItem }
  | { type: 'permission:requested'; request: PendingPermissionRequest }
  | {
      type: 'permission:resolved';
      roomId: string;
      requestId: string;
      status: PendingPermissionRequest['status'];
      selectedOptionId?: string;
    }
  | { type: 'checkpoint:created'; checkpoint: RoomCheckpoint }
  | { type: 'agent:updated'; agent: AgentConfig }
  | { type: 'agent:deleted'; agentId: string }
  | { type: 'memory:updated'; memory: MemoryEntry }
  | { type: 'memory:deleted'; memoryId: string }
  | { type: 'routine:updated'; routine: RoutineTask }
  | { type: 'routine:deleted'; routineId: string }
  | { type: 'usage:updated'; roomId: string; summary: UsageSummary }
  | { type: 'error'; roomId?: string; message: string };

/** 从可能带 Markdown 代码块的文本中提取首个 JSON 对象 */
export function extractJsonObject<T = Record<string, unknown>>(raw: string): T | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    try {
      return JSON.parse(fenced[1].trim()) as T;
    } catch {
      // 继续回退
    }
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as T;
    } catch {
      return null;
    }
  }
  return null;
}
