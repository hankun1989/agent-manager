import type {
  AgentConfig,
  AgentModelCatalog,
  ArtifactItem,
  AttachmentItem,
  ChatMessage,
  CollaborationPlan,
  CreateRoomInput,
  CreateSkillInput,
  DiscoveredCliCandidate,
  GitChangedFile,
  MemoryEntry,
  NegotiationMode,
  PendingPermissionRequest,
  ReasoningEffort,
  Room,
  RoomActivityItem,
  RoomCheckpoint,
  RoomGitStatus,
  RoomMemberModelChoice,
  RoutineTask,
  SequencedServerEvent,
  ServerEvent,
  SkillDetail,
  SkillSummary,
  UpsertAgentInput,
  UpsertMemoryInput,
  UpsertRoutineInput,
  UsageAnalyticsResponse,
  UsageSummary,
} from '@am/shared';

declare global {
  interface Window {
    /** 运行在 Electron 桌面壳中时注入的原生桥接能力 */
    amDesktop?: {
      isElectron: boolean;
      platform: string;
      authToken?: string;
      pickDirectory: () => Promise<string | null>;
      getPathForFile?: (file: File) => string | null;
      onWindowShown?: (callback: () => void) => () => void;
      setTheme?: (mode: 'system' | 'light' | 'dark') => void;
    };
  }
}

/** 为需要鉴权的本地图片预览等 GET URL 附带本机会话令牌 */
export function withAuthTokenUrl(url?: string): string | undefined {
  if (!url) return undefined;
  const token = window.amDesktop?.authToken;
  if (!token) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}token=${encodeURIComponent(token)}`;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  // 仅当请求包含 body 时才设置 Content-Type: application/json，避免 Fastify v5 拒绝空体 DELETE/POST 请求
  const headers: Record<string, string> = {};
  if (init?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const token = window.amDesktop?.authToken;
  if (token) {
    headers['x-am-token'] = token;
  }
  const res = await fetch(url, {
    ...init,
    headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

export const api = {
  health: () =>
    request<{ ok: boolean; name: string; version: string; dataDir: string; defaultWorkspaceDir: string }>(
      '/api/health',
    ),

  // ==================== Agents ====================
  listAgents: () => request<{ agents: AgentConfig[] }>('/api/agents'),
  createAgent: (input: UpsertAgentInput) =>
    request<{ agent: AgentConfig }>('/api/agents', { method: 'POST', body: JSON.stringify(input) }),
  updateAgent: (id: string, patch: Partial<UpsertAgentInput>) =>
    request<{ agent: AgentConfig }>(`/api/agents/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteAgent: (id: string) => request<{ deleted: boolean }>(`/api/agents/${id}`, { method: 'DELETE' }),
  discoverAgents: () =>
    request<{ candidates: DiscoveredCliCandidate[]; adaptersDir: string }>('/api/agents/discover', {
      method: 'POST',
    }),
  testAgent: (id: string) =>
    request<{ ok: boolean; message: string; durationMs: number; agent: AgentConfig }>(
      `/api/agents/${id}/test`,
      { method: 'POST' },
    ),
  getAgentModels: (id: string, refresh = false) =>
    request<{ catalog: AgentModelCatalog }>(
      `/api/agents/${id}/models${refresh ? '?refresh=true' : ''}`,
    ),
  aiConfigureAgent: (payload: {
    helperAgentId: string;
    description: string;
    helpText?: string;
    saveYaml?: boolean;
  }) =>
    request<{ suggestion: UpsertAgentInput; yamlPath?: string }>('/api/agents/ai-configure', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // ==================== Skills（零拷贝多源技能发现与安装） ====================
  listSkills: (workspaceDir?: string, refresh = false) => {
    const qs = new URLSearchParams();
    if (workspaceDir) qs.set('workspaceDir', workspaceDir);
    if (refresh) qs.set('refresh', 'true');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ skills: SkillSummary[]; managedDir: string }>(`/api/skills${suffix}`);
  },
  getSkillDetail: (id: string, workspaceDir?: string) => {
    const qs = workspaceDir ? `?workspaceDir=${encodeURIComponent(workspaceDir)}` : '';
    return request<{ skill: SkillDetail }>(`/api/skills/${encodeURIComponent(id)}${qs}`);
  },
  createSkill: (input: CreateSkillInput) =>
    request<{ skill: SkillSummary }>('/api/skills', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  importSkillPath: (localPath: string) =>
    request<{ skill: SkillSummary }>('/api/skills/import-path', {
      method: 'POST',
      body: JSON.stringify({ path: localPath }),
    }),
  deleteSkill: (id: string) =>
    request<{ deleted: boolean }>(`/api/skills/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // ==================== Rooms & Git Worktree & Usage ====================
  listRooms: () => request<{ rooms: Room[] }>('/api/rooms'),
  createRoom: (input: CreateRoomInput) =>
    request<{ room: Room }>('/api/rooms', { method: 'POST', body: JSON.stringify(input) }),
  getRoomDetail: (id: string) =>
    request<{
      room: Room;
      messages: ChatMessage[];
      artifacts: ArtifactItem[];
      usage: UsageSummary;
      running: boolean;
      activities: RoomActivityItem[];
      pendingPermissions?: PendingPermissionRequest[];
      checkpoints?: RoomCheckpoint[];
      latestSeq?: number;
    }>(`/api/rooms/${id}`),
  getEventsAfter: (afterSeq: number) =>
    request<{ reset: boolean; latestSeq: number; events: SequencedServerEvent[] }>(
      `/api/events?afterSeq=${afterSeq}`,
    ),
  deleteRoom: (id: string) => request<{ deleted: boolean }>(`/api/rooms/${id}`, { method: 'DELETE' }),
  getRoomGit: (id: string) => request<{ git: RoomGitStatus }>(`/api/rooms/${id}/git`),
  getCheckpointDiff: (roomId: string, cpId: string) =>
    request<{ checkpoint: RoomCheckpoint; changedFiles: GitChangedFile[]; diffText: string }>(
      `/api/rooms/${roomId}/checkpoints/${cpId}/diff`,
    ),
  rollbackCheckpoint: (roomId: string, cpId: string) =>
    request<{ room: Room; backupCheckpoint: RoomCheckpoint | null; restoredFilesCount: number }>(
      `/api/rooms/${roomId}/checkpoints/${cpId}/rollback`,
      { method: 'POST' },
    ),
  respondPermission: (
    roomId: string,
    permId: string,
    decision: 'approve' | 'reject',
    optionId?: string,
  ) =>
    request<{ ok: boolean; request: PendingPermissionRequest }>(
      `/api/rooms/${roomId}/permissions/${permId}/respond`,
      { method: 'POST', body: JSON.stringify({ decision, optionId }) },
    ),
  mergeRoomGit: (id: string, commitMessage?: string) =>
    request<{ merged: boolean; message: string; mergedCommit?: string }>(`/api/rooms/${id}/git/merge`, {
      method: 'POST',
      body: JSON.stringify({ commitMessage }),
    }),
  getRoomUsage: (id: string) => request<{ usage: UsageSummary }>(`/api/rooms/${id}/usage`),
  getGlobalUsage: () => request<{ usage: UsageSummary }>('/api/usage/summary'),
  getUsageAnalytics: (limit = 1200) =>
    request<UsageAnalyticsResponse>(`/api/usage/analytics?limit=${limit}`),
  updateRoomEffort: (id: string, executionEffort?: ReasoningEffort) =>
    request<{ ok: boolean; room: Room }>(`/api/rooms/${id}/effort`, {
      method: 'PATCH',
      body: JSON.stringify({ executionEffort: executionEffort ?? null }),
    }),
  updateRoomMemberModels: (
    id: string,
    memberModelChoices: Record<string, RoomMemberModelChoice | null>,
  ) =>
    request<{ ok: boolean; room: Room }>(`/api/rooms/${id}/member-models`, {
      method: 'PATCH',
      body: JSON.stringify({ memberModelChoices }),
    }),
  updateRoomMemorySync: (id: string, syncMemory: boolean) =>
    request<{ ok: boolean; room: Room }>(`/api/rooms/${id}/memory-sync`, {
      method: 'PATCH',
      body: JSON.stringify({ syncMemory }),
    }),
  updateRoomSkills: (id: string, skillIds: string[]) =>
    request<{ ok: boolean; room: Room }>(`/api/rooms/${id}/skills`, {
      method: 'PATCH',
      body: JSON.stringify({ skillIds }),
    }),
  negotiateRoom: (
    id: string,
    feedback?: string,
    options?: { negotiationMode?: NegotiationMode; facilitatorId?: string },
  ) =>
    request<{ ok: boolean; room: Room }>(`/api/rooms/${id}/negotiate`, {
      method: 'POST',
      body: JSON.stringify({
        feedback,
        negotiationMode: options?.negotiationMode,
        facilitatorId: options?.facilitatorId,
      }),
    }),
  updateRoomMembers: (id: string, memberIds: string[], renegotiate = false) =>
    request<{ ok: boolean; room: Room }>(`/api/rooms/${id}/members`, {
      method: 'PATCH',
      body: JSON.stringify({ memberIds, renegotiate }),
    }),
  updateRoomWorkspace: (id: string, workspaceDir: string, useWorktree = false) =>
    request<{ ok: boolean; room: Room }>(`/api/rooms/${id}/workspace`, {
      method: 'PATCH',
      body: JSON.stringify({ workspaceDir, useWorktree }),
    }),
  resolveRoomStep: (id: string, stepId: string, action: 'approve_anyway' | 'skip' | 'retry') =>
    request<{ ok: boolean; room: Room }>(`/api/rooms/${id}/steps/${stepId}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  updateRoomPlan: (id: string, plan: CollaborationPlan) =>
    request<{ room: Room }>(`/api/rooms/${id}/plan`, {
      method: 'PATCH',
      body: JSON.stringify({ plan }),
    }),
  approveRoom: (id: string, plan?: CollaborationPlan) =>
    request<{ ok: boolean; room: Room }>(`/api/rooms/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify({ plan }),
    }),
  pauseRoom: (id: string) =>
    request<{ ok: boolean; room: Room }>(`/api/rooms/${id}/pause`, { method: 'POST' }),
  resumeRoom: (id: string) =>
    request<{ ok: boolean; room: Room }>(`/api/rooms/${id}/resume`, { method: 'POST' }),
  // ==================== Attachments（拖放上传 & 零拷贝路径引用） ====================
  uploadAttachments: (
    scope: string,
    files: Array<{ name: string; relativePath?: string; mimeType?: string; dataBase64: string }>,
  ) =>
    request<{ attachments: AttachmentItem[] }>('/api/attachments/upload', {
      method: 'POST',
      body: JSON.stringify({ scope, files }),
    }),
  referencePaths: (paths: string[]) =>
    request<{ attachments: AttachmentItem[] }>('/api/attachments/reference', {
      method: 'POST',
      body: JSON.stringify({ paths }),
    }),

  sendMessage: (
    id: string,
    content: string,
    renegotiate = false,
    attachments: AttachmentItem[] = [],
    overrides?: {
      modelOverride?: string;
      effortOverride?: ReasoningEffort;
      skillIds?: string[];
    },
  ) =>
    request<{ message: ChatMessage }>(`/api/rooms/${id}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        content,
        renegotiate,
        attachments,
        modelOverride: overrides?.modelOverride,
        effortOverride: overrides?.effortOverride,
        skillIds: overrides?.skillIds,
      }),
    }),

  // ==================== Long-Term Memories ====================
  listMemories: (workspaceDir?: string) =>
    request<{ memories: MemoryEntry[] }>(
      workspaceDir ? `/api/memories?workspaceDir=${encodeURIComponent(workspaceDir)}` : '/api/memories',
    ),
  createMemory: (input: UpsertMemoryInput) =>
    request<{ memory: MemoryEntry }>('/api/memories', { method: 'POST', body: JSON.stringify(input) }),
  updateMemory: (id: string, patch: Partial<UpsertMemoryInput>) =>
    request<{ memory: MemoryEntry }>(`/api/memories/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteMemory: (id: string) => request<{ deleted: boolean }>(`/api/memories/${id}`, { method: 'DELETE' }),

  // ==================== Routines ====================
  listRoutines: () => request<{ routines: RoutineTask[] }>('/api/routines'),
  createRoutine: (input: UpsertRoutineInput) =>
    request<{ routine: RoutineTask }>('/api/routines', { method: 'POST', body: JSON.stringify(input) }),
  updateRoutine: (id: string, patch: Partial<UpsertRoutineInput>) =>
    request<{ routine: RoutineTask }>(`/api/routines/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteRoutine: (id: string) => request<{ deleted: boolean }>(`/api/routines/${id}`, { method: 'DELETE' }),
  runRoutineNow: (id: string) =>
    request<{ routine: RoutineTask; room: Room }>(`/api/routines/${id}/run`, { method: 'POST' }),
};

let latestReceivedSeq = 0;

/** 同步服务端快照携带的最新事件游标，避免重连回放重复旧事件 */
export function syncEventCursor(seq?: number) {
  if (typeof seq === 'number' && Number.isFinite(seq) && seq > latestReceivedSeq) {
    latestReceivedSeq = seq;
  }
}

/** 创建带单调序号游标回放（afterSeq）与降级全量快照的 WebSocket 事件订阅 */
export function subscribeEvents(
  onEvent: (event: ServerEvent) => void,
  onFullResync?: () => void,
): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let hasOpenedOnce = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const dispatchSequenced = (evt: SequencedServerEvent) => {
    if (typeof evt._seq === 'number') {
      if (evt._seq <= latestReceivedSeq) return;
      latestReceivedSeq = evt._seq;
    }
    onEvent(evt);
  };

  const connect = () => {
    if (closed) return;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const token = window.amDesktop?.authToken;
    const query = token ? `?token=${encodeURIComponent(token)}` : '';
    ws = new WebSocket(`${protocol}//${window.location.host}/ws${query}`);
    ws.onopen = () => {
      if (hasOpenedOnce) {
        // 断线重连后优先按游标精准回放增量事件；若服务重启或超出缓冲窗口则降级全量拉取快照
        if (latestReceivedSeq > 0) {
          void api
            .getEventsAfter(latestReceivedSeq)
            .then((res) => {
              if (res.reset) {
                latestReceivedSeq = res.latestSeq;
                onFullResync?.();
                return;
              }
              for (const item of res.events) {
                dispatchSequenced(item);
              }
              syncEventCursor(res.latestSeq);
            })
            .catch(() => {
              onFullResync?.();
            });
        } else {
          onFullResync?.();
        }
      }
      hasOpenedOnce = true;
    };
    ws.onmessage = (evt) => {
      try {
        const parsed = JSON.parse(String(evt.data)) as SequencedServerEvent;
        dispatchSequenced(parsed);
      } catch {
        // 忽略非法帧
      }
    };
    ws.onclose = () => {
      if (!closed) {
        retryTimer = setTimeout(connect, 1800);
      }
    };
  };

  connect();
  return () => {
    closed = true;
    if (retryTimer) clearTimeout(retryTimer);
    ws?.close();
  };
}
