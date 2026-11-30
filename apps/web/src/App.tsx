import type {
  AgentConfig,
  ArtifactItem,
  AttachmentItem,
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
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  FolderOpen,
  FolderPlus,
  GitBranch,
  GitMerge,
  Layers,
  Link2,
  Loader2,
  MessageSquarePlus,
  Paperclip,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Send,
  Settings2,
  Trash2,
  Upload,
  UserMinus,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api, subscribeEvents } from './api';
import { processDataTransfer, processFileList } from './attachments';
import { AgentAvatar } from './components/AgentAvatar';
import { AgentRegistryModal } from './components/AgentRegistryModal';
import { AttachmentList } from './components/AttachmentList';
import { CreateRoomModal } from './components/CreateRoomModal';
import { MemoryModal } from './components/MemoryModal';
import { PlanApprovalCard } from './components/PlanApprovalCard';
import { RoutinesModal } from './components/RoutinesModal';
import { UsageSummaryCard } from './components/UsageSummaryCard';

const STATUS_META: Record<RoomStatus, { label: string; dot: string; badge: string }> = {
  briefing: { label: '筹备中', dot: 'bg-[#A69282]', badge: 'bg-[#EFE6D9] text-[#6E5B4D]' },
  negotiating: {
    label: '围炉协商中',
    dot: 'bg-[#E59235] animate-pulse',
    badge: 'bg-[#FEF3DF] text-[#B86A14]',
  },
  pending_approval: {
    label: '等你拍板',
    dot: 'bg-[#E07A48] animate-pulse',
    badge: 'bg-[#FFE8D6] text-[#BF5322]',
  },
  executing: {
    label: '齐心协作中',
    dot: 'bg-[#3F8E68] animate-pulse',
    badge: 'bg-[#E8F6EE] text-[#2B7351]',
  },
  paused: { label: '已暂停', dot: 'bg-[#D97736]', badge: 'bg-[#FDEEE3] text-[#B55921]' },
  completed: { label: '已完成', dot: 'bg-[#35855E]', badge: 'bg-[#E5F5EC] text-[#266B4C]' },
};

const PHASE_STEPS: Array<{ key: RoomStatus[]; label: string }> = [
  { key: ['briefing'], label: '1.建群' },
  { key: ['negotiating'], label: '2.商量分工' },
  { key: ['pending_approval'], label: '3.你来拍板' },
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
  const [pendingAttachments, setPendingAttachments] = useState<AttachmentItem[]>([]);
  const [showPathBar, setShowPathBar] = useState(false);
  const [showMemberBar, setShowMemberBar] = useState(false);
  const [memberBusyId, setMemberBusyId] = useState<string | null>(null);
  const [pathInput, setPathInput] = useState('');
  const [attachBusy, setAttachBusy] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [chatDragging, setChatDragging] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const chatBottomRef = useRef<HTMLDivElement>(null);
  const filePickerRef = useRef<HTMLInputElement>(null);
  const folderPickerRef = useRef<HTMLInputElement>(null);
  const chatDragDepthRef = useRef(0);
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

  const activeMemberIdSet = useMemo(
    () => new Set(activeRoom?.memberIds ?? []),
    [activeRoom?.memberIds],
  );

  /** 在家（已启用）但尚未加入当前任务群的小伙伴 */
  const availableToJoinAgents = useMemo(() => {
    if (!activeRoom) return [];
    return enabledAgents.filter((a) => !activeMemberIdSet.has(a.id));
  }, [activeRoom, enabledAgents, activeMemberIdSet]);

  const agentById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);

  /** 一键拉新成员进当前任务群 / 将某成员请出当前任务群 */
  const handleToggleRoomMember = async (agentId: string, renegotiate = false) => {
    if (!activeRoom || memberBusyId) return;
    const inRoom = activeRoom.memberIds.includes(agentId);
    if (inRoom && activeRoom.memberIds.length <= 1) {
      window.alert('当前任务群至少需要保留 1 位 CLI 成员哦～如果要换人，请先把新成员点进来，再移出旧成员。');
      return;
    }
    const nextMemberIds = inRoom
      ? activeRoom.memberIds.filter((id) => id !== agentId)
      : [...activeRoom.memberIds, agentId];

    setMemberBusyId(agentId);
    try {
      const { room } = await api.updateRoomMembers(activeRoom.id, nextMemberIds, renegotiate);
      setRooms((prev) => prev.map((r) => (r.id === room.id ? room : r)));
    } catch (err) {
      window.alert(`调整群成员失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setMemberBusyId(null);
    }
  };

  const handleCreateRoom = async (input: Parameters<typeof api.createRoom>[0]) => {
    const { room } = await api.createRoom(input);
    setRooms((prev) => [room, ...prev.filter((r) => r.id !== room.id)]);
    setActiveRoomId(room.id);
  };

  const handleDeleteRoom = async (roomId: string) => {
    if (!window.confirm('确认删除这个任务群及其聊天记录吗？')) return;
    try {
      await api.deleteRoom(roomId);
      setRooms((prev) => {
        const next = prev.filter((r) => r.id !== roomId);
        if (activeRoomIdRef.current === roomId) {
          setActiveRoomId(next[0]?.id ?? null);
        }
        return next;
      });
    } catch (err) {
      window.alert(`删除失败：${err instanceof Error ? err.message : String(err)}`);
    }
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
    if (!activeRoom || (!inputText.trim() && pendingAttachments.length === 0)) return;
    const text = inputText.trim();
    const toSend = pendingAttachments;
    setInputText('');
    setPendingAttachments([]);
    setAttachError(null);
    await api.sendMessage(activeRoom.id, text, renegotiate, toSend);
  };

  const handleChatDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    chatDragDepthRef.current = 0;
    setChatDragging(false);
    if (!activeRoom) return;
    setAttachBusy(true);
    setAttachError(null);
    try {
      const added = await processDataTransfer(activeRoom.id, e.dataTransfer);
      if (added.length > 0) setPendingAttachments((prev) => [...prev, ...added]);
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : String(err));
    } finally {
      setAttachBusy(false);
    }
  };

  const handleChatPaste = async (e: React.ClipboardEvent) => {
    if (!activeRoom) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    const imageFiles: Array<{ file: File }> = [];
    for (let i = 0; i < items.length; i += 1) {
      if (items[i].kind === 'file') {
        const f = items[i].getAsFile();
        if (f) imageFiles.push({ file: f });
      }
    }
    if (imageFiles.length === 0) return;
    e.preventDefault();
    setAttachBusy(true);
    setAttachError(null);
    try {
      const added = await processFileList(activeRoom.id, imageFiles);
      setPendingAttachments((prev) => [...prev, ...added]);
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : String(err));
    } finally {
      setAttachBusy(false);
    }
  };

  const handleChatPickFiles = async (files: FileList | null) => {
    if (!activeRoom || !files || files.length === 0) return;
    setAttachBusy(true);
    setAttachError(null);
    try {
      const list = Array.from(files).map((file) => ({
        file,
        relativePath: file.webkitRelativePath || undefined,
      }));
      const added = await processFileList(activeRoom.id, list);
      setPendingAttachments((prev) => [...prev, ...added]);
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : String(err));
    } finally {
      setAttachBusy(false);
    }
  };

  const handleChatReferencePath = async () => {
    const paths = pathInput
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    if (paths.length === 0) return;
    setAttachBusy(true);
    setAttachError(null);
    try {
      const res = await api.referencePaths(paths);
      setPendingAttachments((prev) => [...prev, ...res.attachments]);
      setPathInput('');
      setShowPathBar(false);
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : String(err));
    } finally {
      setAttachBusy(false);
    }
  };

  const handlePickNativeFolderRef = async () => {
    const picked = await window.amDesktop?.pickDirectory();
    if (!picked) {
      folderPickerRef.current?.click();
      return;
    }
    setAttachBusy(true);
    setAttachError(null);
    try {
      const res = await api.referencePaths([picked]);
      setPendingAttachments((prev) => [...prev, ...res.attachments]);
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : String(err));
    } finally {
      setAttachBusy(false);
    }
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
    <div className="flex h-screen w-screen overflow-hidden bg-[#FAF6F0] text-[#2F241D]">
      {/* ==================== 左栏：温润原木燕麦侧边栏 ==================== */}
      <aside className="flex w-68 shrink-0 flex-col border-r border-[#E6DBCD] bg-[#F4EDE2]">
        {/* Brand */}
        <div
          className={`am-drag-region flex items-center justify-between border-b border-[#E6DBCD] px-4 py-3.5 ${
            window.amDesktop?.platform === 'darwin' ? 'pt-9' : ''
          }`}
        >
          <div className="flex items-center gap-2.5">
            <img
              src="/am-logo.png"
              alt="Agent Manager Logo"
              className="h-10 w-10 rounded-2xl border border-[#E5D7C6] bg-white object-cover shadow-md shadow-[#D96B38]/15"
            />
            <div className="text-base font-bold tracking-tight text-[#2E221B]">Agent Manager</div>
          </div>
        </div>

        {/* 主操作按钮组 */}
        <div className="space-y-2 p-3">
          <button
            onClick={() => setShowCreateRoom(true)}
            className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[#E07A48] to-[#D16434] px-3 py-2.5 text-xs font-semibold text-white shadow-md shadow-[#E07A48]/25 transition hover:opacity-95"
          >
            <MessageSquarePlus className="h-4 w-4" />
            拉一个新任务群
          </button>

          <button
            onClick={() => setShowRegistry(true)}
            className="flex w-full items-center justify-between rounded-2xl border border-[#E5D9C9] bg-white/90 px-3 py-2 text-xs font-medium text-[#4A3A2E] shadow-2xs transition hover:border-[#D6C5B0] hover:bg-white"
          >
            <span className="flex items-center gap-2">
              <Settings2 className="h-3.5 w-3.5 text-[#D96B38]" />
              管理本机 CLI
            </span>
            <span className="rounded-lg bg-[#FFF0E3] px-1.5 py-0.5 text-[10px] font-semibold text-[#C85A2B]">
              {enabledAgents.length} 在家
            </span>
          </button>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              onClick={() => setShowMemories(true)}
              className="flex items-center justify-between rounded-2xl border border-[#E5D9C9] bg-white/90 px-2.5 py-2 text-[11px] font-medium text-[#4A3A2E] transition hover:bg-white"
            >
              <span className="flex items-center gap-1.5">
                <Brain className="h-3.5 w-3.5 text-[#7C5CE0]" />
                记忆本
              </span>
              <span className="text-[10px] text-[#8C7767]">{memories.length}</span>
            </button>
            <button
              onClick={() => setShowRoutines(true)}
              className="flex items-center justify-between rounded-2xl border border-[#E5D9C9] bg-white/90 px-2.5 py-2 text-[11px] font-medium text-[#4A3A2E] transition hover:bg-white"
            >
              <span className="flex items-center gap-1.5">
                <CalendarClock className="h-3.5 w-3.5 text-[#35855E]" />
                例行任务
              </span>
              <span className="text-[10px] text-[#8C7767]">
                {routines.filter((r) => r.enabled).length}
              </span>
            </button>
          </div>
        </div>

        {/* 任务群列表 */}
        <div className="flex-1 overflow-y-auto px-2.5 py-1">
          <div className="mb-1.5 px-2 text-[10px] font-semibold tracking-wider text-[#8C7767] uppercase">
            协作房间 ({rooms.length})
          </div>
          {rooms.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#DCCEBC] bg-white/50 px-3 py-6 text-center text-xs text-[#8C7767]">
              客厅还空着呢
              <br />
              点上方按钮招呼大家聊聊吧
            </div>
          ) : (
            <div className="space-y-1.5">
              {rooms.map((room) => {
                const selected = room.id === activeRoomId;
                const st = STATUS_META[room.status];
                return (
                  <div
                    key={room.id}
                    onClick={() => setActiveRoomId(room.id)}
                    className={`group flex cursor-pointer items-start justify-between rounded-2xl px-3 py-2.5 transition ${
                      selected
                        ? 'bg-white text-[#2E221B] shadow-[0_2px_10px_rgba(120,85,50,0.08)] ring-1 ring-[#F0C8A8]'
                        : 'text-[#5A483B] hover:bg-white/60'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-semibold">{room.title}</div>
                      <div className="mt-1 flex items-center gap-1.5 text-[10px] text-[#8C7767]">
                        <span className={`h-1.5 w-1.5 rounded-full ${st.dot}`} />
                        <span>{st.label}</span>
                        {room.worktreeBranch && (
                          <span className="rounded bg-[#E8F6EE] px-1 text-[9px] font-medium text-[#2F7A57]">
                            WT
                          </span>
                        )}
                        <span>·</span>
                        <span>{room.memberIds.length} 位成员</span>
                      </div>
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteRoom(room.id);
                      }}
                      className="ml-1 rounded-lg p-1 text-[#9E8B7C] opacity-0 hover:bg-[#FFF0F0] hover:text-[#C94B4B] group-hover:opacity-100"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 左下角：家中就位 CLI（选中任务群时可直接点选拉入 / 移出当前任务群！） */}
        <div className="border-t border-[#E6DBCD] bg-[#EFE7DB]/70 p-3">
          <div className="mb-2 flex items-center justify-between text-[10px] font-semibold tracking-wider text-[#8C7767] uppercase">
            <span>{activeRoom ? '在家的小伙伴 · 点选进退群' : '在家的小伙伴'}</span>
            <button
              onClick={() => setShowRegistry(true)}
              className="font-semibold text-[#C85A2B] hover:underline"
            >
              增删/隐藏
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {enabledAgents.map((a) => {
              const inRoom = activeRoom ? activeMemberIdSet.has(a.id) : false;
              const isBusy = memberBusyId === a.id;
              if (!activeRoom) {
                return (
                  <span
                    key={a.id}
                    className="flex items-center gap-1.5 rounded-xl border border-[#E5D9C9] bg-white px-2 py-1 text-[11px] font-medium text-[#3A2B20] shadow-2xs"
                    title={a.command}
                  >
                    <AgentAvatar agent={a} size="xs" />
                    <span>{a.name}</span>
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        a.healthStatus === 'error'
                          ? 'bg-[#D94F4F]'
                          : a.healthStatus === 'ok'
                            ? 'bg-[#35855E]'
                            : a.detected
                              ? 'bg-[#E59235]'
                              : 'bg-[#B8A696]'
                      }`}
                    />
                  </span>
                );
              }
              return (
                <button
                  key={a.id}
                  type="button"
                  disabled={Boolean(memberBusyId)}
                  onClick={() => void handleToggleRoomMember(a.id)}
                  title={
                    inRoom
                      ? `已在「${activeRoom.title}」群内 · 点击将 ${a.name} 移出当前任务群`
                      : `尚未加入「${activeRoom.title}」 · 点击将 ${a.name} 拉入当前任务群`
                  }
                  className={`flex items-center gap-1.5 rounded-xl border px-2 py-1 text-[11px] font-medium transition disabled:opacity-60 ${
                    inRoom
                      ? 'border-[#E07A48]/75 bg-[#FFF6EE] text-[#2E221B] shadow-2xs hover:border-[#C94B4B]/60 hover:bg-[#FFF0F0]'
                      : 'border-dashed border-[#D6C7B6] bg-white/70 text-[#7A6555] hover:border-[#3F8E68] hover:bg-[#F2FBF6] hover:text-[#266B4C]'
                  }`}
                >
                  <AgentAvatar agent={a} size="xs" />
                  <span>{a.name}</span>
                  {isBusy ? (
                    <Loader2 className="h-3 w-3 animate-spin text-[#C85A2B]" />
                  ) : inRoom ? (
                    <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[#35855E]/15 text-[#2B7351]">
                      <Check className="h-2.5 w-2.5" />
                    </span>
                  ) : (
                    <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[#EFE7DB] text-[#8C7767]">
                      <Plus className="h-2.5 w-2.5" />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </aside>

      {/* ==================== 中栏：阳光奶白群聊客厅（支持全窗口拖放文件/照片/表格/文件夹） ==================== */}
      <main
        onDragEnter={(e) => {
          if (!activeRoom) return;
          e.preventDefault();
          chatDragDepthRef.current += 1;
          setChatDragging(true);
        }}
        onDragOver={(e) => {
          if (!activeRoom) return;
          e.preventDefault();
        }}
        onDragLeave={() => {
          if (!activeRoom) return;
          chatDragDepthRef.current = Math.max(0, chatDragDepthRef.current - 1);
          if (chatDragDepthRef.current === 0) setChatDragging(false);
        }}
        onDrop={(e) => void handleChatDrop(e)}
        className="relative flex min-w-0 flex-1 flex-col bg-[#FCF9F4]"
      >
        {chatDragging && activeRoom && (
          <div className="pointer-events-none absolute inset-3 z-30 flex flex-col items-center justify-center rounded-3xl border-2 border-dashed border-[#E07A48] bg-[#FFF4EB]/92 backdrop-blur-xs shadow-xl">
            <Upload className="h-11 w-11 text-[#D46535]" />
            <div className="mt-3 text-base font-bold text-[#BF5322]">
              松手即可拖入文件、照片、表格或整个文件夹
            </div>
            <p className="mt-1 text-xs text-[#7A6555]">
              Codex、Antigravity 等群成员将自动读取分析（照片支持直接看图）
            </p>
          </div>
        )}

        <input
          ref={filePickerRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            void handleChatPickFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={folderPickerRef}
          type="file"
          multiple
          webkitdirectory=""
          className="hidden"
          onChange={(e) => {
            void handleChatPickFiles(e.target.files);
            e.target.value = '';
          }}
        />
        {!activeRoom ? (
          <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
            <img
              src="/am-logo.png"
              alt="Agent Manager Logo"
              className="h-24 w-24 rounded-3xl border border-[#E6D8C7] bg-white object-cover shadow-[0_12px_32px_rgba(160,105,60,0.16)]"
            />
            <h1 className="mt-5 text-2xl font-bold tracking-tight text-[#2E221B]">
              欢迎回到 Agent Manager 温暖客厅
            </h1>
            <p className="mt-2.5 max-w-lg text-sm leading-relaxed text-[#6E5B4D]">
              把电脑里的好帮手们拉到同一张阳光圆桌旁：
              <br />
              说说你的想法 → 大家看看各自特长商量谁干哪一环 → 你点头拍板 → 一起把事儿做得漂漂亮亮。
            </p>

            {/* 展示已在家就位的小伙伴 Logo */}
            {enabledAgents.length > 0 && (
              <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
                {enabledAgents.map((a) => (
                  <div
                    key={a.id}
                    className="flex items-center gap-2 rounded-2xl border border-[#EAE0D3] bg-white px-3.5 py-2 shadow-xs"
                  >
                    <AgentAvatar agent={a} size="sm" />
                    <div className="text-left">
                      <div className="text-xs font-semibold text-[#2E221B]">{a.name}</div>
                      <div className="text-[10px] text-[#8C7767]">{a.capabilities.strengths[0] ?? '就绪'}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="mt-7 flex flex-wrap justify-center gap-3">
              <button
                onClick={() => setShowCreateRoom(true)}
                className="flex items-center gap-2 rounded-2xl bg-gradient-to-r from-[#E07A48] to-[#D16434] px-6 py-2.5 text-sm font-semibold text-white shadow-md shadow-[#E07A48]/25 hover:opacity-95"
              >
                <MessageSquarePlus className="h-4 w-4" /> 拉起第一个协作群
              </button>
              <button
                onClick={() => setShowRegistry(true)}
                className="flex items-center gap-2 rounded-2xl border border-[#DFD2C1] bg-white px-4 py-2.5 text-sm font-medium text-[#4A3A2E] hover:bg-[#F5EFE6]"
              >
                <Settings2 className="h-4 w-4 text-[#D96B38]" /> 管理成员 ({enabledAgents.length})
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* 顶部群 Header */}
            <header className="am-drag-region flex flex-wrap items-center justify-between gap-3 border-b border-[#EAE0D3] bg-white/85 px-5 py-3 backdrop-blur-xs">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-sm font-bold text-[#2E221B]">{activeRoom.title}</h2>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      STATUS_META[activeRoom.status].badge
                    }`}
                  >
                    {STATUS_META[activeRoom.status].label}
                  </span>
                  {activeRoom.worktreeBranch && (
                    <span className="flex items-center gap-1 rounded-full bg-[#EAF8F1] px-2 py-0.5 font-mono text-[10px] font-medium text-[#2F7A57]">
                      <GitBranch className="h-3 w-3" />
                      {activeRoom.worktreeBranch}
                    </span>
                  )}
                </div>
                {activeRoom.workspaceDir && activeRoom.workspaceDir !== '/' && (
                  <div className="mt-0.5 flex items-center gap-1 text-[11px] text-[#8C7767]">
                    <FolderOpen className="h-3 w-3" />
                    <span className="truncate font-mono">
                      {activeRoom.worktreePath || activeRoom.workspaceDir}
                    </span>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2">
                <div className="hidden items-center gap-1 rounded-2xl border border-[#EAE0D3] bg-[#FAF5EC] px-2 py-1 text-[11px] xl:flex">
                  {PHASE_STEPS.map((p) => {
                    const active = p.key.includes(activeRoom.status);
                    return (
                      <span
                        key={p.label}
                        className={`rounded-xl px-2.5 py-0.5 transition ${
                          active
                            ? 'bg-[#FFE8D6] font-semibold text-[#BF5322]'
                            : 'text-[#9B8778]'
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
                    className="flex items-center gap-1 rounded-xl border border-[#F3C8A8] bg-[#FFF4EB] px-3 py-1.5 text-xs font-semibold text-[#C85A2B] hover:bg-[#FFE8D6]"
                  >
                    <Pause className="h-3.5 w-3.5" /> 暂停
                  </button>
                )}

                {activeRoom.status === 'paused' && (
                  <button
                    onClick={() => void api.resumeRoom(activeRoom.id)}
                    className="flex items-center gap-1 rounded-xl bg-gradient-to-r from-[#3F8E68] to-[#2F7A57] px-3 py-1.5 text-xs font-semibold text-white hover:opacity-95"
                  >
                    <Play className="h-3.5 w-3.5" /> 继续执行
                  </button>
                )}

                {(activeRoom.status === 'briefing' ||
                  activeRoom.status === 'paused' ||
                  activeRoom.status === 'completed') && (
                  <button
                    onClick={() => void api.negotiateRoom(activeRoom.id)}
                    className="flex items-center gap-1 rounded-xl border border-[#E2D6C7] bg-white px-3 py-1.5 text-xs font-medium text-[#4A3A2E] hover:bg-[#F5EFE6]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> 重新商量分工
                  </button>
                )}
              </div>
            </header>

            {/* 群聊消息流 */}
            <div className="flex-1 overflow-y-auto px-5 py-4">
              <div className="mx-auto max-w-4xl space-y-4">
                {messages.map((msg) => {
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

                  if (msg.senderType === 'system') {
                    const isErr = msg.kind === 'error';
                    const isStepStart = msg.kind === 'step_start';
                    return (
                      <div
                        key={msg.id}
                        className={`rounded-2xl border px-4 py-2.5 text-xs ${
                          isErr
                            ? 'border-[#F3C2C2] bg-[#FFF3F3] text-[#B83B3B]'
                            : isStepStart
                              ? 'border-[#BCE2CE] bg-[#EFFAF4] text-[#266B4C]'
                              : 'border-[#EAE0D3] bg-[#F6F0E6] text-[#665345]'
                        }`}
                      >
                        <div className="am-markdown">
                          <Markdown remarkPlugins={[remarkGfm]}>{msg.content}</Markdown>
                        </div>
                      </div>
                    );
                  }

                  if (msg.senderType === 'user') {
                    const msgAtts = (msg.metadata?.attachments as AttachmentItem[] | undefined) ?? [];
                    return (
                      <div key={msg.id} className="flex justify-end">
                        <div className="max-w-[82%] rounded-3xl rounded-tr-md border border-[#F4C9A8] bg-[#FFF0E3] px-4 py-3 text-sm text-[#3B281B] shadow-[0_2px_10px_rgba(200,110,50,0.08)]">
                          <div className="mb-1 flex items-center justify-end gap-2 text-[11px] text-[#C05A2B]">
                            <span className="font-semibold">{msg.senderName}</span>
                          </div>
                          {msg.content && (
                            <div className="am-markdown">
                              <Markdown remarkPlugins={[remarkGfm]}>{msg.content}</Markdown>
                            </div>
                          )}
                          {msgAtts.length > 0 && <AttachmentList items={msgAtts} />}
                        </div>
                      </div>
                    );
                  }

                  const agent = agentById.get(msg.senderId);
                  const isThinkingOpen = Boolean(expandedThinking[msg.id]);
                  const isErrBubble = msg.kind === 'error';
                  const isStreamingEmpty =
                    !msg.content &&
                    !isErrBubble &&
                    (activeRoom.status === 'negotiating' || activeRoom.status === 'executing');

                  return (
                    <div key={msg.id} className="flex items-start gap-3">
                      <AgentAvatar agent={agent} nameFallback={msg.senderName} size="md" />
                      <div
                        className={`min-w-0 flex-1 rounded-3xl rounded-tl-md border px-4 py-3 shadow-[0_2px_10px_rgba(120,85,50,0.05)] ${
                          isErrBubble
                            ? 'border-[#F3C8C8] bg-[#FFF6F6]'
                            : 'border-[#EAE0D3] bg-white'
                        }`}
                      >
                        <div className="mb-1.5 flex flex-wrap items-center gap-2">
                          <span className="text-xs font-bold text-[#2E221B]">{msg.senderName}</span>
                          {msg.roleBadge && (
                            <span className="rounded-lg bg-[#FFF0E3] px-2 py-0.5 text-[10px] font-semibold text-[#C85A2B]">
                              {msg.roleBadge}
                            </span>
                          )}
                          <span className="text-[10px] text-[#A28F80]">
                            {new Date(msg.createdAt).toLocaleTimeString('zh-CN', {
                              hour: '2-digit',
                              minute: '2-digit',
                              second: '2-digit',
                            })}
                          </span>
                        </div>

                        {msg.thinking && (
                          <div className="mb-2.5 overflow-hidden rounded-xl border border-[#EDE2D3] bg-[#FAF6F0]">
                            <button
                              onClick={() =>
                                setExpandedThinking((prev) => ({
                                  ...prev,
                                  [msg.id]: !prev[msg.id],
                                }))
                              }
                              className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-[11px] font-medium text-[#7A6555] hover:text-[#2E221B]"
                            >
                              {isThinkingOpen ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                              )}
                              思考与工具执行过程
                            </button>
                            {isThinkingOpen && (
                              <pre className="max-h-56 overflow-y-auto border-t border-[#EDE2D3] px-3 py-2 font-mono text-[11px] whitespace-pre-wrap text-[#6E5B4D]">
                                {msg.thinking}
                              </pre>
                            )}
                          </div>
                        )}

                        {isStreamingEmpty ? (
                          <div className="flex items-center gap-2 text-xs text-[#8C7767]">
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E07A48]" />
                            正在认真思考并组织回复…
                          </div>
                        ) : (
                          <div className={`am-markdown ${isErrBubble ? 'text-[#B83B3B]' : ''}`}>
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

            {/* 底部群聊输入框（支持拖放文件/照片/表格/文件夹、粘贴截图、引用本机路径） */}
            <div className="border-t border-[#EAE0D3] bg-white/90 px-5 py-3">
              <div className="mx-auto max-w-4xl">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#7A6555]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span>呼叫某位成员：</span>
                    {activeMembers.map((m) => (
                      <div
                        key={m.id}
                        className="group inline-flex items-center overflow-hidden rounded-xl border border-[#E6DBCD] bg-[#FAF6F0] transition hover:border-[#E07A48] hover:bg-[#FFF0E3]"
                      >
                        <button
                          type="button"
                          onClick={() => insertMention(m.slug)}
                          title={`点击在输入框插入 @${m.slug}`}
                          className="flex items-center gap-1 px-2 py-0.5 font-mono text-[#4A3A2E] group-hover:text-[#C85A2B]"
                        >
                          <AgentAvatar agent={m} size="xs" />@{m.slug}
                        </button>
                        {activeMembers.length > 1 && (
                          <button
                            type="button"
                            disabled={Boolean(memberBusyId)}
                            onClick={() => void handleToggleRoomMember(m.id)}
                            title={`将 ${m.name} 移出当前任务群`}
                            className="border-l border-[#EAE0D3] px-1.5 py-1 text-[#A28F80] transition hover:bg-[#FFE6E6] hover:text-[#C94B4B] disabled:opacity-40"
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        )}
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() => setShowMemberBar((v) => !v)}
                      className={`flex items-center gap-1 rounded-xl border px-2 py-0.5 text-[11px] font-medium transition ${
                        showMemberBar
                          ? 'border-[#E07A48] bg-[#FFF0E3] text-[#C85A2B]'
                          : 'border-dashed border-[#D6C5B2] bg-white text-[#6E5B4D] hover:border-[#E07A48] hover:bg-[#FFF6EE] hover:text-[#C85A2B]'
                      }`}
                      title="拉新小伙伴加入当前任务群，或让成员退群"
                    >
                      <UserPlus className="h-3 w-3" />
                      {availableToJoinAgents.length > 0
                        ? `拉人/退群 (+${availableToJoinAgents.length})`
                        : '进退群管理'}
                    </button>
                  </div>

                  {/* 附件与路径引用快捷按钮栏 */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => filePickerRef.current?.click()}
                      className="flex items-center gap-1 rounded-xl border border-[#E6DBCD] bg-[#FAF6F0] px-2.5 py-1 text-[11px] font-medium text-[#4A3A2E] transition hover:border-[#E07A48] hover:bg-[#FFF0E3]"
                      title="选择文件、照片或 Excel/CSV 表格（也可直接拖进窗口或 Cmd+V 粘贴截图）"
                    >
                      <Paperclip className="h-3 w-3 text-[#D96B38]" /> 文件/照片/表格
                    </button>
                    <button
                      type="button"
                      onClick={() => void handlePickNativeFolderRef()}
                      className="flex items-center gap-1 rounded-xl border border-[#E6DBCD] bg-[#FAF6F0] px-2.5 py-1 text-[11px] font-medium text-[#4A3A2E] transition hover:border-[#E07A48] hover:bg-[#FFF0E3]"
                      title="拖入或选择整个文件夹"
                    >
                      <FolderPlus className="h-3 w-3 text-[#C97612]" /> 文件夹
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowPathBar((v) => !v)}
                      className={`flex items-center gap-1 rounded-xl border px-2.5 py-1 text-[11px] font-medium transition ${
                        showPathBar
                          ? 'border-[#35855E] bg-[#EAF8F1] text-[#266B4C]'
                          : 'border-[#E6DBCD] bg-[#FAF6F0] text-[#4A3A2E] hover:border-[#35855E] hover:bg-[#EAF8F1]'
                      }`}
                      title="零拷贝直接引用本机文件或文件夹绝对路径"
                    >
                      <Link2 className="h-3 w-3 text-[#35855E]" /> 引用路径
                    </button>
                  </div>
                </div>

                {/* 当前任务群成员进退管理条 */}
                {showMemberBar && (
                  <div className="mb-2 rounded-2xl border border-[#F0C8A8] bg-[#FFF8F2] px-3 py-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-[#5A483B]">本群成员进退：</span>
                        {enabledAgents.map((a) => {
                          const inRoom = activeMemberIdSet.has(a.id);
                          const isBusy = memberBusyId === a.id;
                          return (
                            <button
                              key={a.id}
                              type="button"
                              disabled={Boolean(memberBusyId)}
                              onClick={() => void handleToggleRoomMember(a.id)}
                              className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-[11px] font-medium transition disabled:opacity-50 ${
                                inRoom
                                  ? 'border-[#E07A48] bg-white text-[#2E221B] shadow-2xs hover:border-[#C94B4B] hover:bg-[#FFF2F2]'
                                  : 'border-dashed border-[#CEBFAE] bg-white/70 text-[#7A6555] hover:border-[#3F8E68] hover:bg-[#EAF8F1] hover:text-[#266B4C]'
                              }`}
                              title={inRoom ? `点击将 ${a.name} 移出本群` : `点击将 ${a.name} 拉入本群`}
                            >
                              <AgentAvatar agent={a} size="xs" />
                              <span>{a.name}</span>
                              {isBusy ? (
                                <Loader2 className="h-3 w-3 animate-spin text-[#C85A2B]" />
                              ) : inRoom ? (
                                <span className="text-[10px] font-semibold text-[#35855E]">在群 · 退出</span>
                              ) : (
                                <span className="text-[10px] font-semibold text-[#C85A2B]">+ 拉入</span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                      <div className="flex items-center gap-1.5">
                        {activeRoom.status !== 'negotiating' && activeRoom.status !== 'executing' && (
                          <button
                            type="button"
                            onClick={() => {
                              setShowMemberBar(false);
                              void api.negotiateRoom(
                                activeRoom.id,
                                '群成员名单已调整，请按最新在群成员重新商量角色与分工流程。',
                              );
                            }}
                            className="flex items-center gap-1 rounded-xl bg-[#E07A48] px-2.5 py-1 text-[11px] font-semibold text-white hover:opacity-95"
                          >
                            <RefreshCw className="h-3 w-3" /> 按新成员重议分工
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setShowMemberBar(false)}
                          className="rounded-lg p-1 text-[#8C7767] hover:bg-[#F2E7DA]"
                          title="收起"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* 零拷贝本机路径引用输入框 */}
                {showPathBar && (
                  <div className="mb-2 flex flex-wrap items-center gap-2 rounded-2xl border border-[#BCE2CE] bg-[#F2FBF6] px-3 py-2">
                    <Link2 className="h-3.5 w-3.5 shrink-0 text-[#2F7A57]" />
                    <input
                      value={pathInput}
                      onChange={(e) => setPathInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleChatReferencePath();
                        }
                      }}
                      placeholder="粘贴本机路径（文件/照片/表格/文件夹），如 ~/Desktop/报表.xlsx，回车即引用"
                      className="min-w-0 flex-1 bg-transparent font-mono text-xs text-[#2E221B] placeholder-[#7C9A8C] focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={attachBusy || !pathInput.trim()}
                      onClick={() => void handleChatReferencePath()}
                      className="shrink-0 whitespace-nowrap rounded-xl bg-[#3F8E68] px-3 py-1 text-[11px] font-semibold text-white hover:opacity-95 disabled:opacity-40"
                    >
                      添加引用
                    </button>
                  </div>
                )}

                {attachError && (
                  <div className="mb-2 rounded-xl border border-[#F3C2C2] bg-[#FFF2F2] px-3 py-1.5 text-xs text-[#B83B3B]">
                    {attachError}
                  </div>
                )}

                {attachBusy && (
                  <div className="mb-2 flex items-center gap-1.5 text-xs text-[#C85A2B]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> 正在处理拖入的文件 / 路径…
                  </div>
                )}

                <AttachmentList
                  items={pendingAttachments}
                  compact
                  onRemove={(id) =>
                    setPendingAttachments((prev) => prev.filter((item) => item.id !== id))
                  }
                />

                <div className="flex items-end gap-2">
                  <textarea
                    rows={2}
                    value={inputText}
                    onChange={(e) => setInputText(e.target.value)}
                    onPaste={(e) => void handleChatPaste(e)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleSend(false);
                      }
                    }}
                    placeholder="在群里说话，或直接拖入文件/照片/表格/文件夹、Cmd+V 粘贴截图（用 @codex / @antigravity 定向提问）…"
                    className="flex-1 resize-none rounded-2xl border border-[#E2D6C7] bg-[#FCF9F4] px-3.5 py-2.5 text-sm text-[#2E221B] placeholder-[#A59283] focus:border-[#E07A48] focus:bg-white focus:outline-none"
                  />
                  {activeRoom.status === 'pending_approval' && (
                    <button
                      onClick={() => void handleSend(true)}
                      disabled={!inputText.trim() && pendingAttachments.length === 0}
                      className="rounded-2xl border border-[#F2C98A] bg-[#FEF5E2] px-3.5 py-2.5 text-xs font-semibold text-[#B86A14] hover:bg-[#FDEBC7] disabled:opacity-40"
                    >
                      按意见重议
                    </button>
                  )}
                  <button
                    onClick={() => void handleSend(false)}
                    disabled={!inputText.trim() && pendingAttachments.length === 0}
                    className="flex items-center gap-1.5 rounded-2xl bg-gradient-to-r from-[#E07A48] to-[#D16434] px-4 py-2.5 text-xs font-semibold text-white shadow-sm hover:opacity-95 disabled:opacity-40"
                  >
                    <Send className="h-3.5 w-3.5" /> 发送
                  </button>
                </div>
              </div>
            </div>
          </>
        )}
      </main>

      {/* ==================== 右栏：温暖信息侧板 ==================== */}
      <aside className="hidden w-84 shrink-0 flex-col border-l border-[#E6DBCD] bg-[#F4EDE2] lg:flex">
        <div className="grid grid-cols-4 gap-1 border-b border-[#E6DBCD] p-2 text-[11px]">
          <button
            onClick={() => setRightTab('workflow')}
            className={`flex items-center justify-center gap-1 rounded-xl py-1.5 font-medium transition ${
              rightTab === 'workflow'
                ? 'bg-white text-[#C85A2B] shadow-2xs ring-1 ring-[#F0C8A8]'
                : 'text-[#7A6555] hover:bg-white/60'
            }`}
          >
            <Layers className="h-3 w-3" /> 流程
          </button>
          <button
            onClick={() => setRightTab('artifacts')}
            className={`flex items-center justify-center gap-1 rounded-xl py-1.5 font-medium transition ${
              rightTab === 'artifacts'
                ? 'bg-white text-[#C85A2B] shadow-2xs ring-1 ring-[#F0C8A8]'
                : 'text-[#7A6555] hover:bg-white/60'
            }`}
          >
            <FileText className="h-3 w-3" /> 产物({artifacts.length})
          </button>
          <button
            onClick={() => setRightTab('git')}
            className={`flex items-center justify-center gap-1 rounded-xl py-1.5 font-medium transition ${
              rightTab === 'git'
                ? 'bg-white text-[#C85A2B] shadow-2xs ring-1 ring-[#F0C8A8]'
                : 'text-[#7A6555] hover:bg-white/60'
            }`}
          >
            <GitBranch className="h-3 w-3" /> Git
          </button>
          <button
            onClick={() => setRightTab('usage')}
            className={`flex items-center justify-center gap-1 rounded-xl py-1.5 font-medium transition ${
              rightTab === 'usage'
                ? 'bg-white text-[#C85A2B] shadow-2xs ring-1 ring-[#F0C8A8]'
                : 'text-[#7A6555] hover:bg-white/60'
            }`}
          >
            <BarChart3 className="h-3 w-3" /> 用量
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3.5">
          {!activeRoom && rightTab !== 'usage' ? (
            <div className="py-12 text-center text-xs text-[#8C7767]">选择或拉起一个任务群查看协作进度</div>
          ) : rightTab === 'workflow' && activeRoom ? (
            <div className="space-y-5">
              <div>
                <div className="mb-2 flex items-center justify-between text-[11px] font-semibold tracking-wider text-[#8C7767] uppercase">
                  <span className="flex items-center gap-1.5">
                    <Users className="h-3.5 w-3.5" /> 入座成员 ({activeMembers.length}/{enabledAgents.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowMemberBar((v) => !v)}
                    className="flex items-center gap-1 font-semibold text-[#C85A2B] hover:underline"
                  >
                    <UserPlus className="h-3 w-3" /> 拉人/退群
                  </button>
                </div>
                <div className="space-y-2">
                  {activeMembers.map((m) => {
                    const role = activeRoom.plan?.roles.find((r) => r.agentId === m.id);
                    return (
                      <div
                        key={m.id}
                        className="group rounded-2xl border border-[#EAE0D3] bg-white p-3 text-xs shadow-2xs"
                      >
                        <div className="flex items-center gap-2">
                          <AgentAvatar agent={m} size="sm" />
                          <span className="font-semibold text-[#2E221B]">{m.name}</span>
                          <span className="ml-auto rounded-lg bg-[#FFF0E3] px-2 py-0.5 text-[10px] font-semibold text-[#C85A2B]">
                            {role ? role.roleTitle : '待商定角色'}
                          </span>
                          {activeMembers.length > 1 && (
                            <button
                              type="button"
                              disabled={Boolean(memberBusyId)}
                              onClick={() => void handleToggleRoomMember(m.id)}
                              title={`将 ${m.name} 移出当前任务群`}
                              className="rounded-lg p-1 text-[#A28F80] opacity-0 transition hover:bg-[#FFF0F0] hover:text-[#C94B4B] group-hover:opacity-100 disabled:opacity-40"
                            >
                              <UserMinus className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                        <p className="mt-1.5 text-[11px] leading-relaxed text-[#6E5B4D]">
                          {role ? role.responsibilities : m.capabilities.summary}
                        </p>
                      </div>
                    );
                  })}

                  {/* 未入座但在家待命的小伙伴，支持一键邀请入座 */}
                  {availableToJoinAgents.length > 0 && (
                    <div className="rounded-2xl border border-dashed border-[#DCCEBC] bg-white/60 p-2.5">
                      <div className="mb-1.5 text-[10px] font-semibold text-[#8C7767]">
                        客厅待命 · 点击拉入当前群：
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {availableToJoinAgents.map((a) => (
                          <button
                            key={a.id}
                            type="button"
                            disabled={Boolean(memberBusyId)}
                            onClick={() => void handleToggleRoomMember(a.id)}
                            className="flex items-center gap-1 rounded-xl border border-[#E5D9C9] bg-white px-2 py-1 text-[11px] font-medium text-[#4A3A2E] shadow-2xs transition hover:border-[#3F8E68] hover:bg-[#EAF8F1] hover:text-[#266B4C] disabled:opacity-50"
                          >
                            <AgentAvatar agent={a} size="xs" />
                            <span>+ {a.name}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div>
                <div className="mb-2 text-[11px] font-semibold tracking-wider text-[#8C7767] uppercase">
                  协作进度
                </div>
                {!activeRoom.plan ? (
                  <div className="rounded-2xl border border-dashed border-[#DFD2C1] bg-white/70 p-4 text-center text-xs text-[#8C7767]">
                    大家商量完分工后，这里会展示每一步的推进进度
                  </div>
                ) : (
                  <div className="space-y-2">
                    {activeRoom.plan.steps.map((s) => {
                      const assignee = agentById.get(s.assigneeAgentId);
                      return (
                        <div
                          key={s.id}
                          className={`rounded-2xl border p-3 text-xs ${
                            s.status === 'running'
                              ? 'border-[#9AD4B8] bg-[#EFFAF4]'
                              : s.status === 'done'
                                ? 'border-[#EAE0D3] bg-white'
                                : 'border-[#EAE0D3]/80 bg-white/75'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-[#2E221B]">
                              {s.order}. {s.title}
                            </span>
                            {s.status === 'running' && (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#35855E]" />
                            )}
                            {s.status === 'done' && (
                              <CheckCircle2 className="h-3.5 w-3.5 text-[#35855E]" />
                            )}
                            {s.status === 'pending' && (
                              <span className="text-[10px] text-[#9E8B7C]">待开始</span>
                            )}
                          </div>
                          <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#6E5B4D]">
                            <span>负责人：{assignee?.name ?? '未知'}</span>
                            {s.reviewerAgentId && (
                              <span className="font-medium text-[#6C5CE7]">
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
                    className="text-xs font-medium text-[#C85A2B] hover:underline"
                  >
                    ← 返回产物列表
                  </button>
                  <button
                    onClick={() => void copyText(selectedArtifact.id, selectedArtifact.content)}
                    className="flex items-center gap-1 rounded-xl border border-[#DFD2C1] bg-white px-2.5 py-1 text-[11px] text-[#4A3A2E] hover:bg-[#FAF5EC]"
                  >
                    <Copy className="h-3 w-3" />
                    {copiedId === selectedArtifact.id ? '已复制' : '复制全文'}
                  </button>
                </div>
                <div className="rounded-2xl border border-[#EAE0D3] bg-white p-3.5 shadow-xs">
                  <div className="text-xs font-bold text-[#2E221B]">{selectedArtifact.title}</div>
                  <div className="mt-0.5 text-[10px] text-[#8C7767]">
                    作者：{selectedArtifact.authorName}
                  </div>
                  <div className="am-markdown mt-3 border-t border-[#EFE4D6] pt-3 text-xs">
                    <Markdown remarkPlugins={[remarkGfm]}>{selectedArtifact.content}</Markdown>
                  </div>
                </div>
              </div>
            ) : artifacts.length === 0 ? (
              <div className="py-12 text-center text-xs text-[#8C7767]">
                分工方案与各步骤交付成果会自动收藏在这里
              </div>
            ) : (
              <div className="space-y-2">
                {artifacts.map((a) => (
                  <button
                    key={a.id}
                    onClick={() => setSelectedArtifact(a)}
                    className="w-full rounded-2xl border border-[#EAE0D3] bg-white p-3 text-left shadow-2xs transition hover:border-[#E07A48]"
                  >
                    <div className="flex items-center justify-between">
                      <span className="truncate text-xs font-semibold text-[#2E221B]">{a.title}</span>
                      <span className="rounded-md bg-[#F4ECE0] px-1.5 py-0.5 text-[10px] font-medium uppercase text-[#7A6555]">
                        {a.kind}
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] text-[#8C7767]">作者：{a.authorName}</div>
                    <p className="mt-1 line-clamp-2 text-[11px] text-[#6E5B4D]">{a.content}</p>
                  </button>
                ))}
              </div>
            )
          ) : rightTab === 'git' && activeRoom ? (
            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[#4A3A2E]">Git 工作区与 Diff</span>
                <button
                  onClick={() => void refreshGit(activeRoom.id)}
                  disabled={gitLoading}
                  className="flex items-center gap-1 rounded-xl border border-[#DFD2C1] bg-white px-2.5 py-1 text-[11px] text-[#4A3A2E] hover:bg-[#FAF5EC]"
                >
                  <RefreshCw className={`h-3 w-3 ${gitLoading ? 'animate-spin' : ''}`} /> 刷新
                </button>
              </div>

              {gitNotice && (
                <div className="rounded-2xl border border-[#F0C8A8] bg-[#FFF4EB] px-3 py-2 text-[11px] text-[#BF5322]">
                  {gitNotice}
                </div>
              )}

              {!gitStatus || !gitStatus.isGitRepo ? (
                <div className="rounded-2xl border border-dashed border-[#DFD2C1] bg-white/70 p-4 text-center text-[#8C7767]">
                  当前任务群未绑定 Git 代码仓库
                </div>
              ) : (
                <>
                  <div className="space-y-1.5 rounded-2xl border border-[#EAE0D3] bg-white p-3 shadow-2xs">
                    <div className="flex items-center justify-between">
                      <span className="text-[#8C7767]">当前分支</span>
                      <span className="font-mono font-semibold text-[#2F7A57]">{gitStatus.branch}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[#8C7767]">隔离模式</span>
                      <span className="text-[#3A2B20]">
                        {gitStatus.usingWorktree ? `独立 Worktree (基于 ${gitStatus.baseBranch})` : '直连原工作区'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[#8C7767]">变更 / 领先提交</span>
                      <span className="font-mono text-[#3A2B20]">
                        {gitStatus.changedFiles.length} 个 / {gitStatus.aheadCommits} commits
                      </span>
                    </div>

                    {gitStatus.usingWorktree && (
                      <button
                        disabled={gitLoading}
                        onClick={() => void handleMergeWorktree()}
                        className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-[#3F8E68] to-[#2F7A57] px-3 py-2 text-xs font-semibold text-white hover:opacity-95 disabled:opacity-50"
                      >
                        <GitMerge className="h-3.5 w-3.5" />
                        一键提交并合并回 {gitStatus.baseBranch}
                      </button>
                    )}
                  </div>

                  {gitStatus.changedFiles.length > 0 && (
                    <div className="rounded-2xl border border-[#EAE0D3] bg-white p-3">
                      <div className="mb-1.5 text-[11px] font-semibold text-[#6E5B4D]">变更文件列表</div>
                      <div className="space-y-1 font-mono text-[11px]">
                        {gitStatus.changedFiles.map((f) => (
                          <div key={`${f.status}-${f.path}`} className="flex items-center gap-2 truncate">
                            <span className="w-5 shrink-0 font-bold text-[#D9822B]">{f.status}</span>
                            <span className="truncate text-[#3A2B20]">{f.path}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {gitStatus.diffText ? (
                    <div className="rounded-2xl border border-[#EAE0D3] bg-white p-2.5">
                      <div className="mb-1.5 text-[10px] font-semibold text-[#8C7767]">Diff 预览</div>
                      <pre className="max-h-96 overflow-auto font-mono text-[10px] leading-relaxed">
                        {gitStatus.diffText.split('\n').map((line, i) => (
                          <div
                            key={i}
                            className={
                              line.startsWith('+') && !line.startsWith('+++')
                                ? 'bg-[#E9F9F0] text-[#1F6E48]'
                                : line.startsWith('-') && !line.startsWith('---')
                                  ? 'bg-[#FFF0F0] text-[#B83B3B]'
                                  : line.startsWith('@@')
                                    ? 'text-[#256699]'
                                    : 'text-[#6E5B4D]'
                            }
                          >
                            {line}
                          </div>
                        ))}
                      </pre>
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-dashed border-[#DFD2C1] bg-white/70 p-4 text-center text-[#8C7767]">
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
