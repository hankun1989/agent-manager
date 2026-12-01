import {
  extractJsonObject,
  type AgentConfig,
  type ArtifactItem,
  type AttachmentItem,
  type ChatMessage,
  type CollaborationPlan,
  type MemoryEntry,
  type ReviewVerdict,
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

/** 统一根据房间 syncMemory 开关组装共享记忆注入块（或注入显式“禁止改动 STATE.md”指令） */
export function formatRoomMemoryPolicyBlock(
  room: Room,
  memories: MemoryEntry[] = [],
  sharedStateMd?: string,
): string {
  if (room.syncMemory === false) {
    return `\n【记忆同步开关：已关闭（用户指定本次不同步记忆）】\n本次任务处于“不同步记忆”模式：请绝对不要创建、修改或写入 \`docs/memory/STATE.md\` 或任何跨会话记忆文件（本条为当前任务用户的显式覆盖指令，优先级高于本机全局默认记忆同步规则）。\n`;
  }
  const sharedBlock = sharedStateMd?.trim()
    ? `\n【项目共享记忆 docs/memory/STATE.md（与 Codex / Antigravity / T3 Code 实时互通）】\n${sharedStateMd
        .trim()
        .slice(0, 3600)}\n`
    : '';
  return `${sharedBlock}${formatWorkspaceMemories(memories)}`;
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
 * 协商第 1 轮提示词：成员结合真实工作区目录快照、自身能力与本次任务特点，自荐角色并给出分工建议
 */
export function buildNegotiationRound1Prompt(params: {
  room: Room;
  self: AgentConfig;
  members: AgentConfig[];
  priorProposals: Array<{ senderName: string; content: string }>;
  userFeedback?: string;
  memories?: MemoryEntry[];
  sharedStateMd?: string;
  attachments?: AttachmentItem[];
  workspaceSnapshot?: string;
  skillsBlock?: string;
}): string {
  const {
    room,
    self,
    members,
    priorProposals,
    userFeedback,
    memories = [],
    sharedStateMd,
    attachments = [],
    workspaceSnapshot,
    skillsBlock = '',
  } = params;
  const priorSection =
    priorProposals.length > 0
      ? `\n【前面同事已经发出的分工建议】\n${priorProposals
          .map((p) => `- ${p.senderName}：\n${p.content}`)
          .join('\n\n')}\n`
      : '';

  const snapshotSection = workspaceSnapshot
    ? `\n【工作区真实目录结构速览（由系统零开销提取，可直接据此拆解模块）】\n${workspaceSnapshot}\n`
    : '';

  const feedbackSection = userFeedback
    ? `\n【用户刚刚补充的调整意见（最高优先级）】\n${userFeedback}\n`
    : '';
  const memorySection = formatRoomMemoryPolicyBlock(room, memories, sharedStateMd);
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
${snapshotSection}${attachmentSection}${skillsBlock}${memorySection}
【本群全部成员与能力画像】
${formatMemberDirectory(members)}
${priorSection}${feedbackSection}
请你结合自己的能力画像、上方工作区结构与任务性质，**无需额外执行耗时扫描命令，直接快速响应**，用**简洁自然的中文（控制在 160 字以内）**发言：
1. 你最适合承担哪一环、需要只读还是可写权限、产出什么可验证交付物？
2. 你建议其他同事怎样互补配合（谁先谁后、哪些只读分析步骤可并行、谁负责交叉审查）？`;
}

/**
 * 协商第 1.5 轮（交叉互评与分歧收敛）：由另一位核心成员审视首轮各方自荐，消除职责重叠或漏项
 */
export function buildNegotiationCritiquePrompt(params: {
  room: Room;
  critic: AgentConfig;
  facilitator: AgentConfig;
  members: AgentConfig[];
  proposals: Array<{ senderName: string; content: string }>;
  userFeedback?: string;
}): string {
  const { room, critic, facilitator, members, proposals, userFeedback } = params;
  const proposalsText = proposals
    .map((p) => `- **${p.senderName}**：${p.content.replace(/\s+/g, ' ').slice(0, 360)}`)
    .join('\n');
  const feedbackSection = userFeedback ? `\n【用户意见】${userFeedback}\n` : '';

  return `你是工作群成员 **${critic.name}**。当前仍处于**只读协商阶段**（严禁修改文件或执行写命令）。
刚才全群 ${members.length} 位同事已完成首轮自荐发言，接下来将由 **${facilitator.name}** 整理最终分工卡片。

【任务目标】${room.title} — ${room.objective}
${feedbackSection}
【首轮全员自荐发言】
${proposalsText}

请你站在**交叉互评与协作收敛**角度，用**精炼中文（120 字以内，不要执行工具命令）**快速给出校准意见：
1. 各方自荐是否有职责重叠、权限冲突或关键遗漏环节？
2. 给出最合理的收敛建议（谁主写、谁只读并行、谁做关键代码/结果审查）。`;
}

/**
 * 协商第 2 轮提示词：由议程整理员将首轮自荐 + 交叉互评收敛为结构化《角色与流程草案》JSON
 */
export function buildNegotiationPlanPrompt(params: {
  room: Room;
  facilitator: AgentConfig;
  members: AgentConfig[];
  proposals: Array<{ senderName: string; content: string }>;
  critiqueNote?: { senderName: string; content: string };
  userFeedback?: string;
  previousPlan?: CollaborationPlan;
  workspaceSnapshot?: string;
  skillsBlock?: string;
  fastMode?: boolean;
  memories?: MemoryEntry[];
  sharedStateMd?: string;
  attachments?: AttachmentItem[];
}): string {
  const {
    room,
    facilitator,
    members,
    proposals,
    critiqueNote,
    userFeedback,
    previousPlan,
    workspaceSnapshot,
    skillsBlock = '',
    fastMode = false,
    memories = [],
    sharedStateMd,
    attachments = [],
  } = params;

  const proposalsText =
    proposals.length > 0
      ? `\n【本轮群内讨论记录】\n${proposals
          .map((p) => `### ${p.senderName} 的自荐发言\n${p.content}`)
          .join('\n\n')}\n`
      : '';

  const critiqueSection = critiqueNote
    ? `\n【交叉互评与分歧校准（${critiqueNote.senderName}）】\n${critiqueNote.content}\n`
    : '';

  const snapshotSection = workspaceSnapshot
    ? `\n【工作区顶层结构速览】\n${workspaceSnapshot}\n`
    : '';

  const memorySection = fastMode
    ? formatRoomMemoryPolicyBlock(room, memories, sharedStateMd)
    : '';
  const attachmentSection = fastMode ? formatAttachmentsBlock(attachments) : '';

  const prevPlanText = previousPlan
    ? `\n【上一版分工草案（供参考修订）】\n${JSON.stringify(previousPlan, null, 2)}\n`
    : '';

  const feedbackText = userFeedback
    ? `\n【用户最新修改意见（必须严格采纳）】\n${userFeedback}\n`
    : '';

  const modeIntro = fastMode
    ? `你是本工作群指定的**极速方案主控 ${facilitator.name}**。用户开启了「极速分工模式（跳过开场自荐与互评）」，当前为**只读规划阶段**，严禁改动本地文件。
请直接结合以下任务需求、工作区结构与全体成员能力画像，一步输出精炼、高效的《角色分工与执行流程草案》，提交给用户拍板。`
    : `你是本工作群的议程整理员 **${facilitator.name}**。当前仍处于**只读协商阶段**，严禁改动本地文件。
请综合以下任务需求、工作区结构、全员能力画像、首轮自荐与交叉互评，输出一份最终的《角色分工与执行流程草案》，提交给用户拍板。`;

  const stepRule = fastMode
    ? '2. 【极速精简原则】steps 尽量精炼控制在 2~3 个核心环节，避免冗余拆分；仅对真正改动核心代码/落盘的关键环节配置 reviewerAgentId 做交叉审查，其余轻量环节无需挂审查员以节省 Token 与时间。'
    : '2. steps 保持精炼高效，控制在 2~5 个核心环节之间；若前两个环节均为独立只读调研/方案设计，可将它们的 dependsOnOrders 置为 [] 以便系统并行加速执行；后续依赖前序产出的步骤填入前置步骤序号（如 [1, 2]）。';

  return `${modeIntro}

【任务标题】${room.title}
【任务需求】${room.objective}
【工作目录】${room.workspaceDir || '（尚未绑定本地代码目录：在用户绑定目录前，所有步骤都将以只读安全模式运行；若本任务需要真实修改本地项目文件，请在 consensusNotes 中提醒用户拍板前点击「绑定工作目录」）'}
${snapshotSection}${attachmentSection}${skillsBlock}${memorySection}
【本群成员清单（请严格使用下方精确的 agentId）】
${formatMemberDirectory(members)}
${proposalsText}${critiqueSection}${prevPlanText}${feedbackText}
请**只输出一个合法的 JSON 对象**（可用 \`\`\`json 代码块包裹），不要附加其他解释文字，字段必须严格符合如下结构：
\`\`\`json
{
  "summary": "一句话总结本次协作策略",
  "rationale": "简述为什么这样分配角色与先后顺序",
  "consensusNotes": "一句话说明群内互评达成的共识、并行安排或权限边界",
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
      "dependsOnOrders": [],
      "expectedDeliverable": "该环节的明确交付物"
    }
  ]
}
\`\`\`

规则约束：
1. roles 必须覆盖全部 ${members.length} 位进群成员，每人一个最契合本次任务的动态角色。
${stepRule}
3. 只有真正需要写代码/落盘且成员具备 canEditFiles 能力的角色才给 workspace_write，其余规划/调研/审查角色保持 read_only。`;
}

interface RawPlanPayload {
  summary?: string;
  rationale?: string;
  consensusNotes?: string;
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
    writeAccess?: string;
    dependsOnOrders?: number[];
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
        roleTitle: String(r.roleTitle ?? '协作成员').trim(),
        responsibilities: String(r.responsibilities ?? member.capabilities.summary).trim(),
        writeAccess:
          r.writeAccess === 'workspace_write' && member.capabilities.canEditFiles
            ? 'workspace_write'
            : 'read_only',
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
      const order = idx + 1;
      const rawDeps = Array.isArray(s.dependsOnOrders)
        ? s.dependsOnOrders
            .map((n) => Number(n))
            .filter((n) => Number.isInteger(n) && n >= 1 && n < order)
        : undefined;
      const stepWriteAccess =
        s.writeAccess === 'read_only'
          ? 'read_only'
          : s.writeAccess === 'workspace_write' && assignee.capabilities.canEditFiles
            ? 'workspace_write'
            : undefined;
      steps.push({
        id: `step_${nanoid(6)}`,
        order,
        title: String(s.title ?? `执行环节 ${order}`).trim(),
        description: String(s.description ?? room.objective).trim(),
        assigneeAgentId: assignee.id,
        reviewerAgentId: reviewer && reviewer.id !== assignee.id ? reviewer.id : undefined,
        writeAccess: stepWriteAccess,
        dependsOnOrders: rawDeps,
        expectedDeliverable: String(s.expectedDeliverable ?? '阶段性总结与交付结果').trim(),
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
    summary: String(
      parsed?.summary ?? `由 ${members.map((m) => m.name).join('、')} 按角色协同推进「${room.title}」`,
    ).trim(),
    rationale: String(parsed?.rationale ?? '综合各位成员在本任务中的能力画像与群内协商意见制定。').trim(),
    consensusNotes: parsed?.consensusNotes ? String(parsed.consensusNotes).trim() : undefined,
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
  accessMode: 'read_only' | 'workspace_write';
  requestedWrite?: boolean;
  priorArtifacts: ArtifactItem[];
  recentUserNotes: ChatMessage[];
  memories?: MemoryEntry[];
  sharedStateMd?: string;
  attachments?: AttachmentItem[];
  skillsBlock?: string;
  reworkFeedback?: { reviewerName: string; reviewContent: string; mustFix?: string[] };
}): string {
  const {
    room,
    agent,
    role,
    step,
    plan,
    accessMode,
    requestedWrite = false,
    priorArtifacts,
    recentUserNotes,
    memories = [],
    sharedStateMd,
    attachments = [],
    skillsBlock = '',
    reworkFeedback,
  } = params;
  const effectiveDir = room.worktreePath || room.workspaceDir;
  const writeInstruction =
    accessMode === 'workspace_write' && effectiveDir
      ? `你可以在工作目录 \`${effectiveDir}\`${
          room.worktreeBranch ? `（独立 Git Worktree 分支 \`${room.worktreeBranch}\`，与主分支物理隔离）` : ''
        } 中直接读取、修改或创建必要文件并运行验证命令。`
      : requestedWrite && !effectiveDir
        ? '本环节原本规划为可写，但**当前任务群尚未绑定本地工作目录**，系统已自动降级为**只读安全模式**。请勿尝试越权修改本地文件，请直接输出完整、可直接应用的补丁/修改方案，并在结尾简要提示用户点击群顶部「绑定工作目录」后重跑即可自动落盘。'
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
  const reworkSection = reworkFeedback
    ? `\n【重要：审查员 ${reworkFeedback.reviewerName} 提出了返工修改要求，请逐条修复并验证】\n${
        reworkFeedback.mustFix?.length
          ? `必改清单：\n${reworkFeedback.mustFix.map((item, i) => `${i + 1}. ${item}`).join('\n')}\n\n`
          : ''
      }审查详情：\n${reworkFeedback.reviewContent.slice(0, 3000)}\n`
    : '';
  const memorySection = formatRoomMemoryPolicyBlock(room, memories, sharedStateMd);
  const attachmentSection = formatAttachmentsBlock(attachments);

  return `你现在处于「Agent Manager (AM)」项目工作群的**正式执行阶段**。

【你的锁定身份】
- 成员：${agent.name}
- 本任务角色：**${role?.roleTitle ?? '执行成员'}**
- 核心职责：${role?.responsibilities ?? agent.capabilities.summary}
- 权限策略：${writeInstruction}

【总任务目标】
${room.title} — ${room.objective}
${attachmentSection}${skillsBlock}${memorySection}
【当前轮到你负责的环节（第 ${step.order}/${plan.steps.length} 步）】
- 环节名称：${step.title}
- 具体要求：${step.description}
- 预期交付物：${step.expectedDeliverable}
${reworkSection}${userNotesText}
【前序环节已沉淀的产物】
${artifactsText}

请用中文直接完成本环节工作，并在结尾给出清晰的**交付摘要**（如果是代码改动，请列出关键改动文件与验证结果），方便下一环节同事或用户验收。`;
}

/**
 * 步骤审查提示词：同时注入负责人交付摘要与工作区真实 Git Diff，要求输出可读评价 + 结构化裁决
 */
export function buildStepReviewPrompt(params: {
  room: Room;
  reviewer: AgentConfig;
  reviewerRole?: RoleAssignment;
  step: WorkflowStep;
  assigneeName: string;
  executionAccessMode: 'read_only' | 'workspace_write';
  requestedWrite?: boolean;
  deliverableContent: string;
  gitDiffSummary?: string;
  skillsBlock?: string;
}): string {
  const {
    room,
    reviewer,
    reviewerRole,
    step,
    assigneeName,
    executionAccessMode,
    requestedWrite = false,
    deliverableContent,
    gitDiffSummary,
    skillsBlock = '',
  } = params;
  const effectiveDir = room.worktreePath || room.workspaceDir;
  const executionEnvNote =
    executionAccessMode === 'workspace_write' && effectiveDir
      ? `本环节系统已授予 ${assigneeName} **可写工作区权限**（目录：\`${effectiveDir}\`），应重点核对工作区真实改动、验证结果与预期交付物是否一致。`
      : requestedWrite && !effectiveDir
        ? `【重要环境事实】当前任务群**尚未绑定本地工作目录**，系统安全门禁已强制将 ${assigneeName} 限制在**只读模式**，因此其无法直接写入本地磁盘属于系统约束而非执行失职。请先评估其交付方案/补丁质量；若本步骤必须真实落盘并运行验证才能放行，再标记为 \`blocked\` 并在 \`mustFix\` 中明确写明「需先为本群绑定本地工作目录后再重跑落盘」。`
        : `【重要环境事实】本环节系统以**只读模式**运行（不需要修改磁盘文件），请聚焦交付内容本身的完整性、准确性与可执行性进行审查，不要以“未改动本地文件”为由判为 \`blocked\`。`;
  const diffBlock = gitDiffSummary
    ? `\n【工作区真实 Git 代码变更快照（请与负责人的汇报交叉核对）】\n${gitDiffSummary}\n`
    : '';

  return `你是本工作群的 **${reviewer.name}**（角色：${reviewerRole?.roleTitle ?? '质量审查员'}）。当前为**只读审查环节**，请不要改动文件。

同事 **${assigneeName}** 刚刚提交了第 ${step.order} 步「${step.title}」。
总任务目标：${room.objective}
本环节预期交付物：${step.expectedDeliverable}
${executionEnvNote}
${skillsBlock}
【${assigneeName} 的交付说明】
${deliverableContent.slice(0, 5500)}
${diffBlock}
请先用简明清晰的中文（≤280 字）输出审查意见（是否达标、关键风险或亮点），并在**消息最末尾**附带如下 JSON 裁决块（verdict 取值为 "pass" 通过、"request_changes" 需返工修改、"blocked" 存在严重阻塞）：
\`\`\`json
{"verdict": "pass", "mustFix": []}
\`\`\``;
}

/** 从审查员回复中提取结构化裁决（未输出 JSON 时对无明显拒绝语义的回复兼容为 pass） */
export function parseReviewDecision(raw: string): { verdict: ReviewVerdict; mustFix: string[] } {
  const parsed = extractJsonObject<{ verdict?: string; mustFix?: unknown }>(raw);
  const v = String(parsed?.verdict ?? '').trim().toLowerCase();
  const mustFix = Array.isArray(parsed?.mustFix)
    ? parsed.mustFix.map((x) => String(x).trim()).filter(Boolean)
    : [];
  if (v === 'request_changes' || v === 'changes_requested' || v === 'rework') {
    return { verdict: 'request_changes', mustFix };
  }
  if (v === 'blocked' || v === 'reject' || v === 'failed') {
    return { verdict: 'blocked', mustFix };
  }
  return { verdict: 'pass', mustFix };
}

/**
 * 群内后续对话 / @提及 直接干活与回复提示词（延续首次商定好的分工角色，不再重复讨论分工草案）
 */
export function buildMentionReplyPrompt(params: {
  room: Room;
  agent: AgentConfig;
  role?: RoleAssignment;
  accessMode: 'read_only' | 'workspace_write';
  recentMessages: ChatMessage[];
  recentArtifacts?: ArtifactItem[];
  userMessage: string;
  attachments?: AttachmentItem[];
  memories?: MemoryEntry[];
  sharedStateMd?: string;
  skillsBlock?: string;
}): string {
  const {
    room,
    agent,
    role,
    accessMode,
    recentMessages,
    recentArtifacts = [],
    userMessage,
    attachments = [],
    memories = [],
    sharedStateMd,
    skillsBlock = '',
  } = params;
  const history = recentMessages
    .slice(-10)
    .map((m) => `[${m.senderName}${m.roleBadge ? ` · ${m.roleBadge}` : ''}]：${m.content.slice(0, 700)}`)
    .join('\n');
  const artSnippet =
    recentArtifacts.length > 0
      ? `\n【本群既有阶段交付摘要】\n${recentArtifacts
          .slice(-3)
          .map((a) => `- ${a.title}（${a.authorName}）：${a.content.replace(/\s+/g, ' ').slice(0, 220)}`)
          .join('\n')}\n`
      : '';
  const memorySection = formatRoomMemoryPolicyBlock(room, memories, sharedStateMd);
  const attachmentSection = formatAttachmentsBlock(attachments);
  const permGuide =
    accessMode === 'workspace_write'
      ? '你当前拥有**工作区读写与执行权限（workspace_write）**。本群已完成前期角色分工，**请勿重新讨论分工流程**；若用户让你修改代码、补充功能或排查修复问题，请直接在工作目录动手完成修改与验证，并用简洁中文汇报结果。'
      : '你当前处于**只读模式（read_only）**。本群无需重新讨论分工草案，请结合工作区文件、上下文与参考资料，直接用中文解答、分析或审查用户的诉求。';

  return `你是「Agent Manager (AM)」工作群成员 **${agent.name}**${
    role ? `（本群既定角色：${role.roleTitle}）` : ''
  }。
任务目标：${room.title} — ${room.objective}
工作目录：${room.worktreePath || room.workspaceDir || '无'}
权限与行动准则：${permGuide}
${skillsBlock}${memorySection}${artSnippet}${attachmentSection}
【最近群聊上下文】
${history}

【用户最新指令 / 提问】
${userMessage}

请直接执行或回应用户：`;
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
