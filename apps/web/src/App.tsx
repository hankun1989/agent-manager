import type {
  AgentConfig,
  ArtifactItem,
  ChatMessage,
  CollaborationPlan,
  MemoryEntry,
  Room,
  RoomGitStatus,
  RoomStatus,
  RoutineTask,
  UsageSummary,
} from '@am/shared';
import {
  BarChart3,
  Brain,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  FolderOpen,
  GitBranch,
  GitMerge,
  Layers,
  Loader2,
  MessageSquarePlus,
  Pause,
  Play,
  RefreshCw,
  Send,
  Settings2,
  Sparkles,
  Trash2,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api, subscribeEvents } from './api';
import { AgentRegistryModal } from './components/AgentRegistryModal';
import { CreateRoomModal } from './components/CreateRoomModal';
import { MemoryModal } from './components/MemoryModal';
import { PlanApprovalCard } from './components/PlanApprovalCard';
import { RoutinesModal } from './components/RoutinesModal';
import { UsageSummaryCard } from './components/UsageSummaryCard';

const STATUS_META: Record<RoomStatus, { label: string; dot: string; badge: string }> = {
  briefing: { label: '筹备中', dot: 'bg-slate-400', badge: 'bg-slate-700/60 text-slate-300' },
  negotiating: {
    label: '协商分工中',
    dot: 'bg-amber-400 animate-pulse',
    badge: 'bg-amber-500/15 text-amber-300',
  },
  pending_approval: {
    label: '待你拍板',
    dot: 'bg-indigo-400 animate-pulse',
    badge: 'bg-indigo-500/20 text-indigo-300',
  },
  executing: {
    label: '分流程干活中',
    dot: 'bg-emerald-400 animate-pulse',
    badge: 'bg-emerald-500/15 text-emerald-300',
  },
  paused: { label: '已暂停', dot: 'bg-orange-400', badge: 'bg-orange-500/15 text-orange-300' },
  completed: { label: '已完成', dot: 'bg-teal-400', badge: 'bg-teal-500/15 text-teal-300' },
};

const PHASE_STEPS: Array<{ key: RoomStatus[]; label: string }> = [
  { key: ['briefing'], label: '1.建群' },
  { key: ['negotiating'], label: '2.协商分工' },
  { key: ['pending_approval'], label: '3.人类拍板' },
  { key: ['executing', 'paused', 'completed'], label: '4.分工交付' },
];

const EMPTY_USAGE: UsageSummary = {
  scope: 'room',
  totalCalls: 0,
  totalDurationMs: 0,
  totalInputTokens: 0,
  totalOutputTokens: 0,
  totalCachedInputTokens: 0,
  totalTokens: 0,
  byAgent: [],
};

export function App() {
  const [agents, setAgents] = useState<AgentConfig[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [memories, setMemories] = useState<MemoryEntry[]>([]);
  const [routines, setRoutines] = useState<RoutineTask[]>([]);
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [artifacts, setArtifacts] = useState<ArtifactItem[]>([]);
  const [roomUsage, setRoomUsage] = useState<UsageSummary>(EMPTY_USAGE);
  const [globalUsage, setGlobalUsage] = useState<UsageSummary>({ ...EMPTY_USAGE, scope: 'global' });
  const [gitStatus, setGitStatus] = useState<RoomGitStatus | null>(null);
  const [gitLoading, setGitLoading] = useState(false);
  const [gitNotice, setGitNotice] = useState<string | null>(null);
  const [defaultWorkspaceDir, setDefaultWorkspaceDir] = useState('');

  const [showRegistry, setShowRegistry] = useState(false);
  const [showCreateRoom, setShowCreateRoom] = useState(false);
  const [showMemories, setShowMemories] = useState(false);
  const [showRoutines, setShowRoutines] = useState(false);
  const [rightTab, setRightTab] = useState<'workflow' | 'artifacts' | 'git' | 'usage'>('workflow');
  const [selectedArtifact, setSelectedArtifact] = useState<ArtifactItem | null>(null);
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});

  const [inputText, setInputText] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const chatBottomRef = useRef<HTMLDivElement>(null);
  const activeRoomIdRef = useRef<string | null>(null);
  activeRoomIdRef.current = activeRoomId;

  const loadBootstrap = useCallback(async () => {
    const [healthRes, agentsRes, roomsRes, memRes, rtnRes, usageRes] = await Promise.all([
      api.health(),
      api.listAgents(),
      api.listRooms(),
      api.listMemories(),
      api.listRoutines(),
      api.getGlobalUsage(),
    ]);
    setDefaultWorkspaceDir(healthRes.defaultWorkspaceDir);
    setAgents(agentsRes.agents);
    setRooms(roomsRes.rooms);
    setMemories(memRes.memories);
    setRoutines(rtnRes.routines);
    setGlobalUsage(usageRes.usage);
    if (!activeRoomIdRef.current && roomsRes.rooms.length > 0) {
      setActiveRoomId(roomsRes.rooms[0].id);
    }
  }, []);

  const refreshAgents = useCallback(async () => {
    const res = await api.listAgents();
    setAgents(res.agents);
  }, []);

  const refreshMemories = useCallback(async () => {
    const res = await api.listMemories();
    setMemories(res.memories);
  }, []);

  const refreshRoutines = useCallback(async () => {
    const res = await api.listRoutines();
    setRoutines(res.routines);
  }, []);

  const refreshGit = useCallback(async (roomId: string) => {
    setGitLoading(true);
    try {
      const res = await api.getRoomGit(roomId);
      setGitStatus(res.git);
    } finally {
      setGitLoading(false);
    }
  }, []);

  const loadRoomDetail = useCallback(async (roomId: string) => {
    const detail = await api.getRoomDetail(roomId);
    setMessages(detail.messages);
    setArtifacts(detail.artifacts);
    setRoomUsage(detail.usage);
    setRooms((prev) => prev.map((r) => (r.id === detail.room.id ? detail.room : r)));
  }, []);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  useEffect(() => {
    if (activeRoomId) {
      setSelectedArtifact(null);
      setGitNotice(null);
      void loadRoomDetail(activeRoomId);
      void refreshGit(activeRoomId);
    } else {
      setMessages([]);
      setArtifacts([]);
      setRoomUsage(EMPTY_USAGE);
      setGitStatus(null);
    }
  }, [activeRoomId, loadRoomDetail, refreshGit]);

  useEffect(() => {
    if (activeRoomId && rightTab === 'git') {
      void refreshGit(activeRoomId);
    }
    if (rightTab === 'usage') {
      void api.getGlobalUsage().then((r) => setGlobalUsage(r.usage));
    }
  }, [activeRoomId, rightTab, refreshGit]);

  // 订阅 WebSocket 实时事件
  useEffect(() => {
    return subscribeEvents((evt) => {
      if (evt.type === 'room:updated') {
        setRooms((prev) => {
          const exists = prev.some((r) => r.id === evt.room.id);
          return exists ? prev.map((r) => (r.id === evt.room.id ? evt.room : r)) : [evt.room, ...prev];
        });
        if (evt.room.id === activeRoomIdRef.current && evt.room.status === 'completed') {
          void refreshGit(evt.room.id);
        }
        return;
      }
      if (evt.type === 'room:deleted') {
        setRooms((prev) => prev.filter((r) => r.id !== evt.roomId));
        if (activeRoomIdRef.current === evt.roomId) {
          setActiveRoomId(null);
        }
        return;
      }
      if (evt.type === 'agent:updated') {
        setAgents((prev) => {
          const exists = prev.some((a) => a.id === evt.agent.id);
          return exists
            ? prev.map((a) => (a.id === evt.agent.id ? evt.agent : a))
            : [...prev, evt.agent];
        });
        return;
      }
      if (evt.type === 'agent:deleted') {
        setAgents((prev) => prev.filter((a) => a.id !== evt.agentId));
        return;
      }
      if (evt.type === 'memory:updated') {
        setMemories((prev) => {
          const exists = prev.some((m) => m.id === evt.memory.id);
          return exists
            ? prev.map((m) => (m.id === evt.memory.id ? evt.memory : m))
            : [evt.memory, ...prev];
        });
        return;
      }
      if (evt.type === 'memory:deleted') {
        setMemories((prev) => prev.filter((m) => m.id !== evt.memoryId));
        return;
      }
      if (evt.type === 'routine:updated') {
        setRoutines((prev) => {
          const exists = prev.some((r) => r.id === evt.routine.id);
          return exists
            ? prev.map((r) => (r.id === evt.routine.id ? evt.routine : r))
            : [evt.routine, ...prev];
        });
        return;
      }
      if (evt.type === 'routine:deleted') {
        setRoutines((prev) => prev.filter((r) => r.id !== evt.routineId));
        return;
      }
      if (evt.type === 'usage:updated') {
        if (evt.roomId === activeRoomIdRef.current) {
          setRoomUsage(evt.summary);
        }
        void api.getGlobalUsage().then((r) => setGlobalUsage(r.usage));
        return;
      }
      if (evt.type === 'message:created') {
        if (evt.message.roomId !== activeRoomIdRef.current) return;
        setMessages((prev) =>
          prev.some((m) => m.id === evt.message.id) ? prev : [...prev, evt.message],
        );
        return;
      }
      if (evt.type === 'message:delta') {
        if (evt.roomId !== activeRoomIdRef.current) return;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === evt.messageId
              ? {
                  ...m,
                  content: m.content + (evt.contentDelta ?? ''),
                  thinking: (m.thinking ?? '') + (evt.thinkingDelta ?? ''),
                }
              : m,
          ),
        );
        return;
      }
      if (evt.type === 'message:completed') {
        if (evt.message.roomId !== activeRoomIdRef.current) return;
        setMessages((prev) => prev.map((m) => (m.id === evt.message.id ? evt.message : m)));
        return;
      }
      if (evt.type === 'artifact:created') {
        if (evt.artifact.roomId !== activeRoomIdRef.current) return;
        setArtifacts((prev) =>
          prev.some((a) => a.id === evt.artifact.id) ? prev : [...prev, evt.artifact],
        );
      }
    });
  }, [refreshGit]);

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, messages[messages.length - 1]?.content]);

  const activeRoom = useMemo(
    () => rooms.find((r) => r.id === activeRoomId) ?? null,
    [rooms, activeRoomId],
  );

  const enabledAgents = useMemo(() => agents.filter((a) => a.enabled), [agents]);

  const activeMembers = useMemo(() => {
    if (!activeRoom) return [];
    return activeRoom.memberIds
      .map((id) => agents.find((a) => a.id === id))
      .filter((a): a is AgentConfig => Boolean(a));
  }, [activeRoom, agents]);

  const agentById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);

  const handleCreateRoom = async (input: Parameters<typeof api.createRoom>[0]) => {
    const { room } = await api.createRoom(input);
    setRooms((prev) => [room, ...prev.filter((r) => r.id !== room.id)]);
    setActiveRoomId(room.id);
  };

  const handleDeleteRoom = async (roomId: string) => {
    if (!window.confirm('确认删除这个任务群及其聊天记录（若开启了独立 Worktree 也会一并清理）吗？')) return;
    await api.deleteRoom(roomId);
  };

  const handleApprovePlan = async (editedPlan: CollaborationPlan) => {
    if (!activeRoom) return;
    setActionBusy(true);
    try {
      await api.approveRoom(activeRoom.id, editedPlan);
    } finally {
      setActionBusy(false);
    }
  };

  const handleRenegotiate = async (feedback: string) => {
    if (!activeRoom) return;
    setActionBusy(true);
    try {
      await api.sendMessage(activeRoom.id, feedback, true);
    } finally {
      setActionBusy(false);
    }
  };

  const handleMergeWorktree = async () => {
    if (!activeRoom) return;
    setGitLoading(true);
    setGitNotice(null);
    try {
      const res = await api.mergeRoomGit(activeRoom.id);
      setGitNotice(res.message);
      await refreshGit(activeRoom.id);
    } catch (err) {
      setGitNotice(`合并失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setGitLoading(false);
    }
  };

  const handleSend = async (renegotiate = false) => {
    if (!activeRoom || !inputText.trim()) return;
    const text = inputText.trim();
    setInputText('');
    await api.sendMessage(activeRoom.id, text, renegotiate);
  };

  const insertMention = (slug: string) => {
    setInputText((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}@${slug} `);
  };

  const copyText = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#0b0e14] text-slate-100">
      {/* ==================== 左栏：任务群导航 + 记忆 / 定时 / CLI ==================== */}
      <aside className="flex w-64 shrink-0 flex-col border-r border-slate-800/80 bg-[#0d1018]">
        {/* Brand（macOS Electron 桌面端自动留出交通灯拖拽区） */}
        <div
          className={`flex items-center justify-between border-b border-slate-800/80 px-4 py-3.5 ${
            window.amDesktop?.platform === 'darwin' ? 'pt-8' : ''
          }`}
        >
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 text-xs font-black tracking-tight text-white shadow-lg shadow-indigo-500/25">
              AM
            </div>
            <div>
              <div className="text-sm font-semibold tracking-tight text-white">Agent Manager</div>
              <div className="text-[10px] text-slate-400">纯本地 CLI 协作工作群</div>
            </div>
          </div>
        </div>

        {/* 主操作按钮组 */}
        <div className="space-y-1.5 p-3">
          <button
            onClick={() => setShowCreateRoom(true)}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-3 py-2.5 text-xs font-semibold text-white shadow-lg shadow-indigo-600/20 transition hover:bg-indigo-500"
          >
            <MessageSquarePlus className="h-4 w-4" />
            新建任务工作群
          </button>

          <button
            onClick={() => setShowRegistry(true)}
            className="flex w-full items-center justify-between rounded-xl border border-slate-800 bg-[#141926] px-3 py-2 text-xs text-slate-300 transition hover:border-slate-700 hover:text-white"
          >
            <span className="flex items-center gap-2">
              <Settings2 className="h-3.5 w-3.5 text-indigo-400" />
              管理本机 CLI
            </span>
            <span className="rounded-md bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-300">
              {enabledAgents.length} 启用
            </span>
          </button>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              onClick={() => setShowMemories(true)}
              className="flex items-center justify-between rounded-xl border border-slate-800 bg-[#141926] px-2.5 py-2 text-[11px] text-slate-300 transition hover:border-slate-700 hover:text-white"
            >
              <span className="flex items-center gap-1.5">
                <Brain className="h-3.5 w-3.5 text-violet-400" />
                记忆库
              </span>
              <span className="text-[10px] text-slate-400">{memories.length}</span>
            </button>
            <button
              onClick={() => setShowRoutines(true)}
              className="flex items-center justify-between rounded-xl border border-slate-800 bg-[#141926] px-2.5 py-2 text-[11px] text-slate-300 transition hover:border-slate-700 hover:text-white"
            >
              <span className="flex items-center gap-1.5">
                <CalendarClock className="h-3.5 w-3.5 text-emerald-400" />
                例行任务
              </span>
              <span className="text-[10px] text-slate-400">
                {routines.filter((r) => r.enabled).length}
              </span>
            </button>
          </div>
        </div>

        {/* 任务群列表 */}
        <div className="flex-1 overflow-y-auto px-2.5 py-1">
          <div className="mb-1.5 px-2 text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
            任务工作群 ({rooms.length})
          </div>
          {rooms.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 px-3 py-6 text-center text-xs text-slate-500">
              还没有任务群
              <br />
              点击上方按钮拉群开工
            </div>
          ) : (
            <div className="space-y-1">
              {rooms.map((room) => {
                const selected = room.id === activeRoomId;
                const st = STATUS_META[room.status];
                return (
                  <div
                    key={room.id}
                    onClick={() => setActiveRoomId(room.id)}
                    className={`group flex cursor-pointer items-start justify-between rounded-xl px-3 py-2.5 transition ${
                      selected
                        ? 'bg-indigo-500/15 text-white ring-1 ring-indigo-500/30'
                        : 'text-slate-300 hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium">{room.title}</div>
                      <div className="mt-1 flex items-center gap-1.5 text-[10px] text-slate-400">
                        <span className={`h-1.5 w-1.5 rounded-full ${st.dot}`} />
                        <span>{st.label}</span>
                        {room.worktreeBranch && (
                          <span className="rounded bg-emerald-500/15 px-1 text-[9px] text-emerald-300">
                            WT
                          </span>
                        )}
                        <span>·</span>
                        <span>{room.memberIds.length} 成员</span>
                      </div>
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteRoom(room.id);
                      }}
                      className="ml-1 rounded p-1 text-slate-500 opacity-0 hover:bg-rose-500/15 hover:text-rose-400 group-hover:opacity-100"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 左下角：已启用的 CLI 快速状态条（已隐藏的绝不显示） */}
        <div className="border-t border-slate-800/80 p-3">
          <div className="mb-2 flex items-center justify-between text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
            <span>可用本机 CLI</span>
            <button
              onClick={() => setShowRegistry(true)}
              className="text-indigo-400 hover:text-indigo-300"
            >
              增删/隐藏
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {enabledAgents.map((a) => (
              <span
                key={a.id}
                className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#141926] px-2 py-1 text-[11px] text-slate-300"
                title={a.command}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    a.detected ? 'bg-emerald-400' : 'bg-amber-400'
                  }`}
                />
                {a.name}
              </span>
            ))}
          </div>
        </div>
      </aside>

      {/* ==================== 中栏：群聊主舞台 ==================== */}
      <main className="flex min-w-0 flex-1 flex-col bg-[#0b0e14]">
        {!activeRoom ? (
          <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500/20 to-violet-600/20 ring-1 ring-indigo-500/30">
              <Sparkles className="h-8 w-8 text-indigo-400" />
            </div>
            <h1 className="mt-5 text-xl font-semibold text-white">欢迎来到 Agent Manager (AM)</h1>
            <p className="mt-2 max-w-md text-sm leading-relaxed text-slate-400">
              把电脑里已装的 Codex、Antigravity、Muse、Grok 或任意自定义 CLI 拉进同一个项目工作群：
              <br />
              自动注入长期记忆 → 协商分工 → 你拍板确认 → 隔离分支交付 & 统计用量。
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <button
                onClick={() => setShowCreateRoom(true)}
                className="flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-indigo-600/25 hover:bg-indigo-500"
              >
                <MessageSquarePlus className="h-4 w-4" /> 新建第一个任务群
              </button>
              <button
                onClick={() => setShowRegistry(true)}
                className="flex items-center gap-2 rounded-xl border border-slate-700 bg-[#141926] px-4 py-2.5 text-sm text-slate-200 hover:bg-slate-800"
              >
                <Settings2 className="h-4 w-4" /> 管理本机 CLI ({enabledAgents.length})
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* 顶部群 Header + 4阶段进度条 */}
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 bg-[#0f131d]/90 px-5 py-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-sm font-semibold text-white">{activeRoom.title}</h2>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                      STATUS_META[activeRoom.status].badge
                    }`}
                  >
                    {STATUS_META[activeRoom.status].label}
                  </span>
                  {activeRoom.worktreeBranch && (
                    <span className="flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                      <GitBranch className="h-3 w-3" />
                      {activeRoom.worktreeBranch}
                    </span>
                  )}
                </div>
                {activeRoom.workspaceDir && (
                  <div className="mt-0.5 flex items-center gap-1 text-[11px] text-slate-500">
                    <FolderOpen className="h-3 w-3" />
                    <span className="truncate font-mono">
                      {activeRoom.worktreePath || activeRoom.workspaceDir}
                    </span>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2">
                <div className="hidden items-center gap-1 rounded-xl border border-slate-800 bg-[#0b0e14] px-2 py-1 text-[11px] xl:flex">
                  {PHASE_STEPS.map((p) => {
                    const active = p.key.includes(activeRoom.status);
                    return (
                      <span
                        key={p.label}
                        className={`rounded-lg px-2 py-0.5 ${
                          active ? 'bg-indigo-500/25 font-medium text-indigo-300' : 'text-slate-500'
                        }`}
                      >
                        {p.label}
                      </span>
                    );
                  })}
                </div>

                {(activeRoom.status === 'negotiating' || activeRoom.status === 'executing') && (
                  <button
                    onClick={() => void api.pauseRoom(activeRoom.id)}
                    className="flex items-center gap-1 rounded-lg border border-orange-500/30 bg-orange-500/15 px-3 py-1.5 text-xs font-medium text-orange-300 hover:bg-orange-500/25"
                  >
                    <Pause className="h-3.5 w-3.5" /> 暂停
                  </button>
                )}

                {activeRoom.status === 'paused' && (
                  <button
                    onClick={() => void api.resumeRoom(activeRoom.id)}
                    className="flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                  >
                    <Play className="h-3.5 w-3.5" /> 继续执行
                  </button>
                )}

                {(activeRoom.status === 'briefing' ||
                  activeRoom.status === 'paused' ||
                  activeRoom.status === 'completed') && (
                  <button
                    onClick={() => void api.negotiateRoom(activeRoom.id)}
                    className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> 重新协商分工
                  </button>
                )}
              </div>
            </header>

            {/* 群聊消息流 */}
            <div className="flex-1 overflow-y-auto px-5 py-4">
              <div className="mx-auto max-w-4xl space-y-4">
                {messages.map((msg) => {
                  // 1. 交互式分工拍板卡片
                  if (msg.kind === 'plan_card' && msg.metadata?.plan) {
                    const cardPlan = msg.metadata.plan as CollaborationPlan;
                    const isLatestPending =
                      activeRoom.status === 'pending_approval' &&
                      activeRoom.plan?.version === cardPlan.version;
                    return (
                      <PlanApprovalCard
                        key={msg.id}
                        plan={isLatestPending && activeRoom.plan ? activeRoom.plan : cardPlan}
                        members={activeMembers}
                        isLatestPending={isLatestPending}
                        busy={actionBusy}
                        onApprove={handleApprovePlan}
                        onRenegotiate={handleRenegotiate}
                      />
                    );
                  }

                  // 2. 任务完结自动播报的 CLI 用量统计卡
                  if (msg.kind === 'usage_card' && msg.metadata?.usage) {
                    return (
                      <UsageSummaryCard
                        key={msg.id}
                        usage={msg.metadata.usage as UsageSummary}
                        agentById={agentById}
                        title="任务完结 · 各 CLI 用量统计报告"
                      />
                    );
                  }

                  // 3. 系统状态与步骤启动横幅
                  if (msg.senderType === 'system') {
                    const isErr = msg.kind === 'error';
                    const isStepStart = msg.kind === 'step_start';
                    return (
                      <div
                        key={msg.id}
                        className={`rounded-xl border px-4 py-2.5 text-xs ${
                          isErr
                            ? 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                            : isStepStart
                              ? 'border-emerald-500/25 bg-emerald-500/8 text-emerald-200'
                              : 'border-slate-800/80 bg-[#121622] text-slate-300'
                        }`}
                      >
                        <div className="am-markdown">
                          <Markdown remarkPlugins={[remarkGfm]}>{msg.content}</Markdown>
                        </div>
                      </div>
                    );
                  }

                  // 4. 用户发言
                  if (msg.senderType === 'user') {
                    return (
                      <div key={msg.id} className="flex justify-end">
                        <div className="max-w-[82%] rounded-2xl rounded-tr-sm border border-indigo-500/30 bg-indigo-600/20 px-4 py-3 text-sm text-slate-100">
                          <div className="mb-1 flex items-center justify-end gap-2 text-[11px] text-indigo-300">
                            <span className="font-semibold">{msg.senderName}</span>
                          </div>
                          <div className="am-markdown">
                            <Markdown remarkPlugins={[remarkGfm]}>{msg.content}</Markdown>
                          </div>
                        </div>
                      </div>
                    );
                  }

                  // 5. Agent 发言
                  const agent = agentById.get(msg.senderId);
                  const isThinkingOpen = Boolean(expandedThinking[msg.id]);
                  const isStreamingEmpty =
                    !msg.content &&
                    (activeRoom.status === 'negotiating' || activeRoom.status === 'executing');

                  return (
                    <div key={msg.id} className="flex items-start gap-3">
                      <div
                        className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-xs font-bold text-white shadow"
                        style={{ backgroundColor: agent?.avatarColor ?? '#6366f1' }}
                      >
                        {agent?.icon ?? msg.senderName.slice(0, 2).toUpperCase()}
                      </div>
                      <div className="min-w-0 flex-1 rounded-2xl rounded-tl-sm border border-slate-800/90 bg-[#131826] px-4 py-3">
                        <div className="mb-1.5 flex flex-wrap items-center gap-2">
                          <span className="text-xs font-semibold text-white">{msg.senderName}</span>
                          {msg.roleBadge && (
                            <span className="rounded-md bg-indigo-500/15 px-2 py-0.5 text-[10px] font-medium text-indigo-300">
                              {msg.roleBadge}
                            </span>
                          )}
                          <span className="text-[10px] text-slate-500">
                            {new Date(msg.createdAt).toLocaleTimeString('zh-CN', {
                              hour: '2-digit',
                              minute: '2-digit',
                              second: '2-digit',
                            })}
                          </span>
                        </div>

                        {msg.thinking && (
                          <div className="mb-2.5 overflow-hidden rounded-lg border border-slate-800 bg-[#0c101a]">
                            <button
                              onClick={() =>
                                setExpandedThinking((prev) => ({
                                  ...prev,
                                  [msg.id]: !prev[msg.id],
                                }))
                              }
                              className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-[11px] text-slate-400 hover:text-slate-200"
                            >
                              {isThinkingOpen ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                              )}
                              思考与工具执行过程
                            </button>
                            {isThinkingOpen && (
                              <pre className="max-h-56 overflow-y-auto border-t border-slate-800/80 px-3 py-2 font-mono text-[11px] whitespace-pre-wrap text-slate-400">
                                {msg.thinking}
                              </pre>
                            )}
                          </div>
                        )}

                        {isStreamingEmpty ? (
                          <div className="flex items-center gap-2 text-xs text-slate-400">
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
                            正在思考并组织回复…
                          </div>
                        ) : (
                          <div className="am-markdown">
                            <Markdown remarkPlugins={[remarkGfm]}>{msg.content}</Markdown>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
                <div ref={chatBottomRef} />
              </div>
            </div>

            {/* 底部群聊输入框 */}
            <div className="border-t border-slate-800/80 bg-[#0e121b] px-5 py-3">
              <div className="mx-auto max-w-4xl">
                <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                  <span>定向提问：</span>
                  {activeMembers.map((m) => (
                    <button
                      key={m.id}
                      onClick={() => insertMention(m.slug)}
                      className="rounded-md border border-slate-800 bg-[#151a27] px-2 py-0.5 font-mono text-slate-300 transition hover:border-indigo-500/50 hover:text-indigo-300"
                    >
                      @{m.slug}
                    </button>
                  ))}
                </div>

                <div className="flex items-end gap-2">
                  <textarea
                    rows={2}
                    value={inputText}
                    onChange={(e) => setInputText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleSend(false);
                      }
                    }}
                    placeholder="在群里发消息（用 @codex / @antigravity 可定向让某成员回应，Shift+Enter 换行）…"
                    className="flex-1 resize-none rounded-xl border border-slate-700/80 bg-[#141926] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
                  />
                  {activeRoom.status === 'pending_approval' && (
                    <button
                      onClick={() => void handleSend(true)}
                      disabled={!inputText.trim()}
                      className="rounded-xl border border-amber-500/40 bg-amber-500/15 px-3.5 py-2.5 text-xs font-medium text-amber-300 hover:bg-amber-500/25 disabled:opacity-40"
                    >
                      按意见重议
                    </button>
                  )}
                  <button
                    onClick={() => void handleSend(false)}
                    disabled={!inputText.trim()}
                    className="flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
                  >
                    <Send className="h-3.5 w-3.5" /> 发送
                  </button>
                </div>
              </div>
            </div>
          </>
        )}
      </main>

      {/* ==================== 右栏：流程 / 产物 / Git Diff / CLI 用量 ==================== */}
      <aside className="hidden w-84 shrink-0 flex-col border-l border-slate-800/80 bg-[#0d1018] lg:flex">
        <div className="grid grid-cols-4 gap-1 border-b border-slate-800/80 p-2 text-[11px]">
          <button
            onClick={() => setRightTab('workflow')}
            className={`flex items-center justify-center gap-1 rounded-lg py-1.5 font-medium transition ${
              rightTab === 'workflow'
                ? 'bg-indigo-500/20 text-indigo-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Layers className="h-3 w-3" /> 流程
          </button>
          <button
            onClick={() => setRightTab('artifacts')}
            className={`flex items-center justify-center gap-1 rounded-lg py-1.5 font-medium transition ${
              rightTab === 'artifacts'
                ? 'bg-indigo-500/20 text-indigo-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <FileText className="h-3 w-3" /> 产物({artifacts.length})
          </button>
          <button
            onClick={() => setRightTab('git')}
            className={`flex items-center justify-center gap-1 rounded-lg py-1.5 font-medium transition ${
              rightTab === 'git'
                ? 'bg-indigo-500/20 text-indigo-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <GitBranch className="h-3 w-3" /> Git
          </button>
          <button
            onClick={() => setRightTab('usage')}
            className={`flex items-center justify-center gap-1 rounded-lg py-1.5 font-medium transition ${
              rightTab === 'usage'
                ? 'bg-indigo-500/20 text-indigo-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <BarChart3 className="h-3 w-3" /> 用量
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3.5">
          {!activeRoom && rightTab !== 'usage' ? (
            <div className="py-12 text-center text-xs text-slate-500">选择或新建任务群查看协作进度</div>
          ) : rightTab === 'workflow' && activeRoom ? (
            <div className="space-y-5">
              <div>
                <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                  <Users className="h-3.5 w-3.5" /> 本任务群成员 ({activeMembers.length})
                </div>
                <div className="space-y-2">
                  {activeMembers.map((m) => {
                    const role = activeRoom.plan?.roles.find((r) => r.agentId === m.id);
                    return (
                      <div
                        key={m.id}
                        className="rounded-xl border border-slate-800/90 bg-[#131826] p-2.5 text-xs"
                      >
                        <div className="flex items-center gap-2">
                          <div
                            className="flex h-6 w-6 items-center justify-center rounded-md text-[10px] font-bold text-white"
                            style={{ backgroundColor: m.avatarColor }}
                          >
                            {m.icon}
                          </div>
                          <span className="font-medium text-white">{m.name}</span>
                          <span className="ml-auto rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-indigo-300">
                            {role ? role.roleTitle : '待商定角色'}
                          </span>
                        </div>
                        <p className="mt-1.5 text-[11px] text-slate-400">
                          {role ? role.responsibilities : m.capabilities.summary}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="mb-2 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                  执行流程进度
                </div>
                {!activeRoom.plan ? (
                  <div className="rounded-xl border border-dashed border-slate-800 p-4 text-center text-xs text-slate-500">
                    协商完成后将在此展示每个环节的推进状态
                  </div>
                ) : (
                  <div className="space-y-2">
                    {activeRoom.plan.steps.map((s) => {
                      const assignee = agentById.get(s.assigneeAgentId);
                      return (
                        <div
                          key={s.id}
                          className={`rounded-xl border p-2.5 text-xs ${
                            s.status === 'running'
                              ? 'border-emerald-500/40 bg-emerald-500/10'
                              : s.status === 'done'
                                ? 'border-slate-800 bg-[#111622]'
                                : 'border-slate-800/70 bg-[#10141f]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-white">
                              {s.order}. {s.title}
                            </span>
                            {s.status === 'running' && (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
                            )}
                            {s.status === 'done' && (
                              <CheckCircle2 className="h-3.5 w-3.5 text-teal-400" />
                            )}
                            {s.status === 'pending' && (
                              <span className="text-[10px] text-slate-500">待开始</span>
                            )}
                          </div>
                          <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400">
                            <span>负责人：{assignee?.name ?? '未知'}</span>
                            {s.reviewerAgentId && (
                              <span className="text-purple-300">
                                审：{agentById.get(s.reviewerAgentId)?.name}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : rightTab === 'artifacts' ? (
            selectedArtifact ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <button
                    onClick={() => setSelectedArtifact(null)}
                    className="text-xs text-indigo-400 hover:text-indigo-300"
                  >
                    ← 返回产物列表
                  </button>
                  <button
                    onClick={() => void copyText(selectedArtifact.id, selectedArtifact.content)}
                    className="flex items-center gap-1 rounded-md bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
                  >
                    <Copy className="h-3 w-3" />
                    {copiedId === selectedArtifact.id ? '已复制' : '复制全文'}
                  </button>
                </div>
                <div className="rounded-xl border border-slate-800 bg-[#131826] p-3">
                  <div className="text-xs font-semibold text-white">{selectedArtifact.title}</div>
                  <div className="mt-0.5 text-[10px] text-slate-400">
                    作者：{selectedArtifact.authorName}
                  </div>
                  <div className="am-markdown mt-3 border-t border-slate-800 pt-3 text-xs">
                    <Markdown remarkPlugins={[remarkGfm]}>{selectedArtifact.content}</Markdown>
                  </div>
                </div>
              </div>
            ) : artifacts.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-500">
                分工方案与各步骤交付物会自动沉淀在这里
              </div>
            ) : (
              <div className="space-y-2">
                {artifacts.map((a) => (
                  <button
                    key={a.id}
                    onClick={() => setSelectedArtifact(a)}
                    className="w-full rounded-xl border border-slate-800 bg-[#131826] p-3 text-left transition hover:border-indigo-500/40"
                  >
                    <div className="flex items-center justify-between">
                      <span className="truncate text-xs font-medium text-white">{a.title}</span>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-400">
                        {a.kind}
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] text-slate-400">作者：{a.authorName}</div>
                    <p className="mt-1 line-clamp-2 text-[11px] text-slate-500">{a.content}</p>
                  </button>
                ))}
              </div>
            )
          ) : rightTab === 'git' && activeRoom ? (
            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-300">Git 工作区与 Diff</span>
                <button
                  onClick={() => void refreshGit(activeRoom.id)}
                  disabled={gitLoading}
                  className="flex items-center gap-1 rounded-md bg-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700"
                >
                  <RefreshCw className={`h-3 w-3 ${gitLoading ? 'animate-spin' : ''}`} /> 刷新
                </button>
              </div>

              {gitNotice && (
                <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 text-[11px] text-indigo-200">
                  {gitNotice}
                </div>
              )}

              {!gitStatus || !gitStatus.isGitRepo ? (
                <div className="rounded-xl border border-dashed border-slate-800 p-4 text-center text-slate-500">
                  当前任务群未绑定 Git 仓库目录
                </div>
              ) : (
                <>
                  <div className="rounded-xl border border-slate-800 bg-[#131826] p-3 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">当前分支</span>
                      <span className="font-mono font-medium text-emerald-300">{gitStatus.branch}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">隔离模式</span>
                      <span className="text-slate-200">
                        {gitStatus.usingWorktree ? `独立 Worktree (基于 ${gitStatus.baseBranch})` : '直连原工作区'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">变更文件 / 领先提交</span>
                      <span className="font-mono text-slate-200">
                        {gitStatus.changedFiles.length} 个 / {gitStatus.aheadCommits} commits
                      </span>
                    </div>

                    {gitStatus.usingWorktree && (
                      <button
                        disabled={gitLoading}
                        onClick={() => void handleMergeWorktree()}
                        className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                      >
                        <GitMerge className="h-3.5 w-3.5" />
                        一键提交并合并回 {gitStatus.baseBranch}
                      </button>
                    )}
                  </div>

                  {gitStatus.changedFiles.length > 0 && (
                    <div className="rounded-xl border border-slate-800 bg-[#131826] p-3">
                      <div className="mb-1.5 text-[11px] font-medium text-slate-400">变更文件列表</div>
                      <div className="space-y-1 font-mono text-[11px]">
                        {gitStatus.changedFiles.map((f) => (
                          <div key={`${f.status}-${f.path}`} className="flex items-center gap-2 truncate">
                            <span className="w-5 shrink-0 text-amber-400">{f.status}</span>
                            <span className="truncate text-slate-200">{f.path}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {gitStatus.diffText ? (
                    <div className="rounded-xl border border-slate-800 bg-[#090c12] p-2.5">
                      <div className="mb-1.5 text-[10px] font-medium text-slate-400">Diff 预览</div>
                      <pre className="max-h-96 overflow-auto font-mono text-[10px] leading-relaxed">
                        {gitStatus.diffText.split('\n').map((line, i) => (
                          <div
                            key={i}
                            className={
                              line.startsWith('+') && !line.startsWith('+++')
                                ? 'bg-emerald-500/10 text-emerald-300'
                                : line.startsWith('-') && !line.startsWith('---')
                                  ? 'bg-rose-500/10 text-rose-300'
                                  : line.startsWith('@@')
                                    ? 'text-sky-400'
                                    : 'text-slate-400'
                            }
                          >
                            {line}
                          </div>
                        ))}
                      </pre>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-dashed border-slate-800 p-4 text-center text-slate-500">
                      工作区目前干净，尚无代码 Diff
                    </div>
                  )}
                </>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {activeRoom && (
                <UsageSummaryCard
                  usage={roomUsage}
                  agentById={agentById}
                  compact
                  title="当前任务群实时用量"
                />
              )}
              <UsageSummaryCard
                usage={globalUsage}
                agentById={agentById}
                compact
                title="本机所有任务累计 CLI 用量"
              />
            </div>
          )}
        </div>
      </aside>

      {/* 弹窗组 */}
      {showRegistry && (
        <AgentRegistryModal
          agents={agents}
          onClose={() => setShowRegistry(false)}
          onRefresh={refreshAgents}
        />
      )}
      {showCreateRoom && (
        <CreateRoomModal
          agents={agents}
          defaultWorkspaceDir={defaultWorkspaceDir}
          onClose={() => setShowCreateRoom(false)}
          onCreate={handleCreateRoom}
        />
      )}
      {showMemories && (
        <MemoryModal
          memories={memories}
          defaultWorkspaceDir={activeRoom?.workspaceDir || defaultWorkspaceDir}
          onClose={() => setShowMemories(false)}
          onRefresh={refreshMemories}
        />
      )}
      {showRoutines && (
        <RoutinesModal
          routines={routines}
          agents={agents}
          defaultWorkspaceDir={activeRoom?.workspaceDir || defaultWorkspaceDir}
          onClose={() => setShowRoutines(false)}
          onRefresh={refreshRoutines}
          onOpenRoom={(roomId) => setActiveRoomId(roomId)}
        />
      )}
    </div>
  );
}
