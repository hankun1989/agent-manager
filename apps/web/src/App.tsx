import type {
  AgentConfig,
  ArtifactItem,
  AttachmentItem,
  ChatMessage,
  CollaborationPlan,
  MemoryEntry,
  ReasoningEffort,
  Room,
  RoomActivityItem,
  RoomCheckpoint,
  RoomGitStatus,
  RoomStatus,
  RoutineTask,
  SkillSummary,
  UsageAnalyticsResponse,
  UsageSummary,
} from '@am/shared';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BarChart3,
  Brain,
  CalendarClock,
  Check,
  CheckCircle2,
  Columns2,
  Copy,
  Database,
  FileText,
  FolderOpen,
  FolderPlus,
  Gauge,
  GitBranch,
  GitMerge,
  Layers,
  Link2,
  Loader2,
  MessageSquarePlus,
  Monitor,
  Moon,
  PanelLeft,
  PanelRight,
  Paperclip,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings2,
  SkipForward,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  UserMinus,
  UserPlus,
  Users,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api, subscribeEvents, syncEventCursor } from './api';
import { processDataTransfer, processFileList } from './attachments';
import { AgentAvatar } from './components/AgentAvatar';
import { AttachmentList } from './components/AttachmentList';
import { ChatMessageItem, formatElapsed } from './components/ChatMessageItem';
import { ModelPicker } from './components/ModelPicker';
import { SkillPickerPopover } from './components/SkillPickerPopover';
import { confirmDialog, toast, Toaster } from './components/Toaster';
import { UsageSummaryCard } from './components/UsageSummaryCard';

// 按需懒加载管理与统计大盘弹窗，保持首屏主包极致轻快
const AgentRegistryModal = lazy(() =>
  import('./components/AgentRegistryModal').then((m) => ({ default: m.AgentRegistryModal })),
);
const CreateRoomModal = lazy(() =>
  import('./components/CreateRoomModal').then((m) => ({ default: m.CreateRoomModal })),
);
const MemoryModal = lazy(() =>
  import('./components/MemoryModal').then((m) => ({ default: m.MemoryModal })),
);
const RoutinesModal = lazy(() =>
  import('./components/RoutinesModal').then((m) => ({ default: m.RoutinesModal })),
);
const SkillsModal = lazy(() =>
  import('./components/SkillsModal').then((m) => ({ default: m.SkillsModal })),
);
const UsageAnalyticsModal = lazy(() =>
  import('./components/UsageAnalyticsModal').then((m) => ({ default: m.UsageAnalyticsModal })),
);
const WorkspaceBindModal = lazy(() =>
  import('./components/WorkspaceBindModal').then((m) => ({ default: m.WorkspaceBindModal })),
);

function fmtShortTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

/** 居中缩略超长路径，同时保留起始目录与末尾仓库名（防止窄窗截断丢失项目名） */
function middleTruncatePath(rawPath: string, maxLen = 52): string {
  const homeNormalized = rawPath.replace(/^\/Users\/[^/]+/, '~');
  if (homeNormalized.length <= maxLen) return homeNormalized;
  const parts = homeNormalized.split('/').filter(Boolean);
  if (parts.length >= 3) {
    const prefix = homeNormalized.startsWith('~') ? `~/${parts[1]}` : `/${parts[0]}`;
    const tail = parts.slice(-2).join('/');
    const candidate = `${prefix}/…/${tail}`;
    if (candidate.length <= maxLen + 6) return candidate;
  }
  const headLen = Math.max(12, Math.floor((maxLen - 1) * 0.42));
  const tailLen = Math.max(14, maxLen - headLen - 1);
  return `${homeNormalized.slice(0, headLen)}…${homeNormalized.slice(-tailLen)}`;
}

const STATUS_META: Record<RoomStatus, { label: string; dot: string; badge: string }> = {
  briefing: { label: '筹备中', dot: 'bg-am-muted', badge: 'bg-am-subtle text-am-soft' },
  negotiating: {
    label: '协商分工中',
    dot: 'bg-am-warn',
    badge: 'bg-am-warn-soft text-am-warn',
  },
  pending_approval: {
    label: '等你拍板',
    dot: 'bg-am-accent',
    badge: 'bg-am-accent-soft text-am-accent',
  },
  executing: {
    label: '协作执行中',
    dot: 'bg-am-ok',
    badge: 'bg-am-ok-soft text-am-ok',
  },
  paused: { label: '已暂停', dot: 'bg-am-warn', badge: 'bg-am-warn-soft text-am-warn' },
  completed: { label: '已完成', dot: 'bg-am-ok', badge: 'bg-am-ok-soft text-am-ok' },
};

type ThemeMode = 'system' | 'light' | 'dark';

function readStoredTheme(): ThemeMode {
  try {
    const raw = window.localStorage.getItem('am.theme');
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // ignore
  }
  return 'system';
}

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

const DEFAULT_LEFT_WIDTH = 268;
const DEFAULT_RIGHT_WIDTH = 336;

function readStoredBool(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch {
    // ignore
  }
  return fallback;
}

function readStoredNum(key: string, fallback: number, min: number, max: number): number {
  try {
    const num = Number(window.localStorage.getItem(key));
    if (Number.isFinite(num) && num >= min && num <= max) return num;
  } catch {
    // ignore
  }
  return fallback;
}

export function App() {
  const [agents, setAgents] = useState<AgentConfig[]>([]);
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [memories, setMemories] = useState<MemoryEntry[]>([]);
  const [routines, setRoutines] = useState<RoutineTask[]>([]);
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [artifacts, setArtifacts] = useState<ArtifactItem[]>([]);
  const [roomActivities, setRoomActivities] = useState<RoomActivityItem[]>([]);
  const [roomUsage, setRoomUsage] = useState<UsageSummary>(EMPTY_USAGE);
  const [globalUsage, setGlobalUsage] = useState<UsageSummary>({ ...EMPTY_USAGE, scope: 'global' });
  const [gitStatus, setGitStatus] = useState<RoomGitStatus | null>(null);
  const [checkpoints, setCheckpoints] = useState<RoomCheckpoint[]>([]);
  const [selectedCheckpointDiff, setSelectedCheckpointDiff] = useState<{
    checkpoint: RoomCheckpoint;
    diffText: string;
  } | null>(null);
  const [gitLoading, setGitLoading] = useState(false);
  const [gitNotice, setGitNotice] = useState<string | null>(null);
  const [defaultWorkspaceDir, setDefaultWorkspaceDir] = useState('');

  // 外观主题（默认 system 跟随系统深浅色，支持一键切换 light 纯白 / dark 石墨深色）
  const [themeMode, setThemeMode] = useState<ThemeMode>(readStoredTheme);

  // 三栏自由收起/弹出 + 鼠标拖拽宽度（持久化到 localStorage）
  const [showLeftPane, setShowLeftPane] = useState(() => readStoredBool('am.pane.left', true));
  const [showCenterPane, setShowCenterPane] = useState(() => readStoredBool('am.pane.center', true));
  const [showRightPane, setShowRightPane] = useState(() => readStoredBool('am.pane.right', true));
  const [leftWidth, setLeftWidth] = useState(() =>
    readStoredNum('am.pane.leftW', DEFAULT_LEFT_WIDTH, 200, 460),
  );
  const [rightWidth, setRightWidth] = useState(() =>
    readStoredNum('am.pane.rightW', DEFAULT_RIGHT_WIDTH, 240, 620),
  );
  const [resizingSide, setResizingSide] = useState<'left' | 'right' | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [showRegistry, setShowRegistry] = useState(false);
  const [showCreateRoom, setShowCreateRoom] = useState(false);
  const [showMemories, setShowMemories] = useState(false);
  const [showRoutines, setShowRoutines] = useState(false);
  const [showSkills, setShowSkills] = useState(false);
  const [showUsageDashboard, setShowUsageDashboard] = useState(false);
  const [workspaceModalState, setWorkspaceModalState] = useState<{
    retryStepId?: string;
    retryStepLabel?: string;
  } | null>(null);
  const [stepActionBusy, setStepActionBusy] = useState<string | null>(null);
  const [usageAnalytics, setUsageAnalytics] = useState<UsageAnalyticsResponse | null>(null);
  const [showScrollBottomBtn, setShowScrollBottomBtn] = useState(false);
  const [rightTab, setRightTab] = useState<'workflow' | 'artifacts' | 'git' | 'usage'>('workflow');
  const [selectedArtifact, setSelectedArtifact] = useState<ArtifactItem | null>(null);

  const [inputText, setInputText] = useState('');
  const [tempMessageModel, setTempMessageModel] = useState<string | undefined>(undefined);
  const [pendingAttachments, setPendingAttachments] = useState<AttachmentItem[]>([]);
  const [showPathBar, setShowPathBar] = useState(false);
  const [showMemberBar, setShowMemberBar] = useState(false);
  const [memberBusyId, setMemberBusyId] = useState<string | null>(null);
  const [pathInput, setPathInput] = useState('');
  const [attachBusy, setAttachBusy] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [chatDragging, setChatDragging] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [bootstrapped, setBootstrapped] = useState(false);

  const chatScrollRef = useRef<HTMLDivElement>(null);
  const chatContentRef = useRef<HTMLDivElement>(null);
  const chatBottomRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef(true);
  const showScrollBottomRef = useRef(false);
  const pendingInstantBottomRoomRef = useRef<string | null>(null);
  const hydratedRoomDetailRef = useRef<string | null>(null);
  const filePickerRef = useRef<HTMLInputElement>(null);
  const folderPickerRef = useRef<HTMLInputElement>(null);
  const chatDragDepthRef = useRef(0);
  const activeRoomIdRef = useRef<string | null>(null);
  activeRoomIdRef.current = activeRoomId;

  /** 瞬时无动画锚定到对话最底部（用于进群首帧预绘制、流式跟滚与窗口唤醒） */
  const snapChatToBottomInstant = useCallback(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    isNearBottomRef.current = true;
    if (showScrollBottomRef.current) {
      showScrollBottomRef.current = false;
      setShowScrollBottomBtn(false);
    }
  }, []);

  const loadBootstrap = useCallback(async () => {
    // 首屏仅请求 limit=0 的极轻量自然日聚合摘要（< 1KB），绝不在启动时拉取成百上千条调用流水
    const [healthRes, agentsRes, roomsRes, memRes, rtnRes, usageRes, analyticsRes, skillsRes] =
      await Promise.all([
        api.health(),
        api.listAgents(),
        api.listRooms(),
        api.listMemories(),
        api.listRoutines(),
        api.getGlobalUsage(),
        api.getUsageAnalytics(0).catch(() => null),
        api.listSkills().catch(() => null),
      ]);

    let initialTargetId = activeRoomIdRef.current;
    if (!initialTargetId && roomsRes.rooms.length > 0) {
      let savedId: string | null = null;
      try {
        savedId = window.localStorage.getItem('am.activeRoomId');
      } catch {
        // ignore
      }
      initialTargetId =
        roomsRes.rooms.find((r) => r.id === savedId)?.id ?? roomsRes.rooms[0].id;
    }

    // 首屏一次性把上次所在任务群的消息一并拉齐再同帧提交，避免“先空白再跳到顶部往下滑”
    const initialDetail =
      !activeRoomIdRef.current && initialTargetId
        ? await api.getRoomDetail(initialTargetId).catch(() => null)
        : null;

    setDefaultWorkspaceDir(healthRes.defaultWorkspaceDir);
    setAgents(agentsRes.agents);
    setMemories(memRes.memories);
    setRoutines(rtnRes.routines);
    setGlobalUsage(usageRes.usage);
    if (analyticsRes) setUsageAnalytics(analyticsRes);
    if (skillsRes) setSkills(skillsRes.skills);

    if (initialDetail && !activeRoomIdRef.current && initialTargetId) {
      syncEventCursor(initialDetail.latestSeq);
      hydratedRoomDetailRef.current = initialTargetId;
      pendingInstantBottomRoomRef.current = initialTargetId;
      activeRoomIdRef.current = initialTargetId;
      setRooms(
        roomsRes.rooms.map((r) => (r.id === initialDetail.room.id ? initialDetail.room : r)),
      );
      setActiveRoomId(initialTargetId);
      setMessages(initialDetail.messages);
      setArtifacts(initialDetail.artifacts);
      setRoomUsage(initialDetail.usage);
      setRoomActivities(initialDetail.activities ?? []);
      setCheckpoints(Array.isArray(initialDetail.checkpoints) ? initialDetail.checkpoints : []);
    } else {
      setRooms(roomsRes.rooms);
      if (!activeRoomIdRef.current && initialTargetId) {
        pendingInstantBottomRoomRef.current = initialTargetId;
        setActiveRoomId(initialTargetId);
      }
    }
    setBootstrapped(true);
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

  const refreshSkills = useCallback(async (force = false, wsDir?: string) => {
    const res = await api.listSkills(wsDir, force).catch(() => null);
    if (res) setSkills(res.skills);
  }, []);

  const refreshGit = useCallback(async (roomId: string) => {
    setGitLoading(true);
    try {
      const res = await api.getRoomGit(roomId);
      // 防止快切房间时旧请求的响应覆盖新房间状态
      if (activeRoomIdRef.current !== roomId) return;
      setGitStatus(res.git);
      if (Array.isArray(res.git.checkpoints)) {
        setCheckpoints(res.git.checkpoints);
      }
    } finally {
      if (activeRoomIdRef.current === roomId) {
        setGitLoading(false);
      }
    }
  }, []);

  const loadRoomDetail = useCallback(async (roomId: string, snapBottom = false) => {
    const detail = await api.getRoomDetail(roomId);
    syncEventCursor(detail.latestSeq);
    // 防止快切房间时旧房间详情回写覆盖当前房间画面
    if (activeRoomIdRef.current !== roomId) return;
    if (snapBottom) {
      pendingInstantBottomRoomRef.current = roomId;
    }
    setMessages(detail.messages);
    setArtifacts(detail.artifacts);
    setRoomUsage(detail.usage);
    setRoomActivities(detail.activities ?? []);
    if (Array.isArray(detail.checkpoints)) {
      setCheckpoints(detail.checkpoints);
    }
    setRooms((prev) => prev.map((r) => (r.id === detail.room.id ? detail.room : r)));
  }, []);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  // 记住用户最后停留的任务群 ID，下次冷启动直接回到同一房间最底部
  useEffect(() => {
    if (!bootstrapped) return;
    try {
      if (activeRoomId) {
        window.localStorage.setItem('am.activeRoomId', activeRoomId);
      } else {
        window.localStorage.removeItem('am.activeRoomId');
      }
    } catch {
      // ignore
    }
  }, [activeRoomId, bootstrapped]);

  useEffect(() => {
    if (activeRoomId) {
      isNearBottomRef.current = true;
      showScrollBottomRef.current = false;
      setShowScrollBottomBtn(false);
      setTempMessageModel(undefined);
      setSelectedArtifact(null);
      setSelectedCheckpointDiff(null);
      setGitNotice(null);
      if (hydratedRoomDetailRef.current === activeRoomId) {
        // 首屏已在 loadBootstrap 中合并拉齐，免重复请求，仅异步拉取 Git 摘要
        hydratedRoomDetailRef.current = null;
        void refreshGit(activeRoomId);
      } else {
        pendingInstantBottomRoomRef.current = activeRoomId;
        setMessages([]);
        setArtifacts([]);
        setCheckpoints([]);
        setRoomActivities([]);
        setRoomUsage(EMPTY_USAGE);
        void loadRoomDetail(activeRoomId, true);
        void refreshGit(activeRoomId);
      }
    } else {
      pendingInstantBottomRoomRef.current = null;
      setMessages([]);
      setArtifacts([]);
      setCheckpoints([]);
      setSelectedCheckpointDiff(null);
      setRoomActivities([]);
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
      if (evt.type === 'room:activity') {
        if (evt.roomId === activeRoomIdRef.current) {
          setRoomActivities(evt.activities);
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
        void api
          .getUsageAnalytics(0)
          .then((res) => setUsageAnalytics(res))
          .catch(() => undefined);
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
        setMessages((prev) =>
          prev.some((m) => m.id === evt.message.id)
            ? prev.map((m) => (m.id === evt.message.id ? evt.message : m))
            : [...prev, evt.message],
        );
        return;
      }
      if (evt.type === 'artifact:created') {
        if (evt.artifact.roomId !== activeRoomIdRef.current) return;
        setArtifacts((prev) =>
          prev.some((a) => a.id === evt.artifact.id) ? prev : [...prev, evt.artifact],
        );
        return;
      }
      if (evt.type === 'checkpoint:created') {
        if (evt.checkpoint.roomId !== activeRoomIdRef.current) return;
        setCheckpoints((prev) =>
          prev.some((c) => c.id === evt.checkpoint.id) ? prev : [...prev, evt.checkpoint],
        );
      }
    }, () => {
      // WebSocket 断线重连后自动拉取最新快照，补齐断开期间遗漏的房间与消息状态
      void loadBootstrap();
      if (activeRoomIdRef.current) {
        void loadRoomDetail(activeRoomIdRef.current);
      }
    });
  }, [refreshGit, loadBootstrap, loadRoomDetail]);

  const activeRoom = useMemo(
    () => rooms.find((r) => r.id === activeRoomId) ?? null,
    [rooms, activeRoomId],
  );

  // 切换任务群且绑定目录变化时，增量刷新该项目的本地 .agents/skills 目录
  useEffect(() => {
    const ws = activeRoom?.worktreePath || activeRoom?.workspaceDir || defaultWorkspaceDir;
    if (!bootstrapped) return;
    void refreshSkills(false, ws);
  }, [activeRoom?.worktreePath, activeRoom?.workspaceDir, defaultWorkspaceDir, bootstrapped, refreshSkills]);

  // 关键体验优化：useLayoutEffect 在浏览器绘制像素前同步将 scrollTop 锚定到底部，彻底消除“先闪现顶部再往下瀑布滚动”
  useLayoutEffect(() => {
    const el = chatScrollRef.current;
    if (!el || !activeRoom?.id) return;

    if (pendingInstantBottomRoomRef.current === activeRoom.id) {
      if (messages.length > 0) {
        snapChatToBottomInstant();
        pendingInstantBottomRoomRef.current = null;
        const raf = window.requestAnimationFrame(() => {
          if (isNearBottomRef.current) {
            snapChatToBottomInstant();
          }
        });
        return () => window.cancelAnimationFrame(raf);
      }
      return;
    }

    if (isNearBottomRef.current) {
      snapChatToBottomInstant();
    }
  }, [
    activeRoom?.id,
    showCenterPane,
    messages.length,
    messages[messages.length - 1]?.content,
    snapChatToBottomInstant,
  ]);

  // 监听对话内容高度异步撑开（如截图解码完成、卡片撑高）与桌面窗口从隐藏态唤醒，保持在底部时稳稳贴底
  useEffect(() => {
    const contentEl = chatContentRef.current;
    let ro: ResizeObserver | null = null;
    if (contentEl && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        if (isNearBottomRef.current) {
          snapChatToBottomInstant();
        }
      });
      ro.observe(contentEl);
    }

    const syncOnVisible = () => {
      if (document.visibilityState === 'visible' && isNearBottomRef.current) {
        snapChatToBottomInstant();
      }
    };
    const offDesktopShow = window.amDesktop?.onWindowShown?.(() => {
      if (isNearBottomRef.current) {
        snapChatToBottomInstant();
        window.requestAnimationFrame(() => {
          if (isNearBottomRef.current) snapChatToBottomInstant();
        });
      }
    });

    document.addEventListener('visibilitychange', syncOnVisible);
    window.addEventListener('focus', syncOnVisible);
    return () => {
      ro?.disconnect();
      offDesktopShow?.();
      document.removeEventListener('visibilitychange', syncOnVisible);
      window.removeEventListener('focus', syncOnVisible);
    };
  }, [activeRoom?.id, showCenterPane, snapChatToBottomInstant]);

  // 外观主题同步：默认跟随 macOS 系统 prefers-color-scheme 自动切换纯白/石墨深色，并同步通知桌面端窗口
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const applyTheme = () => {
      const isDark = themeMode === 'dark' || (themeMode === 'system' && mq.matches);
      document.documentElement.classList.toggle('dark', isDark);
      document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
    };
    applyTheme();
    try {
      window.localStorage.setItem('am.theme', themeMode);
    } catch {
      // ignore
    }
    window.amDesktop?.setTheme?.(themeMode);

    if (themeMode === 'system') {
      mq.addEventListener('change', applyTheme);
      return () => mq.removeEventListener('change', applyTheme);
    }
    return undefined;
  }, [themeMode]);

  const cycleThemeMode = useCallback(() => {
    setThemeMode((prev) =>
      prev === 'system' ? 'light' : prev === 'light' ? 'dark' : 'system',
    );
  }, []);

  // 持久化三栏显隐与自由宽度设置
  useEffect(() => {
    try {
      window.localStorage.setItem('am.pane.left', String(showLeftPane));
      window.localStorage.setItem('am.pane.center', String(showCenterPane));
      window.localStorage.setItem('am.pane.right', String(showRightPane));
      window.localStorage.setItem('am.pane.leftW', String(leftWidth));
      window.localStorage.setItem('am.pane.rightW', String(rightWidth));
    } catch {
      // ignore
    }
  }, [showLeftPane, showCenterPane, showRightPane, leftWidth, rightWidth]);

  /** 切换任意一栏显隐，同时保护至少保留 1 个可见窗口不至于白屏 */
  const togglePane = useCallback(
    (which: 'left' | 'center' | 'right') => {
      if (which === 'left') {
        if (showLeftPane && !showCenterPane && !showRightPane) {
          setShowCenterPane(true);
        }
        setShowLeftPane((v) => !v);
        return;
      }
      if (which === 'center') {
        if (showCenterPane && !showLeftPane && !showRightPane) {
          setShowRightPane(true);
        }
        setShowCenterPane((v) => !v);
        return;
      }
      if (showRightPane && !showLeftPane && !showCenterPane) {
        setShowCenterPane(true);
      }
      setShowRightPane((v) => !v);
    },
    [showLeftPane, showCenterPane, showRightPane],
  );

  // 键盘快捷键：⌘B 左栏、⌘M 中栏、⌘J/⌘\ 右栏、⌘U 全屏光学用量统计大盘
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      const k = e.key.toLowerCase();
      if (k === 'b') {
        e.preventDefault();
        togglePane('left');
      } else if (k === 'j' || e.key === '\\') {
        e.preventDefault();
        togglePane('right');
      } else if (k === 'u') {
        e.preventDefault();
        setShowUsageDashboard((v) => !v);
      } else if (k === 'm') {
        // 避免与部分输入冲突，仅在非输入框聚焦时响应 ⌘M
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
          e.preventDefault();
          togglePane('center');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePane]);

  /** 鼠标拖拽左右分割线调整面板宽度 */
  const startResize = useCallback(
    (side: 'left' | 'right', e: React.MouseEvent) => {
      e.preventDefault();
      const startX = e.clientX;
      const startLeft = leftWidth;
      const startRight = rightWidth;
      setResizingSide(side);
      document.body.classList.add('am-resizing');

      const onMove = (ev: MouseEvent) => {
        const dx = ev.clientX - startX;
        if (side === 'left') {
          const maxLeft = Math.max(240, Math.min(460, window.innerWidth - 300));
          setLeftWidth(Math.max(200, Math.min(maxLeft, startLeft + dx)));
        } else {
          const reservedLeft = showLeftPane ? leftWidth : 0;
          const maxRight = Math.max(260, Math.min(620, window.innerWidth - reservedLeft - 300));
          setRightWidth(Math.max(240, Math.min(maxRight, startRight - dx)));
        }
      };

      const onUp = () => {
        setResizingSide(null);
        document.body.classList.remove('am-resizing');
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [leftWidth, rightWidth, showLeftPane],
  );

  // 当存在活跃任务或流式思考时，每秒跳动刷新耗时秒表；空闲时不消耗任何 CPU
  const hasLiveWork = useMemo(
    () =>
      roomActivities.length > 0 ||
      activeRoom?.status === 'negotiating' ||
      activeRoom?.status === 'executing' ||
      messages.some((m) => Boolean(m.metadata?.streaming)),
    [roomActivities.length, activeRoom?.status, messages],
  );

  useEffect(() => {
    if (!hasLiveWork) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasLiveWork]);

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
    const agentName = agentById.get(agentId)?.name ?? '成员';
    if (inRoom && activeRoom.memberIds.length <= 1) {
      toast.warn('至少需保留 1 位在群成员', '如需换人，请先点击拉入新成员，再移出当前成员。');
      return;
    }
    const nextMemberIds = inRoom
      ? activeRoom.memberIds.filter((id) => id !== agentId)
      : [...activeRoom.memberIds, agentId];

    setMemberBusyId(agentId);
    try {
      const { room } = await api.updateRoomMembers(activeRoom.id, nextMemberIds, renegotiate);
      setRooms((prev) => prev.map((r) => (r.id === room.id ? room : r)));
      toast.info(inRoom ? `已将「${agentName}」移出本群` : `已邀请「${agentName}」入群`);
    } catch (err) {
      toast.error('调整群成员失败', err instanceof Error ? err.message : String(err));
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
    const target = rooms.find((r) => r.id === roomId);
    const ok = await confirmDialog({
      title: target ? `删除协作房间「${target.title}」？` : '确认删除此协作房间？',
      description: '将移除该房间的聊天与产物记录，所绑定的本机代码目录文件不受任何影响。',
      confirmLabel: '确认删除',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await api.deleteRoom(roomId);
      setRooms((prev) => {
        const next = prev.filter((r) => r.id !== roomId);
        if (activeRoomIdRef.current === roomId) {
          setActiveRoomId(next[0]?.id ?? null);
        }
        return next;
      });
      toast.success('已删除协作房间', target?.title);
    } catch (err) {
      toast.error('删除失败', err instanceof Error ? err.message : String(err));
    }
  };

  const handleApprovePlan = useCallback(async (editedPlan: CollaborationPlan) => {
    const roomId = activeRoomIdRef.current;
    if (!roomId) return;
    setActionBusy(true);
    try {
      await api.approveRoom(roomId, editedPlan);
    } finally {
      setActionBusy(false);
    }
  }, []);

  const handleRenegotiate = useCallback(async (feedback: string) => {
    const roomId = activeRoomIdRef.current;
    if (!roomId) return;
    setActionBusy(true);
    try {
      await api.sendMessage(roomId, feedback, true);
    } finally {
      setActionBusy(false);
    }
  }, []);

  const handleRespondPermission = useCallback(
    async (permId: string, decision: 'approve' | 'reject') => {
      const roomId = activeRoomIdRef.current;
      if (!roomId) return;
      await api.respondPermission(roomId, permId, decision);
    },
    [],
  );

  const handleViewCheckpointDiff = async (cp: RoomCheckpoint) => {
    if (!activeRoom) return;
    if (selectedCheckpointDiff?.checkpoint.id === cp.id) {
      setSelectedCheckpointDiff(null);
      return;
    }
    setGitLoading(true);
    try {
      const res = await api.getCheckpointDiff(activeRoom.id, cp.id);
      setSelectedCheckpointDiff({ checkpoint: cp, diffText: res.diffText });
    } catch (err) {
      setGitNotice(`读取单步 Diff 失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setGitLoading(false);
    }
  };

  const handleRollbackCheckpoint = async (cp: RoomCheckpoint) => {
    if (!activeRoom) return;
    const ok = await confirmDialog({
      title: `无损回滚至「${cp.label}」？`,
      description: '系统会先自动保存一份回滚前备份快照，现有工作区改动绝不丢失。',
      confirmLabel: '确认无损回滚',
      tone: 'warn',
    });
    if (!ok) return;
    setGitLoading(true);
    setGitNotice(null);
    try {
      const res = await api.rollbackCheckpoint(activeRoom.id, cp.id);
      const msg = `已无损回滚至「${cp.label}」（恢复 ${res.restoredFilesCount} 个文件，已存自动备份）`;
      setGitNotice(msg);
      toast.success('工作区已无损回滚', `恢复 ${res.restoredFilesCount} 个文件，已生成回滚前快照`);
      setSelectedCheckpointDiff(null);
      await refreshGit(activeRoom.id);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      setGitNotice(`回滚失败：${errMsg}`);
      toast.error('检查点回滚失败', errMsg);
    } finally {
      setGitLoading(false);
    }
  };

  const handleMergeWorktree = async () => {
    if (!activeRoom) return;
    setGitLoading(true);
    setGitNotice(null);
    try {
      const res = await api.mergeRoomGit(activeRoom.id);
      setGitNotice(res.message);
      toast.success('已合并回主分支', res.message);
      await refreshGit(activeRoom.id);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      setGitNotice(`合并失败：${errMsg}`);
      toast.error('Worktree 合并失败', errMsg);
    } finally {
      setGitLoading(false);
    }
  };

  // 检测当前输入框是否单独 @ 了某一位在群成员（用于输入舱底栏浮现「仅本条消息」模型快捷切换）
  const singleMentionedMember = useMemo(() => {
    if (!inputText.trim() || activeMembers.length === 0) return null;
    const escapeReg = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const matched = activeMembers.filter((m) => {
      const slugRe = new RegExp(`@${escapeReg(m.slug)}(?![a-zA-Z0-9_-])`, 'i');
      const nameRe = new RegExp(`@${escapeReg(m.name)}(?![a-zA-Z0-9_-])`, 'i');
      return slugRe.test(inputText) || nameRe.test(inputText);
    });
    return matched.length === 1 ? matched[0] : null;
  }, [inputText, activeMembers]);

  const handleUpdateRoomMemberModel = async (agentId: string, nextModel?: string) => {
    if (!activeRoom) return;
    const prevChoice = activeRoom.memberModelChoices?.[agentId];
    const nextPatch =
      nextModel?.trim() || prevChoice?.effort
        ? { modelId: nextModel?.trim() || undefined, effort: prevChoice?.effort }
        : null;
    try {
      const { room } = await api.updateRoomMemberModels(activeRoom.id, {
        [agentId]: nextPatch,
      });
      setRooms((prev) => prev.map((r) => (r.id === room.id ? room : r)));
      const agentName = agentById.get(agentId)?.name ?? '成员';
      toast.info(
        `已更新 ${agentName} 本群模型`,
        nextModel?.trim() ? `固定使用 ${nextModel.trim()}` : '已恢复跟随默认模型',
      );
    } catch (err) {
      toast.error('更新本群成员模型失败', err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleMemorySync = async () => {
    if (!activeRoom) return;
    const next = activeRoom.syncMemory === false;
    try {
      const { room } = await api.updateRoomMemorySync(activeRoom.id, next);
      setRooms((prev) => prev.map((r) => (r.id === room.id ? room : r)));
      toast.info(
        next ? '已开启三端记忆互通' : '已切换为不同步记忆（无痕模式）',
        next
          ? '本群将与 Codex / Antigravity / T3 共享 docs/memory/STATE.md'
          : '本群不读写长期记忆，并保护 STATE.md 不被改动',
      );
    } catch (err) {
      toast.error('切换记忆同步状态失败', err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleRoomSkill = async (skillId: string) => {
    if (!activeRoom) return;
    const current = activeRoom.skillIds ?? [];
    const enabling = !current.includes(skillId);
    const next = enabling
      ? [...current, skillId]
      : current.filter((id) => id !== skillId);
    try {
      const { room } = await api.updateRoomSkills(activeRoom.id, next);
      setRooms((prev) => prev.map((r) => (r.id === room.id ? room : r)));
      const skName = skills.find((s) => s.id === skillId)?.name ?? `$${skillId}`;
      toast.info(enabling ? `已挂载技能「${skName}」` : `已取消挂载「${skName}」`);
    } catch (err) {
      toast.error('切换房间技能失败', err instanceof Error ? err.message : String(err));
    }
  };

  const insertSkillMention = (skillId: string) => {
    setInputText((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}$${skillId} `);
  };

  const handleSend = async (renegotiate = false) => {
    if (!activeRoom || sending || (!inputText.trim() && pendingAttachments.length === 0)) return;
    const text = inputText.trim();
    const toSend = pendingAttachments;
    const oneShotModel = singleMentionedMember ? tempMessageModel : undefined;
    setSending(true);
    setAttachError(null);
    isNearBottomRef.current = true;
    try {
      await api.sendMessage(activeRoom.id, text, renegotiate, toSend, {
        modelOverride: oneShotModel,
      });
      // 仅在发送成功后清空草稿与单条临时模型覆盖，避免网络/接口失败导致刚写的长指令丢失
      setInputText('');
      setTempMessageModel(undefined);
      setPendingAttachments([]);
      snapChatToBottomInstant();
    } catch (err) {
      setAttachError(`发送失败（草稿已保留）：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSending(false);
    }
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
    toast.success('已复制全文到剪贴板');
    setTimeout(() => setCopiedId(null), 1500);
  };

  const isMac = window.amDesktop?.platform === 'darwin';

  // 底部四图标实时遥测指标（速率 · 缓存命中 · 本群上下文 · 近 5h 活跃）
  const telemetryMetrics = useMemo(() => {
    const base = roomUsage.totalCalls > 0 ? roomUsage : globalUsage;
    const sec = Math.max(0.2, base.totalDurationMs / 1000);
    const tps =
      base.totalCalls > 0
        ? ((base.totalOutputTokens > 0 ? base.totalOutputTokens : base.totalTokens) / sec).toFixed(1)
        : '0.0';
    // 兼容历史分桶记录（cached > input 时以 input + cached 作为有效总输入分母，避免出现 >100% 失真命中率）
    const effectiveInputForCache =
      base.totalCachedInputTokens > base.totalInputTokens
        ? base.totalInputTokens + base.totalCachedInputTokens
        : base.totalInputTokens;
    const cachePct =
      effectiveInputForCache > 0
        ? Math.min(100, Math.round((base.totalCachedInputTokens / effectiveInputForCache) * 100))
        : 0;
    const recent5hTok = usageAnalytics?.recent5hTokens ?? 0;
    const recent5hCalls = usageAnalytics?.recent5hCalls ?? 0;
    return {
      tps,
      cachePct,
      roomTok: fmtShortTokens(roomUsage.totalTokens),
      recent5hTok: fmtShortTokens(recent5hTok),
      recent5hCalls,
      isRoomScope: roomUsage.totalCalls > 0,
    };
  }, [roomUsage, globalUsage, usageAnalytics]);

  // 欢迎主页近 16 周微缩活跃热力图与「相当于写下 N 本书」趣味里程碑
  const homeAlbumSummary = useMemo(() => {
    const map = new Map<string, number>();
    let maxTok = 0;
    let activeDays = 0;
    for (const b of usageAnalytics?.dailyBuckets ?? []) {
      map.set(b.date, b.totalTokens);
      if (b.calls > 0) {
        activeDays += 1;
        if (b.totalTokens > maxTok) maxTok = b.totalTokens;
      }
    }
    const now = new Date();
    const endDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const gridEnd = new Date(endDay);
    gridEnd.setDate(endDay.getDate() + (6 - endDay.getDay()));

    const cols: Array<Array<{ date: string; tokens: number; future: boolean }>> = [];
    for (let w = 15; w >= 0; w -= 1) {
      const col: Array<{ date: string; tokens: number; future: boolean }> = [];
      for (let d = 0; d < 7; d += 1) {
        const cell = new Date(gridEnd);
        cell.setDate(gridEnd.getDate() - w * 7 - (6 - d));
        const key = `${cell.getFullYear()}-${String(cell.getMonth() + 1).padStart(2, '0')}-${String(
          cell.getDate(),
        ).padStart(2, '0')}`;
        col.push({
          date: key,
          tokens: map.get(key) ?? 0,
          future: cell.getTime() > endDay.getTime(),
        });
      }
      cols.push(col);
    }

    // 按每本中文书约 12 万 Tokens 换算创作体感里程碑
    const booksCount = (globalUsage.totalTokens / 120_000).toFixed(1);
    const topAgent = globalUsage.byAgent[0]?.agentName ?? enabledAgents[0]?.name ?? '待唤醒';
    return { cols, maxTok, activeDays, booksCount, topAgent };
  }, [usageAnalytics?.dailyBuckets, globalUsage, enabledAgents]);

  // 右栏 Git Diff 新增/删除行数统计徽标（借鉴 Prism 审查 +add -del 视觉）
  const activeDiffLineCounts = useMemo(() => {
    const raw = selectedCheckpointDiff ? selectedCheckpointDiff.diffText : gitStatus?.diffText ?? '';
    if (!raw) return { added: 0, removed: 0 };
    let added = 0;
    let removed = 0;
    for (const line of raw.split('\n')) {
      if (line.startsWith('+') && !line.startsWith('+++')) added += 1;
      else if (line.startsWith('-') && !line.startsWith('---')) removed += 1;
    }
    return { added, removed };
  }, [selectedCheckpointDiff, gitStatus?.diffText]);

  const recentWorkspaces = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const r of rooms) {
      const dir = r.workspaceDir?.trim();
      if (!dir || dir === '/' || seen.has(dir)) continue;
      seen.add(dir);
      out.push(dir);
      if (out.length >= 6) break;
    }
    return out;
  }, [rooms]);

  const activeFailedStep = useMemo(() => {
    if (!activeRoom || activeRoom.status !== 'paused' || !activeRoom.plan?.approved) return null;
    return activeRoom.plan.steps.find((s) => s.status === 'failed') ?? null;
  }, [activeRoom]);

  const handleSaveWorkspace = async (
    workspaceDir: string,
    useWorktree: boolean,
    autoRetryStep: boolean,
  ) => {
    if (!activeRoom) return;
    const { room } = await api.updateRoomWorkspace(activeRoom.id, workspaceDir, useWorktree);
    setRooms((prev) => prev.map((r) => (r.id === room.id ? room : r)));
    void refreshSkills(false, room.worktreePath || room.workspaceDir || defaultWorkspaceDir);
    if (rightTab === 'git') {
      void refreshGit(room.id);
    }
    toast.success(
      room.workspaceDir ? '工作目录已更新' : '已切回只读模式',
      room.worktreeBranch
        ? `已隔离分支 ${room.worktreeBranch}`
        : room.workspaceDir || '本群不再直接写入本地磁盘',
    );
    if (autoRetryStep && workspaceModalState?.retryStepId && room.workspaceDir) {
      await handleResolveStep(workspaceModalState.retryStepId, 'retry');
    }
  };

  const handleResolveStep = async (stepId: string, action: 'approve_anyway' | 'skip' | 'retry') => {
    if (!activeRoom) return;
    setStepActionBusy(action);
    try {
      const { room } = await api.resolveRoomStep(activeRoom.id, stepId, action);
      setRooms((prev) => prev.map((r) => (r.id === room.id ? room : r)));
      if (action === 'approve_anyway') {
        toast.success('已人工放行本步', '流水线正在继续推进后续环节');
      } else if (action === 'skip') {
        toast.info('已跳过本步', '流水线正在继续推进后续环节');
      } else {
        toast.info('正在重新执行本步', '已保留上次阻塞诊断与最新上下文');
      }
    } catch (err) {
      toast.error('步骤操作失败', err instanceof Error ? err.message : String(err));
    } finally {
      setStepActionBusy(null);
    }
  };

  const handleCycleEffort = async () => {
    if (!activeRoom) return;
    const order: Array<ReasoningEffort | undefined> = [undefined, 'medium', 'high', 'xhigh'];
    const cur = activeRoom.executionEffort === 'auto' ? undefined : activeRoom.executionEffort;
    const idx = order.indexOf(cur);
    const next = order[(idx + 1) % order.length];
    try {
      const { room } = await api.updateRoomEffort(activeRoom.id, next);
      setRooms((prev) => prev.map((r) => (r.id === room.id ? room : r)));
    } catch {
      // ignore
    }
  };

  /** 右上角外观模式（跟随系统 / 纯白浅色 / 石墨深色）+ 三栏显隐切换槽 */
  const renderPaneToggles = () => {
    const themeLabel =
      themeMode === 'system'
        ? '外观：跟随系统（点击切换为纯白浅色）'
        : themeMode === 'light'
          ? '外观：纯白浅色（点击切换为石墨深色）'
          : '外观：石墨深色（点击切换回跟随系统）';
    return (
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={cycleThemeMode}
          title={themeLabel}
          className="am-pressable flex h-7 items-center gap-1 rounded-[9px] border border-am-border bg-am-surface px-2 text-[11px] font-medium text-am-soft shadow-2xs hover:bg-am-subtle hover:text-am-ink"
        >
          {themeMode === 'system' ? (
            <Monitor className="h-3.5 w-3.5" />
          ) : themeMode === 'light' ? (
            <Sun className="h-3.5 w-3.5" />
          ) : (
            <Moon className="h-3.5 w-3.5" />
          )}
          <span className="hidden 2xl:inline">
            {themeMode === 'system' ? '跟随系统' : themeMode === 'light' ? '浅色' : '深色'}
          </span>
        </button>

        <div className="flex items-center gap-0.5 rounded-[10px] bg-am-subtle p-0.5">
          <button
            type="button"
            onClick={() => togglePane('left')}
            title={`${showLeftPane ? '隐藏' : '弹出'}左栏：房间索引 (⌘B)`}
            className={`rounded-[8px] p-1.5 transition-colors duration-150 ${
              showLeftPane
                ? 'bg-am-surface text-am-ink shadow-2xs'
                : 'text-am-muted hover:text-am-ink'
            }`}
          >
            <PanelLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => togglePane('center')}
            title={`${showCenterPane ? '隐藏' : '弹出'}中栏：对话主画布 (⌘M)`}
            className={`rounded-[8px] p-1.5 transition-colors duration-150 ${
              showCenterPane
                ? 'bg-am-surface text-am-ink shadow-2xs'
                : 'text-am-muted hover:text-am-ink'
            }`}
          >
            <Columns2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => togglePane('right')}
            title={`${showRightPane ? '隐藏' : '弹出'}右栏：步骤 / 产物 / Git / 用量 (⌘J)`}
            className={`rounded-[8px] p-1.5 transition-colors duration-150 ${
              showRightPane
                ? 'bg-am-surface text-am-ink shadow-2xs'
                : 'text-am-muted hover:text-am-ink'
            }`}
          >
            <PanelRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-am-canvas text-am-ink">
      {/* ==================== 左栏：安静的房间索引栏（浅灰瓷侧栏 + 纯白主画布层次分明） ==================== */}
      {showLeftPane && (
        <aside
          style={showCenterPane || showRightPane ? { width: `${leftWidth}px` } : undefined}
          className={`@container/left flex flex-col border-r border-am-border bg-am-sidebar ${
            showCenterPane || showRightPane ? 'shrink-0' : 'min-w-0 flex-1'
          }`}
        >
          {/* 唯一品牌位（固定 h-14 = 56px，与中栏、右栏顶栏底线严格齐平） */}
          <div
            className={`am-drag-region flex h-14 shrink-0 items-center justify-between border-b border-am-border px-3.5 ${
              isMac ? 'pl-20' : ''
            }`}
          >
            <div className="flex min-w-0 items-center gap-2">
              <img
                src="/am-logo.png"
                alt="Agent Manager Logo"
                className="h-7 w-7 shrink-0 rounded-[9px] border border-am-border bg-am-surface object-cover shadow-2xs"
              />
              <div className="truncate text-[13.5px] font-semibold tracking-tight text-am-ink">
                Agent Manager
              </div>
            </div>
            {!showCenterPane && !showRightPane && renderPaneToggles()}
          </div>

          {/* 顶部主动作：直接发起新协作，下方紧接房间列表 */}
          <div className="px-3 pt-3 pb-2">
            <button
              type="button"
              onClick={() => setShowCreateRoom(true)}
              className="am-btn-primary flex h-9 w-full items-center justify-center gap-2 rounded-[10px] px-3 text-[13px] font-semibold"
            >
              <MessageSquarePlus className="h-4 w-4" />
              新建协作群
            </button>
          </div>

          {/* 协作房间索引列表 */}
          <div className="flex-1 overflow-y-auto px-2.5 py-1">
            <div className="am-tabular mb-1 flex items-center justify-between px-2 text-[11px] font-medium text-am-muted">
              <span>协作房间</span>
              <span>{rooms.length}</span>
            </div>
            {rooms.length === 0 ? (
              <div className="px-3 py-8 text-center text-xs leading-relaxed text-am-muted">
                还没有协作房间
                <br />
                点击上方按钮召集成员开始讨论
              </div>
            ) : (
              <div className="space-y-0.5">
                {rooms.map((room) => {
                  const selected = room.id === activeRoomId;
                  const st = STATUS_META[room.status];
                  return (
                    <div
                      key={room.id}
                      className={`group relative flex min-h-11 items-center rounded-[10px] transition-colors duration-150 ${
                        selected
                          ? 'bg-am-surface text-am-ink shadow-2xs ring-1 ring-am-border-strong dark:bg-am-selected'
                          : 'text-am-soft hover:bg-am-hover/70 hover:text-am-ink'
                      }`}
                    >
                      <button
                        type="button"
                        aria-current={selected ? 'page' : undefined}
                        onClick={() => setActiveRoomId(room.id)}
                        className="min-w-0 flex-1 px-3 py-2 text-left focus:outline-none"
                      >
                        <div
                          title={room.title}
                          className={`truncate text-[13px] leading-[18px] ${
                            selected ? 'font-semibold text-am-ink' : 'font-medium'
                          }`}
                        >
                          {room.title}
                        </div>
                        <div className="am-tabular mt-0.5 flex min-w-0 items-center gap-1.5 overflow-hidden text-[11px] text-am-muted">
                          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${st.dot}`} />
                          <span className="shrink-0 whitespace-nowrap">{st.label}</span>
                          {room.worktreeBranch && (
                            <span className="shrink-0 whitespace-nowrap rounded bg-am-ok-soft px-1 text-[9.5px] font-medium text-am-ok">
                              WT
                            </span>
                          )}
                          <span className="shrink-0">·</span>
                          <span className="shrink-0 whitespace-nowrap">{room.memberIds.length} 人</span>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteRoom(room.id)}
                        title="删除此房间"
                        className="mr-1.5 shrink-0 rounded-[7px] p-1.5 text-am-muted opacity-0 transition-opacity duration-150 hover:bg-am-danger-soft hover:text-am-danger focus-visible:opacity-100 group-hover:opacity-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 左栏底部：无框轻量工具行 + 就位成员点选条（窄栏 200px 自动 2x2 防挤换行） */}
          <div className="border-t border-am-border px-2.5 py-2.5">
            <div className="mb-2 grid grid-cols-2 gap-0.5 rounded-[9px] bg-am-subtle p-0.5 text-[10.5px] @[255px]/left:grid-cols-4">
              <button
                type="button"
                onClick={() => setShowRegistry(true)}
                className="am-tabular flex items-center justify-center gap-1 whitespace-nowrap rounded-[7px] py-1.5 font-medium text-am-soft transition-colors duration-150 hover:bg-am-surface hover:text-am-ink"
                title="管理本机 CLI 成员"
              >
                <Settings2 className="h-3 w-3 shrink-0 text-am-accent" />
                <span>成员 {enabledAgents.length}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowSkills(true)}
                className="am-tabular flex items-center justify-center gap-1 whitespace-nowrap rounded-[7px] py-1.5 font-medium text-am-soft transition-colors duration-150 hover:bg-am-surface hover:text-am-ink"
                title="跨 CLI 共享技能库（查看、挂载或安装 Skills）"
              >
                <Wand2 className="h-3 w-3 shrink-0 text-am-accent" />
                <span>技能 {skills.length}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowMemories(true)}
                className="am-tabular flex items-center justify-center gap-1 whitespace-nowrap rounded-[7px] py-1.5 font-medium text-am-soft transition-colors duration-150 hover:bg-am-surface hover:text-am-ink"
                title="查看长期记忆本"
              >
                <Brain className="h-3 w-3 shrink-0 text-am-soft" />
                <span>记忆 {memories.length}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowRoutines(true)}
                className="am-tabular flex items-center justify-center gap-1 whitespace-nowrap rounded-[7px] py-1.5 font-medium text-am-soft transition-colors duration-150 hover:bg-am-surface hover:text-am-ink"
                title="定时例行任务"
              >
                <CalendarClock className="h-3 w-3 shrink-0 text-am-ok" />
                <span>例行 {routines.filter((r) => r.enabled).length}</span>
              </button>
            </div>

            <div className="px-1">
              <div className="mb-1.5 flex items-center justify-between gap-2 text-[10.5px] font-medium text-am-muted">
                <span className="min-w-0 truncate">
                  {activeRoom ? '在群成员 · 点击进退' : '本机就绪 CLI'}
                </span>
                <button
                  type="button"
                  onClick={() => setShowUsageDashboard(true)}
                  className="shrink-0 whitespace-nowrap font-medium text-am-accent hover:underline"
                >
                  用量看板 ↗
                </button>
              </div>
              <div className="flex flex-wrap gap-1">
                {enabledAgents.map((a) => {
                  const inRoom = activeRoom ? activeMemberIdSet.has(a.id) : false;
                  const isBusy = memberBusyId === a.id;
                  if (!activeRoom) {
                    return (
                      <span
                        key={a.id}
                        className="inline-flex items-center gap-1.5 rounded-[8px] border border-am-border bg-am-surface px-2 py-1 text-[11px] font-medium text-am-ink"
                        title={a.command}
                      >
                        <AgentAvatar agent={a} size="xs" />
                        <span>{a.name}</span>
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
                          ? `已在「${activeRoom.title}」群内 · 点击移出`
                          : `点击拉入「${activeRoom.title}」`
                      }
                      className={`am-pressable inline-flex items-center gap-1.5 rounded-[8px] px-2 py-1 text-[11px] font-medium disabled:opacity-60 ${
                        inRoom
                          ? 'bg-am-surface text-am-ink shadow-2xs ring-1 ring-am-border-strong hover:ring-am-danger/45'
                          : 'bg-am-subtle/80 text-am-muted hover:bg-am-surface hover:text-am-ok'
                      }`}
                    >
                      <AgentAvatar agent={a} size="xs" />
                      <span>{a.name}</span>
                      {isBusy ? (
                        <Loader2 className="h-2.5 w-2.5 animate-spin text-am-accent" />
                      ) : inRoom ? (
                        <Check className="h-2.5 w-2.5 text-am-ok" />
                      ) : (
                        <Plus className="h-2.5 w-2.5 text-am-muted" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </aside>
      )}

      {/* 左栏与右侧内容之间的自由拖拽分割条（双击恢复默认宽度） */}
      {showLeftPane && (showCenterPane || showRightPane) && (
        <div
          onMouseDown={(e) => startResize('left', e)}
          onDoubleClick={() => setLeftWidth(DEFAULT_LEFT_WIDTH)}
          title="左右拖动调节左栏宽度（双击恢复默认）"
          className="group relative z-20 -mx-1 w-2 shrink-0 cursor-col-resize select-none"
        >
          <div
            className={`mx-auto h-full w-0.5 transition-colors duration-150 ${
              resizingSide === 'left'
                ? 'bg-am-accent'
                : 'bg-transparent group-hover:bg-am-border-strong'
            }`}
          />
        </div>
      )}

      {/* ==================== 中栏：纯净白 / 石墨深色协作主画布（支持全窗口拖放） ==================== */}
      {showCenterPane && (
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
        className="@container/center relative flex min-w-0 flex-1 flex-col bg-am-canvas"
      >
        {chatDragging && activeRoom && (
          <div className="pointer-events-none absolute inset-3 z-30 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-am-accent bg-am-surface/95 shadow-lg">
            <Upload className="h-10 w-10 text-am-accent" />
            <div className="mt-3 text-sm font-semibold text-am-ink">
              松手即可添加文件、照片、表格或整个文件夹
            </div>
            <p className="mt-1 text-xs text-am-muted">
              群内成员将按路径直接读取分析（图片支持原理解析）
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
          <>
            <header
              className={`am-drag-region flex h-14 shrink-0 items-center justify-between border-b border-am-border bg-am-canvas px-5 ${
                isMac && !showLeftPane ? 'pl-21' : ''
              }`}
            >
              <div className="text-xs font-medium text-am-muted">工作台</div>
              {renderPaneToggles()}
            </header>
            {!bootstrapped ? (
              <div className="flex-1 bg-am-canvas" />
            ) : (
              <div className="am-studio-welcome flex flex-1 flex-col justify-center overflow-y-auto px-6 py-10">
                <div className="mx-auto w-full max-w-[820px]">
                  <div className="inline-flex items-center gap-2 rounded-full border border-am-border bg-am-surface px-3 py-1 text-[11px] font-medium text-am-soft shadow-2xs">
                    <span className="h-1.5 w-1.5 rounded-full bg-am-ok" />
                    100% 本机 CLI / ACP 驱动 · 零付费 API
                  </div>

                  <h1 className="mt-4 text-[30px] leading-[40px] font-semibold tracking-[-0.025em] text-am-ink sm:text-[34px] sm:leading-[44px]">
                    把电脑里的好帮手，请到同一张书桌旁。
                  </h1>
                  <p className="mt-3 max-w-[58ch] text-[15px] leading-relaxed text-am-soft">
                    先让各位成员结合真实代码库讨论并收敛一份协作方案，由你点头拍板后再分工推进；之后在同一房间直接说话或{' '}
                    <code className="rounded border border-am-border bg-am-subtle px-1.5 py-0.5 font-mono text-[13px] text-am-ink">
                      @成员
                    </code>{' '}
                    即可连续交付。
                  </p>

                  <div className="mt-6 flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setShowCreateRoom(true)}
                      className="am-btn-primary flex h-10 items-center gap-2 rounded-[11px] px-5 text-[13.5px] font-semibold"
                    >
                      <MessageSquarePlus className="h-4 w-4" /> 开始一次协作
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowRegistry(true)}
                      className="am-pressable flex h-10 items-center gap-2 rounded-[11px] border border-am-border-strong bg-am-surface px-4 text-[13px] font-medium text-am-ink hover:bg-am-subtle"
                    >
                      <Settings2 className="h-3.5 w-3.5 text-am-accent" /> 管理本机 CLI ({enabledAgents.length})
                    </button>
                  </div>

                  {/* 下方工作台台账区：左侧 16 周创作热力概览 · 右侧无框三列就绪伙伴清单 */}
                  <div className="mt-9 grid gap-6 border-t border-am-border pt-7 md:grid-cols-[1.08fr_0.92fr]">
                    <div className="am-paper-card flex flex-col justify-between rounded-2xl p-4">
                      <div>
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-am-ink">近 16 周协作脉搏</span>
                          <button
                            type="button"
                            onClick={() => setShowUsageDashboard(true)}
                            className="inline-flex items-center gap-1 font-medium text-am-accent hover:underline"
                          >
                            <BarChart3 className="h-3 w-3" /> 用量洞察 ({isMac ? '⌘U' : 'Ctrl+U'})
                          </button>
                        </div>
                        <div className="mt-3.5 flex justify-between gap-1">
                          {homeAlbumSummary.cols.map((col, cIdx) => (
                            <div key={cIdx} className="flex flex-col gap-1">
                              {col.map((cell) => {
                                const ratio =
                                  homeAlbumSummary.maxTok > 0
                                    ? cell.tokens / homeAlbumSummary.maxTok
                                    : 0;
                                const bg = cell.future
                                  ? 'bg-transparent'
                                  : cell.tokens === 0
                                    ? 'bg-am-subtle'
                                    : ratio < 0.25
                                      ? 'bg-emerald-200 dark:bg-emerald-900/65'
                                      : ratio < 0.6
                                        ? 'bg-emerald-400 dark:bg-emerald-600/80'
                                        : 'bg-emerald-600 dark:bg-emerald-400';
                                return (
                                  <div
                                    key={cell.date}
                                    title={
                                      cell.future
                                        ? ''
                                        : `${cell.date} · ${fmtShortTokens(cell.tokens)} Tokens`
                                    }
                                    className={`h-2.5 w-2.5 rounded-[2.5px] ${bg}`}
                                  />
                                );
                              })}
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="am-tabular mt-4 flex items-baseline justify-between border-t border-am-border pt-3">
                        <span className="text-[13px] font-semibold text-am-ink">
                          累计约 {homeAlbumSummary.booksCount} 本书体量
                        </span>
                        <span className="text-[11px] text-am-muted">
                          {fmtShortTokens(globalUsage.totalTokens)} tok · {globalUsage.totalCalls} 轮 · 活跃{' '}
                          {homeAlbumSummary.activeDays} 天
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-col justify-between py-1">
                      <div>
                        <div className="am-tabular flex items-center justify-between text-xs">
                          <span className="font-semibold text-am-ink">书桌旁待命的成员</span>
                          <span className="text-[11px] font-medium text-am-ok">
                            {enabledAgents.length} 位在线
                          </span>
                        </div>
                        <div className="mt-2.5 divide-y divide-am-border">
                          {enabledAgents.length === 0 ? (
                            <div className="py-5 text-xs text-am-muted">
                              尚未启用 CLI 成员，点击上方「管理本机 CLI」一键扫描本机工具
                            </div>
                          ) : (
                            enabledAgents.slice(0, 6).map((a) => (
                              <div
                                key={a.id}
                                className="grid grid-cols-[24px_minmax(0,1fr)_auto] items-center gap-2.5 py-2"
                              >
                                <AgentAvatar agent={a} size="xs" />
                                <div className="min-w-0">
                                  <span className="truncate text-[13px] font-medium text-am-ink">
                                    {a.name}
                                  </span>
                                  <span className="ml-2 text-[11px] text-am-muted">
                                    {a.capabilities.strengths[0] ?? a.protocol.toUpperCase()}
                                  </span>
                                </div>
                                <span className="inline-flex items-center gap-1 text-[11px] text-am-ok">
                                  <span className="h-1.5 w-1.5 rounded-full bg-am-ok" />
                                  就绪
                                </span>
                              </div>
                            ))
                          )}
                        </div>
                      </div>

                      <div className="mt-3 flex items-center justify-between border-t border-am-border pt-2.5 text-[11.5px] text-am-muted">
                        <span>共享记忆与 Codex / Antigravity / T3 互通</span>
                        <button
                          type="button"
                          onClick={() => setShowRegistry(true)}
                          className="font-medium text-am-accent hover:underline"
                        >
                          测连通 / 接入新工具 →
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            {/* 顶部群 Header（实体纯白/石墨背景免高斯模糊重绘，固定 h-14 = 56px 三栏严丝合缝） */}
            <header
              className={`am-drag-region flex h-14 shrink-0 items-center justify-between gap-3 overflow-hidden border-b border-am-border bg-am-canvas px-5 ${
                isMac && !showLeftPane ? 'pl-21' : ''
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <h2 className="truncate text-[14px] font-semibold leading-tight text-am-ink">
                    {activeRoom.title}
                  </h2>
                  <span
                    className={`shrink-0 rounded-[6px] px-2 py-0.5 text-[11px] font-medium leading-tight ${
                      STATUS_META[activeRoom.status].badge
                    }`}
                  >
                    {STATUS_META[activeRoom.status].label}
                  </span>
                  {activeRoom.worktreeBranch && (
                    <span className="hidden shrink-0 items-center gap-1 rounded-[6px] bg-am-ok-soft px-2 py-0.5 font-mono text-[10.5px] font-medium text-am-ok sm:flex">
                      <GitBranch className="h-3 w-3" />
                      {activeRoom.worktreeBranch}
                    </span>
                  )}
                </div>
                {activeRoom.workspaceDir && activeRoom.workspaceDir !== '/' ? (
                  <button
                    type="button"
                    onClick={() => setWorkspaceModalState({})}
                    title={`${activeRoom.worktreePath || activeRoom.workspaceDir}（点击更换或解绑工作目录）`}
                    className="am-no-drag mt-0.5 inline-flex max-w-full items-center gap-1 rounded-[6px] px-1 py-0.5 text-[11px] leading-tight text-am-muted transition-colors hover:bg-am-subtle hover:text-am-ink"
                  >
                    <FolderOpen className="h-2.5 w-2.5 shrink-0" />
                    <span className="truncate font-mono">
                      {middleTruncatePath(activeRoom.worktreePath || activeRoom.workspaceDir)}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setWorkspaceModalState({})}
                    title="当前未绑定本地代码目录（仅只读讨论）；点击一键绑定本机项目文件夹"
                    className="am-no-drag mt-0.5 inline-flex items-center gap-1 rounded-[6px] border border-dashed border-am-border-strong px-1.5 py-0.5 text-[10.5px] leading-tight font-medium text-am-muted transition-colors hover:border-am-accent hover:bg-am-accent-soft hover:text-am-accent"
                  >
                    <FolderOpen className="h-2.5 w-2.5 shrink-0" />
                    <span>+ 绑定工作目录（当前只读）</span>
                  </button>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <div className="grid grid-cols-[0fr] opacity-0 transition-[grid-template-columns,opacity] duration-220 ease-[var(--am-ease-out)] motion-reduce:transition-none @[760px]/center:grid-cols-[1fr] @[760px]/center:opacity-100">
                  <div className="overflow-hidden">
                    <div className="flex items-center gap-0.5 whitespace-nowrap rounded-[10px] bg-am-subtle p-0.5 text-[11px]">
                      {PHASE_STEPS.map((p) => {
                        const active = p.key.includes(activeRoom.status);
                        return (
                          <span
                            key={p.label}
                            className={`rounded-[8px] px-2.5 py-0.5 transition-colors duration-150 ${
                              active
                                ? 'bg-am-surface font-semibold text-am-ink shadow-2xs'
                                : 'text-am-muted'
                            }`}
                          >
                            {p.label}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {(activeRoom.status === 'negotiating' || activeRoom.status === 'executing') && (
                  <button
                    type="button"
                    onClick={() => void api.pauseRoom(activeRoom.id)}
                    className="am-pressable flex h-8 items-center gap-1 rounded-[9px] border border-am-warn/30 bg-am-warn-soft px-3 text-xs font-semibold text-am-warn"
                  >
                    <Pause className="h-3.5 w-3.5" /> 暂停
                  </button>
                )}

                {activeRoom.status === 'paused' && (
                  <button
                    type="button"
                    onClick={() => void api.resumeRoom(activeRoom.id)}
                    className="am-btn-sage flex h-8 items-center gap-1 rounded-[9px] px-3 text-xs font-semibold"
                  >
                    <Play className="h-3.5 w-3.5" /> 继续执行
                  </button>
                )}

                {(activeRoom.status === 'briefing' ||
                  activeRoom.status === 'paused' ||
                  activeRoom.status === 'completed') && (
                  <button
                    type="button"
                    onClick={() => void api.negotiateRoom(activeRoom.id)}
                    title="平时直接在下方说话或 @成员 即可干活；仅在需要全员推翻重排分工方案时点击"
                    className="am-pressable flex h-8 items-center gap-1 rounded-[9px] border border-am-border-strong bg-am-surface px-2.5 text-xs font-medium text-am-soft hover:bg-am-subtle hover:text-am-ink"
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>{activeRoom.plan ? '重排分工' : '商量分工'}</span>
                  </button>
                )}

                {renderPaneToggles()}
              </div>
            </header>

            {/* 群聊消息流（智能贴底 + 上翻时浮现回到底部圆钮） */}
            <div className="relative flex min-h-0 flex-1 flex-col">
              <div
                ref={chatScrollRef}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
                  isNearBottomRef.current = gap <= 120;
                  const nextShow = gap > 180;
                  if (showScrollBottomRef.current !== nextShow) {
                    showScrollBottomRef.current = nextShow;
                    setShowScrollBottomBtn(nextShow);
                  }
                }}
                className="flex-1 overflow-y-auto px-5 py-4"
              >
                <div ref={chatContentRef} className="mx-auto max-w-4xl space-y-4">
                  {messages.map((msg) => {
                    const msgActivity = roomActivities.find((a) => a.messageId === msg.id);
                    const isStreaming =
                      msg.kind !== 'error' &&
                      (Boolean(msg.metadata?.streaming) || Boolean(msgActivity));
                    const cardPlan =
                      msg.kind === 'plan_card'
                        ? (msg.metadata?.plan as CollaborationPlan | undefined)
                        : undefined;
                    const isLatestPendingPlan = Boolean(
                      cardPlan &&
                        activeRoom.status === 'pending_approval' &&
                        activeRoom.plan?.version === cardPlan.version,
                    );

                    return (
                      <ChatMessageItem
                        key={msg.id}
                        msg={msg}
                        agent={agentById.get(msg.senderId)}
                        agentById={agentById}
                        activeMembers={activeMembers}
                        activity={msgActivity}
                        liveNowMs={isStreaming ? nowMs : undefined}
                        isLatestPendingPlan={isLatestPendingPlan}
                        latestRoomPlan={isLatestPendingPlan ? activeRoom.plan : undefined}
                        workspaceDir={activeRoom.worktreePath || activeRoom.workspaceDir}
                        actionBusy={actionBusy}
                        onApprovePlan={handleApprovePlan}
                        onRenegotiate={handleRenegotiate}
                        onOpenBindWorkspace={() => setWorkspaceModalState({})}
                        onRespondPermission={handleRespondPermission}
                      />
                    );
                  })}
                  <div ref={chatBottomRef} />
                </div>
              </div>

              {showScrollBottomBtn && (
                <button
                  type="button"
                  onClick={() => {
                    isNearBottomRef.current = true;
                    showScrollBottomRef.current = false;
                    setShowScrollBottomBtn(false);
                    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
                  }}
                  title="回到最新消息底部"
                  className="am-pressable absolute bottom-3 left-1/2 z-20 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-am-border-strong bg-am-popover text-am-soft shadow-am-card hover:text-am-ink"
                >
                  <ArrowDown className="h-4 w-4" />
                </button>
              )}
            </div>

            {/* 全局实时工作实况条（安静克制，去除背景流光重绘，采用等宽秒表） */}
            {(roomActivities.length > 0 ||
              activeRoom.status === 'negotiating' ||
              activeRoom.status === 'executing') && (
              <div className="border-t border-am-border bg-am-sidebar">
                <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-2 px-5 py-1.5 text-xs">
                  <div className="min-w-0 flex-1 space-y-1">
                    {roomActivities.length > 0 ? (
                      roomActivities.map((act) => {
                        const actAgent = agentById.get(act.agentId);
                        return (
                          <div key={act.key} className="flex min-w-0 items-center gap-2">
                            <span className="h-2 w-2 shrink-0 rounded-full bg-am-ok" />
                            <AgentAvatar agent={actAgent} nameFallback={act.agentName} size="xs" />
                            <span className="shrink-0 font-semibold text-am-ink">{act.agentName}</span>
                            <span className="shrink-0 rounded-[5px] bg-am-subtle px-1.5 py-0.5 text-[10px] font-medium text-am-soft">
                              {act.stageLabel}
                            </span>
                            <span className="truncate font-mono text-[11px] text-am-soft">
                              {act.detail}
                            </span>
                            <span className="am-tabular ml-auto shrink-0 font-mono text-[11px] font-medium text-am-ok">
                              {formatElapsed(act.startedAt, nowMs)}
                            </span>
                          </div>
                        );
                      })
                    ) : (
                      <div className="flex items-center gap-2 text-am-soft">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-am-accent" />
                        <span>
                          {activeRoom.status === 'negotiating'
                            ? '正在调度群成员汇总协商结论…'
                            : '正在衔接下一协作步骤…'}
                        </span>
                      </div>
                    )}
                  </div>
                  {(activeRoom.status === 'negotiating' || activeRoom.status === 'executing') && (
                    <button
                      type="button"
                      onClick={() => void api.pauseRoom(activeRoom.id)}
                      className="am-pressable shrink-0 rounded-[8px] border border-am-warn/30 bg-am-surface px-2.5 py-1 text-[11px] font-semibold text-am-warn hover:bg-am-warn-soft"
                    >
                      暂停
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* 底部悬浮输入舱（与对话主阅读列严格对齐） */}
            <div className="px-5 pt-2 pb-4">
              <div className="mx-auto max-w-4xl">
                {/* 步骤阻塞 / 失败暂停决策条（替代盲点「继续执行」死循环，一键绑定目录 / 重试 / 人工放行 / 跳过） */}
                {activeFailedStep && (
                  <div className="mb-2.5 overflow-hidden rounded-2xl border border-am-warn/35 bg-am-warn-soft/85 px-3.5 py-2.5 text-xs">
                    <div className="flex flex-wrap items-start justify-between gap-2.5">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 font-semibold text-am-ink">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-am-warn" />
                          <span>
                            第 {activeFailedStep.order} 步「{activeFailedStep.title}」
                            {activeFailedStep.blockedReason === 'missing_workspace'
                              ? '因未绑定工作目录被降级只读而阻塞'
                              : activeFailedStep.reviewVerdict === 'blocked'
                                ? '被审查员标记为阻塞（blocked）'
                                : activeFailedStep.reviewVerdict === 'request_changes'
                                  ? '经返工后仍需修改'
                                  : '执行暂停'}
                          </span>
                        </div>
                        {(activeFailedStep.reviewMustFix?.[0] || activeFailedStep.reviewSummary) && (
                          <p className="line-clamp-2 text-[11.5px] leading-relaxed text-am-soft">
                            {activeFailedStep.reviewMustFix?.[0]
                              ? `要点：${activeFailedStep.reviewMustFix.slice(0, 2).join('；')}`
                              : activeFailedStep.reviewSummary}
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {(!activeRoom.workspaceDir ||
                          activeRoom.workspaceDir === '/' ||
                          activeFailedStep.blockedReason === 'missing_workspace') && (
                          <button
                            type="button"
                            disabled={Boolean(stepActionBusy)}
                            onClick={() =>
                              setWorkspaceModalState({
                                retryStepId: activeFailedStep.id,
                                retryStepLabel: `第 ${activeFailedStep.order} 步`,
                              })
                            }
                            className="am-btn-sage inline-flex h-7 items-center gap-1 rounded-[8px] px-2.5 text-[11.5px] font-semibold disabled:opacity-45"
                          >
                            <FolderOpen className="h-3.5 w-3.5" />
                            绑定目录并重跑
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={Boolean(stepActionBusy)}
                          onClick={() => void handleResolveStep(activeFailedStep.id, 'retry')}
                          className="am-pressable inline-flex h-7 items-center gap-1 rounded-[8px] border border-am-border-strong bg-am-surface px-2.5 text-[11.5px] font-medium text-am-ink hover:bg-am-subtle disabled:opacity-45"
                        >
                          {stepActionBusy === 'retry' ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3 w-3" />
                          )}
                          带反馈重试
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(stepActionBusy)}
                          onClick={() =>
                            void handleResolveStep(activeFailedStep.id, 'approve_anyway')
                          }
                          title="确认本步产出已满足预期（或已手动处理），直接放行并推进下一步"
                          className="am-pressable inline-flex h-7 items-center gap-1 rounded-[8px] border border-am-ok/35 bg-am-surface px-2.5 text-[11.5px] font-semibold text-am-ok hover:bg-am-ok-soft disabled:opacity-45"
                        >
                          {stepActionBusy === 'approve_anyway' ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <CheckCircle2 className="h-3 w-3" />
                          )}
                          人工放行
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(stepActionBusy)}
                          onClick={() => void handleResolveStep(activeFailedStep.id, 'skip')}
                          title="跳过当前步骤，直接推进后续环节"
                          className="am-pressable inline-flex h-7 items-center gap-1 rounded-[8px] px-2 text-[11.5px] font-medium text-am-muted hover:bg-am-surface hover:text-am-ink disabled:opacity-45"
                        >
                          {stepActionBusy === 'skip' ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <SkipForward className="h-3 w-3" />
                          )}
                          跳过
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* 轻量 @成员快捷点名行（单人 @ 点名时右侧自动浮现本条临时切模，不挤占下方发送栏） */}
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5 px-0.5 text-[11px] text-am-muted">
                  <div className="flex flex-wrap items-center gap-1">
                    {activeMembers.map((m) => (
                      <div
                        key={m.id}
                        className="group inline-flex items-center rounded-[8px] bg-am-subtle transition-colors duration-150 hover:bg-am-hover"
                      >
                        <button
                          type="button"
                          onClick={() => insertMention(m.slug)}
                          title={`点击插入 @${m.slug}`}
                          className="flex items-center gap-1 px-2 py-0.5 font-mono text-[11px] text-am-soft group-hover:text-am-ink"
                        >
                          <AgentAvatar agent={m} size="xs" />@{m.slug}
                        </button>
                        {activeMembers.length > 1 && (
                          <button
                            type="button"
                            disabled={Boolean(memberBusyId)}
                            onClick={() => void handleToggleRoomMember(m.id)}
                            title={`将 ${m.name} 移出当前任务群`}
                            className="rounded-r-[8px] px-1.5 py-0.5 text-am-muted transition-colors duration-150 hover:bg-am-danger-soft hover:text-am-danger disabled:opacity-40"
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        )}
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() => setShowMemberBar((v) => !v)}
                      className={`am-pressable flex items-center gap-1 rounded-[8px] px-2 py-0.5 text-[11px] font-medium ${
                        showMemberBar
                          ? 'bg-am-accent-soft text-am-accent'
                          : 'text-am-muted hover:bg-am-subtle hover:text-am-ink'
                      }`}
                      title="拉新小伙伴加入当前任务群，或调整在座成员"
                    >
                      <UserPlus className="h-3 w-3" />
                      {availableToJoinAgents.length > 0
                        ? `拉人 (+${availableToJoinAgents.length})`
                        : '进退群'}
                    </button>
                  </div>

                  {singleMentionedMember && (
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[10.5px] text-am-muted">
                        单条 @{singleMentionedMember.slug}:
                      </span>
                      <ModelPicker
                        agentId={singleMentionedMember.id}
                        value={tempMessageModel}
                        inheritLabel={
                          activeRoom.memberModelChoices?.[singleMentionedMember.id]?.modelId
                            ? `本群 (${activeRoom.memberModelChoices[singleMentionedMember.id].modelId})`
                            : singleMentionedMember.defaultModel
                              ? `默认 (${singleMentionedMember.defaultModel})`
                              : '跟随默认'
                        }
                        variant="compact"
                        align="right"
                        placement="up"
                        onChange={(nextModel) => setTempMessageModel(nextModel)}
                      />
                    </div>
                  )}
                </div>

                {/* 展开态抽屉：群成员进退管理条 */}
                {showMemberBar && (
                  <div className="am-paper-card mb-2 rounded-xl px-3 py-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-am-soft">本群成员：</span>
                        {enabledAgents.map((a) => {
                          const inRoom = activeMemberIdSet.has(a.id);
                          const isBusy = memberBusyId === a.id;
                          return (
                            <button
                              key={a.id}
                              type="button"
                              disabled={Boolean(memberBusyId)}
                              onClick={() => void handleToggleRoomMember(a.id)}
                              className={`am-pressable flex items-center gap-1.5 rounded-[8px] border px-2.5 py-1 text-[11px] font-medium disabled:opacity-50 ${
                                inRoom
                                  ? 'border-am-border-strong bg-am-subtle text-am-ink hover:border-am-danger/45 hover:bg-am-danger-soft'
                                  : 'border-dashed border-am-border-strong bg-transparent text-am-muted hover:border-am-ok hover:bg-am-ok-soft hover:text-am-ok'
                              }`}
                              title={inRoom ? `点击将 ${a.name} 移出本群` : `点击将 ${a.name} 拉入本群`}
                            >
                              <AgentAvatar agent={a} size="xs" />
                              <span>{a.name}</span>
                              {isBusy ? (
                                <Loader2 className="h-3 w-3 animate-spin text-am-accent" />
                              ) : inRoom ? (
                                <span className="text-[10px] font-semibold text-am-ok">在席</span>
                              ) : (
                                <span className="text-[10px] font-semibold text-am-accent">+ 邀请</span>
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
                            className="am-btn-primary flex items-center gap-1 rounded-[8px] px-2.5 py-1 text-[11px] font-semibold"
                          >
                            <RefreshCw className="h-3 w-3" /> 按新阵容重议
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setShowMemberBar(false)}
                          className="rounded-[7px] p-1 text-am-muted hover:bg-am-subtle hover:text-am-ink"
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
                  <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-am-ok/25 bg-am-ok-soft px-3 py-2">
                    <Link2 className="h-3.5 w-3.5 shrink-0 text-am-ok" />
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
                      className="min-w-0 flex-1 bg-transparent font-mono text-xs text-am-ink placeholder-am-muted focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={attachBusy || !pathInput.trim()}
                      onClick={() => void handleChatReferencePath()}
                      className="am-btn-sage shrink-0 whitespace-nowrap rounded-[8px] px-3 py-1 text-[11px] font-semibold disabled:opacity-40"
                    >
                      添加引用
                    </button>
                  </div>
                )}

                {attachError && (
                  <div className="mb-2 rounded-xl border border-am-danger/25 bg-am-danger-soft px-3 py-1.5 text-xs text-am-danger">
                    {attachError}
                  </div>
                )}

                {attachBusy && (
                  <div className="mb-2 flex items-center gap-1.5 text-xs text-am-accent">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> 正在处理拖入的文件 / 路径…
                  </div>
                )}

                {/* 一体式悬浮输入舱（@container/composer 驱动单行自适应底栏，发送钮恒定锚定右下角绝不掉行） */}
                <div
                  className={`am-prism-composer-wrap @container/composer ${
                    hasLiveWork ? 'am-prism-composer-active' : ''
                  }`}
                >
                  <div className="rounded-[15px] px-3.5 pt-2.5 pb-2">
                    {pendingAttachments.length > 0 && (
                      <div className="mb-1.5">
                        <AttachmentList
                          items={pendingAttachments}
                          compact
                          onRemove={(id) =>
                            setPendingAttachments((prev) => prev.filter((item) => item.id !== id))
                          }
                        />
                      </div>
                    )}

                    <textarea
                      rows={2}
                      value={inputText}
                      onChange={(e) => setInputText(e.target.value)}
                      onPaste={(e) => void handleChatPaste(e)}
                      onKeyDown={(e) => {
                        // 严防中文/日文输入法选词回车误触，且保持 ⌘+Enter / Ctrl+Enter 发送、Enter 正常换行
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                          e.preventDefault();
                          void handleSend(false);
                        }
                      }}
                      placeholder={
                        activeRoom.plan?.approved
                          ? `直接输入后续指令或 @成员 去干活（无需重复商量分工；Enter 换行，${isMac ? '⌘+Enter' : 'Ctrl+Enter'} 发送）…`
                          : `在群里说话（Enter 换行，${isMac ? '⌘+Enter' : 'Ctrl+Enter'} 发送；可拖放文件/照片/表格/文件夹或 @成员）…`
                      }
                      className="w-full resize-none bg-transparent px-0.5 py-1 text-[14px] leading-relaxed text-am-ink placeholder-am-muted focus:outline-none"
                    />

                    {/* 输入舱单行底栏：左侧无框附件图标 + 渐进展开状态胶囊 · 右侧遥测与发送钮恒定不换行锚定右下角 */}
                    <div className="mt-1 flex items-center justify-between gap-2 border-t border-am-border pt-2">
                      <div className="flex min-w-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => filePickerRef.current?.click()}
                          className="am-pressable flex h-7 shrink-0 items-center rounded-[8px] px-1.5 text-[11.5px] font-medium text-am-soft hover:bg-am-subtle hover:text-am-ink @[720px]/composer:px-2"
                          title="选择文件、照片或 Excel/CSV 表格（支持拖放或 Cmd+V 粘贴截图）"
                        >
                          <Paperclip className="h-3.5 w-3.5 shrink-0 text-am-muted" />
                          <span className="grid grid-cols-[0fr] opacity-0 transition-[grid-template-columns,opacity,margin] duration-200 ease-[var(--am-ease-out)] motion-reduce:transition-none @[720px]/composer:ml-1 @[720px]/composer:grid-cols-[1fr] @[720px]/composer:opacity-100">
                            <span className="overflow-hidden whitespace-nowrap">文件</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handlePickNativeFolderRef()}
                          className="am-pressable flex h-7 shrink-0 items-center rounded-[8px] px-1.5 text-[11.5px] font-medium text-am-soft hover:bg-am-subtle hover:text-am-ink @[720px]/composer:px-2"
                          title="拖入或选择整个文件夹"
                        >
                          <FolderPlus className="h-3.5 w-3.5 shrink-0 text-am-muted" />
                          <span className="grid grid-cols-[0fr] opacity-0 transition-[grid-template-columns,opacity,margin] duration-200 ease-[var(--am-ease-out)] motion-reduce:transition-none @[720px]/composer:ml-1 @[720px]/composer:grid-cols-[1fr] @[720px]/composer:opacity-100">
                            <span className="overflow-hidden whitespace-nowrap">文件夹</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowPathBar((v) => !v)}
                          className={`am-pressable flex h-7 shrink-0 items-center rounded-[8px] px-1.5 text-[11.5px] font-medium @[720px]/composer:px-2 ${
                            showPathBar
                              ? 'bg-am-ok-soft text-am-ok'
                              : 'text-am-soft hover:bg-am-subtle hover:text-am-ink'
                          }`}
                          title="零拷贝引用本机绝对路径"
                        >
                          <Link2 className="h-3.5 w-3.5 shrink-0" />
                          <span className="grid grid-cols-[0fr] opacity-0 transition-[grid-template-columns,opacity,margin] duration-200 ease-[var(--am-ease-out)] motion-reduce:transition-none @[720px]/composer:ml-1 @[720px]/composer:grid-cols-[1fr] @[720px]/composer:opacity-100">
                            <span className="overflow-hidden whitespace-nowrap">路径</span>
                          </span>
                        </button>

                        <span className="mx-0.5 h-3.5 w-px shrink-0 bg-am-border-strong" />

                        {/* 推理强度切换（中窄宽自动收折「推理 ·」前缀，保持一排齐整） */}
                        <button
                          type="button"
                          onClick={() => void handleCycleEffort()}
                          title="点击切换本任务群执行阶段的推理深度档位"
                          className="am-pressable flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-[8px] bg-am-subtle px-2 text-[11.5px] font-medium text-am-soft hover:bg-am-hover hover:text-am-ink @[580px]/composer:px-2.5"
                        >
                          <Sparkles className="h-3 w-3 shrink-0 text-am-accent" />
                          <span className="inline-flex items-center">
                            <span className="grid grid-cols-[0fr] opacity-0 transition-[grid-template-columns,opacity] duration-200 ease-[var(--am-ease-out)] motion-reduce:transition-none @[580px]/composer:grid-cols-[1fr] @[580px]/composer:opacity-100">
                              <span className="overflow-hidden whitespace-nowrap">推理 ·&nbsp;</span>
                            </span>
                            <span>
                              {activeRoom.executionEffort === 'xhigh'
                                ? '极高'
                                : activeRoom.executionEffort === 'high'
                                  ? '高'
                                  : activeRoom.executionEffort === 'medium'
                                    ? '标准'
                                    : '自适应'}
                            </span>
                          </span>
                        </button>

                        {/* 记忆互通 / 不同步记忆切换 */}
                        <button
                          type="button"
                          onClick={() => void handleToggleMemorySync()}
                          title={
                            activeRoom.syncMemory !== false
                              ? '已开启共享记忆互通：自动读写项目 docs/memory/STATE.md 与 Codex / Antigravity / T3 Code 互通（点击切换为不同步）'
                              : '不同步记忆（无痕模式）：不读写长期记忆，并禁止成员改动 docs/memory/STATE.md（点击恢复同步）'
                          }
                          className={`am-pressable flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-[8px] px-2 text-[11.5px] font-medium @[580px]/composer:px-2.5 ${
                            activeRoom.syncMemory !== false
                              ? 'bg-am-ok-soft text-am-ok hover:opacity-90'
                              : 'bg-am-subtle text-am-muted hover:bg-am-hover hover:text-am-ink'
                          }`}
                        >
                          <Brain className="h-3 w-3 shrink-0" />
                          <span className="inline-flex items-center">
                            <span className="grid grid-cols-[0fr] opacity-0 transition-[grid-template-columns,opacity] duration-200 ease-[var(--am-ease-out)] motion-reduce:transition-none @[580px]/composer:grid-cols-[1fr] @[580px]/composer:opacity-100">
                              <span className="overflow-hidden whitespace-nowrap">记忆 ·&nbsp;</span>
                            </span>
                            <span>{activeRoom.syncMemory !== false ? '同步' : '不同步'}</span>
                          </span>
                        </button>

                        {/* 房间常驻技能挂载 / 单条 $skill 快捷插入 */}
                        <SkillPickerPopover
                          skills={skills}
                          selectedIds={activeRoom.skillIds ?? []}
                          onToggleRoomSkill={(sid) => void handleToggleRoomSkill(sid)}
                          onInsertInlineSkill={insertSkillMention}
                          onOpenManageModal={() => setShowSkills(true)}
                        />
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {/* 宽屏平滑展开完整等宽指标，中窄屏自动收敛为单枚 Token 指标（悬停随时查看 4 项完整速览） */}
                        <div className="group relative hidden items-center @[420px]/composer:flex">
                          <button
                            type="button"
                            onClick={() => setShowUsageDashboard(true)}
                            title="打开用量洞察看板 (⌘U)"
                            className="am-tabular flex h-7 items-center rounded-[8px] px-2 text-[11px] font-medium text-am-muted transition-colors duration-150 hover:bg-am-subtle hover:text-am-ink"
                          >
                            <span className="grid grid-cols-[0fr] opacity-0 transition-[grid-template-columns,opacity,margin] duration-200 ease-[var(--am-ease-out)] motion-reduce:transition-none @[760px]/composer:mr-2 @[760px]/composer:grid-cols-[1fr] @[760px]/composer:opacity-100">
                              <span className="inline-flex items-center gap-1 overflow-hidden whitespace-nowrap">
                                <Zap className="h-3 w-3 shrink-0 text-am-accent" />
                                {telemetryMetrics.tps}/s
                              </span>
                            </span>
                            <span className="grid grid-cols-[0fr] opacity-0 transition-[grid-template-columns,opacity,margin] duration-200 ease-[var(--am-ease-out)] motion-reduce:transition-none @[760px]/composer:mr-2 @[760px]/composer:grid-cols-[1fr] @[760px]/composer:opacity-100">
                              <span className="inline-flex items-center gap-1 overflow-hidden whitespace-nowrap">
                                <Database className="h-3 w-3 shrink-0 text-am-ok" />
                                {telemetryMetrics.cachePct}%
                              </span>
                            </span>
                            <span className="inline-flex items-center gap-1 whitespace-nowrap">
                              <Gauge className="h-3 w-3 shrink-0 text-am-muted" />
                              {telemetryMetrics.roomTok}
                            </span>
                          </button>

                          <div className="pointer-events-none invisible absolute right-0 bottom-full z-30 mb-2 w-56 rounded-2xl border border-am-border-strong bg-am-popover p-3 text-left text-[11px] opacity-0 shadow-am-popover transition-opacity duration-150 group-hover:visible group-hover:opacity-100">
                            <div className="mb-1.5 flex items-center justify-between font-semibold text-am-ink">
                              <span>实时用量速览</span>
                              <span className="text-[10px] font-normal text-am-accent">
                                {isMac ? '⌘U' : 'Ctrl+U'} ↗
                              </span>
                            </div>
                            <div className="am-tabular space-y-1 text-am-soft">
                              <div className="flex justify-between">
                                <span>吞吐均速</span>
                                <span className="font-mono font-medium text-am-accent">
                                  {telemetryMetrics.tps} tok/s
                                </span>
                              </div>
                              <div className="flex justify-between">
                                <span>缓存命中率</span>
                                <span className="font-mono font-medium text-am-ok">
                                  {telemetryMetrics.cachePct}%
                                </span>
                              </div>
                              <div className="flex justify-between">
                                <span>当前房间</span>
                                <span className="font-mono font-medium text-am-ink">
                                  {telemetryMetrics.roomTok} ({roomUsage.totalCalls}轮)
                                </span>
                              </div>
                              <div className="flex justify-between">
                                <span>近 5h 活跃</span>
                                <span className="font-mono font-medium text-am-warn">
                                  {telemetryMetrics.recent5hTok} ({telemetryMetrics.recent5hCalls}轮)
                                </span>
                              </div>
                            </div>
                          </div>
                        </div>

                        {activeRoom.status === 'pending_approval' && (
                          <button
                            type="button"
                            onClick={() => void handleSend(true)}
                            disabled={
                              sending || (!inputText.trim() && pendingAttachments.length === 0)
                            }
                            className="am-pressable h-8 whitespace-nowrap rounded-[9px] border border-am-accent/30 bg-am-accent-soft px-2.5 text-[11.5px] font-semibold text-am-accent hover:opacity-90 disabled:opacity-40"
                          >
                            按意见重议
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => void handleSend(false)}
                          disabled={
                            sending || (!inputText.trim() && pendingAttachments.length === 0)
                          }
                          title={`发送消息（${isMac ? '⌘+Enter' : 'Ctrl+Enter'}）`}
                          className="am-btn-primary flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[9px] px-3 text-[12px] font-semibold disabled:opacity-35"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                          <span>{sending ? '发送中' : '发送'}</span>
                          <span className="hidden rounded bg-white/15 px-1 py-0.5 font-mono text-[10px] @[460px]/composer:inline dark:bg-black/10">
                            {isMac ? '⌘↩' : '⌃↩'}
                          </span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </>
        )}
      </main>
      )}

      {/* 中栏与右栏之间的自由拖拽分割条（双击恢复默认宽度） */}
      {showCenterPane && showRightPane && (
        <div
          onMouseDown={(e) => startResize('right', e)}
          onDoubleClick={() => setRightWidth(DEFAULT_RIGHT_WIDTH)}
          title="左右拖动调节右栏宽度（双击恢复默认）"
          className="group relative z-20 -mx-1 w-2 shrink-0 cursor-col-resize select-none"
        >
          <div
            className={`mx-auto h-full w-0.5 transition-colors duration-150 ${
              resizingSide === 'right'
                ? 'bg-am-accent'
                : 'bg-transparent group-hover:bg-am-border-strong'
            }`}
          />
        </div>
      )}

      {/* ==================== 右栏：协作工作台（置顶串联步骤轴 + 文件目录式产物） ==================== */}
      {showRightPane && (
      <aside
        style={showCenterPane ? { width: `${rightWidth}px` } : undefined}
        className={`@container/right flex flex-col border-l border-am-border bg-am-sidebar ${
          showCenterPane ? 'shrink-0' : 'min-w-0 flex-1'
        }`}
      >
        <div
          className={`am-drag-region flex h-14 shrink-0 items-center gap-1.5 border-b border-am-border px-2.5 text-[11.5px] ${
            isMac && !showLeftPane && !showCenterPane ? 'pl-21' : ''
          }`}
        >
          {/* 凹槽分段切换器（窄栏时 Tab 小图标平滑收折，240px 下 4 个标签零换行、零硬闪） */}
          <div className="grid min-w-0 flex-1 grid-cols-4 gap-0.5 rounded-[10px] bg-am-subtle p-0.5">
            <button
              type="button"
              onClick={() => setRightTab('workflow')}
              className={`flex items-center justify-center whitespace-nowrap rounded-[8px] py-1.5 transition-colors duration-150 ${
                rightTab === 'workflow'
                  ? 'bg-am-surface font-semibold text-am-ink shadow-2xs'
                  : 'font-medium text-am-muted hover:text-am-ink'
              }`}
            >
              <Layers className="h-3 w-0 shrink-0 opacity-0 transition-[width,margin,opacity] duration-200 ease-[var(--am-ease-out)] motion-reduce:transition-none @[285px]/right:mr-1 @[285px]/right:w-3 @[285px]/right:opacity-100" />
              流程
            </button>
            <button
              type="button"
              onClick={() => setRightTab('artifacts')}
              className={`am-tabular flex items-center justify-center whitespace-nowrap rounded-[8px] py-1.5 transition-colors duration-150 ${
                rightTab === 'artifacts'
                  ? 'bg-am-surface font-semibold text-am-ink shadow-2xs'
                  : 'font-medium text-am-muted hover:text-am-ink'
              }`}
            >
              <FileText className="h-3 w-0 shrink-0 opacity-0 transition-[width,margin,opacity] duration-200 ease-[var(--am-ease-out)] motion-reduce:transition-none @[285px]/right:mr-1 @[285px]/right:w-3 @[285px]/right:opacity-100" />
              产物({artifacts.length})
            </button>
            <button
              type="button"
              onClick={() => setRightTab('git')}
              className={`flex items-center justify-center whitespace-nowrap rounded-[8px] py-1.5 transition-colors duration-150 ${
                rightTab === 'git'
                  ? 'bg-am-surface font-semibold text-am-ink shadow-2xs'
                  : 'font-medium text-am-muted hover:text-am-ink'
              }`}
            >
              <GitBranch className="h-3 w-0 shrink-0 opacity-0 transition-[width,margin,opacity] duration-200 ease-[var(--am-ease-out)] motion-reduce:transition-none @[285px]/right:mr-1 @[285px]/right:w-3 @[285px]/right:opacity-100" />
              Git
            </button>
            <button
              type="button"
              onClick={() => setRightTab('usage')}
              className={`flex items-center justify-center whitespace-nowrap rounded-[8px] py-1.5 transition-colors duration-150 ${
                rightTab === 'usage'
                  ? 'bg-am-surface font-semibold text-am-ink shadow-2xs'
                  : 'font-medium text-am-muted hover:text-am-ink'
              }`}
            >
              <BarChart3 className="h-3 w-0 shrink-0 opacity-0 transition-[width,margin,opacity] duration-200 ease-[var(--am-ease-out)] motion-reduce:transition-none @[285px]/right:mr-1 @[285px]/right:w-3 @[285px]/right:opacity-100" />
              用量
            </button>
          </div>
          {!showCenterPane && renderPaneToggles()}
        </div>

        <div className="flex-1 overflow-y-auto px-2.5 py-3 @[300px]/right:p-3.5">
          {!activeRoom && rightTab !== 'usage' ? (
            <div className="py-12 text-center text-xs text-am-muted">选择或新建一个房间查看协作进度</div>
          ) : rightTab === 'workflow' && activeRoom ? (
            <div className="space-y-5">
              {/* 1. 置顶展示协作步骤纵轴（无需跨过成员卡片即可第一眼掌握当前推进状态） */}
              <div>
                <div className="am-tabular mb-2.5 flex items-center justify-between text-[11px] font-medium text-am-muted">
                  <span>协作推进步骤</span>
                  {activeRoom.plan && (
                    <span>
                      {activeRoom.plan.steps.filter((s) => s.status === 'done').length}/
                      {activeRoom.plan.steps.length} 已完成
                    </span>
                  )}
                </div>
                {!activeRoom.plan ? (
                  <div className="rounded-xl border border-dashed border-am-border-strong px-3 py-5 text-center text-xs text-am-muted">
                    成员商量好分工方案后，这里会实时展示步骤推进轴
                  </div>
                ) : (
                  <div className="am-paper-card rounded-2xl p-3.5">
                    <div className="relative space-y-3 before:absolute before:top-2.5 before:bottom-2.5 before:left-[9px] before:w-px before:bg-am-border-strong">
                      {activeRoom.plan.steps.map((s) => {
                        const assignee = agentById.get(s.assigneeAgentId);
                        const isRun = s.status === 'running';
                        const isDone = s.status === 'done';
                        const isFail = s.status === 'failed';
                        const isSkip = s.status === 'skipped';
                        const failBadgeLabel =
                          s.blockedReason === 'missing_workspace'
                            ? '缺目录'
                            : s.reviewVerdict === 'blocked'
                              ? '阻塞'
                              : s.reviewVerdict === 'request_changes'
                                ? '待改'
                                : '失败';
                        return (
                          <div key={s.id} className="relative pl-6 text-xs">
                            <span
                              className={`am-tabular absolute top-0.5 left-0 flex h-[19px] w-[19px] items-center justify-center rounded-full text-[10px] font-semibold ${
                                isRun
                                  ? 'bg-emerald-600 text-white ring-3 ring-emerald-500/20'
                                  : isDone
                                    ? 'bg-am-ok-soft text-am-ok'
                                    : isFail
                                      ? 'bg-am-danger-soft text-am-danger'
                                      : isSkip
                                        ? 'bg-am-subtle text-am-muted'
                                        : 'border border-am-border-strong bg-am-surface text-am-muted'
                              }`}
                            >
                              {isDone ? '✓' : isFail ? '!' : isSkip ? '–' : s.order}
                            </span>

                            <div className="flex items-start justify-between gap-2">
                              <span
                                className={`leading-snug ${
                                  isRun
                                    ? 'font-semibold text-am-ink'
                                    : isDone
                                      ? 'font-medium text-am-ink'
                                      : isSkip
                                        ? 'text-am-muted line-through'
                                        : 'text-am-soft'
                                }`}
                              >
                                {s.title}
                              </span>
                              {isRun && (
                                <span className="am-tabular inline-flex shrink-0 items-center gap-1 font-mono text-[10.5px] font-semibold text-am-ok">
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                  {formatElapsed(s.startedAt, nowMs)}
                                </span>
                              )}
                              {isFail && (
                                <span className="shrink-0 rounded bg-am-danger-soft px-1.5 py-0.5 text-[10px] font-semibold text-am-danger">
                                  {failBadgeLabel}
                                </span>
                              )}
                              {isSkip && (
                                <span className="shrink-0 rounded bg-am-subtle px-1.5 py-0.5 text-[10px] font-medium text-am-muted">
                                  已跳过
                                </span>
                              )}
                            </div>

                            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-am-muted">
                              <span>{assignee?.name ?? '未知'}</span>
                              {s.reviewerAgentId && (
                                <span>→ 审 {agentById.get(s.reviewerAgentId)?.name}</span>
                              )}
                            </div>
                            {isFail && (s.reviewMustFix?.[0] || s.reviewSummary) && (
                              <p className="mt-1 line-clamp-2 rounded-[7px] bg-am-danger-soft/60 px-2 py-1 text-[10.5px] leading-snug text-am-danger">
                                {s.reviewMustFix?.[0] || s.reviewSummary}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* 2. 在座成员台账（无 overflow-hidden 裁切，Portal 模型选择器丝滑展开） */}
              <div>
                <div className="am-tabular mb-2 flex items-center justify-between text-[11px] font-medium text-am-muted">
                  <span className="flex items-center gap-1.5">
                    <Users className="h-3.5 w-3.5" /> 在座成员 ({activeMembers.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowMemberBar((v) => !v)}
                    className="flex items-center gap-1 font-medium text-am-accent hover:underline"
                  >
                    <UserPlus className="h-3 w-3" /> 调整阵容
                  </button>
                </div>

                <div className="am-paper-card divide-y divide-am-border rounded-2xl px-3 py-1 @[300px]/right:px-3.5">
                  {activeMembers.map((m) => {
                    const role = activeRoom.plan?.roles.find((r) => r.agentId === m.id);
                    const memberAct = roomActivities.find((a) => a.agentId === m.id);
                    return (
                      <div key={m.id} className="group py-2.5 text-xs">
                        <div className="flex items-start gap-2">
                          <div className="pt-0.5">
                            <AgentAvatar agent={m} size="sm" working={Boolean(memberAct)} />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="truncate font-semibold text-am-ink">{m.name}</span>
                              {memberAct ? (
                                <span className="am-tabular shrink-0 whitespace-nowrap font-mono text-[10.5px] font-semibold text-am-ok">
                                  运行 {formatElapsed(memberAct.startedAt, nowMs)}
                                </span>
                              ) : (
                                <span
                                  title={role ? role.roleTitle : '待定角色'}
                                  className="hidden truncate text-[11px] font-medium text-am-accent @[300px]/right:inline"
                                >
                                  {role ? role.roleTitle : '待定角色'}
                                </span>
                              )}
                            </div>
                            {!memberAct && (
                              <div
                                title={role ? role.roleTitle : '待定角色'}
                                className="mt-0.5 truncate text-[10.5px] font-medium text-am-accent @[300px]/right:hidden"
                              >
                                {role ? role.roleTitle : '待定角色'}
                              </div>
                            )}
                          </div>
                          {activeMembers.length > 1 && (
                            <button
                              type="button"
                              disabled={Boolean(memberBusyId)}
                              onClick={() => void handleToggleRoomMember(m.id)}
                              title={`将 ${m.name} 移出当前任务群`}
                              className="shrink-0 rounded-[6px] p-1 text-am-muted opacity-0 transition-[opacity,background-color,color] duration-150 hover:bg-am-danger-soft hover:text-am-danger focus-visible:opacity-100 group-hover:opacity-100 disabled:opacity-40"
                            >
                              <UserMinus className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>

                        <p className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-am-soft">
                          {role ? role.responsibilities : m.capabilities.summary}
                        </p>

                        <div className="mt-2 flex items-center justify-between gap-2 text-[10.5px] text-am-muted">
                          <span className="shrink-0 whitespace-nowrap">本群模型</span>
                          <div className="min-w-0">
                            <ModelPicker
                              agentId={m.id}
                              value={activeRoom.memberModelChoices?.[m.id]?.modelId}
                              inheritLabel={
                                m.defaultModel ? `花名册 (${m.defaultModel})` : '本机默认'
                              }
                              variant="compact"
                              align="right"
                              onChange={(nextModel) =>
                                void handleUpdateRoomMemberModel(m.id, nextModel)
                              }
                            />
                          </div>
                        </div>

                        {memberAct && (
                          <div className="mt-1.5 truncate rounded-[7px] bg-am-ok-soft px-2 py-1 font-mono text-[10px] text-am-ok">
                            ▸ {memberAct.detail}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {availableToJoinAgents.length > 0 && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5 px-0.5">
                    <span className="text-[10.5px] text-am-muted">待命可邀：</span>
                    {availableToJoinAgents.map((a) => (
                      <button
                        key={a.id}
                        type="button"
                        disabled={Boolean(memberBusyId)}
                        onClick={() => void handleToggleRoomMember(a.id)}
                        className="am-pressable inline-flex items-center gap-1 rounded-[8px] border border-am-border bg-am-surface px-2 py-1 text-[11px] font-medium text-am-soft shadow-2xs hover:text-am-ok disabled:opacity-50"
                      >
                        <AgentAvatar agent={a} size="xs" />
                        <span>+ {a.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : rightTab === 'artifacts' ? (
            selectedArtifact ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => setSelectedArtifact(null)}
                    className="text-xs font-medium text-am-accent hover:underline"
                  >
                    ← 返回文件清单
                  </button>
                  <button
                    type="button"
                    onClick={() => void copyText(selectedArtifact.id, selectedArtifact.content)}
                    className="am-pressable flex items-center gap-1 rounded-[8px] border border-am-border-strong bg-am-surface px-2.5 py-1 text-[11px] text-am-ink"
                  >
                    <Copy className="h-3 w-3" />
                    {copiedId === selectedArtifact.id ? '已复制' : '复制全文'}
                  </button>
                </div>
                <div className="am-paper-card rounded-2xl p-4">
                  <div className="text-[13px] font-semibold text-am-ink">{selectedArtifact.title}</div>
                  <div className="mt-0.5 text-[11px] text-am-muted">
                    作者：{selectedArtifact.authorName}
                  </div>
                  <div className="am-markdown mt-3 border-t border-am-border pt-3 text-xs">
                    <Markdown remarkPlugins={[remarkGfm]}>{selectedArtifact.content}</Markdown>
                  </div>
                </div>
              </div>
            ) : artifacts.length === 0 ? (
              <div className="py-12 text-center text-xs text-am-muted">
                分工方案与各步骤交付文档将归档在此处
              </div>
            ) : (
              <div className="am-paper-card divide-y divide-am-border overflow-hidden rounded-2xl">
                {artifacts.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => setSelectedArtifact(a)}
                    className="flex w-full items-start gap-2.5 px-3.5 py-3 text-left transition-colors duration-150 hover:bg-am-subtle"
                  >
                    <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-am-accent" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[12.5px] font-semibold text-am-ink">
                          {a.title}
                        </span>
                        <span className="shrink-0 rounded bg-am-subtle px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-am-muted">
                          {a.kind}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-am-muted">{a.authorName}</div>
                      <p className="mt-0.5 line-clamp-1 text-[11.5px] text-am-soft">{a.content}</p>
                    </div>
                  </button>
                ))}
              </div>
            )
          ) : rightTab === 'git' && activeRoom ? (
            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-am-ink">Git 审查</span>
                  {(activeDiffLineCounts.added > 0 || activeDiffLineCounts.removed > 0) && (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-am-border bg-am-surface px-2 py-0.5 font-mono text-[10px] font-bold">
                      <span className="text-am-ok">+{activeDiffLineCounts.added}</span>
                      <span className="text-am-danger">-{activeDiffLineCounts.removed}</span>
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void refreshGit(activeRoom.id)}
                  disabled={gitLoading}
                  className="am-pressable flex items-center gap-1 rounded-xl border border-am-border-strong bg-am-surface px-2.5 py-1 text-[11px] text-am-soft hover:bg-am-subtle hover:text-am-ink"
                >
                  <RefreshCw className={`h-3 w-3 ${gitLoading ? 'animate-spin' : ''}`} /> 刷新
                </button>
              </div>

              {gitNotice && (
                <div className="rounded-2xl border border-am-accent/25 bg-am-accent-soft px-3 py-2 text-[11px] text-am-accent">
                  {gitNotice}
                </div>
              )}

              {!gitStatus || !gitStatus.isGitRepo ? (
                <div className="space-y-2.5 rounded-2xl border border-dashed border-am-border-strong bg-am-surface/60 p-4 text-center text-am-muted">
                  <div>
                    {activeRoom.workspaceDir && activeRoom.workspaceDir !== '/'
                      ? '当前绑定的工作目录不是 Git 仓库'
                      : '当前任务群尚未绑定本地工作目录'}
                  </div>
                  <button
                    type="button"
                    onClick={() => setWorkspaceModalState({})}
                    className="am-pressable inline-flex items-center gap-1.5 rounded-[9px] border border-am-border-strong bg-am-surface px-3 py-1.5 text-[11.5px] font-medium text-am-ink hover:bg-am-subtle"
                  >
                    <FolderOpen className="h-3.5 w-3.5 text-am-accent" />
                    {activeRoom.workspaceDir && activeRoom.workspaceDir !== '/'
                      ? '更换工作目录'
                      : '绑定本地工作目录'}
                  </button>
                </div>
              ) : (
                <>
                  <div className="am-paper-card space-y-1.5 rounded-2xl p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="shrink-0 whitespace-nowrap text-am-muted">当前分支</span>
                      <span
                        title={gitStatus.branch}
                        className="min-w-0 truncate font-mono font-semibold text-am-ok"
                      >
                        {gitStatus.branch}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="shrink-0 whitespace-nowrap text-am-muted">隔离模式</span>
                      <span
                        title={
                          gitStatus.usingWorktree
                            ? `独立 Worktree (基于 ${gitStatus.baseBranch})`
                            : '直连原工作区'
                        }
                        className="min-w-0 truncate text-am-ink"
                      >
                        {gitStatus.usingWorktree ? `Worktree (${gitStatus.baseBranch})` : '直连原工作区'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="shrink-0 whitespace-nowrap text-am-muted">变更 / 领先</span>
                      <span className="am-tabular min-w-0 truncate font-mono text-am-ink">
                        {gitStatus.changedFiles.length} 文件 · +{gitStatus.aheadCommits}
                      </span>
                    </div>

                    {gitStatus.usingWorktree && (
                      <button
                        type="button"
                        disabled={gitLoading}
                        onClick={() => void handleMergeWorktree()}
                        className="am-btn-sage mt-2 flex w-full items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold disabled:opacity-50"
                      >
                        <GitMerge className="h-3.5 w-3.5" />
                        一键提交并合并回 {gitStatus.baseBranch}
                      </button>
                    )}
                  </div>

                  {checkpoints.length > 0 && (
                    <div className="am-paper-card rounded-2xl p-3">
                      <div className="mb-2 flex items-center justify-between">
                        <span className="text-[11px] font-semibold text-am-soft">
                          步骤检查点 ({checkpoints.length}) · 单步 Diff 与时光回滚
                        </span>
                        {selectedCheckpointDiff && (
                          <button
                            type="button"
                            onClick={() => setSelectedCheckpointDiff(null)}
                            className="text-[10px] font-medium text-am-accent hover:underline"
                          >
                            切回全区 Diff
                          </button>
                        )}
                      </div>
                      <div className="max-h-48 space-y-1.5 overflow-y-auto">
                        {[...checkpoints].reverse().map((cp) => {
                          const isSelected = selectedCheckpointDiff?.checkpoint.id === cp.id;
                          return (
                            <div
                              key={cp.id}
                              className={`flex flex-col gap-2 rounded-xl border px-2.5 py-2 text-[11px] @[300px]/right:flex-row @[300px]/right:items-center @[300px]/right:justify-between ${
                                isSelected
                                  ? 'border-am-accent/40 bg-am-accent-soft'
                                  : 'border-am-border bg-am-subtle/60'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div title={cp.label} className="truncate font-semibold text-am-ink">
                                  {cp.label}
                                </div>
                                <div className="am-tabular mt-0.5 truncate text-[10px] text-am-muted">
                                  改动 {cp.changedFilesCount} 文件 ·{' '}
                                  {new Date(cp.createdAt).toLocaleTimeString('zh-CN', {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                    second: '2-digit',
                                  })}
                                </div>
                              </div>
                              <div className="flex shrink-0 items-center justify-end gap-1">
                                <button
                                  type="button"
                                  disabled={gitLoading}
                                  onClick={() => void handleViewCheckpointDiff(cp)}
                                  className="whitespace-nowrap rounded-lg border border-am-border-strong bg-am-surface px-2 py-1 text-[10px] font-medium text-am-soft hover:bg-am-subtle hover:text-am-ink"
                                >
                                  {isSelected ? '收起' : '单步Diff'}
                                </button>
                                <button
                                  type="button"
                                  disabled={gitLoading}
                                  onClick={() => void handleRollbackCheckpoint(cp)}
                                  title="回滚工作区到此检查点（自动保存回滚前备份）"
                                  className="flex items-center gap-0.5 whitespace-nowrap rounded-lg border border-am-accent/30 bg-am-accent-soft px-2 py-1 text-[10px] font-semibold text-am-accent hover:opacity-90"
                                >
                                  <RotateCcw className="h-2.5 w-2.5" /> 回滚
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {gitStatus.changedFiles.length > 0 && !selectedCheckpointDiff && (
                    <div className="am-paper-card rounded-2xl p-3">
                      <div className="mb-1.5 text-[11px] font-semibold text-am-soft">变更文件列表</div>
                      <div className="space-y-1 font-mono text-[11px]">
                        {gitStatus.changedFiles.map((f) => (
                          <div key={`${f.status}-${f.path}`} className="flex items-center gap-2 truncate">
                            <span className="w-5 shrink-0 font-bold text-am-warn">{f.status}</span>
                            <span className="truncate text-am-ink">{f.path}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {(selectedCheckpointDiff ? selectedCheckpointDiff.diffText : gitStatus.diffText) ? (
                    <div className="am-paper-card rounded-2xl p-2.5">
                      <div className="mb-1.5 text-[10px] font-semibold text-am-muted">
                        {selectedCheckpointDiff
                          ? `单步 Diff · ${selectedCheckpointDiff.checkpoint.label}`
                          : '工作区汇总 Diff 预览'}
                      </div>
                      <pre className="max-h-96 overflow-auto rounded-lg bg-[var(--am-code-bg)] p-2 font-mono text-[10px] leading-relaxed">
                        {(selectedCheckpointDiff ? selectedCheckpointDiff.diffText : gitStatus.diffText)
                          .split('\n')
                          .map((line, i) => (
                          <div
                            key={i}
                            className={
                              line.startsWith('+') && !line.startsWith('+++')
                                ? 'bg-am-ok-soft text-am-ok'
                                : line.startsWith('-') && !line.startsWith('---')
                                  ? 'bg-am-danger-soft text-am-danger'
                                  : line.startsWith('@@')
                                    ? 'text-sky-600 dark:text-sky-400'
                                    : 'text-am-soft'
                            }
                          >
                            {line}
                          </div>
                        ))}
                      </pre>
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-dashed border-am-border-strong bg-am-surface/60 p-4 text-center text-am-muted">
                      工作区目前干净，尚无代码 Diff
                    </div>
                  )}
                </>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <button
                type="button"
                onClick={() => setShowUsageDashboard(true)}
                title="打开全屏用量洞察与活动看板：53 周活跃热力图、速率趋势与缓存波动诊断"
                className="am-paper-card am-pressable flex w-full items-center justify-between gap-2.5 rounded-2xl px-3 py-2.5 text-left text-xs hover:border-am-border-strong"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12px] font-semibold text-am-ink">
                    <span className="@[320px]/right:hidden">用量洞察看板</span>
                    <span className="hidden @[320px]/right:inline">打开全屏用量洞察与活动看板</span>
                  </div>
                  <div className="mt-0.5 truncate text-[10px] text-am-muted">
                    53 周热力图 · 速率趋势 · 缓存诊断
                  </div>
                </div>
                <span className="shrink-0 whitespace-nowrap rounded-lg bg-am-accent-soft px-2 py-0.5 font-mono text-[10px] font-semibold text-am-accent">
                  {isMac ? '⌘U' : 'Ctrl+U'}
                </span>
              </button>
              {activeRoom && (
                <UsageSummaryCard
                  usage={roomUsage}
                  agentById={agentById}
                  compact
                  title="本群实时用量"
                />
              )}
              <UsageSummaryCard
                usage={globalUsage}
                agentById={agentById}
                compact
                title="本机累计 CLI 用量"
              />
            </div>
          )}
        </div>
      </aside>
      )}

      {/* 弹窗组（按需懒加载） */}
      <Suspense fallback={null}>
        {showUsageDashboard && (
          <UsageAnalyticsModal
            agents={agents}
            rooms={rooms}
            activeRoomId={activeRoomId}
            initialData={usageAnalytics}
            onClose={() => setShowUsageDashboard(false)}
          />
        )}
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
            skills={skills}
            defaultWorkspaceDir={defaultWorkspaceDir}
            recentWorkspaces={recentWorkspaces}
            onOpenSkillsModal={() => setShowSkills(true)}
            onClose={() => setShowCreateRoom(false)}
            onCreate={handleCreateRoom}
          />
        )}
        {workspaceModalState && activeRoom && (
          <WorkspaceBindModal
            room={activeRoom}
            recentWorkspaces={recentWorkspaces}
            retryStepLabel={workspaceModalState.retryStepLabel}
            onClose={() => setWorkspaceModalState(null)}
            onSave={handleSaveWorkspace}
          />
        )}
        {showSkills && (
          <SkillsModal
            skills={skills}
            workspaceDir={activeRoom?.worktreePath || activeRoom?.workspaceDir || defaultWorkspaceDir}
            activeRoomTitle={activeRoom?.title}
            activeRoomSkillIds={activeRoom?.skillIds}
            onToggleRoomSkill={
              activeRoom ? (sid) => void handleToggleRoomSkill(sid) : undefined
            }
            onRefresh={(force) =>
              refreshSkills(
                force,
                activeRoom?.worktreePath || activeRoom?.workspaceDir || defaultWorkspaceDir,
              )
            }
            onClose={() => setShowSkills(false)}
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
      </Suspense>

      {/* 全局非阻塞 Sonner 堆叠轻提示与原生 Sheet 确认弹窗 */}
      <Toaster />
    </div>
  );
}
