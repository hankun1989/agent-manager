import type {
  AgentConfig,
  ArtifactItem,
  ChatMessage,
  CollaborationPlan,
  CreateRoomInput,
  DiscoveredCliCandidate,
  Room,
  ServerEvent,
  UpsertAgentInput,
} from '@am/shared';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

export const api = {
  health: () =>
    request<{ ok: boolean; name: string; dataDir: string; defaultWorkspaceDir: string }>('/api/health'),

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

  // ==================== Rooms ====================
  listRooms: () => request<{ rooms: Room[] }>('/api/rooms'),
  createRoom: (input: CreateRoomInput) =>
    request<{ room: Room }>('/api/rooms', { method: 'POST', body: JSON.stringify(input) }),
  getRoomDetail: (id: string) =>
    request<{ room: Room; messages: ChatMessage[]; artifacts: ArtifactItem[]; running: boolean }>(
      `/api/rooms/${id}`,
    ),
  deleteRoom: (id: string) => request<{ deleted: boolean }>(`/api/rooms/${id}`, { method: 'DELETE' }),
  negotiateRoom: (id: string, feedback?: string) =>
    request<{ ok: boolean; room: Room }>(`/api/rooms/${id}/negotiate`, {
      method: 'POST',
      body: JSON.stringify({ feedback }),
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
  sendMessage: (id: string, content: string, renegotiate = false) =>
    request<{ message: ChatMessage }>(`/api/rooms/${id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content, renegotiate }),
    }),
};

/** 创建带自动重连的 WebSocket 事件订阅 */
export function subscribeEvents(onEvent: (event: ServerEvent) => void): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const connect = () => {
    if (closed) return;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
    ws.onmessage = (evt) => {
      try {
        const parsed = JSON.parse(String(evt.data)) as ServerEvent;
        onEvent(parsed);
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
