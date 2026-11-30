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
  private stoppingRooms = new Set<string>();
  private runPromises = new Map<string, Promise<void>>();
  private roomActivities = new Map<string, Map<string, RoomActivityItem>>();

  constructor(
    private db: AmDatabase,
    private hub: EventHub,
  ) {}

  isRunning(roomId: string): boolean {
    return this.runningRooms.has(roomId) || this.stoppingRooms.has(roomId);
  }

  /**
   * 服务启动对账：清理上次进程异常退出/重启遗留的 executing/negotiating 僵尸状态
   */
  reconcileStaleRooms(): number {
    let reconciled = 0;
    for (const room of this.db.listRooms()) {
      if (room.status !== 'executing' && room.status !== 'negotiating') continue;
      if (this.runningRooms.has(room.id)) continue;

      const patchedPlan = room.plan
        ? {
            ...room.plan,
            steps: room.plan.steps.map((s) =>
              s.status === 'running' ? { ...s, status: 'pending' as const } : s,
            ),
          }
        : undefined;

      const updated = this.updateRoomStatus(room, {
        status: 'paused',
        plan: patchedPlan,
      });
      if (updated) {
        this.postSystemMessage(
          updated,
          '检测到上次任务在应用重启或关闭前意外中断，已安全置为「已暂停」。请确认工作区现状后点击“继续执行”或“重新商量分工”。',
          'status',
        );
        reconciled += 1;
      }
    }
    return reconciled;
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

  private updateRoomStatus(room: Room, patch: Partial<Room>): Room | null {
    // 总是基于数据库最新快照合并补丁，既防止覆盖并发成员修改，也避免已删房间被重新写回
    const latest = this.db.getRoom(room.id);
    if (!latest) return null;
    const next: Room = {
      ...latest,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    const saved = this.db.updateRoomIfExists(next);
    if (!saved) return null;
    this.hub.broadcast({ type: 'room:updated', room: saved });
    return saved;
  }

  private postSystemMessage(
    room: Room,
    content: string,
    kind: ChatMessage['kind'] = 'status',
    metadata?: Record<string, unknown>,
  ): ChatMessage | null {
    const latest = this.db.getRoom(room.id);
    if (!latest) return null;
    const msg: ChatMessage = {
      id: `msg_${nanoid(10)}`,
      roomId: latest.id,
      senderType: 'system',
      senderId: 'system',
      senderName: 'AM 群主持',
      phase: latest.status,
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
      if (msg && this.db.getRoom(room.id)) {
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

    if (!this.db.getRoom(room.id)) {
      return { message: msg, content: res.content, thinking: res.thinking };
    }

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
    if (this.isRunning(roomId)) {
      throw new Error('该工作群正在执行或停止中，请稍候再触发新的协商');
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

    const runPromise = this.runNegotiationFlow(room, members, controller.signal, userFeedback, autoApprove).finally(
      () => {
        if (this.controllers.get(roomId) === controller) {
          this.controllers.delete(roomId);
        }
        this.runningRooms.delete(roomId);
        if (this.runPromises.get(roomId) === runPromise) {
          this.runPromises.delete(roomId);
        }
      },
    );
    this.runPromises.set(roomId, runPromise);
  }

  private async runNegotiationFlow(
    initialRoom: Room,
    members: AgentConfig[],
    signal: AbortSignal,
    userFeedback?: string,
    autoApprove = false,
  ) {
    let room = this.updateRoomStatus(initialRoom, { status: 'negotiating' });
    if (!room) return;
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
              room: room!,
              self: member,
              members,
              priorProposals: [],
              userFeedback,
              memories: workspaceMemories,
              attachments: roomAttachments,
            });
            const res = await this.invokeAgentToChat({
              room: room!,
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
            this.postSystemMessage(room!, `${member.name} 在协商发言时遇到异常（已跳过继续）：${errText}`, 'error');
          }
        }),
      );

      if (signal.aborted) throw new Error('协商已暂停');
      if (!this.db.getRoom(room.id)) return;

      // 若全员都未返回任何有效自荐，显式阻塞，绝不编造兜底方案自动开工
      if (proposals.length === 0) {
        throw new Error('本轮协商中所有成员均未返回有效建议，请检查各 CLI 连通性后重试');
      }

      // 第 2 轮：优先尊重用户指定的 facilitatorId（若其首轮响应正常），否则选最快响应的可用成员
      const preferredFacilitator = room.facilitatorId
        ? members.find((m) => m.id === room!.facilitatorId && proposals.some((p) => p.agentId === m.id))
        : undefined;
      const fastestSuccess = [...proposals].sort((a, b) => a.durationMs - b.durationMs)[0];
      const facilitator =
        preferredFacilitator ??
        (fastestSuccess && members.find((m) => m.id === fastestSuccess.agentId)) ??
        members.find((m) => m.id === room!.facilitatorId) ??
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
        // 整理员失败时走本地兜底方案生成，但自动执行的例行任务不允许在整理员失败时静默开工
        if (autoApprove) {
          throw new Error(`议程整理员 ${facilitator.name} 汇总方案失败，已中止自动执行：${err instanceof Error ? err.message : String(err)}`);
        }
        rawPlanOutput = '';
      }

      const nextVersion = (room.plan?.version ?? 0) + 1;
      const plan = normalizeOrFallbackPlan(rawPlanOutput, members, room, nextVersion);

      room = this.updateRoomStatus(room, {
        status: 'pending_approval',
        plan,
        currentStepIndex: 0,
      });
      if (!room) return;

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
        if (!room) return;
        this.postSystemMessage(room, '例行任务已配置为「自动执行」，已自动批准方案并按流程开始干活…');
        await this.runExecutionLoop(room.id, signal);
      }
    } catch (err) {
      if (!this.db.getRoom(initialRoom.id)) return;
      const msg = err instanceof Error ? err.message : String(err);
      const nextStatus: RoomStatus = signal.aborted ? 'paused' : 'briefing';
      const updated = this.updateRoomStatus(initialRoom, { status: nextStatus });
      if (updated) {
        this.postSystemMessage(
          updated,
          signal.aborted ? '协商已被你暂停。你可以随时调整成员或重新发起协商。' : `协商未能完成：${msg}`,
          signal.aborted ? 'status' : 'error',
        );
      }
    }
  }

  /** 校验方案的角色与步骤是否符合当前在群成员与权限边界 */
  private validatePlanContract(room: Room, candidate: CollaborationPlan, allowKeepDoneFrom?: CollaborationPlan): CollaborationPlan {
    if (!candidate || !Array.isArray(candidate.steps) || candidate.steps.length === 0) {
      throw new Error('分工方案至少需要包含 1 个执行步骤');
    }
    if (!Array.isArray(candidate.roles) || candidate.roles.length === 0) {
      throw new Error('分工方案缺少有效的角色分配');
    }

    const memberSet = new Set(room.memberIds);
    const agentMap = new Map<string, AgentConfig>();
    for (const id of room.memberIds) {
      const a = this.db.getAgent(id);
      if (a) agentMap.set(id, a);
    }

    const sanitizedRoles = candidate.roles.map((r) => {
      const agent = agentMap.get(r.agentId);
      if (!memberSet.has(r.agentId) || !agent) {
        throw new Error(`角色分配包含不在当前任务群中的成员：${r.agentName || r.agentId}`);
      }
      const writeAccess = r.writeAccess === 'workspace_write' ? 'workspace_write' : 'read_only';
      if (writeAccess === 'workspace_write' && !agent.capabilities.canEditFiles) {
        throw new Error(`成员「${agent.name}」未启用文件修改能力，无法授予可写工作区权限`);
      }
      return {
        agentId: agent.id,
        agentName: agent.name,
        roleTitle: String(r.roleTitle || '协作成员').trim(),
        responsibilities: String(r.responsibilities || agent.capabilities.summary).trim(),
        writeAccess: writeAccess as 'read_only' | 'workspace_write',
      };
    });

    const prevStepById = new Map((allowKeepDoneFrom?.steps ?? []).map((s) => [s.id, s]));
    const sanitizedSteps = candidate.steps.map((s, idx) => {
      const assignee = agentMap.get(s.assigneeAgentId);
      if (!memberSet.has(s.assigneeAgentId) || !assignee) {
        throw new Error(`第 ${idx + 1} 步指定了不在当前群中的负责人：${s.assigneeAgentId}`);
      }
      let reviewerId: string | undefined;
      if (s.reviewerAgentId) {
        const reviewer = agentMap.get(s.reviewerAgentId);
        if (!memberSet.has(s.reviewerAgentId) || !reviewer) {
          throw new Error(`第 ${idx + 1} 步指定了不在当前群中的审查员：${s.reviewerAgentId}`);
        }
        if (reviewer.id !== assignee.id) reviewerId = reviewer.id;
      }
      const prev = prevStepById.get(s.id);
      // 防止客户端伪造未执行步骤为 done：只有服务端原计划里已经 done 的步骤才保留 done
      const safeStatus = prev?.status === 'done' ? 'done' : 'pending';
      return {
        id: s.id || `step_${nanoid(6)}`,
        order: idx + 1,
        title: String(s.title || `执行环节 ${idx + 1}`).trim(),
        description: String(s.description || room.objective).trim(),
        assigneeAgentId: assignee.id,
        reviewerAgentId: reviewerId,
        expectedDeliverable: String(s.expectedDeliverable || '阶段性交付成果').trim(),
        status: safeStatus as 'pending' | 'done',
        startedAt: safeStatus === 'done' ? prev?.startedAt : undefined,
        finishedAt: safeStatus === 'done' ? prev?.finishedAt : undefined,
        artifactId: safeStatus === 'done' ? prev?.artifactId : undefined,
      };
    });

    return {
      version: candidate.version,
      summary: String(candidate.summary || '').trim() || `协作方案 v${candidate.version}`,
      rationale: String(candidate.rationale || '').trim(),
      roles: sanitizedRoles,
      steps: sanitizedSteps,
      approved: false,
      approvedAt: undefined,
    };
  }

  /**
   * 动态调整当前任务群成员（拉新 CLI 进群 / 将成员移出本群）
   */
  async updateMembers(roomId: string, memberIds: string[], renegotiate = false): Promise<Room> {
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
      if (renegotiate && !this.isRunning(roomId)) {
        this.startNegotiation(roomId);
        return this.db.getRoom(roomId)!;
      }
      return room;
    }

    // 若正在运行中且移出了成员或要求立即重新协商，必须等待当前子进程安全退出屏障完成
    if (this.isRunning(roomId) && (removedIds.length > 0 || renegotiate)) {
      room = await this.pauseRoom(roomId);
    } else {
      room = this.db.getRoom(roomId) ?? room;
    }

    const nextFacilitatorId =
      room.facilitatorId && nextSet.has(room.facilitatorId) ? room.facilitatorId : nextIds[0];

    let updatedPlan = room.plan;
    let approvalInvalidated = false;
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
        const assigneeRemoved = !nextSet.has(s.assigneeAgentId);
        const reviewerRemoved = Boolean(s.reviewerAgentId && !nextSet.has(s.reviewerAgentId));
        if (assigneeRemoved || reviewerRemoved) {
          approvalInvalidated = true;
        }
        return {
          ...s,
          assigneeAgentId: nextSet.has(s.assigneeAgentId) ? s.assigneeAgentId : nextIds[0],
          reviewerAgentId:
            s.reviewerAgentId && nextSet.has(s.reviewerAgentId) ? s.reviewerAgentId : undefined,
        };
      });

      // 合同锁定：若移出成员导致未完成步骤的负责人/审查员被调整，撤销原批准，要求人类重新拍板
      const stillApproved = updatedPlan.approved && !approvalInvalidated;
      updatedPlan = {
        ...updatedPlan,
        approved: stillApproved,
        approvedAt: stillApproved ? updatedPlan.approvedAt : undefined,
        roles: [...keptRoles, ...appendedRoles],
        steps: patchedSteps,
      };
    }

    const nextStatus =
      approvalInvalidated && room.status !== 'completed' ? 'pending_approval' : room.status;

    const saved = this.updateRoomStatus(room, {
      status: nextStatus,
      memberIds: nextIds,
      facilitatorId: nextFacilitatorId,
      plan: updatedPlan,
    });
    if (!saved) throw new Error('任务群已被删除');
    room = saved;

    const reapprovalNote = approvalInvalidated
      ? '（因涉及未完成步骤的负责人/审查员变动，原拍板已自动撤销，请重新确认分工后再开工）'
      : '';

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
          .join('、')}）。${reapprovalNote}`,
      );
    } else {
      this.postSystemMessage(
        room,
        `本群成员已更新：新加入 **${added.map((m) => m.name).join('、')}**，已退出 **${removedNames.join(
          '、',
        )}**（现有 ${validMembers.length} 位成员）。${reapprovalNote}`,
      );
    }

    if (renegotiate && !this.isRunning(roomId)) {
      this.startNegotiation(roomId, '群成员名单已调整，请按最新在群成员重新商量角色与分工流程。');
      return this.db.getRoom(roomId)!;
    }

    return room;
  }

  /**
   * 人类微调草案（尚未拍板前或暂停时；编辑方案后始终重置为待拍板状态）
   */
  updatePlan(roomId: string, plan: CollaborationPlan): Room {
    if (this.isRunning(roomId)) {
      throw new Error('任务群正在运行中，请先暂停再修改分工方案');
    }
    const room = this.db.getRoom(roomId);
    if (!room) throw new Error('任务群不存在');
    const validated = this.validatePlanContract(room, plan, room.plan);
    const updated = this.updateRoomStatus(room, {
      status: 'pending_approval',
      plan: validated,
    });
    if (!updated) throw new Error('任务群不存在');
    return updated;
  }

  /**
   * 阶段 3 -> 4：人类拍板批准方案，严格校验版本与权限合同后锁定并开工
   */
  approveAndExecute(roomId: string, updatedPlan?: CollaborationPlan): Room {
    if (this.isRunning(roomId)) {
      throw new Error('该工作群已在运行中');
    }
    const existing = this.db.getRoom(roomId);
    if (!existing) throw new Error('任务群不存在');
    if (existing.status === 'negotiating' || existing.status === 'executing') {
      throw new Error('当前状态不允许直接批准执行');
    }

    if (updatedPlan && existing.plan && updatedPlan.version !== existing.plan.version) {
      throw new Error(
        `方案版本已过期（提交 v${updatedPlan.version}，当前最新为 v${existing.plan.version}），请刷新后核对最新草案再拍板`,
      );
    }

    const basePlan = updatedPlan ?? existing.plan;
    if (!basePlan || basePlan.steps.length === 0) {
      throw new Error('当前没有可批准的分工方案，请先发起群内协商');
    }

    const validated = this.validatePlanContract(existing, basePlan, existing.plan);
    const approvedPlan: CollaborationPlan = {
      ...validated,
      approved: true,
      approvedAt: new Date().toISOString(),
    };

    const room = this.updateRoomStatus(existing, {
      status: 'executing',
      plan: approvedPlan,
      currentStepIndex: Math.max(
        0,
        approvedPlan.steps.findIndex((s) => s.status !== 'done'),
      ),
    });
    if (!room) throw new Error('任务群不存在');

    this.postSystemMessage(
      room,
      `你已拍板批准 **分工方案 v${approvedPlan.version}**！角色与权限合同已锁定，开始按流程推进（共 ${approvedPlan.steps.length} 个环节）。`,
    );

    this.launchExecutionLoop(room);
    return room;
  }

  /** 从暂停状态恢复继续执行剩余环节（校验批准合同仍有效） */
  resumeRoom(roomId: string): Room {
    if (this.isRunning(roomId)) {
      throw new Error('该工作群已在运行中');
    }
    const existing = this.db.getRoom(roomId);
    if (!existing) throw new Error('任务群不存在');
    if (!existing.plan?.approved) {
      if (existing.plan) {
        throw new Error('当前分工方案尚未拍板确认（或已因成员变动失效），请先在拍板卡片确认后再开工');
      }
      this.startNegotiation(roomId);
      return this.db.getRoom(roomId)!;
    }

    // 恢复前复核未完成步骤的负责人仍存在于当前房间且可用
    const memberSet = new Set(existing.memberIds);
    for (const s of existing.plan.steps) {
      if (s.status === 'done' || s.status === 'skipped') continue;
      if (!memberSet.has(s.assigneeAgentId) || !this.db.getAgent(s.assigneeAgentId)) {
        throw new Error(`第 ${s.order} 步负责人已离开或被删除，请先重新商量分工并拍板`);
      }
    }

    const room = this.updateRoomStatus(existing, { status: 'executing' });
    if (!room) throw new Error('任务群不存在');
    this.postSystemMessage(room, '已恢复执行，继续推进未完成的环节…');
    this.launchExecutionLoop(room);
    return room;
  }

  /** 随时暂停正在运行的 CLI 进程，并等待执行循环与子进程清理屏障收敛 */
  async pauseRoom(roomId: string): Promise<Room> {
    const existing = this.db.getRoom(roomId);
    if (!existing) throw new Error('任务群不存在');

    const controller = this.controllers.get(roomId);
    const pendingRun = this.runPromises.get(roomId);
    if (controller || pendingRun) {
      this.stoppingRooms.add(roomId);
      try {
        controller?.abort();
        if (pendingRun) {
          await Promise.race([
            pendingRun.catch(() => {}),
            new Promise<void>((resolve) => setTimeout(resolve, 3500)),
          ]);
        }
      } finally {
        this.stoppingRooms.delete(roomId);
      }
    }

    const latest = this.db.getRoom(roomId);
    if (!latest) throw new Error('任务群不存在');
    if (latest.status === 'completed') return latest;
    const room = this.updateRoomStatus(latest, { status: 'paused' });
    return room ?? latest;
  }

  private launchExecutionLoop(room: Room) {
    const controller = new AbortController();
    this.controllers.set(room.id, controller);
    this.runningRooms.add(room.id);

    const runPromise = this.runExecutionLoop(room.id, controller.signal).finally(() => {
      if (this.controllers.get(room.id) === controller) {
        this.controllers.delete(room.id);
      }
      this.runningRooms.delete(room.id);
      if (this.runPromises.get(room.id) === runPromise) {
        this.runPromises.delete(room.id);
      }
    });
    this.runPromises.set(room.id, runPromise);
  }

  private async runExecutionLoop(roomId: string, signal: AbortSignal) {
    let room: Room | null = this.db.getRoom(roomId) ?? null;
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
          throw new Error(`第 ${step.order} 步负责人已不存在，已暂停执行，请调整成员或重新分工`);
        }

        const role = room.plan!.roles.find((r) => r.agentId === assignee.id);
        steps[i] = { ...step, status: 'running', startedAt: new Date().toISOString() };
        room = this.updateRoomStatus(room, {
          currentStepIndex: i,
          plan: { ...room.plan!, steps },
        });
        if (!room) return;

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
          role?.writeAccess === 'workspace_write' &&
          assignee.capabilities.canEditFiles &&
          (room.worktreePath || room.workspaceDir)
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

        if (!this.db.getRoom(room.id)) return;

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

        // 若本环节配置了审查员，自动拉起只读交叉审查；审查员缺失或异常时明确暂停等待人类决策
        if (step.reviewerAgentId && step.reviewerAgentId !== assignee.id && !signal.aborted) {
          const reviewer = this.db.getAgent(step.reviewerAgentId);
          if (!reviewer) {
            throw new Error(`第 ${step.order} 步指定的审查员已不存在，已暂停等待你确认是否跳过审查或更换审查员`);
          }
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
          if (!this.db.getRoom(room.id)) return;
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
        if (!room) return;
      }

      // 终态护栏：必须全部步骤为 done/skipped 才允许标记为 completed
      if (!steps.every((s) => s.status === 'done' || s.status === 'skipped')) {
        throw new Error('存在未成功完成的步骤，无法标记任务群为已完成');
      }

      room = this.updateRoomStatus(room, { status: 'completed' });
      if (!room) return;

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
      const latest = this.db.getRoom(roomId);
      if (!latest) return;
      const msg = err instanceof Error ? err.message : String(err);
      const nextStatus: RoomStatus = 'paused';
      // 用户主动暂停时把 running 复位为 pending；真实错误失败时标记为 failed 以便用户定位与处理
      const failedOrPending: 'pending' | 'failed' = signal.aborted ? 'pending' : 'failed';
      const updatedSteps = latest.plan?.steps.map((s) =>
        s.status === 'running' ? { ...s, status: failedOrPending } : s,
      );
      const updated = this.updateRoomStatus(latest, {
        status: nextStatus,
        plan: latest.plan && updatedSteps ? { ...latest.plan, steps: updatedSteps } : latest.plan,
      });
      if (updated) {
        this.postSystemMessage(
          updated,
          signal.aborted
            ? '已暂停当前执行流程。你可以补充指令后点击“继续执行”，或重新协商分工。'
            : `执行失败并已安全暂停：${msg}`,
          signal.aborted ? 'status' : 'error',
        );
      }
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

    if (triggerRenegotiate && !this.isRunning(roomId)) {
      this.startNegotiation(roomId, cleanContent);
      return userMsg;
    }

    const members = this.getRoomMembers(room);
    const mentioned = members.filter((m) =>
      new RegExp(`@${m.slug}(?:\\b|\\s|$|，|。|,)`, 'i').test(cleanContent),
    );

    if (mentioned.length > 0 && this.isRunning(roomId)) {
      this.postSystemMessage(
        room,
        `已记录你的补充消息（包含 ${mentioned.map((m) => `@${m.slug}`).join(' / ')}）。当前房间正在执行中，待本轮结束或暂停后可再次 @成员 触发定向回复。`,
        'status',
      );
      return userMsg;
    }

    if (mentioned.length > 0 && !this.isRunning(roomId)) {
      const controller = new AbortController();
      this.controllers.set(roomId, controller);
      this.runningRooms.add(roomId);

      const runPromise = (async () => {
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
              room.status === 'executing' &&
              role?.writeAccess === 'workspace_write' &&
              target.capabilities.canEditFiles &&
              (room.worktreePath || room.workspaceDir)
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
          if (this.controllers.get(roomId) === controller) {
            this.controllers.delete(roomId);
            this.runPromises.delete(roomId);
          }
          this.runningRooms.delete(roomId);
        }
      })();
      this.runPromises.set(roomId, runPromise);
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
