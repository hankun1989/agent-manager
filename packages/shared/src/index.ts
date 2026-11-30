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
  /** 一句话自我介绍与能力边界 */
  summary: string;
  /** 擅长领域标签 */
  strengths: string[];
  /** 是否具备编辑本地文件能力 */
  canEditFiles: boolean;
  /** 是否具备执行终端命令能力 */
  canRunCommands: boolean;
  /** 速度与思考深度特征 */
  speedTier: SpeedTier;
}

/** 单个本地 CLI / ACP 成员配置 */
export interface AgentConfig {
  id: string;
  name: string;
  /** 短标识，用于群内 @slug 提及 */
  slug: string;
  protocol: AgentProtocol;
  /** 可执行命令或绝对路径 */
  command: string;
  /** 参数模板，支持 {{prompt}} / {{cwd}} / {{promptFile}} */
  args: string[];
  promptMode: PromptMode;
  outputParser: OutputParser;
  /** 只读阶段（协商/审查）附加参数 */
  readOnlyArgs?: string[];
  /** 写权限阶段（执行）附加参数 */
  writeArgs?: string[];
  /** 额外环境变量 */
  env?: Record<string, string>;
  avatarColor: string;
  icon: string;
  capabilities: AgentCapabilities;
  /** 是否在工作台中启用显示（false 表示隐藏，历史消息保留） */
  enabled: boolean;
  /** 是否为系统预置模板（同样允许隐藏或删除） */
  isBuiltin: boolean;
  /** 自动扫描结果：本机是否找到对应命令 */
  detected: boolean;
  detectedPath?: string;
  detectedVersion?: string;
  healthStatus: HealthStatus;
  healthMessage?: string;
  createdAt: string;
  updatedAt: string;
}

/** 创建或更新成员的输入负载 */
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

/** 成员在本任务中动态分配到的角色 */
export interface RoleAssignment {
  agentId: string;
  agentName: string;
  roleTitle: string;
  responsibilities: string;
  writeAccess: 'read_only' | 'workspace_write';
}

/** 流程步骤状态 */
export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

/** 流程中的单个执行环节 */
export interface WorkflowStep {
  id: string;
  order: number;
  title: string;
  description: string;
  assigneeAgentId: string;
  reviewerAgentId?: string;
  expectedDeliverable: string;
  status: StepStatus;
  startedAt?: string;
  finishedAt?: string;
  artifactId?: string;
}

/** 经群内协商产生、待人类拍板的协作方案 */
export interface CollaborationPlan {
  version: number;
  summary: string;
  rationale: string;
  roles: RoleAssignment[];
  steps: WorkflowStep[];
  approved: boolean;
  approvedAt?: string;
}

/** 任务工作群实体 */
export interface Room {
  id: string;
  title: string;
  objective: string;
  workspaceDir: string;
  status: RoomStatus;
  memberIds: string[];
  facilitatorId?: string;
  currentStepIndex: number;
  plan?: CollaborationPlan;
  createdAt: string;
  updatedAt: string;
}

/** 创建任务群负载 */
export interface CreateRoomInput {
  title: string;
  objective: string;
  workspaceDir?: string;
  memberIds: string[];
  facilitatorId?: string;
  /** 创建后是否立即进入协商阶段 */
  autoStartNegotiation?: boolean;
}

/** 群消息类型 */
export type MessageKind =
  | 'text'
  | 'proposal'
  | 'plan_card'
  | 'step_start'
  | 'step_output'
  | 'status'
  | 'error';

/** 群聊消息 */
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

/** 群内沉淀的共享产物 */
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

/** 扫描发现的本机 CLI 候选项 */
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

/** WebSocket 服务端实时推送事件 */
export type ServerEvent =
  | { type: 'room:updated'; room: Room }
  | { type: 'room:deleted'; roomId: string }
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
  | { type: 'agent:updated'; agent: AgentConfig }
  | { type: 'agent:deleted'; agentId: string }
  | { type: 'error'; roomId?: string; message: string };

/** 供前端与后端通用的 JSON 提取辅助：从可能带 Markdown 代码块的文本中提取首个 JSON 对象 */
export function extractJsonObject<T = Record<string, unknown>>(raw: string): T | null {
  const trimmed = raw.trim();
  // 1. 优先尝试提取 ```json ... ``` 代码块
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    try {
      return JSON.parse(fenced[1].trim()) as T;
    } catch {
      // 继续回退解析
    }
  }
  // 2. 尝试提取最外层 { ... }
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
