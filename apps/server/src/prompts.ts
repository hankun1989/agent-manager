import {
  extractJsonObject,
  type AgentConfig,
  type ArtifactItem,
  type AttachmentItem,
  type ChatMessage,
  type CollaborationPlan,
  type MemoryEntry,
  type RoleAssignment,
  type Room,
  type WorkflowStep,
} from '@am/shared';
import { nanoid } from 'nanoid';

/** 格式化用户附加的文件/照片/表格/文件夹或本地路径引用，注入到 CLI 上下文中 */
export function formatAttachmentsBlock(attachments?: AttachmentItem[]): string {
  if (!attachments || attachments.length === 0) return '';
  const kindLabel: Record<AttachmentItem['kind'], string> = {
    image: '照片/图片',
    spreadsheet: '表格文件',
    folder: '本地文件夹',
    file: '文件',
  };
  const lines = attachments.map((a, idx) => {
    const base = `${idx + 1}. [${kindLabel[a.kind]}] **${a.name}** — 本机绝对路径：\`${a.storedPath}\``;
    if (a.kind === 'folder') {
      const sample = a.sampleFiles?.length ? `\n   - 内含约 ${a.fileCount ?? a.sampleFiles.length} 个文件，示例：${a.sampleFiles.slice(0, 10).join(', ')}` : '';
      return `${base}${sample}`;
    }
    if (a.textSnippet) {
      return `${base}\n   - 内容摘要：\n\`\`\`\n${a.textSnippet.slice(0, 1500)}\n\`\`\``;
    }
    return base;
  });
  return `\n【用户附带的参考文件 / 照片 / 表格 / 文件夹（可直接按路径读取）】\n${lines.join('\n')}\n`;
}

/** 格式化跨任务长期记忆清单（优先置顶与最近沉淀，最多注入 8 条，控制上下文精炼） */
export function formatWorkspaceMemories(memories: MemoryEntry[]): string {
  if (memories.length === 0) return '';
  const selected = memories.slice(0, 8);
  const categoryLabel: Record<MemoryEntry['category'], string> = {
    preference: '团队偏好',
    architecture: '架构约定',
    lesson: '历史复盘',
    context: '背景知识',
  };
  return `\n【工作区跨任务长期记忆（请务必遵守与复用）】\n${selected
    .map(
      (m, i) =>
        `${i + 1}. [${categoryLabel[m.category]}${m.pinned ? '·置顶' : ''}] ${m.title}：${m.content.slice(0, 320)}`,
    )
    .join('\n')}\n`;
}

/** 格式化群成员能力清单，供群内协商分工参考 */
export function formatMemberDirectory(members: AgentConfig[]): string {
  return members
    .map(
      (m, idx) =>
        `${idx + 1}. ${m.name} (id="${m.id}", slug="@${m.slug}", 协议=${m.protocol.toUpperCase()}, 档位=${m.capabilities.speedTier}, 可改文件=${m.capabilities.canEditFiles ? '是' : '否'})\n   - 简介：${m.capabilities.summary}\n   - 擅长：${m.capabilities.strengths.join('、')}`,
    )
    .join('\n');
}

/**
 * 协商第 1 轮提示词：成员根据自身能力与本次任务特点，自荐角色并给出分工建议
 */
export function buildNegotiationRound1Prompt(params: {
  room: Room;
  self: AgentConfig;
  members: AgentConfig[];
  priorProposals: Array<{ senderName: string; content: string }>;
  userFeedback?: string;
  memories?: MemoryEntry[];
  attachments?: AttachmentItem[];
}): string {
  const { room, self, members, priorProposals, userFeedback, memories = [], attachments = [] } = params;
  const priorSection =
    priorProposals.length > 0
      ? `\n【前面同事已经发出的分工建议】\n${priorProposals
          .map((p) => `- ${p.senderName}：\n${p.content}`)
          .join('\n\n')}\n`
      : '\n（你是本轮首位发言的成员）\n';

  const feedbackSection = userFeedback
    ? `\n【用户刚刚补充的调整意见（最高优先级）】\n${userFeedback}\n`
    : '';
  const memorySection = formatWorkspaceMemories(memories);
  const attachmentSection = formatAttachmentsBlock(attachments);

  return `你现在身处「Agent Manager (AM)」多智能体项目工作群中。
你的身份是：**${self.name}**（id="${self.id}"，slug="@${self.slug}"）。
重要安全规则：当前处于**分工协商阶段（只读）**，请绝对不要修改、创建任何本地文件，也不要执行写操作命令，只需参与群内分工讨论。

【任务标题】
${room.title}

【用户发布的任务需求】
${room.objective}

【工作目录】
${room.worktreePath ? `${room.worktreePath}（独立 Git Worktree 分支 ${room.worktreeBranch}）` : room.workspaceDir || '（未绑定代码目录，纯方案/内容协作模式）'}
${attachmentSection}${memorySection}
【本群全部成员与能力画像】
${formatMemberDirectory(members)}
${priorSection}${feedbackSection}
请你结合自己的能力特点与本次任务性质，**无需扫描目录或执行任何工具命令，直接快速响应**，用**简洁自然的中文（控制在 150 字以内）**发言：
1. 你最适合在这次任务里担任什么角色、负责哪一环？
2. 你建议其他同事分别担任什么角色？谁先干、谁后干、谁做审查？`;
}

/**
 * 协商第 2 轮提示词：由议程整理员将群聊讨论收敛为结构化《角色与流程草案》JSON
 */
export function buildNegotiationPlanPrompt(params: {
  room: Room;
  facilitator: AgentConfig;
  members: AgentConfig[];
  proposals: Array<{ senderName: string; content: string }>;
  userFeedback?: string;
  previousPlan?: CollaborationPlan;
}): string {
  const { room, facilitator, members, proposals, userFeedback, previousPlan } = params;

  const proposalsText = proposals
    .map((p) => `### ${p.senderName} 的发言\n${p.content}`)
    .join('\n\n');

  const prevPlanText = previousPlan
    ? `\n【上一版分工草案（供参考修订）】\n${JSON.stringify(previousPlan, null, 2)}\n`
    : '';

  const feedbackText = userFeedback
    ? `\n【用户最新修改意见（必须严格采纳）】\n${userFeedback}\n`
    : '';

  return `你是本工作群的议程整理员 **${facilitator.name}**。当前仍处于**只读协商阶段**，严禁改动本地文件。
请综合以下任务需求、全员能力画像和群内讨论，输出一份最终的《角色分工与执行流程草案》，提交给用户拍板。

【任务标题】${room.title}
【任务需求】${room.objective}
【工作目录】${room.workspaceDir || '（无代码目录）'}

【本群成员清单（请严格使用下方精确的 agentId）】
${formatMemberDirectory(members)}

【本轮群内讨论记录】
${proposalsText}
${prevPlanText}${feedbackText}
请**只输出一个合法的 JSON 对象**（可用 \`\`\`json 代码块包裹），不要附加其他解释文字，字段必须严格符合如下结构：
\`\`\`json
{
  "summary": "一句话总结本次协作策略",
  "rationale": "简述为什么这样分配角色与先后顺序",
  "roles": [
    {
      "agentId": "必须严格匹配上方清单中的 id",
      "agentName": "对应成员名称",
      "roleTitle": "为本次任务定制的角色名称（如 架构规划师 / 核心实现工程师 / 质量审查员）",
      "responsibilities": "该成员在本任务中的具体职责（1~2 句话）",
      "writeAccess": "read_only 或 workspace_write"
    }
  ],
  "steps": [
    {
      "title": "环节标题（4~12字）",
      "description": "该环节需要完成的具体工作说明",
      "assigneeAgentId": "负责该环节的 agentId",
      "reviewerAgentId": "可选：负责审查该环节的另一个 agentId（如不需要则省略或置空字符串）",
      "expectedDeliverable": "该环节的明确交付物"
    }
  ]
}
\`\`\`

规则约束：
1. roles 必须覆盖全部 ${members.length} 位进群成员，每人一个最契合本次任务的动态角色。
2. steps 保持精炼高效，控制在 2~5 个核心环节之间，形成清晰流水线。
3. 同一时间只有真正需要写代码/落盘的环节才给 workspace_write，其余规划/调研/审查角色保持 read_only。`;
}

interface RawPlanPayload {
  summary?: string;
  rationale?: string;
  roles?: Array<{
    agentId?: string;
    agentName?: string;
    roleTitle?: string;
    responsibilities?: string;
    writeAccess?: string;
  }>;
  steps?: Array<{
    title?: string;
    description?: string;
    assigneeAgentId?: string;
    reviewerAgentId?: string;
    expectedDeliverable?: string;
  }>;
}

/**
 * 解析并规范化 LLM 生成的分工草案；如果输出不完整则自动修复兜底，确保拍板卡片 100% 可用
 */
export function normalizeOrFallbackPlan(
  rawText: string,
  members: AgentConfig[],
  room: Room,
  version: number,
): CollaborationPlan {
  const parsed = extractJsonObject<RawPlanPayload>(rawText);
  const memberById = new Map(members.map((m) => [m.id, m]));
  const memberByName = new Map(members.map((m) => [m.name.toLowerCase(), m]));
  const memberBySlug = new Map(members.map((m) => [m.slug.toLowerCase(), m]));

  const resolveMember = (idOrName?: string): AgentConfig | undefined => {
    if (!idOrName) return undefined;
    const key = idOrName.trim();
    return (
      memberById.get(key) ??
      memberBySlug.get(key.replace(/^@/, '').toLowerCase()) ??
      memberByName.get(key.toLowerCase())
    );
  };

  const roles: RoleAssignment[] = [];
  const coveredIds = new Set<string>();

  if (Array.isArray(parsed?.roles)) {
    for (const r of parsed.roles) {
      const member = resolveMember(r.agentId) ?? resolveMember(r.agentName);
      if (!member || coveredIds.has(member.id)) continue;
      coveredIds.add(member.id);
      roles.push({
        agentId: member.id,
        agentName: member.name,
        roleTitle: (r.roleTitle ?? '协作成员').trim(),
        responsibilities: (r.responsibilities ?? member.capabilities.summary).trim(),
        writeAccess: r.writeAccess === 'workspace_write' ? 'workspace_write' : 'read_only',
      });
    }
  }

  // 补齐未被草案覆盖到的群成员
  for (const m of members) {
    if (coveredIds.has(m.id)) continue;
    coveredIds.add(m.id);
    roles.push({
      agentId: m.id,
      agentName: m.name,
      roleTitle: roles.length === 0 ? '主控与方案设计' : '实现与质量审查',
      responsibilities: m.capabilities.summary,
      writeAccess: m.capabilities.canEditFiles && room.workspaceDir ? 'workspace_write' : 'read_only',
    });
  }

  const steps: WorkflowStep[] = [];
  if (Array.isArray(parsed?.steps)) {
    parsed.steps.forEach((s, idx) => {
      const assignee = resolveMember(s.assigneeAgentId) ?? members[idx % members.length];
      if (!assignee) return;
      const reviewer = resolveMember(s.reviewerAgentId);
      steps.push({
        id: `step_${nanoid(6)}`,
        order: idx + 1,
        title: (s.title ?? `执行环节 ${idx + 1}`).trim(),
        description: (s.description ?? room.objective).trim(),
        assigneeAgentId: assignee.id,
        reviewerAgentId: reviewer && reviewer.id !== assignee.id ? reviewer.id : undefined,
        expectedDeliverable: (s.expectedDeliverable ?? '阶段性总结与交付结果').trim(),
        status: 'pending',
      });
    });
  }

  // 若未能解析出有效步骤，按成员能力自动生成稳妥的默认 2~3 步流水线
  if (steps.length === 0 && members.length > 0) {
    const first = members[0];
    const second = members[1] ?? first;
    steps.push(
      {
        id: `step_${nanoid(6)}`,
        order: 1,
        title: '需求拆解与方案设计',
        description: `基于任务目标制定清晰的实施方案与接口/结构边界：${room.objective}`,
        assigneeAgentId: first.id,
        expectedDeliverable: '结构化实施方案文档',
        status: 'pending',
      },
      {
        id: `step_${nanoid(6)}`,
        order: 2,
        title: '核心交付与实施',
        description: '依据第一阶段方案完成核心代码编写或内容产出，并进行自测验证。',
        assigneeAgentId: second.id,
        reviewerAgentId: members.length > 1 ? first.id : undefined,
        expectedDeliverable: '可验证的完整交付成果',
        status: 'pending',
      },
    );
  }

  return {
    version,
    summary: (parsed?.summary ?? `由 ${members.map((m) => m.name).join('、')} 按角色协同推进「${room.title}」`).trim(),
    rationale: (parsed?.rationale ?? '综合各位成员在本任务中的能力画像与群内协商意见制定。').trim(),
    roles,
    steps,
    approved: false,
  };
}

/**
 * 执行阶段提示词：给当前环节负责人注入已锁定角色、权限和前序交付物
 */
export function buildStepExecutionPrompt(params: {
  room: Room;
  agent: AgentConfig;
  role?: RoleAssignment;
  step: WorkflowStep;
  plan: CollaborationPlan;
  priorArtifacts: ArtifactItem[];
  recentUserNotes: ChatMessage[];
  memories?: MemoryEntry[];
  attachments?: AttachmentItem[];
}): string {
  const { room, agent, role, step, plan, priorArtifacts, recentUserNotes, memories = [], attachments = [] } = params;
  const effectiveDir = room.worktreePath || room.workspaceDir;
  const writeInstruction =
    role?.writeAccess === 'workspace_write' && effectiveDir
      ? `你可以在工作目录 \`${effectiveDir}\`${
          room.worktreeBranch ? `（独立 Git Worktree 分支 \`${room.worktreeBranch}\`，与主分支物理隔离）` : ''
        } 中直接读取、修改或创建必要文件并运行验证命令。`
      : '本环节你的权限为**只读模式**，请勿修改本地文件，直接输出清晰、可执行的 Markdown 方案/代码/报告即可。';

  const artifactsText =
    priorArtifacts.length > 0
      ? priorArtifacts
          .slice(-4)
          .map((a) => `### 产物：${a.title}（作者：${a.authorName}）\n${a.content.slice(0, 4000)}`)
          .join('\n\n')
      : '（这是首个执行环节，尚无前序产物）';

  const userNotesText =
    recentUserNotes.length > 0
      ? `\n【用户在群里的最新补充指示】\n${recentUserNotes.map((m) => `- ${m.content}`).join('\n')}\n`
      : '';
  const memorySection = formatWorkspaceMemories(memories);
  const attachmentSection = formatAttachmentsBlock(attachments);

  return `你现在处于「Agent Manager (AM)」项目工作群的**正式执行阶段**。

【你的锁定身份】
- 成员：${agent.name}
- 本任务角色：**${role?.roleTitle ?? '执行成员'}**
- 核心职责：${role?.responsibilities ?? agent.capabilities.summary}
- 权限策略：${writeInstruction}

【总任务目标】
${room.title} — ${room.objective}
${attachmentSection}${memorySection}
【当前轮到你负责的环节（第 ${step.order}/${plan.steps.length} 步）】
- 环节名称：${step.title}
- 具体要求：${step.description}
- 预期交付物：${step.expectedDeliverable}
${userNotesText}
【前序环节已沉淀的产物】
${artifactsText}

请用中文直接完成本环节工作，并在结尾给出清晰的**交付摘要**（如果是代码改动，请列出关键改动文件与验证结果），方便下一环节同事或用户验收。`;
}

/**
 * 步骤审查提示词：当环节配置了 reviewerAgentId 时自动触发只读交叉审查
 */
export function buildStepReviewPrompt(params: {
  room: Room;
  reviewer: AgentConfig;
  reviewerRole?: RoleAssignment;
  step: WorkflowStep;
  assigneeName: string;
  deliverableContent: string;
}): string {
  const { room, reviewer, reviewerRole, step, assigneeName, deliverableContent } = params;
  return `你是本工作群的 **${reviewer.name}**（角色：${reviewerRole?.roleTitle ?? '质量审查员'}）。当前为**只读审查环节**，请不要改动文件。

同事 **${assigneeName}** 刚刚完成了第 ${step.order} 步「${step.title}」。
总任务目标：${room.objective}

【${assigneeName} 的交付内容】
${deliverableContent.slice(0, 6000)}

请用简明清晰的中文（≤300 字）输出审查结论：
1. 是否达到本环节预期交付物要求（${step.expectedDeliverable}）？
2. 指出 1~3 个最关键的风险点、遗漏或改进建议（若无明显问题直接给出“通过”并说明亮点）。`;
}

/**
 * 群内 @提及 自由对话提示词
 */
export function buildMentionReplyPrompt(params: {
  room: Room;
  agent: AgentConfig;
  role?: RoleAssignment;
  recentMessages: ChatMessage[];
  userMessage: string;
  attachments?: AttachmentItem[];
}): string {
  const { room, agent, role, recentMessages, userMessage, attachments = [] } = params;
  const history = recentMessages
    .slice(-8)
    .map((m) => `[${m.senderName}${m.roleBadge ? ` · ${m.roleBadge}` : ''}]：${m.content.slice(0, 600)}`)
    .join('\n');
  const attachmentSection = formatAttachmentsBlock(attachments);

  return `你是「Agent Manager (AM)」工作群成员 **${agent.name}**${
    role ? `（当前角色：${role.roleTitle}）` : ''
  }。
任务目标：${room.title} — ${room.objective}
工作目录：${room.worktreePath || room.workspaceDir || '无'}
${attachmentSection}
【最近群聊上下文】
${history}

【用户刚刚 @你 说】
${userMessage}

请结合你的角色、上下文与附带文件/路径，用中文简洁、直接地回应用户。`;
}

/**
 * 「AI 帮配 AI」向导提示词：让已在线的主力 CLI 帮不会配置的同学生成新 CLI 适配器配置
 */
export function buildSetupAssistantPrompt(userDescription: string, helpSnippet?: string): string {
  return `你是 Agent Manager (AM) 的「CLI 适配器配置向导」。当前只需生成配置 JSON，**绝对不要修改任何本地文件**。
用户希望把一个本地命令行 AI 工具接入 AM（100% 纯 CLI 或 ACP 协议，不使用付费 API Key）。

【用户的描述】
${userDescription}

【用户提供的 --help 或命令文档（如有）】
${helpSnippet || '（未提供，请结合你对该 CLI 的了解合理推断，或使用标准参数占位符）'}

请你分析后，**只输出一个合法 JSON 对象**（不要额外解释）：
\`\`\`json
{
  "name": "显示名称",
  "slug": "小写短标识如 my-cli",
  "protocol": "cli 或 acp",
  "command": "可执行命令名或绝对路径",
  "args": ["非交互调用参数数组，可使用 {{cwd}} 和 {{prompt}} 占位符"],
  "promptMode": "arg 或 stdin 或 file 或 acp",
  "outputParser": "plain_text 或 codex_jsonl 或 muse_jsonl 或 acp_rpc",
  "readOnlyArgs": ["可选：只读沙箱参数"],
  "writeArgs": ["可选：写权限参数"],
  "avatarColor": "#06b6d4",
  "icon": "2字符缩写",
  "capabilities": {
    "summary": "一句话总结该工具擅长领域",
    "strengths": ["擅长标签1", "擅长标签2", "擅长标签3"],
    "canEditFiles": true,
    "canRunCommands": true,
    "speedTier": "fast 或 balanced 或 deep"
  }
}
\`\`\``;
}
