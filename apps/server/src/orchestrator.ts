import fs from 'node:fs/promises';
import {
  closeAcpSessionsByPrefix,
  expandHomePath,
  runAgent,
  type DriverPhaseHint,
} from '@am/drivers';
import type {
  AgentConfig,
  ArtifactItem,
  AttachmentItem,
  ChatMessage,
  CollaborationPlan,
  MemoryEntry,
  PendingPermissionRequest,
  ReasoningEffort,
  Room,
  RoomActivityItem,
  RoomCheckpoint,
  RoomMemberModelChoice,
  RoomStatus,
  StepBlockedReason,
  WorkflowStep,
} from '@am/shared';
import { nanoid } from 'nanoid';
import {
  captureRoomCheckpoint,
  rollbackWorkspaceToCheckpoint,
} from './checkpoints.js';
import type { AmDatabase } from './db.js';
import type { EventHub } from './hub.js';
import {
  buildMentionReplyPrompt,
  buildNegotiationCritiquePrompt,
  buildNegotiationPlanPrompt,
  buildNegotiationRound1Prompt,
  buildStepExecutionPrompt,
  buildStepReviewPrompt,
  normalizeOrFallbackPlan,
  parseReviewDecision,
} from './prompts.js';
import {
  readSharedStateMd,
  syncSharedStateMd,
  withStateMdGuardWhenDisabled,
} from './shared-memory.js';
import { formatActiveSkillsPromptBlock, resolveActiveSkills } from './skills.js';
import {
  buildWorkspaceSnapshot,
  captureWorkspaceDiffForReview,
  cleanupRoomWorktree,
  createRoomWorktree,
  getRoomGitStatus,
} from './worktree.js';

function summarizeReviewOpinion(raw: string): string {
  const withoutJson = raw.replace(/```json[\s\S]*?```/gi, '').trim();
  const singleLine = withoutJson.replace(/\s+/g, ' ').trim();
  if (!singleLine) return '';
  return singleLine.length > 320 ? `${singleLine.slice(0, 318)}…` : singleLine;
}

interface QueuedFollowup {
  content: string;
  attachments: AttachmentItem[];
  messageOverrides?: {
    modelOverride?: string;
    effortOverride?: ReasoningEffort;
    skillIds?: string[];
  };
}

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
  private activeRunKind = new Map<string, 'negotiate' | 'execute' | 'chat'>();
  private queuedFollowups = new Map<string, QueuedFollowup[]>();
  private runPromises = new Map<string, Promise<void>>();
  private roomActivities = new Map<string, Map<string, RoomActivityItem>>();
  private pendingPermissions = new Map<
    string,
    {
      request: PendingPermissionRequest;
      cardMessage: ChatMessage;
      resolve: (res: { outcome: 'selected' | 'cancelled'; optionId?: string }) => void;
    }
  >();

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

  /** 获取某房间正在等待人类拍板的敏感操作权限请求 */
  getPendingPermissions(roomId: string): PendingPermissionRequest[] {
    const out: PendingPermissionRequest[] = [];
    for (const item of this.pendingPermissions.values()) {
      if (item.request.roomId === roomId && item.request.status === 'pending') {
        out.push(item.request);
      }
    }
    return out;
  }

  /** 响应房间内的交互式敏感权限审批卡片（允许或拒绝） */
  respondToPermission(
    roomId: string,
    permissionId: string,
    decision: 'approve' | 'reject',
    explicitOptionId?: string,
  ): PendingPermissionRequest {
    const entry = this.pendingPermissions.get(permissionId);
    if (!entry || entry.request.roomId !== roomId) {
      throw new Error('该权限请求已处理或已过期');
    }
    this.pendingPermissions.delete(permissionId);

    const targetOpt = explicitOptionId
      ? entry.request.options.find((o) => o.optionId === explicitOptionId)
      : entry.request.options.find((o) =>
          decision === 'approve'
            ? o.kind.toLowerCase().includes('allow')
            : o.kind.toLowerCase().includes('reject'),
        );

    const nowIso = new Date().toISOString();
    const updatedReq: PendingPermissionRequest = {
      ...entry.request,
      status: decision === 'approve' ? 'approved' : 'rejected',
      selectedOptionId: targetOpt?.optionId,
      resolvedAt: nowIso,
    };

    if (this.db.getRoom(roomId)) {
      const updatedMsg: ChatMessage = {
        ...entry.cardMessage,
        metadata: {
          ...(entry.cardMessage.metadata ?? {}),
          permission: updatedReq,
        },
      };
      this.db.saveMessage(updatedMsg);
      this.hub.broadcast({ type: 'message:completed', message: updatedMsg });
      this.hub.broadcast({
        type: 'permission:resolved',
        roomId,
        requestId: updatedReq.id,
        status: updatedReq.status,
        selectedOptionId: updatedReq.selectedOptionId,
      });
    }

    if (decision === 'approve' && targetOpt?.optionId) {
      entry.resolve({ outcome: 'selected', optionId: targetOpt.optionId });
    } else if (decision === 'reject' && targetOpt?.optionId) {
      entry.resolve({ outcome: 'selected', optionId: targetOpt.optionId });
    } else {
      entry.resolve({ outcome: 'cancelled' });
    }

    return updatedReq;
  }

  private cancelRoomPermissions(roomId: string) {
    for (const [id, entry] of this.pendingPermissions.entries()) {
      if (entry.request.roomId !== roomId) continue;
      this.pendingPermissions.delete(id);
      const cancelledReq: PendingPermissionRequest = {
        ...entry.request,
        status: 'cancelled',
        resolvedAt: new Date().toISOString(),
      };
      if (this.db.getRoom(roomId)) {
        const updatedMsg: ChatMessage = {
          ...entry.cardMessage,
          metadata: { ...(entry.cardMessage.metadata ?? {}), permission: cancelledReq },
        };
        this.db.saveMessage(updatedMsg);
        this.hub.broadcast({ type: 'message:completed', message: updatedMsg });
      }
      entry.resolve({ outcome: 'cancelled' });
    }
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
   * 统一按「步骤快照/单条临时覆盖 -> 房间成员专属覆盖 -> 花名册默认 -> CLI 原生默认」计算模型与推理档位
   */
  private resolveMemberRuntimeChoice(
    room: Room,
    agent: AgentConfig,
    overrides?: { modelOverride?: string; effortOverride?: ReasoningEffort },
  ): { modelOverride?: string; effortOverride?: ReasoningEffort } {
    const roomChoice = room.memberModelChoices?.[agent.id];
    const resolvedModel =
      overrides?.modelOverride?.trim() ||
      roomChoice?.modelId?.trim() ||
      agent.defaultModel?.trim() ||
      undefined;

    const resolvedEffort: ReasoningEffort | undefined =
      overrides?.effortOverride && overrides.effortOverride !== 'auto'
        ? overrides.effortOverride
        : roomChoice?.effort && roomChoice.effort !== 'auto'
          ? roomChoice.effort
          : room.executionEffort && room.executionEffort !== 'auto'
            ? room.executionEffort
            : agent.preferredEffort && agent.preferredEffort !== 'auto'
              ? agent.preferredEffort
              : undefined;

    return { modelOverride: resolvedModel, effortOverride: resolvedEffort };
  }

  /**
   * 统一调用单个 Agent，并在执行过程中将流式正文、思考过程与实时工作状态推送到群聊界面
   */
  private async invokeAgentToChat(params: {
    room: Room;
    agent: AgentConfig;
    prompt: string;
    accessMode: 'read_only' | 'workspace_write';
    phaseHint?: DriverPhaseHint;
    modelOverride?: string;
    effortOverride?: ReasoningEffort;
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
      phaseHint,
      modelOverride,
      effortOverride,
      kind,
      roleBadge,
      stageLabel,
      signal,
      silentDraft,
      timeoutMs,
      attachments,
    } = params;

    const runtimeChoice = this.resolveMemberRuntimeChoice(room, agent, {
      modelOverride,
      effortOverride,
    });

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
          modelId: runtimeChoice.modelOverride,
          effort: runtimeChoice.effortOverride,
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

    const effectiveCwd = room.worktreePath || room.workspaceDir || process.cwd();
    const resumeSessionId = this.db.getRoomSession(room.id, agent.id, effectiveCwd, accessMode);
    const sessionScopeKey = `${room.id}:${agent.id}:${effectiveCwd}:${accessMode}`;

    let res;
    const syncEnabled = room.syncMemory !== false;
    try {
      res = await withStateMdGuardWhenDisabled(
        effectiveCwd,
        syncEnabled,
        () =>
          runAgent({
            agent,
            prompt,
            cwd: effectiveCwd,
            accessMode,
            phaseHint,
            modelOverride: runtimeChoice.modelOverride,
            effortOverride: runtimeChoice.effortOverride,
            sessionScopeKey,
            resumeSessionId,
            attachments,
            timeoutMs,
            signal,
            onPermissionRequest: async (permPrompt) => {
          const permId = `perm_${nanoid(8)}`;
          const nowIso = new Date().toISOString();
          const cardMsgId = `msg_${nanoid(10)}`;
          const reqObj: PendingPermissionRequest = {
            id: permId,
            roomId: room.id,
            agentId: agent.id,
            agentName: agent.name,
            messageId: cardMsgId,
            toolTitle: permPrompt.toolTitle,
            detail: permPrompt.detail,
            riskLevel: permPrompt.riskLevel,
            options: permPrompt.options,
            status: 'pending',
            createdAt: nowIso,
          };

          const cardMsg: ChatMessage = {
            id: cardMsgId,
            roomId: room.id,
            senderType: 'system',
            senderId: agent.id,
            senderName: `${agent.name} · 请求授权`,
            roleBadge: permPrompt.riskLevel === 'high' ? '高危操作确认' : '跨区操作确认',
            phase: room.status,
            kind: 'permission_card',
            content: permPrompt.detail,
            metadata: { permission: reqObj },
            createdAt: nowIso,
          };

          if (this.db.getRoom(room.id)) {
            this.db.saveMessage(cardMsg);
            this.hub.broadcast({ type: 'message:created', message: cardMsg });
            this.hub.broadcast({ type: 'permission:requested', request: reqObj });
          }

          this.upsertActivity({
            key: activityKey,
            roomId: room.id,
            agentId: agent.id,
            agentName: agent.name,
            roleBadge,
            stageLabel: effectiveStage,
            detail: `等待你在群聊确认敏感操作：${permPrompt.toolTitle}`,
            messageId: msg?.id,
            startedAt: startedAtIso,
            updatedAt: nowIso,
          });

          return await new Promise<{ outcome: 'selected' | 'cancelled'; optionId?: string }>(
            (resolve) => {
              if (signal.aborted) {
                resolve({ outcome: 'cancelled' });
                return;
              }
              this.pendingPermissions.set(permId, { request: reqObj, cardMessage: cardMsg, resolve });
              signal.addEventListener(
                'abort',
                () => {
                  if (this.pendingPermissions.has(permId)) {
                    this.pendingPermissions.delete(permId);
                    resolve({ outcome: 'cancelled' });
                  }
                },
                { once: true },
              );
            },
          );
        },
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
          }),
      );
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

    if (res.sessionId) {
      this.db.saveRoomSession(room.id, agent.id, effectiveCwd, accessMode, res.sessionId);
    }

    const usedModel = res.effectiveModel ?? runtimeChoice.modelOverride;
    const usedEffort = res.effectiveEffort ?? runtimeChoice.effortOverride;

    if (msg) {
      msg.content = res.content || msg.content || '（该成员未返回正文输出）';
      msg.thinking = res.thinking || msg.thinking || undefined;
      msg.metadata = {
        ...(msg.metadata ?? {}),
        streaming: false,
        finishedAt: new Date().toISOString(),
        durationMs: res.durationMs,
        modelId: usedModel,
        effort: usedEffort,
      };
      this.db.saveMessage(msg);
      this.hub.broadcast({ type: 'message:completed', message: msg });
    }

    // 记录本次 CLI / ACP 调用的真实或估算用量（含模型与档位归因），并实时推送任务群最新用量统计
    this.db.saveUsageRecord({
      id: `usg_${nanoid(10)}`,
      roomId: room.id,
      agentId: agent.id,
      agentName: agent.name,
      phase: room.status,
      modelId: usedModel,
      effort: usedEffort,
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
    this.activeRunKind.set(roomId, 'negotiate');

    const runPromise = this.runNegotiationFlow(room, members, controller.signal, userFeedback, autoApprove).finally(
      () => {
        if (this.controllers.get(roomId) === controller) {
          this.controllers.delete(roomId);
          this.activeRunKind.delete(roomId);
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
    const syncEnabled = room.syncMemory !== false;
    const workspaceMemories = syncEnabled
      ? this.db.listMemories(room.workspaceDir || '__global__')
      : [];
    const sharedState = syncEnabled
      ? await readSharedStateMd(room.worktreePath || room.workspaceDir)
      : null;
    const roomAttachments = this.collectRoomAttachments(room.id);
    const workspaceSnapshot = await buildWorkspaceSnapshot(room.worktreePath || room.workspaceDir);
    const activeSkills = await resolveActiveSkills({
      roomSkillIds: room.skillIds,
      inlineTexts: [room.objective, userFeedback],
      workspaceDir: room.worktreePath || room.workspaceDir,
      dataDir: this.db.dataDir,
    });
    const negotiateSkillsBlock = formatActiveSkillsPromptBlock(activeSkills, 'negotiate');

    const isFastMode = room.negotiationMode === 'fast';
    const pickDefaultFacilitator = (): AgentConfig => {
      if (room!.facilitatorId) {
        const matched = members.find((m) => m.id === room!.facilitatorId);
        if (matched) return matched;
      }
      // 未显式指定时默认优先由 Antigravity 担任方案主控，其次回退首位成员
      const agy = members.find(
        (m) => m.slug.toLowerCase() === 'antigravity' || m.name.toLowerCase().includes('antigravity'),
      );
      return agy ?? members[0];
    };

    try {
      const proposals: Array<{ senderName: string; agentId: string; durationMs: number; content: string }> = [];
      let critiqueNote: { senderName: string; content: string } | undefined;
      let facilitator = pickDefaultFacilitator();

      const contextNotes = `${workspaceSnapshot ? '，已注入项目结构速览' : ''}${
        activeSkills.length > 0
          ? `，已启用技能 ${activeSkills.map((s) => `\`$${s.id}\``).join('、')}`
          : ''
      }${
        !syncEnabled
          ? '，本次已设为不同步记忆'
          : sharedState
            ? '，已互通共享记忆 STATE.md'
            : workspaceMemories.length > 0
              ? `，附 ${Math.min(8, workspaceMemories.length)} 条工作区长期记忆`
              : ''
      }${roomAttachments.length > 0 ? `，附 ${roomAttachments.length} 个参考文件/路径` : ''}`;

      if (isFastMode) {
        // 极速分工模式：跳过全员自荐与 1.5 轮交叉互评，直接由指定方案主控一步生成精简草案（大幅节省协商 Token 与等待时间）
        this.postSystemMessage(
          room,
          userFeedback
            ? `⚡ 极速分工模式：收到你的调整意见，直接由 **${facilitator.name}** 一步修订《角色与流程草案》…`
            : `⚡ 已启用**极速分工模式**（跳过开场自荐与互评）：直接由 **${facilitator.name}** 为本群 ${members.length} 位成员（${members
                .map((m) => m.name)
                .join('、')}${contextNotes}）一步生成精简《角色与流程草案》待你拍板…`,
        );
      } else {
        this.postSystemMessage(
          room,
          userFeedback
            ? `收到你的调整意见，已召集 ${members.map((m) => m.name).join('、')} 按只读模式重新商量角色分工…`
            : `任务已发布！正在召集 **${members.map((m) => m.name).join('、')}**（共 ${members.length} 位成员${contextNotes}）自荐并互评收敛分工方案（只读安全模式）…`,
        );

        // 第 1 轮：并行唤起全体成员结合项目目录与能力画像自荐分工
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
                sharedStateMd: sharedState?.content,
                attachments: roomAttachments,
                workspaceSnapshot,
                skillsBlock: negotiateSkillsBlock,
              });
              const res = await this.invokeAgentToChat({
                room: room!,
                agent: member,
                prompt,
                accessMode: 'read_only',
                phaseHint: 'negotiate',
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

        // 优先尊重用户指定的 facilitatorId（若其首轮响应正常），否则选最快响应的可用成员
        const preferredFacilitator = room.facilitatorId
          ? members.find((m) => m.id === room!.facilitatorId && proposals.some((p) => p.agentId === m.id))
          : undefined;
        const fastestSuccess = [...proposals].sort((a, b) => a.durationMs - b.durationMs)[0];
        facilitator =
          preferredFacilitator ??
          (fastestSuccess && members.find((m) => m.id === fastestSuccess.agentId)) ??
          pickDefaultFacilitator();

        // 第 1.5 轮（真互评收敛）：当至少有 2 位成员给出提案时，请另一位核心成员对各方自荐做快速交叉校准
        const criticCandidate =
          proposals.length >= 2
            ? members.find((m) => m.id !== facilitator.id && proposals.some((p) => p.agentId === m.id))
            : undefined;

        if (criticCandidate && !signal.aborted) {
          try {
            const critiquePrompt = buildNegotiationCritiquePrompt({
              room,
              critic: criticCandidate,
              facilitator,
              members,
              proposals,
              userFeedback,
            });
            const critiqueRes = await this.invokeAgentToChat({
              room,
              agent: criticCandidate,
              prompt: critiquePrompt,
              accessMode: 'read_only',
              phaseHint: 'negotiate',
              kind: 'proposal',
              roleBadge: '交叉互评',
              stageLabel: '围炉互评 · 校准职责重叠与协作顺序',
              signal,
              timeoutMs: 60_000,
            });
            if (critiqueRes.content.trim()) {
              critiqueNote = {
                senderName: criticCandidate.name,
                content: critiqueRes.content.trim(),
              };
            }
          } catch (err) {
            if (signal.aborted) throw err;
            // 互评超时或失败时降级继续由整理员汇总，不阻塞主流程
          }
        }

        this.postSystemMessage(
          room,
          `群内互评校准完成！正在由 **${facilitator.name}** 汇总生成结构化《角色与流程草案》待你拍板…`,
        );
      }

      let rawPlanOutput = '';
      try {
        const planPrompt = buildNegotiationPlanPrompt({
          room,
          facilitator,
          members,
          proposals,
          critiqueNote,
          userFeedback,
          previousPlan: room.plan,
          workspaceSnapshot,
          skillsBlock: negotiateSkillsBlock,
          fastMode: isFastMode,
          memories: workspaceMemories,
          sharedStateMd: sharedState?.content,
          attachments: roomAttachments,
        });
        const planRes = await this.invokeAgentToChat({
          room,
          agent: facilitator,
          prompt: planPrompt,
          accessMode: 'read_only',
          phaseHint: 'negotiate',
          kind: 'text',
          roleBadge: isFastMode ? '极速主控' : '议程整理',
          stageLabel: isFastMode
            ? `极速规划 · ${facilitator.name} 一步生成《角色与流程草案》`
            : '议程汇总 · 生成结构化《角色与流程草案》',
          signal,
          silentDraft: true,
          attachments: isFastMode ? roomAttachments : undefined,
        });
        rawPlanOutput = planRes.content;
      } catch (err) {
        if (signal.aborted) throw err;
        // 极速模式无前序自荐，或自动执行例行任务时，方案主控失败必须显式提示，绝不静默瞎编兜底方案
        if (isFastMode || autoApprove) {
          throw new Error(
            `${isFastMode ? '极速方案主控' : '议程整理员'} ${facilitator.name} 生成方案失败：${
              err instanceof Error ? err.message : String(err)
            }`,
          );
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
      const order = idx + 1;
      const safeDeps = Array.isArray(s.dependsOnOrders)
        ? s.dependsOnOrders
            .map((n) => Number(n))
            .filter((n) => Number.isInteger(n) && n >= 1 && n < order)
        : undefined;
      const stepWriteAccess: WorkflowStep['writeAccess'] =
        s.writeAccess === 'read_only'
          ? 'read_only'
          : s.writeAccess === 'workspace_write'
            ? 'workspace_write'
            : undefined;
      if (stepWriteAccess === 'workspace_write' && !assignee.capabilities.canEditFiles) {
        throw new Error(`第 ${order} 步负责人「${assignee.name}」不支持文件修改权限`);
      }
      // 防止客户端伪造未执行步骤为 done：只有服务端原计划里已经 done 的步骤才保留 done
      const safeStatus = prev?.status === 'done' ? 'done' : 'pending';
      const sameAssignee = !prev || prev.assigneeAgentId === assignee.id;
      const sameReviewer = !prev || prev.reviewerAgentId === reviewerId;
      const cleanAssigneeModel =
        sameAssignee && typeof s.assigneeModelId === 'string' && s.assigneeModelId.trim()
          ? s.assigneeModelId.trim()
          : undefined;
      const cleanReviewerModel =
        reviewerId && sameReviewer && typeof s.reviewerModelId === 'string' && s.reviewerModelId.trim()
          ? s.reviewerModelId.trim()
          : undefined;
      return {
        id: s.id || `step_${nanoid(6)}`,
        order,
        title: String(s.title || `执行环节 ${order}`).trim(),
        description: String(s.description || room.objective).trim(),
        assigneeAgentId: assignee.id,
        reviewerAgentId: reviewerId,
        assigneeModelId: cleanAssigneeModel,
        reviewerModelId: cleanReviewerModel,
        writeAccess: stepWriteAccess,
        dependsOnOrders: safeDeps,
        expectedDeliverable: String(s.expectedDeliverable || '阶段性交付成果').trim(),
        status: safeStatus as 'pending' | 'done',
        reviewVerdict: safeStatus === 'done' ? prev?.reviewVerdict : undefined,
        reworkCount: safeStatus === 'done' ? prev?.reworkCount : 0,
        startedAt: safeStatus === 'done' ? prev?.startedAt : undefined,
        finishedAt: safeStatus === 'done' ? prev?.finishedAt : undefined,
        artifactId: safeStatus === 'done' ? prev?.artifactId : undefined,
      };
    });

    return {
      version: candidate.version,
      summary: String(candidate.summary || '').trim() || `协作方案 v${candidate.version}`,
      rationale: String(candidate.rationale || '').trim(),
      consensusNotes: candidate.consensusNotes ? String(candidate.consensusNotes).trim() : undefined,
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

    let nextMemberModels: Record<string, RoomMemberModelChoice> | undefined;
    if (room.memberModelChoices) {
      const filtered: Record<string, RoomMemberModelChoice> = {};
      for (const [aid, ch] of Object.entries(room.memberModelChoices)) {
        if (nextSet.has(aid)) filtered[aid] = ch;
      }
      nextMemberModels = Object.keys(filtered).length > 0 ? filtered : undefined;
    }

    const saved = this.updateRoomStatus(room, {
      status: nextStatus,
      memberIds: nextIds,
      memberModelChoices: nextMemberModels,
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
    // 拍板时将每个步骤负责人与审查员当前已显式指定的模型快照锁定进步骤合同，防止中途改全局花名册导致漂移
    const snapshottedSteps = validated.steps.map((s) => {
      const assignee = this.db.getAgent(s.assigneeAgentId);
      const reviewer = s.reviewerAgentId ? this.db.getAgent(s.reviewerAgentId) : undefined;
      const lockedAssigneeModel =
        s.assigneeModelId ||
        (assignee
          ? this.resolveMemberRuntimeChoice(existing, assignee).modelOverride
          : undefined);
      const lockedReviewerModel =
        s.reviewerModelId ||
        (reviewer
          ? this.resolveMemberRuntimeChoice(existing, reviewer).modelOverride
          : undefined);
      return {
        ...s,
        assigneeModelId: lockedAssigneeModel,
        reviewerModelId: lockedReviewerModel,
      };
    });
    const approvedPlan: CollaborationPlan = {
      ...validated,
      steps: snapshottedSteps,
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

  /**
   * 为已有任务群动态绑定、更换或解绑本地工作目录（支持开启/切换 Git Worktree 隔离）
   */
  async updateWorkspace(
    roomId: string,
    rawWorkspaceDir: string,
    useWorktree?: boolean,
  ): Promise<Room> {
    let room = this.db.getRoom(roomId);
    if (!room) throw new Error('任务群不存在');

    const nextDir = rawWorkspaceDir.trim() ? expandHomePath(rawWorkspaceDir.trim()) : '';
    const nextUseWorktree = Boolean(useWorktree && nextDir);

    if (nextDir) {
      let stat;
      try {
        stat = await fs.stat(nextDir);
      } catch {
        throw new Error(`工作目录不存在或无法访问：${nextDir}`);
      }
      if (!stat.isDirectory()) {
        throw new Error(`该路径不是有效文件夹：${nextDir}`);
      }
    }

    const sameDir = room.workspaceDir === nextDir;
    const sameWorktree = Boolean(room.useWorktree) === nextUseWorktree;
    if (sameDir && sameWorktree) {
      return room;
    }

    if (this.isRunning(roomId)) {
      room = await this.pauseRoom(roomId);
    } else {
      room = this.db.getRoom(roomId) ?? room;
    }

    // 保护已有隔离 Worktree 中尚未合并或尚未提交的成果，防止切换目录时误丢代码
    if (room.worktreePath && (!sameDir || !nextUseWorktree)) {
      const gitStatus = await getRoomGitStatus(room).catch(() => null);
      if (gitStatus && (gitStatus.changedFiles.length > 0 || gitStatus.aheadCommits > 0)) {
        throw new Error(
          `当前独立 Worktree 分支（${room.worktreeBranch ?? 'am'}）存在未合并变更（${gitStatus.changedFiles.length} 个改动文件 / ${gitStatus.aheadCommits} 个领先提交），请先在右侧「Git」面板合并或回滚后再更换工作目录`,
        );
      }
      await cleanupRoomWorktree(room).catch(() => {});
    }

    let worktreeInfo: { worktreePath: string; worktreeBranch: string; baseBranch: string } | null = null;
    if (nextUseWorktree) {
      if (sameDir && room.worktreePath) {
        worktreeInfo = {
          worktreePath: room.worktreePath,
          worktreeBranch: room.worktreeBranch ?? `am/${room.id}`,
          baseBranch: room.baseBranch ?? 'main',
        };
      } else {
        worktreeInfo = await createRoomWorktree(nextDir, room.id, this.db.dataDir);
      }
    }

    // 清理旧会话缓存，确保后续各 CLI/ACP 在新工作目录重新建立上下文
    this.db.clearRoomSessions(room.id);
    closeAcpSessionsByPrefix(`${room.id}:`);

    // 若存在因「缺工作目录」而被阻塞的步骤，绑定有效目录后顺手清空其缺目录归因，方便立刻一键重跑
    let patchedPlan = room.plan;
    if (nextDir && patchedPlan) {
      const updatedSteps = patchedPlan.steps.map((s) =>
        s.blockedReason === 'missing_workspace'
          ? {
              ...s,
              reviewSummary: s.reviewSummary
                ? `${s.reviewSummary}（已补绑工作目录，可重跑落盘）`
                : undefined,
            }
          : s,
      );
      patchedPlan = { ...patchedPlan, steps: updatedSteps };
    }

    const updated = this.updateRoomStatus(room, {
      workspaceDir: nextDir,
      useWorktree: Boolean(worktreeInfo),
      worktreePath: worktreeInfo?.worktreePath,
      worktreeBranch: worktreeInfo?.worktreeBranch,
      baseBranch: worktreeInfo?.baseBranch,
      plan: patchedPlan,
    });
    if (!updated) throw new Error('任务群已被删除');

    if (nextDir) {
      this.postSystemMessage(
        updated,
        worktreeInfo
          ? `📂 工作目录已绑定为 \`${nextDir}\`，并已创建独立 Git Worktree 分支 \`${worktreeInfo.worktreeBranch}\`（路径 \`${worktreeInfo.worktreePath}\`）。后续可写步骤与 \`@成员\` 将具备真实文件修改权限。`
          : `📂 工作目录已绑定为 \`${nextDir}\`。后续可写步骤与 \`@成员\` 将具备真实文件修改权限（旧 CLI 会话已自动重置以切入新目录）。`,
        'status',
      );
    } else {
      this.postSystemMessage(
        updated,
        '📂 已解除工作目录绑定，本群已切回**纯只读讨论模式**（所有成员仅输出方案与补丁，不会修改本地磁盘文件）。',
        'status',
      );
    }

    return updated;
  }

  /**
   * 人工介入处理已阻塞或失败的步骤：放行通过 / 跳过本步 / 重跑本步
   */
  async resolveStep(
    roomId: string,
    stepId: string,
    action: 'approve_anyway' | 'skip' | 'retry',
  ): Promise<Room> {
    if (this.isRunning(roomId)) {
      throw new Error('该任务群正在运行中，请先暂停后再处理步骤状态');
    }
    const existing = this.db.getRoom(roomId);
    if (!existing) throw new Error('任务群不存在');
    if (!existing.plan?.approved) {
      throw new Error('当前分工方案尚未拍板确认，无法调整执行步骤');
    }

    const idx = existing.plan.steps.findIndex((s) => s.id === stepId);
    if (idx === -1) {
      throw new Error('未找到对应的执行步骤');
    }

    const targetStep = existing.plan.steps[idx];
    const nowIso = new Date().toISOString();
    const steps = existing.plan.steps.map((s, i) => {
      if (i !== idx) return s;
      if (action === 'approve_anyway') {
        return {
          ...s,
          status: 'done' as const,
          reviewVerdict: 'pass' as const,
          blockedReason: undefined,
          reviewSummary: undefined,
          reviewMustFix: undefined,
          finishedAt: nowIso,
        };
      }
      if (action === 'skip') {
        return {
          ...s,
          status: 'skipped' as const,
          blockedReason: undefined,
          finishedAt: nowIso,
        };
      }
      // retry：保留上次阻塞/审查上下文（让执行者不再失忆），但重置自动返工配额
      return {
        ...s,
        status: 'pending' as const,
        reworkCount: 0,
        blockedReason: undefined,
      };
    });

    const nextPendingIdx = steps.findIndex((s) => s.status !== 'done' && s.status !== 'skipped');
    const updated = this.updateRoomStatus(existing, {
      status: 'executing',
      currentStepIndex: nextPendingIdx === -1 ? idx : nextPendingIdx,
      plan: { ...existing.plan, steps },
    });
    if (!updated) throw new Error('任务群已被删除');

    if (action === 'approve_anyway') {
      this.postSystemMessage(
        updated,
        `✅ 你已人工拍板放行第 ${targetStep.order} 步「${targetStep.title}」，流水线将继续推进后续环节…`,
        'status',
      );
    } else if (action === 'skip') {
      this.postSystemMessage(
        updated,
        `⏭️ 你已跳过第 ${targetStep.order} 步「${targetStep.title}」，流水线将继续推进后续环节…`,
        'status',
      );
    } else {
      this.postSystemMessage(
        updated,
        `🔁 正在携带最新上下文重新执行第 ${targetStep.order} 步「${targetStep.title}」…`,
        'status',
      );
    }

    this.launchExecutionLoop(updated);
    return updated;
  }

  /** 随时暂停正在运行的 CLI 进程，并等待执行循环与子进程清理屏障收敛 */
  async pauseRoom(roomId: string): Promise<Room> {
    const existing = this.db.getRoom(roomId);
    if (!existing) throw new Error('任务群不存在');

    this.queuedFollowups.delete(roomId);
    const controller = this.controllers.get(roomId);
    const pendingRun = this.runPromises.get(roomId);
    this.cancelRoomPermissions(roomId);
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

  /**
   * 将房间工作区与执行进度一键无损回滚至指定步骤 Checkpoint（回滚前自动生成备份快照）
   */
  async rollbackToCheckpoint(
    roomId: string,
    checkpointId: string,
  ): Promise<{ room: Room; backupCheckpoint: RoomCheckpoint | null; restoredFilesCount: number }> {
    const existing = this.db.getRoom(roomId);
    if (!existing) throw new Error('任务群不存在');

    const target = this.db.getCheckpoint(checkpointId);
    if (!target || target.roomId !== roomId) {
      throw new Error('未找到对应的步骤检查点');
    }

    let room = existing;
    if (this.isRunning(roomId)) {
      room = await this.pauseRoom(roomId);
    }

    const { backupCheckpoint, restoredFilesCount } = await rollbackWorkspaceToCheckpoint(
      room,
      target,
    );
    if (backupCheckpoint) {
      this.db.saveCheckpoint(backupCheckpoint);
      this.hub.broadcast({ type: 'checkpoint:created', checkpoint: backupCheckpoint });
    }

    // 清理旧会话池与持久化 session，防止智能体沿用回滚前的旧文件记忆
    this.db.clearRoomSessions(roomId);
    closeAcpSessionsByPrefix(`${roomId}:`);

    let patchedPlan = room.plan;
    if (patchedPlan) {
      const targetOrder = target.stepOrder ?? 0;
      const steps = patchedPlan.steps.map((s) => {
        if (s.order <= targetOrder) return s;
        return {
          ...s,
          status: 'pending' as const,
          reviewVerdict: undefined,
          reworkCount: 0,
          startedAt: undefined,
          finishedAt: undefined,
        };
      });
      patchedPlan = { ...patchedPlan, steps };
    }

    const nextIdx = Math.max(
      0,
      (patchedPlan?.steps ?? []).findIndex((s) => s.status !== 'done'),
    );
    const updated = this.updateRoomStatus(room, {
      status: 'paused',
      currentStepIndex: nextIdx,
      plan: patchedPlan,
    });
    const finalRoom = updated ?? room;

    this.postSystemMessage(
      finalRoom,
      `⏪ 已将工作区无损回滚至检查点 **「${target.label}」**（恢复 ${restoredFilesCount} 个受管文件${
        backupCheckpoint ? '，并已自动保存回滚前备份快照' : ''
      }）。后续未完成环节已重置为待开始，可随时点击“继续执行”重跑。`,
      'status',
    );

    return { room: finalRoom, backupCheckpoint, restoredFilesCount };
  }

  private launchExecutionLoop(room: Room) {
    const controller = new AbortController();
    this.controllers.set(room.id, controller);
    this.runningRooms.add(room.id);
    this.activeRunKind.set(room.id, 'execute');

    const runPromise = this.runExecutionLoop(room.id, controller.signal).finally(() => {
      if (this.controllers.get(room.id) === controller) {
        this.controllers.delete(room.id);
        this.activeRunKind.delete(room.id);
      }
      this.runningRooms.delete(room.id);
      if (this.runPromises.get(room.id) === runPromise) {
        this.runPromises.delete(room.id);
      }

      // 若在任务收尾瞬间（如刚置为 completed 正在写用量卡时）有用户追问入队，收尾完毕后立刻接力执行
      if (!controller.signal.aborted && !this.stoppingRooms.has(room.id) && this.db.getRoom(room.id)) {
        const queue = this.queuedFollowups.get(room.id);
        const next = queue?.shift();
        if (queue && queue.length === 0) this.queuedFollowups.delete(room.id);
        if (next) {
          this.launchDirectFollowup(room.id, next);
        }
      }
    });
    this.runPromises.set(room.id, runPromise);
  }

  private async runExecutionLoop(roomId: string, signal: AbortSignal) {
    let room: Room | null = this.db.getRoom(roomId) ?? null;
    if (!room || !room.plan) return;

    try {
      const steps: WorkflowStep[] = [...room.plan.steps];
      const MAX_AUTO_REWORK = 1;

      // 在正式开工前捕获一份工作区基线 Checkpoint（若本群尚未打过快照）
      const existingCheckpoints = this.db.listCheckpoints(room.id);
      let latestTreeSha = existingCheckpoints[existingCheckpoints.length - 1]?.treeSha;
      if (existingCheckpoints.length === 0 && (room.worktreePath || room.workspaceDir)) {
        const baseline = await captureRoomCheckpoint(room, {
          stepOrder: 0,
          label: '开工前工作区基线',
        }).catch(() => null);
        if (baseline && this.db.getRoom(room.id)) {
          this.db.saveCheckpoint(baseline);
          this.hub.broadcast({ type: 'checkpoint:created', checkpoint: baseline });
          latestTreeSha = baseline.treeSha;
        }
      }

      /** 判断某步骤在规划中是否预期写工作区 */
      const stepRequestsWrite = (step: WorkflowStep): boolean => {
        if (step.writeAccess === 'read_only') return false;
        const role = room!.plan!.roles.find((r) => r.agentId === step.assigneeAgentId);
        return step.writeAccess === 'workspace_write' || role?.writeAccess === 'workspace_write';
      };

      /** 判断某步骤有效的写权限模式（优先步骤级细粒度权限，其次角色级权限） */
      const resolveStepAccessMode = (step: WorkflowStep): 'read_only' | 'workspace_write' => {
        if (step.writeAccess === 'read_only') return 'read_only';
        const assignee = this.db.getAgent(step.assigneeAgentId);
        const requestedWrite = stepRequestsWrite(step);
        return requestedWrite &&
          assignee?.capabilities.canEditFiles &&
          (room!.worktreePath || room!.workspaceDir)
          ? 'workspace_write'
          : 'read_only';
      };

      /** 执行单个步骤（含真实 Git Diff 审查与最多 1 次自动返工闭环） */
      const executeStepAtIndex = async (i: number) => {
        const step = steps[i];
        if (signal.aborted) throw new Error('执行已暂停');

        const assignee = this.db.getAgent(step.assigneeAgentId);
        if (!assignee) {
          steps[i] = {
            ...step,
            status: 'failed',
            blockedReason: 'runtime_error',
            reviewSummary: `第 ${step.order} 步负责人已不存在`,
          };
          room = this.updateRoomStatus(room!, {
            currentStepIndex: i,
            plan: { ...room!.plan!, steps },
          });
          throw new Error(`第 ${step.order} 步负责人已不存在，已暂停执行，请调整成员或重新分工`);
        }

        const role = room!.plan!.roles.find((r) => r.agentId === assignee.id);
        const requestedWrite = stepRequestsWrite(step);
        const accessMode = resolveStepAccessMode(step);
        const downgradedNoWorkspace =
          requestedWrite && accessMode === 'read_only' && !(room!.worktreePath || room!.workspaceDir);

        this.postSystemMessage(
          room!,
          `**第 ${step.order}/${steps.length} 步「${step.title}」启动** — 交由 **${assignee.name}**（${role?.roleTitle ?? '执行成员'}，${
            accessMode === 'workspace_write'
              ? '可写工作区'
              : downgradedNoWorkspace
                ? '只读·未绑目录已降级'
                : '只读'
          }）负责，预期产出：${step.expectedDeliverable}`,
          'step_start',
          { stepId: step.id, order: step.order, assigneeAgentId: assignee.id },
        );

        let reworkCount = step.reworkCount ?? 0;
        const priorReviewerName = step.reviewerAgentId
          ? this.db.getAgent(step.reviewerAgentId)?.name ?? '上次审查/系统'
          : '上次执行';
        // 若该步骤曾因审查未过或阻塞暂停，重试时自动注入上次诊断上下文，避免执行者“失忆”重复踩坑
        let reworkFeedback: { reviewerName: string; reviewContent: string; mustFix?: string[] } | undefined =
          step.reviewSummary || (step.reviewMustFix && step.reviewMustFix.length > 0)
            ? {
                reviewerName: priorReviewerName,
                reviewContent: step.reviewSummary || '上次执行未能通过审查，请结合以下问题清单修正。',
                mustFix: step.reviewMustFix,
              }
            : undefined;
        let latestArtifact: ArtifactItem | undefined;

        // 支持首次交付 + 被审查员打回 request_changes 后的自动返工闭环
        // eslint-disable-next-line no-constant-condition
        while (true) {
          if (signal.aborted) throw new Error('执行已暂停');
          const currentRoom = this.db.getRoom(roomId);
          if (!currentRoom) return;
          room = currentRoom;

          const priorArtifacts = this.db.listArtifacts(room.id);
          const recentUserNotes = this.db
            .listMessages(room.id)
            .filter((m) => m.senderType === 'user')
            .slice(-5);
          const stepSyncEnabled = room.syncMemory !== false;
          const workspaceMemories = stepSyncEnabled
            ? this.db.listMemories(room.workspaceDir || '__global__')
            : [];
          const sharedState = stepSyncEnabled
            ? await readSharedStateMd(room.worktreePath || room.workspaceDir)
            : null;
          const roomAttachments = this.collectRoomAttachments(room.id);
          const stepSkills = await resolveActiveSkills({
            roomSkillIds: room.skillIds,
            inlineTexts: [
              room.objective,
              steps[i].description,
              ...recentUserNotes.map((m) => m.content),
            ],
            workspaceDir: room.worktreePath || room.workspaceDir,
            dataDir: this.db.dataDir,
          });

          const execPrompt = buildStepExecutionPrompt({
            room,
            agent: assignee,
            role,
            step: steps[i],
            plan: room.plan!,
            accessMode,
            requestedWrite,
            priorArtifacts,
            recentUserNotes,
            memories: workspaceMemories,
            sharedStateMd: sharedState?.content,
            attachments: roomAttachments,
            skillsBlock: formatActiveSkillsPromptBlock(stepSkills, 'execute'),
            reworkFeedback,
          });

          const stagePrefix = reworkFeedback
            ? reworkCount > 0
              ? `返工修复 (${reworkCount}/${MAX_AUTO_REWORK}) · 步骤 ${step.order}/${steps.length}`
              : `重试修复 · 步骤 ${step.order}/${steps.length}`
            : `步骤 ${step.order}/${steps.length} · ${step.title}`;

          const result = await this.invokeAgentToChat({
            room,
            agent: assignee,
            prompt: execPrompt,
            accessMode,
            phaseHint: 'execute',
            modelOverride: steps[i].assigneeModelId,
            kind: 'step_output',
            roleBadge: reworkFeedback ? `${role?.roleTitle ?? '执行成员'} · 返工修复` : role?.roleTitle ?? '执行成员',
            stageLabel: stagePrefix,
            signal,
            attachments: roomAttachments,
          });

          if (!this.db.getRoom(room.id)) return;

          latestArtifact = {
            id: `art_${nanoid(8)}`,
            roomId: room.id,
            stepId: step.id,
            authorAgentId: assignee.id,
            authorName: assignee.name,
            title: reworkFeedback
              ? `步骤 ${step.order}（返工 v${reworkCount + 1}）：${step.title}`
              : `步骤 ${step.order}：${step.title}`,
            kind: 'markdown',
            content: result.content,
            createdAt: new Date().toISOString(),
          };
          this.db.saveArtifact(latestArtifact);
          this.hub.broadcast({ type: 'artifact:created', artifact: latestArtifact });

          // 若未配置独立交叉审查员，直接通过本步骤
          if (!step.reviewerAgentId || step.reviewerAgentId === assignee.id || signal.aborted) {
            steps[i] = {
              ...steps[i],
              status: 'done',
              reviewSummary: undefined,
              reviewMustFix: undefined,
              blockedReason: undefined,
              reworkCount,
              finishedAt: new Date().toISOString(),
              artifactId: latestArtifact.id,
            };
            break;
          }

          const reviewer = this.db.getAgent(step.reviewerAgentId);
          if (!reviewer) {
            throw new Error(`第 ${step.order} 步指定的审查员已不存在，已暂停等待你确认是否跳过审查或更换审查员`);
          }
          const reviewerRole = room.plan!.roles.find((r) => r.agentId === reviewer.id);
          // 自动抓取真实工作区 Git Diff 注入给审查员交叉核验
          const gitDiffSummary = await captureWorkspaceDiffForReview(room).catch(() => '');

          this.postSystemMessage(
            room,
            `@${reviewer.slug} 请以只读模式结合工作区真实 Diff 审查 **${assignee.name}** 刚提交的第 ${step.order} 步成果。`,
          );

          const reviewPrompt = buildStepReviewPrompt({
            room,
            reviewer,
            reviewerRole,
            step: steps[i],
            assigneeName: assignee.name,
            executionAccessMode: accessMode,
            requestedWrite,
            deliverableContent: result.content,
            gitDiffSummary,
            skillsBlock: formatActiveSkillsPromptBlock(stepSkills, 'review'),
          });
          const reviewRes = await this.invokeAgentToChat({
            room,
            agent: reviewer,
            prompt: reviewPrompt,
            accessMode: 'read_only',
            phaseHint: 'review',
            modelOverride: steps[i].reviewerModelId,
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
            title: reworkFeedback
              ? `复审报告 · 步骤 ${step.order}（第 ${reworkCount} 次返工后）`
              : `审查报告 · 步骤 ${step.order}`,
            kind: 'report',
            content: reviewRes.content,
            createdAt: new Date().toISOString(),
          };
          this.db.saveArtifact(reviewArt);
          this.hub.broadcast({ type: 'artifact:created', artifact: reviewArt });

          const decision = parseReviewDecision(reviewRes.content);
          if (decision.verdict === 'pass') {
            steps[i] = {
              ...steps[i],
              status: 'done',
              reviewVerdict: 'pass',
              reviewSummary: undefined,
              reviewMustFix: undefined,
              blockedReason: undefined,
              reworkCount,
              finishedAt: new Date().toISOString(),
              artifactId: latestArtifact.id,
            };
            break;
          }

          if (decision.verdict === 'request_changes' && reworkCount < MAX_AUTO_REWORK) {
            reworkCount += 1;
            steps[i] = {
              ...steps[i],
              reworkCount,
              reviewVerdict: 'request_changes',
              reviewSummary: summarizeReviewOpinion(reviewRes.content),
              reviewMustFix: decision.mustFix,
            };
            reworkFeedback = {
              reviewerName: reviewer.name,
              reviewContent: reviewRes.content,
              mustFix: decision.mustFix,
            };
            this.postSystemMessage(
              room,
              `🔄 **${reviewer.name}** 审查结论为「需修改完善」，已自动交回 **${assignee.name}** 按审查意见执行第 ${reworkCount}/${MAX_AUTO_REWORK} 次返工修复…`,
              'status',
            );
            continue;
          }

          // 达到自动返工上限或被标记为 blocked：持久化结构化归因并交由人类决策
          const blockedReason: StepBlockedReason =
            downgradedNoWorkspace
              ? 'missing_workspace'
              : decision.verdict === 'blocked'
                ? 'review_blocked'
                : 'review_changes';
          steps[i] = {
            ...steps[i],
            status: 'failed',
            reviewVerdict: decision.verdict,
            reviewSummary: summarizeReviewOpinion(reviewRes.content),
            reviewMustFix: decision.mustFix,
            blockedReason,
            reworkCount,
            artifactId: latestArtifact.id,
          };
          room = this.updateRoomStatus(room, {
            currentStepIndex: i,
            plan: { ...room.plan!, steps },
          });
          throw new Error(
            blockedReason === 'missing_workspace'
              ? `第 ${step.order} 步因本群尚未绑定本地工作目录而被限制为只读，无法真实落盘修改文件。请点击下方「绑定工作目录并重跑」，或选择「人工放行」直接推进后续环节。`
              : decision.verdict === 'blocked'
                ? `第 ${step.order} 步被审查员 ${reviewer.name} 标记为阻塞（blocked），已暂停等待你拍板处理（可在下方选择重试、人工放行或跳过本步）`
                : `第 ${step.order} 步经自动返工后仍需修改，已暂停等待你进一步指示（可在下方选择重试、人工放行或跳过本步）`,
          );
        }

        room = this.updateRoomStatus(room!, {
          currentStepIndex: i,
          plan: { ...room!.plan!, steps },
        });

        // 每完成一个可写工作区环节，自动打一个零污染 Git Checkpoint 快照供单步 Diff 审查与一键回滚
        if (room && accessMode === 'workspace_write') {
          const stepCp = await captureRoomCheckpoint(room, {
            stepId: step.id,
            stepOrder: step.order,
            label: `步骤 ${step.order} 完成：${step.title}`,
            parentTreeSha: latestTreeSha,
          }).catch(() => null);
          if (stepCp && this.db.getRoom(room.id)) {
            this.db.saveCheckpoint(stepCp);
            this.hub.broadcast({ type: 'checkpoint:created', checkpoint: stepCp });
            latestTreeSha = stepCp.treeSha;
          }
        }
      };

      // 按批次（Wave）推进：无依赖冲突的连续只读步骤自动并行加速，涉及写工作区的步骤严格独占串行
      while (true) {
        if (signal.aborted) throw new Error('执行已暂停');
        const firstPendingIdx = steps.findIndex((s) => s.status !== 'done' && s.status !== 'skipped');
        if (firstPendingIdx === -1) break;

        const doneOrders = new Set(
          steps.filter((s) => s.status === 'done' || s.status === 'skipped').map((s) => s.order),
        );
        const isDepsSatisfied = (s: WorkflowStep, idx: number): boolean => {
          if (Array.isArray(s.dependsOnOrders)) {
            return s.dependsOnOrders.every((ord) => doneOrders.has(ord));
          }
          // 未显式声明 dependsOnOrders 时保持与原流水线一致的严格前后序语义
          return idx === firstPendingIdx;
        };

        const firstStep = steps[firstPendingIdx];
        const waveIndices: number[] = [firstPendingIdx];

        if (resolveStepAccessMode(firstStep) === 'read_only') {
          const usedAgents = new Set<string>([firstStep.assigneeAgentId]);
          for (let j = firstPendingIdx + 1; j < steps.length; j += 1) {
            const cand = steps[j];
            if (cand.status === 'done' || cand.status === 'skipped') continue;
            // 一旦遇到写步骤则停止向后合并，保证写操作前后序隔离
            if (resolveStepAccessMode(cand) !== 'read_only') break;
            // 仅当步骤显式声明了空的或已完成的前置依赖，且不与同批成员撞车时并行启动
            if (
              Array.isArray(cand.dependsOnOrders) &&
              isDepsSatisfied(cand, j) &&
              !usedAgents.has(cand.assigneeAgentId)
            ) {
              waveIndices.push(j);
              usedAgents.add(cand.assigneeAgentId);
            } else {
              break;
            }
          }
        }

        const nowIso = new Date().toISOString();
        for (const idx of waveIndices) {
          steps[idx] = { ...steps[idx], status: 'running', startedAt: nowIso };
        }
        room = this.updateRoomStatus(room!, {
          currentStepIndex: waveIndices[0],
          plan: { ...room!.plan!, steps },
        });
        if (!room) return;

        if (waveIndices.length > 1) {
          this.postSystemMessage(
            room,
            `⚡ 检测到 ${waveIndices.length} 个互不依赖的只读环节（${waveIndices
              .map((idx) => `第 ${steps[idx].order} 步「${steps[idx].title}」`)
              .join('、')}），已并行唤醒同步推进！`,
          );
          await Promise.all(waveIndices.map((idx) => executeStepAtIndex(idx)));
        } else {
          await executeStepAtIndex(waveIndices[0]);
        }

        if (!this.db.getRoom(roomId)) return;
      }

      // 终态护栏：必须全部步骤为 done/skipped 才允许标记为 completed
      if (!steps.every((s) => s.status === 'done' || s.status === 'skipped')) {
        throw new Error('存在未成功完成的步骤，无法标记任务群为已完成');
      }

      room = this.updateRoomStatus(room, { status: 'completed' });
      if (!room) return;

      // 任务群完结后的记忆同步：默认与 Codex / Antigravity / T3 共享的 docs/memory/STATE.md 互通（严防重复存储）；若用户关闭同步则完全无痕跳过
      let memoryNote = '（本群已设为「不同步记忆」，未写入共享记忆 `STATE.md` 或长期记忆本）';
      if (room.syncMemory !== false) {
        const allArtifacts = this.db.listArtifacts(room.id).filter((a) => a.kind !== 'plan');
        const summaryLines = allArtifacts
          .slice(-3)
          .map((a) => `- ${a.title}（${a.authorName}）：${a.content.replace(/\s+/g, ' ').slice(0, 140)}`)
          .join('\n');
        const hasCodeChanges = this.db
          .listCheckpoints(room.id)
          .some((cp) => cp.changedFilesCount > 0);
        const sharedRes = await syncSharedStateMd({
          cwd: room.worktreePath || room.workspaceDir,
          roomTitle: room.title,
          summaryLine: room.plan!.summary,
          hasCodeChanges,
        }).catch(() => ({ synced: false }));

        if (sharedRes.synced) {
          memoryNote = '并已原地同步更新跨端唯一共享记忆 **`docs/memory/STATE.md`**（Codex / Antigravity / T3 Code 可直接读取）';
        } else {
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
          memoryNote = '并已自动写入一条**工作区长期记忆**供后续任务群复用';
        }
      }

      this.postSystemMessage(
        room,
        `全部 ${steps.length} 个环节已完成！所有交付物已沉淀在右侧「产物」面板，${memoryNote}。${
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
        s.status === 'running'
          ? {
              ...s,
              status: failedOrPending,
              ...(failedOrPending === 'failed' && !s.blockedReason
                ? {
                    blockedReason: 'runtime_error' as StepBlockedReason,
                    reviewSummary: msg.slice(0, 320),
                  }
                : {}),
            }
          : s,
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
   * 处理用户在群里发出的消息：
   * - 首次建群未商量过分工时才发起首次协商；
   * - 一旦首次分工已确定，后续发话无论是 @谁 还是直接补充指令，一律延续既定角色与权限直接干活/回复，绝不再重复跑商量分工（除非显式点击重议）！
   */
  async handleUserMessage(
    roomId: string,
    content: string,
    triggerRenegotiate = false,
    attachments: AttachmentItem[] = [],
    messageOverrides?: {
      modelOverride?: string;
      effortOverride?: ReasoningEffort;
      skillIds?: string[];
    },
  ): Promise<ChatMessage> {
    const room = this.db.getRoom(roomId);
    if (!room) throw new Error('任务群不存在');

    const cleanContent =
      content.trim() ||
      (attachments.length > 0 ? `分享了 ${attachments.length} 个参考文件 / 路径` : '');

    const msgMeta: Record<string, unknown> = {};
    if (attachments.length > 0) msgMeta.attachments = attachments;
    if (messageOverrides?.skillIds && messageOverrides.skillIds.length > 0) {
      msgMeta.skillIds = messageOverrides.skillIds;
    }

    const userMsg: ChatMessage = {
      id: `msg_${nanoid(10)}`,
      roomId: room.id,
      senderType: 'user',
      senderId: 'user',
      senderName: '你',
      phase: room.status,
      kind: 'text',
      content: cleanContent,
      metadata: Object.keys(msgMeta).length > 0 ? msgMeta : undefined,
      createdAt: new Date().toISOString(),
    };
    this.db.saveMessage(userMsg);
    this.hub.broadcast({ type: 'message:created', message: userMsg });

    // 1. 仅当用户主动点击「按意见重议」时，强制重新商量分工
    if (triggerRenegotiate && !this.isRunning(roomId)) {
      this.startNegotiation(roomId, cleanContent);
      return userMsg;
    }

    const members = this.getRoomMembers(room);
    const escapeReg = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const mentioned = members.filter((m) => {
      // 兼容中文紧邻无空格写法（如 "@codex帮我改一下"、"@Codex："）
      const slugRe = new RegExp(`@${escapeReg(m.slug)}(?![a-zA-Z0-9_-])`, 'i');
      const nameRe = new RegExp(`@${escapeReg(m.name)}(?![a-zA-Z0-9_-])`, 'i');
      return slugRe.test(cleanContent) || nameRe.test(cleanContent);
    });

    // 2. 若当前房间正在后台执行中：对话模式或流水线完结收尾瞬间自动排队接力执行；执行中明确提示注入下一环节
    if (this.isRunning(roomId)) {
      const runKind = this.activeRunKind.get(roomId);
      if (runKind === 'chat' || room.status === 'completed') {
        const list = this.queuedFollowups.get(roomId) ?? [];
        list.push({ content: cleanContent, attachments, messageOverrides });
        this.queuedFollowups.set(roomId, list);
        this.postSystemMessage(
          room,
          `📥 已加入待处理队列（第 ${list.length} 条${
            mentioned.length > 0 ? `，呼叫 ${mentioned.map((m) => `@${m.slug}`).join(' / ')}` : ''
          }），当前输出收尾后将自动接着响应。`,
          'status',
        );
      } else {
        this.postSystemMessage(
          room,
          `📝 已记录你的补充说明${
            mentioned.length > 0 ? `（含 ${mentioned.map((m) => `@${m.slug}`).join(' / ')}）` : ''
          }，将自动注入下一执行环节上下文；如需立即打断当前步骤并单独对话，请先点击右上角「暂停」。`,
          'status',
        );
      }
      return userMsg;
    }

    // 3. 若本群尚未产生过任何分工方案，且用户没有点名 @特定成员单聊 -> 触发首次分工协商
    if (!room.plan && room.status === 'briefing' && mentioned.length === 0) {
      this.startNegotiation(roomId, cleanContent);
      return userMsg;
    }

    // 4. 若正停留在首次「等你拍板」（尚未批准过），且用户没点名 @特定人 -> 视为对首次草案提修改意见
    if (room.status === 'pending_approval' && !room.plan?.approved && mentioned.length === 0) {
      this.startNegotiation(roomId, cleanContent);
      return userMsg;
    }

    // 5. 会话延续直驱模式：已有分工（或明确 @了谁），直接唤醒目标成员干活/回复，绝不重复商量分工！
    this.launchDirectFollowup(roomId, {
      content: cleanContent,
      attachments,
      messageOverrides,
    });

    return userMsg;
  }

  /** 启动直接跟进对话 / @点名派活，并在本轮结束后自动消耗排队中的后续消息 */
  private launchDirectFollowup(roomId: string, payload: QueuedFollowup): void {
    const room = this.db.getRoom(roomId);
    if (!room) return;
    const members = this.getRoomMembers(room);
    if (members.length === 0) return;

    const cleanContent = payload.content;
    const attachments = payload.attachments;
    const messageOverrides = payload.messageOverrides;

    const escapeReg = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const mentioned = members.filter((m) => {
      // 兼容中文紧邻无空格写法（如 "@codex帮我改一下"、"@Codex："）
      const slugRe = new RegExp(`@${escapeReg(m.slug)}(?![a-zA-Z0-9_-])`, 'i');
      const nameRe = new RegExp(`@${escapeReg(m.name)}(?![a-zA-Z0-9_-])`, 'i');
      return slugRe.test(cleanContent) || nameRe.test(cleanContent);
    });

    let targets = mentioned;
    if (targets.length === 0 && members.length > 0) {
      const recentMsgs = this.db.listMessages(room.id);
      const memberMap = new Map(members.map((m) => [m.id, m]));
      const writerIds = new Set(
        (room.plan?.roles ?? [])
          .filter((r) => r.writeAccess === 'workspace_write' && memberMap.has(r.agentId))
          .map((r) => r.agentId),
      );
      let picked: AgentConfig | undefined;
      // 若首次分工存在主力编码/可写角色，优先选最近活跃的主力可写成员（避免完结前最后一条是只读审查员导致跟进指令无法改文件）
      if (writerIds.size > 0) {
        for (let i = recentMsgs.length - 1; i >= 0; i -= 1) {
          const m = recentMsgs[i];
          if (m.senderType === 'agent' && writerIds.has(m.senderId)) {
            picked = memberMap.get(m.senderId);
            break;
          }
        }
        if (!picked) {
          const firstWriterId = Array.from(writerIds)[0];
          if (firstWriterId) picked = memberMap.get(firstWriterId);
        }
      }
      // 若全群均为只读讨论角色，则延续上一位在本群发言的成员 -> 议程主持人 -> 首位成员
      if (!picked) {
        for (let i = recentMsgs.length - 1; i >= 0; i -= 1) {
          const m = recentMsgs[i];
          if (m.senderType === 'agent' && memberMap.has(m.senderId)) {
            picked = memberMap.get(m.senderId);
            break;
          }
        }
      }
      if (!picked && room.facilitatorId && memberMap.has(room.facilitatorId)) {
        picked = memberMap.get(room.facilitatorId);
      }
      targets = [picked ?? members[0]];
    }

    if (targets.length === 0) return;

    const controller = new AbortController();
    this.controllers.set(roomId, controller);
    this.runningRooms.add(roomId);
    this.activeRunKind.set(roomId, 'chat');

    const runPromise = (async () => {
      try {
        const recent = this.db.listMessages(room.id);
        const recentArtifacts = this.db.listArtifacts(room.id).filter((a) => a.kind !== 'plan');
        const mergedAttachments =
          attachments.length > 0 ? attachments : this.collectRoomAttachments(room.id);
        const hasWorkspace = Boolean(room.worktreePath || room.workspaceDir);
        const planApproved = Boolean(room.plan?.approved);

        for (const target of targets) {
          if (controller.signal.aborted) break;
          const latestRoom = this.db.getRoom(roomId) ?? room;
          const role = latestRoom.plan?.roles.find((r) => r.agentId === target.id);
          // 只要本群首次分工已拍板过，原定可写角色或被用户直接 @点名派活的可编辑成员均可读写工作区干活！
          const allowWrite =
            planApproved &&
            hasWorkspace &&
            target.capabilities.canEditFiles &&
            (role?.writeAccess === 'workspace_write' || mentioned.some((m) => m.id === target.id));
          const accessMode: 'read_only' | 'workspace_write' = allowWrite
            ? 'workspace_write'
            : 'read_only';

          let prevTreeSha: string | undefined;
          if (accessMode === 'workspace_write') {
            const cps = this.db.listCheckpoints(latestRoom.id);
            prevTreeSha = cps[cps.length - 1]?.treeSha;
          }

          const followSyncEnabled = latestRoom.syncMemory !== false;
          const followMemories = followSyncEnabled
            ? this.db.listMemories(latestRoom.workspaceDir || '__global__')
            : [];
          const followSharedState = followSyncEnabled
            ? await readSharedStateMd(latestRoom.worktreePath || latestRoom.workspaceDir)
            : null;
          const turnSkills = await resolveActiveSkills({
            roomSkillIds: latestRoom.skillIds,
            overrideSkillIds: messageOverrides?.skillIds,
            inlineTexts: [latestRoom.objective, cleanContent],
            workspaceDir: latestRoom.worktreePath || latestRoom.workspaceDir,
            dataDir: this.db.dataDir,
          });

          const prompt = buildMentionReplyPrompt({
            room: latestRoom,
            agent: target,
            role,
            accessMode,
            recentMessages: recent,
            recentArtifacts,
            userMessage: cleanContent,
            attachments: mergedAttachments,
            memories: followMemories,
            sharedStateMd: followSharedState?.content,
            skillsBlock: formatActiveSkillsPromptBlock(turnSkills, 'execute'),
          });

          // 单条消息模型/推理临时覆盖仅在明确对单个目标发送时生效
          const singleOverride = targets.length === 1 ? messageOverrides : undefined;
          await this.invokeAgentToChat({
            room: latestRoom,
            agent: target,
            prompt,
            accessMode,
            phaseHint: accessMode === 'workspace_write' ? 'execute' : 'chat',
            modelOverride: singleOverride?.modelOverride,
            effortOverride: singleOverride?.effortOverride,
            kind: 'text',
            roleBadge: role?.roleTitle,
            stageLabel:
              accessMode === 'workspace_write'
                ? `直接执行 · @${target.slug} 正在处理你的指令`
                : `定向回复 · @${target.slug} 正在响应`,
            signal: controller.signal,
            attachments: mergedAttachments,
          });

          const afterRoom = this.db.getRoom(latestRoom.id);
          if (accessMode === 'workspace_write' && afterRoom) {
            const cp = await captureRoomCheckpoint(afterRoom, {
              label: `群聊指令执行 (@${target.slug})`,
              parentTreeSha: prevTreeSha,
            }).catch(() => null);
            if (cp && cp.changedFilesCount > 0 && this.db.getRoom(afterRoom.id)) {
              this.db.saveCheckpoint(cp);
              this.hub.broadcast({ type: 'checkpoint:created', checkpoint: cp });
              if (afterRoom.syncMemory !== false) {
                await syncSharedStateMd({
                  cwd: afterRoom.worktreePath || afterRoom.workspaceDir,
                  roomTitle: afterRoom.title,
                  summaryLine: `群聊跟进修改 (@${target.slug})：${cleanContent.slice(0, 90)}`,
                  hasCodeChanges: true,
                }).catch(() => undefined);
              }
            }
          }
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          const msg = err instanceof Error ? err.message : String(err);
          this.postSystemMessage(room, `处理消息出错：${msg}`, 'error');
        }
      } finally {
        if (this.controllers.get(roomId) === controller) {
          this.controllers.delete(roomId);
          this.activeRunKind.delete(roomId);
          this.runPromises.delete(roomId);
        }
        this.runningRooms.delete(roomId);

        // 若未中止且有排队中的后续对话，自动接力取出下一条执行
        if (!controller.signal.aborted && !this.stoppingRooms.has(roomId) && this.db.getRoom(roomId)) {
          const queue = this.queuedFollowups.get(roomId);
          const next = queue?.shift();
          if (queue && queue.length === 0) this.queuedFollowups.delete(roomId);
          if (next) {
            this.launchDirectFollowup(roomId, next);
          }
        }
      }
    })();
    this.runPromises.set(roomId, runPromise);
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
