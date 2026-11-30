import { runAgent } from '@am/drivers';
import type {
  AgentConfig,
  ArtifactItem,
  AttachmentItem,
  ChatMessage,
  CollaborationPlan,
  MemoryEntry,
  Room,
  RoomActivityItem,
  RoomStatus,
} from '@am/shared';
import { nanoid } from 'nanoid';
import type { AmDatabase } from './db.js';
import type { EventHub } from './hub.js';
import {
  buildMentionReplyPrompt,
  buildNegotiationPlanPrompt,
  buildNegotiationRound1Prompt,
  buildStepExecutionPrompt,
  buildStepReviewPrompt,
  normalizeOrFallbackPlan,
} from './prompts.js';

function summarizeLiveDetail(rawText: string, fallback: string): string {
  const lines = rawText
    .split('\n')
    .map((l) => l.replace(/[*`#>]+/g, '').trim())
    .filter(Boolean);
  const last = lines[lines.length - 1];
  if (!last) return fallback;
  // 精简 /bin/zsh -lc "..." 包装，让执行的命令一眼可读
  const simplified = last.replace(/\/bin\/(?:z?sh|bash)\s+-l?c\s+['"]?(.*?)['"]?$/, '$1').trim();
  return simplified.length > 88 ? `${simplified.slice(0, 86)}…` : simplified;
}

/**
 * 群聊 4 阶段状态机编排引擎（Orchestrator）
 * 负责驱动：协商分工 -> 人类拍板门禁 -> 按步骤持麦执行 & 交叉审查 -> 实时流式推送与中止控制
 */
export class RoomOrchestrator {
  private controllers = new Map<string, AbortController>();
  private runningRooms = new Set<string>();
  private roomActivities = new Map<string, Map<string, RoomActivityItem>>();

  constructor(
    private db: AmDatabase,
    private hub: EventHub,
  ) {}

  isRunning(roomId: string): boolean {
    return this.runningRooms.has(roomId);
  }

  /** 获取某房间当前所有活跃成员的实时工作进度（供首屏渲染与断线重连恢复） */
  getRoomActivities(roomId: string): RoomActivityItem[] {
    const map = this.roomActivities.get(roomId);
    if (!map) return [];
    return Array.from(map.values());
  }

  private upsertActivity(item: RoomActivityItem) {
    let map = this.roomActivities.get(item.roomId);
    if (!map) {
      map = new Map();
      this.roomActivities.set(item.roomId, map);
    }
    map.set(item.key, item);
    this.hub.broadcast({
      type: 'room:activity',
      roomId: item.roomId,
      activities: Array.from(map.values()),
    });
  }

  private removeActivity(roomId: string, key: string) {
    const map = this.roomActivities.get(roomId);
    if (!map) return;
    map.delete(key);
    if (map.size === 0) this.roomActivities.delete(roomId);
    this.hub.broadcast({
      type: 'room:activity',
      roomId,
      activities: Array.from(map.values()),
    });
  }

  private getRoomMembers(room: Room): AgentConfig[] {
    const members: AgentConfig[] = [];
    for (const id of room.memberIds) {
      const a = this.db.getAgent(id);
      if (a) members.push(a);
    }
    return members;
  }

  /** 汇总本群用户历史附带过的文件/照片/表格/文件夹（按存储路径去重，取最近 12 项） */
  private collectRoomAttachments(roomId: string): AttachmentItem[] {
    const msgs = this.db.listMessages(roomId);
    const seen = new Map<string, AttachmentItem>();
    for (const m of msgs) {
      const list = m.metadata?.attachments as AttachmentItem[] | undefined;
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (item?.storedPath) seen.set(item.storedPath, item);
      }
    }
    return Array.from(seen.values()).slice(-12);
  }

  private updateRoomStatus(room: Room, patch: Partial<Room>): Room {
    const next: Room = {
      ...room,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.db.saveRoom(next);
    this.hub.broadcast({ type: 'room:updated', room: next });
    return next;
  }

  private postSystemMessage(
    room: Room,
    content: string,
    kind: ChatMessage['kind'] = 'status',
    metadata?: Record<string, unknown>,
  ): ChatMessage {
    const msg: ChatMessage = {
      id: `msg_${nanoid(10)}`,
      roomId: room.id,
      senderType: 'system',
      senderId: 'system',
      senderName: 'AM 群主持',
      phase: room.status,
      kind,
      content,
      metadata,
      createdAt: new Date().toISOString(),
    };
    this.db.saveMessage(msg);
    this.hub.broadcast({ type: 'message:created', message: msg });
    return msg;
  }

  /**
   * 统一调用单个 Agent，并在执行过程中将流式正文、思考过程与实时工作状态推送到群聊界面
   */
  private async invokeAgentToChat(params: {
    room: Room;
    agent: AgentConfig;
    prompt: string;
    accessMode: 'read_only' | 'workspace_write';
    kind: ChatMessage['kind'];
    roleBadge?: string;
    stageLabel?: string;
    signal: AbortSignal;
    silentDraft?: boolean;
    timeoutMs?: number;
    attachments?: AttachmentItem[];
  }): Promise<{ message?: ChatMessage; content: string; thinking: string }> {
    const {
      room,
      agent,
      prompt,
      accessMode,
      kind,
      roleBadge,
      stageLabel,
      signal,
      silentDraft,
      timeoutMs,
      attachments,
    } = params;

    const startedAtIso = new Date().toISOString();
    const startedMs = Date.now();
    const effectiveStage = stageLabel || roleBadge || '正在协作处理';
    const activityKey = `${agent.id}:${nanoid(6)}`;

    let msg: ChatMessage | undefined;
    if (!silentDraft) {
      msg = {
        id: `msg_${nanoid(10)}`,
        roomId: room.id,
        senderType: 'agent',
        senderId: agent.id,
        senderName: agent.name,
        roleBadge,
        phase: room.status,
        kind,
        content: '',
        thinking: '',
        metadata: {
          streaming: true,
          startedAt: startedAtIso,
          stageLabel: effectiveStage,
        },
        createdAt: startedAtIso,
      };
      this.db.saveMessage(msg);
      this.hub.broadcast({ type: 'message:created', message: msg });
    }

    this.upsertActivity({
      key: activityKey,
      roomId: room.id,
      agentId: agent.id,
      agentName: agent.name,
      roleBadge,
      stageLabel: effectiveStage,
      detail: '正在唤醒本机 CLI 进程并读取任务上下文…',
      messageId: msg?.id,
      startedAt: startedAtIso,
      updatedAt: startedAtIso,
    });

    let liveThinkingBuf = '';
    let liveContentBuf = '';
    let lastActivityBroadcastMs = 0;

    let res;
    try {
      res = await runAgent({
        agent,
        prompt,
        cwd: room.worktreePath || room.workspaceDir || process.cwd(),
        accessMode,
        attachments,
        timeoutMs,
        signal,
        onDelta: (delta) => {
          if (delta.thinkingDelta) liveThinkingBuf += delta.thinkingDelta;
          if (delta.contentDelta) liveContentBuf += delta.contentDelta;

          if (msg) {
            if (delta.contentDelta) msg.content += delta.contentDelta;
            if (delta.thinkingDelta) msg.thinking = (msg.thinking ?? '') + delta.thinkingDelta;
            this.hub.broadcast({
              type: 'message:delta',
              roomId: room.id,
              messageId: msg.id,
              contentDelta: delta.contentDelta,
              thinkingDelta: delta.thinkingDelta,
            });
          }

          const nowMs = Date.now();
          if (nowMs - lastActivityBroadcastMs >= 180) {
            lastActivityBroadcastMs = nowMs;
            const detail = delta.thinkingDelta
              ? summarizeLiveDetail(liveThinkingBuf, '正在思考与调用工具…')
              : summarizeLiveDetail(
                  liveContentBuf,
                  `正在输出回复内容（已生成 ${liveContentBuf.length} 字）…`,
                );
            this.upsertActivity({
              key: activityKey,
              roomId: room.id,
              agentId: agent.id,
              agentName: agent.name,
              roleBadge,
              stageLabel: effectiveStage,
              detail,
              messageId: msg?.id,
              startedAt: startedAtIso,
              updatedAt: new Date(nowMs).toISOString(),
            });
          }
        },
      });
    } catch (err) {
      this.removeActivity(room.id, activityKey);
      if (msg) {
        const errMsg = err instanceof Error ? err.message : String(err);
        msg.kind = 'error';
        msg.content = msg.content.trim()
          ? `${msg.content}\n\n> 调用中断：${errMsg}`
          : `调用未完成：${errMsg}`;
        msg.metadata = {
          ...(msg.metadata ?? {}),
          streaming: false,
          finishedAt: new Date().toISOString(),
          durationMs: Date.now() - startedMs,
        };
        this.db.saveMessage(msg);
        this.hub.broadcast({ type: 'message:completed', message: msg });
      }
      throw err;
    }

    this.removeActivity(room.id, activityKey);

    if (msg) {
      msg.content = res.content || msg.content || '（该成员未返回正文输出）';
      msg.thinking = res.thinking || msg.thinking || undefined;
      msg.metadata = {
        ...(msg.metadata ?? {}),
        streaming: false,
        finishedAt: new Date().toISOString(),
        durationMs: res.durationMs,
      };
      this.db.saveMessage(msg);
      this.hub.broadcast({ type: 'message:completed', message: msg });
    }

    // 记录本次 CLI / ACP 调用的真实或估算用量，并实时推送任务群最新用量统计
    this.db.saveUsageRecord({
      id: `usg_${nanoid(10)}`,
      roomId: room.id,
      agentId: agent.id,
      agentName: agent.name,
      phase: room.status,
      durationMs: res.durationMs,
      inputTokens: res.usage.inputTokens,
      outputTokens: res.usage.outputTokens,
      cachedInputTokens: res.usage.cachedInputTokens,
      exact: res.usage.exact,
      promptChars: prompt.length,
      outputChars: (res.content || '').length,
      createdAt: new Date().toISOString(),
    });
    const roomUsage = this.db.getRoomUsageSummary(room.id);
    this.hub.broadcast({ type: 'usage:updated', roomId: room.id, summary: roomUsage });

    return { message: msg, content: res.content, thinking: res.thinking };
  }

  /**
   * 阶段 2：启动或带用户意见重新启动「自主协商分工」
   */
  startNegotiation(roomId: string, userFeedback?: string, autoApprove = false): void {
    if (this.runningRooms.has(roomId)) {
      throw new Error('该工作群正在执行任务，请先暂停后再触发新的协商');
    }
    const room = this.db.getRoom(roomId);
    if (!room) throw new Error('任务群不存在');

    const members = this.getRoomMembers(room);
    if (members.length === 0) {
      throw new Error('群内没有可用成员，请先添加或启用本机 CLI 成员');
    }

    const controller = new AbortController();
    this.controllers.set(roomId, controller);
    this.runningRooms.add(roomId);

    void this.runNegotiationFlow(room, members, controller.signal, userFeedback, autoApprove).finally(
      () => {
        this.controllers.delete(roomId);
        this.runningRooms.delete(roomId);
      },
    );
  }

  private async runNegotiationFlow(
    initialRoom: Room,
    members: AgentConfig[],
    signal: AbortSignal,
    userFeedback?: string,
    autoApprove = false,
  ) {
    let room = this.updateRoomStatus(initialRoom, { status: 'negotiating' });
    const workspaceMemories = this.db.listMemories(room.workspaceDir || '__global__');
    const roomAttachments = this.collectRoomAttachments(room.id);

    try {
      this.postSystemMessage(
        room,
        userFeedback
          ? `收到你的调整意见，已召集 ${members.map((m) => m.name).join('、')} 按只读模式重新商量角色分工…`
          : `任务已发布！正在召集 **${members.map((m) => m.name).join('、')}**（共 ${members.length} 位成员${
              workspaceMemories.length > 0 ? `，已注入 ${Math.min(8, workspaceMemories.length)} 条工作区长期记忆` : ''
            }${roomAttachments.length > 0 ? `，附带 ${roomAttachments.length} 个参考文件/路径` : ''}）查看各自能力画像并商量分工方案（只读安全模式）…`,
      );

      // 第 1 轮：并行唤起全体成员同时自荐分工（大幅缩短群内等待时间，首字并行吐出！）
      const proposals: Array<{ senderName: string; agentId: string; durationMs: number; content: string }> = [];
      await Promise.all(
        members.map(async (member) => {
          if (signal.aborted) return;
          const startedAt = Date.now();
          try {
            const prompt = buildNegotiationRound1Prompt({
              room,
              self: member,
              members,
              priorProposals: [],
              userFeedback,
              memories: workspaceMemories,
              attachments: roomAttachments,
            });
            const res = await this.invokeAgentToChat({
              room,
              agent: member,
              prompt,
              accessMode: 'read_only',
              kind: 'proposal',
              roleBadge: '协商自荐中',
              stageLabel: '围炉协商 · 分析需求与自荐分工',
              signal,
              timeoutMs: 90_000,
              attachments: roomAttachments,
            });
            if (res.content.trim()) {
              proposals.push({
                senderName: member.name,
                agentId: member.id,
                durationMs: Date.now() - startedAt,
                content: res.content,
              });
            }
          } catch (err) {
            if (signal.aborted) return;
            const errText = err instanceof Error ? err.message : String(err);
            this.postSystemMessage(room, `${member.name} 在协商发言时遇到异常（已跳过继续）：${errText}`, 'error');
          }
        }),
      );

      if (signal.aborted) throw new Error('协商已暂停');

      // 第 2 轮：优先选第 1 轮实际回复最快的可用成员（或用户指定的 facilitator）快速汇总成草案
      const fastestSuccess = [...proposals].sort((a, b) => a.durationMs - b.durationMs)[0];
      const facilitator =
        (fastestSuccess && members.find((m) => m.id === fastestSuccess.agentId)) ??
        members.find((m) => m.id === room.facilitatorId) ??
        members[0];

      this.postSystemMessage(
        room,
        `第一轮讨论完成！正在由 **${facilitator.name}** 汇总各方意见，生成结构化《角色与流程草案》待你拍板…`,
      );

      let rawPlanOutput = '';
      try {
        const planPrompt = buildNegotiationPlanPrompt({
          room,
          facilitator,
          members,
          proposals,
          userFeedback,
          previousPlan: room.plan,
        });
        const planRes = await this.invokeAgentToChat({
          room,
          agent: facilitator,
          prompt: planPrompt,
          accessMode: 'read_only',
          kind: 'text',
          roleBadge: '议程整理',
          stageLabel: '议程汇总 · 生成结构化《角色与流程草案》',
          signal,
          silentDraft: true,
        });
        rawPlanOutput = planRes.content;
      } catch (err) {
        if (signal.aborted) throw err;
        // 整理员失败时走本地兜底方案生成，不让流程中断
        rawPlanOutput = '';
      }

      const nextVersion = (room.plan?.version ?? 0) + 1;
      const plan = normalizeOrFallbackPlan(rawPlanOutput, members, room, nextVersion);

      room = this.updateRoomStatus(room, {
        status: 'pending_approval',
        plan,
        currentStepIndex: 0,
      });

      // 把分工草案同时存入群聊拍板卡片 + 右侧产物库
      const cardMsg: ChatMessage = {
        id: `msg_${nanoid(10)}`,
        roomId: room.id,
        senderType: 'system',
        senderId: facilitator.id,
        senderName: `${facilitator.name} · 草案汇总`,
        roleBadge: `方案 v${plan.version}`,
        phase: 'pending_approval',
        kind: 'plan_card',
        content: plan.summary,
        metadata: { plan },
        createdAt: new Date().toISOString(),
      };
      this.db.saveMessage(cardMsg);
      this.hub.broadcast({ type: 'message:created', message: cardMsg });

      const planArtifact: ArtifactItem = {
        id: `art_${nanoid(8)}`,
        roomId: room.id,
        authorAgentId: facilitator.id,
        authorName: facilitator.name,
        title: `分工协作方案 v${plan.version}`,
        kind: 'plan',
        content: this.renderPlanMarkdown(plan),
        createdAt: new Date().toISOString(),
      };
      this.db.saveArtifact(planArtifact);
      this.hub.broadcast({ type: 'artifact:created', artifact: planArtifact });

      // 若该任务群来自配置为「自动执行」的定时例行任务，则在协商完毕后直接自动拍板执行
      if (autoApprove && !signal.aborted) {
        const approvedPlan: CollaborationPlan = {
          ...plan,
          approved: true,
          approvedAt: new Date().toISOString(),
        };
        room = this.updateRoomStatus(room, {
          status: 'executing',
          plan: approvedPlan,
          currentStepIndex: 0,
        });
        this.postSystemMessage(room, '例行任务已配置为「自动执行」，已自动批准方案并按流程开始干活…');
        await this.runExecutionLoop(room.id, signal);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const nextStatus: RoomStatus = signal.aborted ? 'paused' : 'briefing';
      room = this.updateRoomStatus(room, { status: nextStatus });
      this.postSystemMessage(
        room,
        signal.aborted ? '协商已被你暂停。你可以随时调整成员或重新发起协商。' : `协商未能完成：${msg}`,
        signal.aborted ? 'status' : 'error',
      );
    }
  }

  /**
   * 动态调整当前任务群成员（拉新 CLI 进群 / 将成员移出本群）
   */
  updateMembers(roomId: string, memberIds: string[], renegotiate = false): Room {
    let room = this.db.getRoom(roomId);
    if (!room) throw new Error('任务群不存在');

    const uniqueIds = Array.from(new Set(memberIds.map((id) => id.trim()).filter(Boolean)));
    const validMembers: AgentConfig[] = [];
    for (const id of uniqueIds) {
      const agent = this.db.getAgent(id);
      if (agent) validMembers.push(agent);
    }
    if (validMembers.length === 0) {
      throw new Error('当前任务群至少需要保留 1 位 CLI 成员');
    }

    const prevSet = new Set(room.memberIds);
    const nextIds = validMembers.map((m) => m.id);
    const nextSet = new Set(nextIds);

    const added = validMembers.filter((m) => !prevSet.has(m.id));
    const removedIds = room.memberIds.filter((id) => !nextSet.has(id));
    const removedNames = removedIds.map((id) => this.db.getAgent(id)?.name ?? id);

    if (added.length === 0 && removedIds.length === 0) {
      if (renegotiate && !this.runningRooms.has(roomId)) {
        this.startNegotiation(roomId);
        return this.db.getRoom(roomId)!;
      }
      return room;
    }

    // 若正在运行中且移出了成员或要求立即重新协商，先安全暂停当前进程
    if (this.runningRooms.has(roomId) && (removedIds.length > 0 || renegotiate)) {
      room = this.pauseRoom(roomId);
    }

    const nextFacilitatorId =
      room.facilitatorId && nextSet.has(room.facilitatorId) ? room.facilitatorId : nextIds[0];

    let updatedPlan = room.plan;
    if (updatedPlan) {
      const keptRoles = updatedPlan.roles.filter((r) => nextSet.has(r.agentId));
      const existingRoleIds = new Set(keptRoles.map((r) => r.agentId));
      const appendedRoles = validMembers
        .filter((m) => !existingRoleIds.has(m.id))
        .map((m) => ({
          agentId: m.id,
          agentName: m.name,
          roleTitle: '协作成员（新入群）',
          responsibilities: m.capabilities.summary,
          writeAccess: 'read_only' as const,
        }));

      const patchedSteps = updatedPlan.steps.map((s) => {
        if (s.status === 'done' || s.status === 'skipped') return s;
        return {
          ...s,
          assigneeAgentId: nextSet.has(s.assigneeAgentId) ? s.assigneeAgentId : nextIds[0],
          reviewerAgentId:
            s.reviewerAgentId && nextSet.has(s.reviewerAgentId) ? s.reviewerAgentId : undefined,
        };
      });

      updatedPlan = {
        ...updatedPlan,
        roles: [...keptRoles, ...appendedRoles],
        steps: patchedSteps,
      };
    }

    room = this.updateRoomStatus(room, {
      memberIds: nextIds,
      facilitatorId: nextFacilitatorId,
      plan: updatedPlan,
    });

    if (added.length > 0 && removedNames.length === 0) {
      this.postSystemMessage(
        room,
        `欢迎 **${added.map((m) => m.name).join('、')}** 加入当前任务群！现在可以直接用 ${added
          .map((m) => `\`@${m.slug}\``)
          .join(' / ')} 定向提问，或点击右上角「重新商量分工」让新伙伴参与整体方案。`,
      );
    } else if (removedNames.length > 0 && added.length === 0) {
      this.postSystemMessage(
        room,
        `**${removedNames.join('、')}** 已退出当前任务群（本群现有 ${validMembers.length} 位成员：${validMembers
          .map((m) => m.name)
          .join('、')}）。`,
      );
    } else {
      this.postSystemMessage(
        room,
        `本群成员已更新：新加入 **${added.map((m) => m.name).join('、')}**，已退出 **${removedNames.join(
          '、',
        )}**（现有 ${validMembers.length} 位成员）。`,
      );
    }

    if (renegotiate && !this.runningRooms.has(roomId)) {
      this.startNegotiation(roomId, '群成员名单已调整，请按最新在群成员重新商量角色与分工流程。');
      return this.db.getRoom(roomId)!;
    }

    return room;
  }

  /**
   * 人类微调草案（尚未拍板前或暂停时）
   */
  updatePlan(roomId: string, plan: CollaborationPlan): Room {
    const room = this.db.getRoom(roomId);
    if (!room) throw new Error('任务群不存在');
    return this.updateRoomStatus(room, { plan });
  }

  /**
   * 阶段 3 -> 4：人类拍板批准方案，锁定角色并按流程开始干活
   */
  approveAndExecute(roomId: string, updatedPlan?: CollaborationPlan): Room {
    if (this.runningRooms.has(roomId)) {
      throw new Error('该工作群已在运行中');
    }
    const existing = this.db.getRoom(roomId);
    if (!existing) throw new Error('任务群不存在');

    const basePlan = updatedPlan ?? existing.plan;
    if (!basePlan || basePlan.steps.length === 0) {
      throw new Error('当前没有可批准的分工方案，请先发起群内协商');
    }

    const approvedPlan: CollaborationPlan = {
      ...basePlan,
      approved: true,
      approvedAt: new Date().toISOString(),
      steps: basePlan.steps.map((s, idx) => ({
        ...s,
        order: idx + 1,
        status: s.status === 'done' ? 'done' : 'pending',
      })),
    };

    const room = this.updateRoomStatus(existing, {
      status: 'executing',
      plan: approvedPlan,
      currentStepIndex: Math.max(
        0,
        approvedPlan.steps.findIndex((s) => s.status !== 'done'),
      ),
    });

    this.postSystemMessage(
      room,
      `你已拍板批准 **分工方案 v${approvedPlan.version}**！角色与权限已锁定，开始按流程推进（共 ${approvedPlan.steps.length} 个环节）。`,
    );

    this.launchExecutionLoop(room);
    return room;
  }

  /** 从暂停状态恢复继续执行剩余环节 */
  resumeRoom(roomId: string): Room {
    if (this.runningRooms.has(roomId)) {
      throw new Error('该工作群已在运行中');
    }
    const existing = this.db.getRoom(roomId);
    if (!existing) throw new Error('任务群不存在');
    if (!existing.plan?.approved) {
      this.startNegotiation(roomId);
      return this.db.getRoom(roomId)!;
    }

    const room = this.updateRoomStatus(existing, { status: 'executing' });
    this.postSystemMessage(room, '已恢复执行，继续推进未完成的环节…');
    this.launchExecutionLoop(room);
    return room;
  }

  /** 随时暂停正在运行的 CLI 进程 */
  pauseRoom(roomId: string): Room {
    const controller = this.controllers.get(roomId);
    if (controller) {
      controller.abort();
    }
    const existing = this.db.getRoom(roomId);
    if (!existing) throw new Error('任务群不存在');
    const room = this.updateRoomStatus(existing, { status: 'paused' });
    return room;
  }

  private launchExecutionLoop(room: Room) {
    const controller = new AbortController();
    this.controllers.set(room.id, controller);
    this.runningRooms.add(room.id);

    void this.runExecutionLoop(room.id, controller.signal).finally(() => {
      this.controllers.delete(room.id);
      this.runningRooms.delete(room.id);
    });
  }

  private async runExecutionLoop(roomId: string, signal: AbortSignal) {
    let room = this.db.getRoom(roomId);
    if (!room || !room.plan) return;

    try {
      const steps = [...room.plan.steps];

      for (let i = 0; i < steps.length; i += 1) {
        const step = steps[i];
        if (step.status === 'done' || step.status === 'skipped') continue;
        if (signal.aborted) throw new Error('执行已暂停');

        const assignee = this.db.getAgent(step.assigneeAgentId);
        if (!assignee) {
          steps[i] = { ...step, status: 'failed' };
          room = this.updateRoomStatus(room, {
            currentStepIndex: i,
            plan: { ...room.plan!, steps },
          });
          this.postSystemMessage(room, `第 ${step.order} 步负责人已不存在，步骤标记失败。`, 'error');
          continue;
        }

        const role = room.plan!.roles.find((r) => r.agentId === assignee.id);
        steps[i] = { ...step, status: 'running', startedAt: new Date().toISOString() };
        room = this.updateRoomStatus(room, {
          currentStepIndex: i,
          plan: { ...room.plan!, steps },
        });

        this.postSystemMessage(
          room,
          `**第 ${step.order}/${steps.length} 步「${step.title}」启动** — 交由 **${assignee.name}**（${role?.roleTitle ?? '执行成员'}）负责，预期产出：${step.expectedDeliverable}`,
          'step_start',
          { stepId: step.id, order: step.order, assigneeAgentId: assignee.id },
        );

        const priorArtifacts = this.db.listArtifacts(room.id);
        const recentUserNotes = this.db
          .listMessages(room.id)
          .filter((m) => m.senderType === 'user')
          .slice(-5);
        const workspaceMemories = this.db.listMemories(room.workspaceDir || '__global__');
        const roomAttachments = this.collectRoomAttachments(room.id);

        const execPrompt = buildStepExecutionPrompt({
          room,
          agent: assignee,
          role,
          step: steps[i],
          plan: room.plan!,
          priorArtifacts,
          recentUserNotes,
          memories: workspaceMemories,
          attachments: roomAttachments,
        });

        const accessMode =
          role?.writeAccess === 'workspace_write' && (room.worktreePath || room.workspaceDir)
            ? 'workspace_write'
            : 'read_only';

        const result = await this.invokeAgentToChat({
          room,
          agent: assignee,
          prompt: execPrompt,
          accessMode,
          kind: 'step_output',
          roleBadge: role?.roleTitle ?? '执行成员',
          stageLabel: `步骤 ${step.order}/${steps.length} · ${step.title}`,
          signal,
          attachments: roomAttachments,
        });

        const artifact: ArtifactItem = {
          id: `art_${nanoid(8)}`,
          roomId: room.id,
          stepId: step.id,
          authorAgentId: assignee.id,
          authorName: assignee.name,
          title: `步骤 ${step.order}：${step.title}`,
          kind: 'markdown',
          content: result.content,
          createdAt: new Date().toISOString(),
        };
        this.db.saveArtifact(artifact);
        this.hub.broadcast({ type: 'artifact:created', artifact });

        // 若本环节配置了审查员，自动拉起只读交叉审查
        if (step.reviewerAgentId && step.reviewerAgentId !== assignee.id && !signal.aborted) {
          const reviewer = this.db.getAgent(step.reviewerAgentId);
          if (reviewer) {
            const reviewerRole = room.plan!.roles.find((r) => r.agentId === reviewer.id);
            this.postSystemMessage(
              room,
              `@${reviewer.slug} 请以只读模式审查 **${assignee.name}** 刚提交的第 ${step.order} 步成果。`,
            );
            const reviewPrompt = buildStepReviewPrompt({
              room,
              reviewer,
              reviewerRole,
              step: steps[i],
              assigneeName: assignee.name,
              deliverableContent: result.content,
            });
            try {
              const reviewRes = await this.invokeAgentToChat({
                room,
                agent: reviewer,
                prompt: reviewPrompt,
                accessMode: 'read_only',
                kind: 'text',
                roleBadge: reviewerRole?.roleTitle ?? '质量审查',
                stageLabel: `质量审查 · 复核步骤 ${step.order}/${steps.length}`,
                signal,
              });
              const reviewArt: ArtifactItem = {
                id: `art_${nanoid(8)}`,
                roomId: room.id,
                stepId: step.id,
                authorAgentId: reviewer.id,
                authorName: reviewer.name,
                title: `审查报告 · 步骤 ${step.order}`,
                kind: 'report',
                content: reviewRes.content,
                createdAt: new Date().toISOString(),
              };
              this.db.saveArtifact(reviewArt);
              this.hub.broadcast({ type: 'artifact:created', artifact: reviewArt });
            } catch (reviewErr) {
              if (signal.aborted) throw reviewErr;
              const txt = reviewErr instanceof Error ? reviewErr.message : String(reviewErr);
              this.postSystemMessage(room, `${reviewer.name} 审查环节异常（不影响推进）：${txt}`, 'error');
            }
          }
        }

        steps[i] = {
          ...steps[i],
          status: 'done',
          finishedAt: new Date().toISOString(),
          artifactId: artifact.id,
        };
        room = this.updateRoomStatus(room, {
          currentStepIndex: i,
          plan: { ...room.plan!, steps },
        });
      }

      room = this.updateRoomStatus(room, { status: 'completed' });

      // 任务群完结后自动提炼一条跨任务长期记忆沉淀到工作区记忆库
      const allArtifacts = this.db.listArtifacts(room.id).filter((a) => a.kind !== 'plan');
      const summaryLines = allArtifacts
        .slice(-3)
        .map((a) => `- ${a.title}（${a.authorName}）：${a.content.replace(/\s+/g, ' ').slice(0, 140)}`)
        .join('\n');
      const nowIso = new Date().toISOString();
      const autoMemory: MemoryEntry = {
        id: `mem_${nanoid(8)}`,
        workspaceDir: room.workspaceDir || '__global__',
        category: 'lesson',
        title: `任务复盘：${room.title}`,
        content: `协作分工：${room.plan!.summary}\n${summaryLines || '任务已顺利完成。'}`,
        source: 'auto_room',
        sourceRoomId: room.id,
        pinned: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.db.saveMemory(autoMemory);
      this.hub.broadcast({ type: 'memory:updated', memory: autoMemory });

      this.postSystemMessage(
        room,
        `全部 ${steps.length} 个环节已完成！所有交付物已沉淀在右侧「产物」面板，并已自动写入一条**工作区长期记忆**供后续任务群复用。${
          room.worktreePath
            ? `（独立分支 \`${room.worktreeBranch}\` 的代码变更可在右侧「Git 变更」面板预览并一键合并回 \`${room.baseBranch}\`）`
            : ''
        }`,
      );

      // 任务结束后自动在群聊中推送一张《本次任务 CLI 用量统计卡》
      const finalUsage = this.db.getRoomUsageSummary(room.id);
      if (finalUsage.totalCalls > 0) {
        const usageMsg: ChatMessage = {
          id: `msg_${nanoid(10)}`,
          roomId: room.id,
          senderType: 'system',
          senderId: 'system',
          senderName: 'AM 用量统计',
          roleBadge: `共 ${finalUsage.totalCalls} 次调用`,
          phase: 'completed',
          kind: 'usage_card',
          content: `本次任务共调用 ${finalUsage.totalCalls} 轮 CLI，总计约 ${finalUsage.totalTokens.toLocaleString()} tokens，累计耗时 ${(finalUsage.totalDurationMs / 1000).toFixed(1)}s。`,
          metadata: { usage: finalUsage },
          createdAt: new Date().toISOString(),
        };
        this.db.saveMessage(usageMsg);
        this.hub.broadcast({ type: 'message:created', message: usageMsg });
      }
    } catch (err) {
      const latest = this.db.getRoom(roomId) ?? room;
      const msg = err instanceof Error ? err.message : String(err);
      const nextStatus: RoomStatus = 'paused';
      const updatedSteps = latest.plan?.steps.map((s) =>
        s.status === 'running' ? { ...s, status: 'pending' as const } : s,
      );
      room = this.updateRoomStatus(latest, {
        status: nextStatus,
        plan: latest.plan && updatedSteps ? { ...latest.plan, steps: updatedSteps } : latest.plan,
      });
      this.postSystemMessage(
        room,
        signal.aborted
          ? '已暂停当前执行流程。你可以补充指令后点击“继续执行”，或重新协商分工。'
          : `执行中断并已暂停：${msg}`,
        signal.aborted ? 'status' : 'error',
      );
    }
  }

  /**
   * 处理用户在群里发出的消息：支持携带附件/路径引用、@slug 定向持麦对话，或在待拍板阶段按意见重议
   */
  async handleUserMessage(
    roomId: string,
    content: string,
    triggerRenegotiate = false,
    attachments: AttachmentItem[] = [],
  ): Promise<ChatMessage> {
    const room = this.db.getRoom(roomId);
    if (!room) throw new Error('任务群不存在');

    const cleanContent =
      content.trim() ||
      (attachments.length > 0 ? `分享了 ${attachments.length} 个参考文件 / 路径` : '');

    const userMsg: ChatMessage = {
      id: `msg_${nanoid(10)}`,
      roomId: room.id,
      senderType: 'user',
      senderId: 'user',
      senderName: '你',
      phase: room.status,
      kind: 'text',
      content: cleanContent,
      metadata: attachments.length > 0 ? { attachments } : undefined,
      createdAt: new Date().toISOString(),
    };
    this.db.saveMessage(userMsg);
    this.hub.broadcast({ type: 'message:created', message: userMsg });

    if (triggerRenegotiate && !this.runningRooms.has(roomId)) {
      this.startNegotiation(roomId, cleanContent);
      return userMsg;
    }

    const members = this.getRoomMembers(room);
    const mentioned = members.filter((m) =>
      new RegExp(`@${m.slug}(?:\\b|\\s|$|，|。|,)`, 'i').test(cleanContent),
    );

    if (mentioned.length > 0 && !this.runningRooms.has(roomId)) {
      const controller = new AbortController();
      this.controllers.set(roomId, controller);
      this.runningRooms.add(roomId);

      void (async () => {
        try {
          const recent = this.db.listMessages(room.id);
          const mergedAttachments = attachments.length > 0 ? attachments : this.collectRoomAttachments(room.id);
          for (const target of mentioned) {
            if (controller.signal.aborted) break;
            const role = room.plan?.roles.find((r) => r.agentId === target.id);
            const prompt = buildMentionReplyPrompt({
              room,
              agent: target,
              role,
              recentMessages: recent,
              userMessage: cleanContent,
              attachments: mergedAttachments,
            });
            const accessMode =
              room.status === 'executing' && role?.writeAccess === 'workspace_write' && room.workspaceDir
                ? 'workspace_write'
                : 'read_only';
            await this.invokeAgentToChat({
              room,
              agent: target,
              prompt,
              accessMode,
              kind: 'text',
              roleBadge: role?.roleTitle,
              stageLabel: `定向回复 · 响应 @${target.slug} 提问`,
              signal: controller.signal,
              attachments: mergedAttachments,
            });
          }
        } catch (err) {
          if (!controller.signal.aborted) {
            const msg = err instanceof Error ? err.message : String(err);
            this.postSystemMessage(room, `定向回复出错：${msg}`, 'error');
          }
        } finally {
          this.controllers.delete(roomId);
          this.runningRooms.delete(roomId);
        }
      })();
    }

    return userMsg;
  }

  private renderPlanMarkdown(plan: CollaborationPlan): string {
    const rolesMd = plan.roles
      .map(
        (r) =>
          `- **${r.agentName}** → \`${r.roleTitle}\`（${
            r.writeAccess === 'workspace_write' ? '可写工作区' : '只读'
          }）：${r.responsibilities}`,
      )
      .join('\n');
    const stepsMd = plan.steps
      .map(
        (s) =>
          `${s.order}. **${s.title}**\n   - 说明：${s.description}\n   - 预期产出：${s.expectedDeliverable}`,
      )
      .join('\n');
    return `## 协作策略\n${plan.summary}\n\n> ${plan.rationale}\n\n## 动态角色分工\n${rolesMd}\n\n## 执行流程\n${stepsMd}`;
  }
}
