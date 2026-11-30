import type {
  AgentConfig,
  CacheDiagnosticKind,
  Room,
  RoomStatus,
  UsageAnalyticsResponse,
  UsageRecordDetail,
} from '@am/shared';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  RefreshCw,
  Search,
  Sparkles,
  TrendingUp,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { AgentAvatar } from './AgentAvatar';

interface Props {
  agents: AgentConfig[];
  rooms: Room[];
  activeRoomId: string | null;
  initialData?: UsageAnalyticsResponse | null;
  onClose: () => void;
}

type TimeRangeKey = 'today' | '24h' | '7d' | '30d' | 'all';
type TabKey = 'overview' | 'room' | 'activity' | 'agents' | 'requests';
type TrendMetricKey = 'tokens' | 'calls' | 'tps' | 'duration';
type ChartStyleKey = 'stacked' | 'line';
type DiagFilterKey = 'all' | 'anomalies' | 'cache_cleared' | 'cache_dropped' | 'cache_missed';

const PHASE_LABEL: Record<RoomStatus, string> = {
  briefing: '建群筹备',
  negotiating: '协商分工',
  pending_approval: '待拍板',
  executing: '分工执行',
  paused: '暂停中',
  completed: '已完结',
};

const DIAG_META: Record<
  CacheDiagnosticKind,
  { label: string; short: string; badgeClass: string }
> = {
  ok: {
    label: '正常命中',
    short: 'OK',
    badgeClass: 'bg-[#E7F7EE] text-[#23704A] border-[#C4E8D4]',
  },
  cache_cleared: {
    label: '缓存清零 (Cleared)',
    short: '清零',
    badgeClass: 'bg-[#FFEAEA] text-[#B83B3B] border-[#F5C6C6]',
  },
  cache_dropped: {
    label: '命中骤降 (Dropped)',
    short: '骤降',
    badgeClass: 'bg-[#FFF0E3] text-[#C25624] border-[#F2CCA8]',
  },
  cache_missed: {
    label: '大额未中 (Missed)',
    short: '未命中',
    badgeClass: 'bg-[#FEF5E2] text-[#AD6814] border-[#F2DA9E]',
  },
};

export function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function formatDurationCompact(ms: number): string {
  if (ms <= 0) return '0s';
  if (ms < 1000) return `${ms}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  if (m < 60) return `${m}m ${s}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function toLocalDateStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')}`;
}

/**
 * 全屏光学用量洞察大盘（借鉴 Antigravity Prism Viewer 5-Tab 布局，融合温暖明亮画册风）
 */
export function UsageAnalyticsModal({
  agents,
  rooms,
  activeRoomId,
  initialData,
  onClose,
}: Props) {
  const [data, setData] = useState<UsageAnalyticsResponse | null>(initialData ?? null);
  const [loading, setLoading] = useState(!initialData);
  const [tab, setTab] = useState<TabKey>('overview');
  const [agentFilter, setAgentFilter] = useState<string>('all');
  const [timeRange, setTimeRange] = useState<TimeRangeKey>('7d');
  const [trendMetric, setTrendMetric] = useState<TrendMetricKey>('tokens');
  const [chartStyle, setChartStyle] = useState<ChartStyleKey>('stacked');
  const [selectedRoomId, setSelectedRoomId] = useState<string>(
    activeRoomId ?? rooms[0]?.id ?? '',
  );
  const [diagFilter, setDiagFilter] = useState<DiagFilterKey>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const agentById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getUsageAnalytics(1500);
      setData(res);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const allRecords = data?.records ?? [];

  // 顶部可选 CLI 过滤胶囊列表（去重保留所有有记录或已启用的 CLI）
  const filterableAgents = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>();
    for (const a of agents) {
      if (a.enabled) map.set(a.id, { id: a.id, name: a.name });
    }
    for (const r of allRecords) {
      if (!map.has(r.agentId)) map.set(r.agentId, { id: r.agentId, name: r.agentName });
    }
    return Array.from(map.values());
  }, [agents, allRecords]);

  // 根据时间窗与 CLI 成员过滤记录
  const filteredRecords = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    let cutoffMs = 0;
    if (timeRange === 'today') cutoffMs = startOfToday;
    else if (timeRange === '24h') cutoffMs = now.getTime() - 24 * 3600 * 1000;
    else if (timeRange === '7d') cutoffMs = now.getTime() - 7 * 24 * 3600 * 1000;
    else if (timeRange === '30d') cutoffMs = now.getTime() - 30 * 24 * 3600 * 1000;

    return allRecords.filter((rec) => {
      if (agentFilter !== 'all' && rec.agentId !== agentFilter) return false;
      if (cutoffMs > 0) {
        const ms = new Date(rec.createdAt).getTime();
        if (!Number.isFinite(ms) || ms < cutoffMs) return false;
      }
      return true;
    });
  }, [allRecords, agentFilter, timeRange]);

  // 5 格核心 KPI 与异常汇总
  const kpi = useMemo(() => {
    let totalTokens = 0;
    let inputTokens = 0;
    let cachedTokens = 0;
    let outputTokens = 0;
    let durationMs = 0;
    let exactCount = 0;
    let peakTps = 0;
    let anomalyCount = 0;
    let clearedCount = 0;
    let droppedCount = 0;
    let missedCount = 0;

    for (const r of filteredRecords) {
      totalTokens += r.totalTokens;
      inputTokens += r.inputTokens;
      cachedTokens += r.cachedInputTokens;
      outputTokens += r.outputTokens;
      durationMs += r.durationMs;
      if (r.exact) exactCount += 1;
      if (r.tokensPerSec > peakTps) peakTps = r.tokensPerSec;
      if (r.diagnostic !== 'ok') {
        anomalyCount += 1;
        if (r.diagnostic === 'cache_cleared') clearedCount += 1;
        if (r.diagnostic === 'cache_dropped') droppedCount += 1;
        if (r.diagnostic === 'cache_missed') missedCount += 1;
      }
    }

    const calls = filteredRecords.length;
    const hitRate = inputTokens > 0 ? (cachedTokens / inputTokens) * 100 : 0;
    const totalSec = durationMs / 1000;
    const avgTps =
      totalSec > 0 ? (outputTokens > 0 ? outputTokens : totalTokens) / totalSec : 0;
    const avgDurationMs = calls > 0 ? durationMs / calls : 0;
    const exactRatio = calls > 0 ? Math.round((exactCount / calls) * 100) : 100;

    return {
      calls,
      totalTokens,
      inputTokens,
      cachedTokens,
      outputTokens,
      durationMs,
      hitRate,
      avgTps,
      peakTps,
      avgDurationMs,
      exactRatio,
      anomalyCount,
      clearedCount,
      droppedCount,
      missedCount,
    };
  }, [filteredRecords]);

  // 近 5h 与近 7d 按协议（ACP vs CLI）活跃脉搏对比（呼应 Prism 5h/7d 双池概览）
  const pulsePools = useMemo(() => {
    const nowMs = Date.now();
    const h5 = nowMs - 5 * 3600 * 1000;
    const d7 = nowMs - 7 * 24 * 3600 * 1000;
    const groups = [
      { key: 'acp', title: 'ACP 持久会话通道 (Antigravity 等)', h5Tok: 0, d7Tok: 0, calls: 0 },
      { key: 'cli', title: 'Headless CLI 通道 (Codex / Claude 等)', h5Tok: 0, d7Tok: 0, calls: 0 },
    ];
    for (const r of allRecords) {
      if (agentFilter !== 'all' && r.agentId !== agentFilter) continue;
      const ms = new Date(r.createdAt).getTime();
      if (!Number.isFinite(ms) || ms < d7) continue;
      const proto = agentById.get(r.agentId)?.protocol === 'acp' ? 0 : 1;
      groups[proto].d7Tok += r.totalTokens;
      groups[proto].calls += 1;
      if (ms >= h5) groups[proto].h5Tok += r.totalTokens;
    }
    const max7d = Math.max(1, groups[0].d7Tok + groups[1].d7Tok);
    const max5h = Math.max(1, groups[0].h5Tok + groups[1].h5Tok);
    return groups.map((g) => ({
      ...g,
      h5Share: Math.round((g.h5Tok / max5h) * 100),
      d7Share: Math.round((g.d7Tok / max7d) * 100),
    }));
  }, [allRecords, agentFilter, agentById]);

  // 多维趋势分桶（按时间范围自适应按小时或按日分桶）
  const trendSeries = useMemo(() => {
    const now = new Date();
    interface Bucket {
      key: string;
      label: string;
      freshIn: number;
      cachedIn: number;
      out: number;
      total: number;
      calls: number;
      durationMs: number;
    }
    const buckets: Bucket[] = [];
    const map = new Map<string, Bucket>();

    if (timeRange === 'today' || timeRange === '24h') {
      for (let i = 23; i >= 0; i -= 1) {
        const d =
          timeRange === 'today'
            ? new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23 - i)
            : new Date(now.getTime() - i * 3600 * 1000);
        const key = `${toLocalDateStr(d)}-${String(d.getHours()).padStart(2, '0')}`;
        const b: Bucket = {
          key,
          label: `${String(d.getHours()).padStart(2, '0')}:00`,
          freshIn: 0,
          cachedIn: 0,
          out: 0,
          total: 0,
          calls: 0,
          durationMs: 0,
        };
        buckets.push(b);
        map.set(key, b);
      }
      for (const r of filteredRecords) {
        const d = new Date(r.createdAt);
        const key = `${toLocalDateStr(d)}-${String(d.getHours()).padStart(2, '0')}`;
        const b = map.get(key);
        if (!b) continue;
        b.cachedIn += r.cachedInputTokens;
        b.freshIn += Math.max(0, r.inputTokens - r.cachedInputTokens);
        b.out += r.outputTokens;
        b.total += r.totalTokens;
        b.calls += 1;
        b.durationMs += r.durationMs;
      }
    } else {
      const days = timeRange === '7d' ? 7 : 14;
      for (let i = days - 1; i >= 0; i -= 1) {
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
        const key = toLocalDateStr(d);
        const b: Bucket = {
          key,
          label: `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`,
          freshIn: 0,
          cachedIn: 0,
          out: 0,
          total: 0,
          calls: 0,
          durationMs: 0,
        };
        buckets.push(b);
        map.set(key, b);
      }
      for (const r of filteredRecords) {
        const key = toLocalDateStr(new Date(r.createdAt));
        const b = map.get(key);
        if (!b) continue;
        b.cachedIn += r.cachedInputTokens;
        b.freshIn += Math.max(0, r.inputTokens - r.cachedInputTokens);
        b.out += r.outputTokens;
        b.total += r.totalTokens;
        b.calls += 1;
        b.durationMs += r.durationMs;
      }
    }

    return buckets.map((b) => {
      const tps =
        b.durationMs > 0
          ? (b.out > 0 ? b.out : b.total) / Math.max(0.2, b.durationMs / 1000)
          : 0;
      const value =
        trendMetric === 'tokens'
          ? b.total
          : trendMetric === 'calls'
            ? b.calls
            : trendMetric === 'tps'
              ? Math.round(tps * 10) / 10
              : Math.round(b.durationMs / 1000);
      return { ...b, tps, value };
    });
  }, [filteredRecords, timeRange, trendMetric]);

  // 各 CLI 成员诊断排行
  const agentDiagnostics = useMemo(() => {
    const map = new Map<
      string,
      {
        agentId: string;
        agentName: string;
        calls: number;
        inputTokens: number;
        cachedTokens: number;
        outputTokens: number;
        totalTokens: number;
        durationMs: number;
        peakTps: number;
        anomalies: number;
      }
    >();
    for (const r of filteredRecords) {
      const cur = map.get(r.agentId) ?? {
        agentId: r.agentId,
        agentName: r.agentName,
        calls: 0,
        inputTokens: 0,
        cachedTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        durationMs: 0,
        peakTps: 0,
        anomalies: 0,
      };
      cur.calls += 1;
      cur.inputTokens += r.inputTokens;
      cur.cachedTokens += r.cachedInputTokens;
      cur.outputTokens += r.outputTokens;
      cur.totalTokens += r.totalTokens;
      cur.durationMs += r.durationMs;
      if (r.tokensPerSec > cur.peakTps) cur.peakTps = r.tokensPerSec;
      if (r.diagnostic !== 'ok') cur.anomalies += 1;
      map.set(r.agentId, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.totalTokens - a.totalTokens);
  }, [filteredRecords]);

  // 今日 24 小时、近 7 天与 53 周完整热力图数据
  const activityCharts = useMemo(() => {
    const now = new Date();
    const todayKey = toLocalDateStr(now);
    const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, tokens: 0, calls: 0 }));

    const last7: Array<{ date: string; label: string; tokens: number; calls: number }> = [];
    const last7Map = new Map<string, { date: string; label: string; tokens: number; calls: number }>();
    for (let i = 6; i >= 0; i -= 1) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const key = toLocalDateStr(d);
      const item = {
        date: key,
        label: `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
        tokens: 0,
        calls: 0,
      };
      last7.push(item);
      last7Map.set(key, item);
    }

    for (const r of allRecords) {
      if (agentFilter !== 'all' && r.agentId !== agentFilter) continue;
      const d = new Date(r.createdAt);
      const key = toLocalDateStr(d);
      if (key === todayKey) {
        const h = d.getHours();
        if (hours[h]) {
          hours[h].tokens += r.totalTokens;
          hours[h].calls += 1;
        }
      }
      const d7 = last7Map.get(key);
      if (d7) {
        d7.tokens += r.totalTokens;
        d7.calls += 1;
      }
    }

    // 53 周热力图：若选全部 CLI 则优先使用服务端全量 dailyBuckets，否则从记录聚合
    const dayTokensMap = new Map<string, { tokens: number; calls: number }>();
    if (agentFilter === 'all' && data?.dailyBuckets) {
      for (const b of data.dailyBuckets) {
        dayTokensMap.set(b.date, { tokens: b.totalTokens, calls: b.calls });
      }
    } else {
      for (const r of allRecords) {
        if (agentFilter !== 'all' && r.agentId !== agentFilter) continue;
        const key = toLocalDateStr(new Date(r.createdAt));
        const prev = dayTokensMap.get(key) ?? { tokens: 0, calls: 0 };
        prev.tokens += r.totalTokens;
        prev.calls += 1;
        dayTokensMap.set(key, prev);
      }
    }

    // 对齐本周六作为第 53 列结尾，生成 53 列 × 7 行网格
    const endDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const dayOfWeek = endDay.getDay(); // 0 = Sun
    const gridEnd = new Date(endDay);
    gridEnd.setDate(endDay.getDate() + (6 - dayOfWeek));

    const weeks: Array<Array<{ date: string; tokens: number; calls: number; future: boolean }>> = [];
    let maxHeatTokens = 0;
    let activeDaysCount = 0;

    for (let w = 52; w >= 0; w -= 1) {
      const col: Array<{ date: string; tokens: number; calls: number; future: boolean }> = [];
      for (let dow = 0; dow < 7; dow += 1) {
        const cellDate = new Date(gridEnd);
        cellDate.setDate(gridEnd.getDate() - w * 7 - (6 - dow));
        const key = toLocalDateStr(cellDate);
        const future = cellDate.getTime() > endDay.getTime();
        const stat = dayTokensMap.get(key) ?? { tokens: 0, calls: 0 };
        if (!future && stat.calls > 0) {
          activeDaysCount += 1;
          if (stat.tokens > maxHeatTokens) maxHeatTokens = stat.tokens;
        }
        col.push({ date: key, tokens: stat.tokens, calls: stat.calls, future });
      }
      weeks.push(col);
    }

    return { hours, last7, weeks, maxHeatTokens, activeDaysCount };
  }, [allRecords, agentFilter, data?.dailyBuckets]);

  // 当前选中任务群细分统计
  const roomBreakdown = useMemo(() => {
    const list = allRecords
      .filter((r) => r.roomId === selectedRoomId)
      .slice()
      .reverse();
    const byPhase = new Map<RoomStatus, { tokens: number; calls: number; durationMs: number }>();
    for (const r of list) {
      const cur = byPhase.get(r.phase) ?? { tokens: 0, calls: 0, durationMs: 0 };
      cur.tokens += r.totalTokens;
      cur.calls += 1;
      cur.durationMs += r.durationMs;
      byPhase.set(r.phase, cur);
    }
    return { list, byPhase };
  }, [allRecords, selectedRoomId]);

  // 请求与缓存异常流水过滤
  const tableRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return filteredRecords.filter((r) => {
      if (diagFilter === 'anomalies' && r.diagnostic === 'ok') return false;
      if (
        diagFilter !== 'all' &&
        diagFilter !== 'anomalies' &&
        r.diagnostic !== diagFilter
      ) {
        return false;
      }
      if (q) {
        const hay = `${r.agentName} ${r.roomTitle ?? ''} ${PHASE_LABEL[r.phase]} ${r.roomId}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [filteredRecords, diagFilter, searchQuery]);

  const maxTrendValue = Math.max(1, ...trendSeries.map((b) => b.value));

  const getHeatCellClass = (tokens: number, calls: number, future: boolean) => {
    if (future) return 'bg-transparent';
    if (calls === 0 || tokens === 0) return 'bg-[#EFE7DC]';
    const ratio = activityCharts.maxHeatTokens > 0 ? tokens / activityCharts.maxHeatTokens : 0;
    if (ratio < 0.2) return 'bg-[#F8D5BA]';
    if (ratio < 0.45) return 'bg-[#F1AE80]';
    if (ratio < 0.75) return 'bg-[#E27D47]';
    return 'bg-[#BF501F]';
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2B1F17]/40 p-4 backdrop-blur-xs">
      <div className="flex h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-3xl border border-[#E5D7C6] bg-[#FAF6F0] shadow-[0_24px_72px_rgba(65,40,20,0.28)]">
        {/* 顶栏：标题 + CLI 过滤组 + 时间窗分段 + 刷新/关闭 */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E6DBCD] bg-white/95 px-6 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-[#E07A48] to-[#C85A2B] text-white shadow-xs">
              <BarChart3 className="h-4 w-4" />
            </div>
            <h2 className="text-base font-bold tracking-tight text-[#2E221B]">
              用量洞察与活动看板
            </h2>
            <span className="rounded-xl border border-[#E5D8C8] bg-[#FAF5EC] px-2.5 py-0.5 text-[11px] font-medium text-[#7A6555]">
              本地只读统计 · 零付费 API
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* CLI 来源筛选组 */}
            <div className="flex max-w-md items-center gap-1 overflow-x-auto rounded-2xl border border-[#E6DBCD] bg-[#FAF5EC] p-1 text-xs">
              <button
                type="button"
                onClick={() => setAgentFilter('all')}
                className={`shrink-0 rounded-xl px-2.5 py-1 font-semibold transition ${
                  agentFilter === 'all'
                    ? 'bg-white text-[#C85A2B] shadow-2xs ring-1 ring-[#F0C8A8]'
                    : 'text-[#6E5B4D] hover:text-[#2E221B]'
                }`}
              >
                全部成员
              </button>
              {filterableAgents.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => setAgentFilter(a.id)}
                  className={`shrink-0 rounded-xl px-2.5 py-1 font-medium transition ${
                    agentFilter === a.id
                      ? 'bg-white font-semibold text-[#C85A2B] shadow-2xs ring-1 ring-[#F0C8A8]'
                      : 'text-[#6E5B4D] hover:text-[#2E221B]'
                  }`}
                >
                  {a.name}
                </button>
              ))}
            </div>

            {/* 时间窗分段器 */}
            <div className="flex items-center gap-0.5 rounded-2xl border border-[#E6DBCD] bg-[#FAF5EC] p-1 text-xs">
              {(
                [
                  ['today', '今天'],
                  ['24h', '24h'],
                  ['7d', '7天'],
                  ['30d', '30天'],
                  ['all', '全部'],
                ] as Array<[TimeRangeKey, string]>
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setTimeRange(k)}
                  className={`rounded-xl px-2.5 py-1 font-medium transition ${
                    timeRange === k
                      ? 'bg-white font-semibold text-[#C85A2B] shadow-2xs ring-1 ring-[#F0C8A8]'
                      : 'text-[#6E5B4D] hover:text-[#2E221B]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => void reload()}
              disabled={loading}
              className="flex items-center gap-1 rounded-xl border border-[#E2D6C7] bg-white px-3 py-1.5 text-xs font-medium text-[#4A3A2E] hover:bg-[#FAF5EC]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
            <button
              type="button"
              onClick={onClose}
              className="flex items-center gap-1 rounded-xl border border-[#E2D6C7] bg-white px-3 py-1.5 text-xs font-semibold text-[#4A3A2E] hover:bg-[#FFF0E3] hover:text-[#C85A2B]"
            >
              <X className="h-3.5 w-3.5" />
              关闭
            </button>
          </div>
        </div>

        {/* 二级 5-Tab 导航栏 */}
        <div className="flex items-center gap-6 border-b border-[#E6DBCD] bg-white/80 px-6 text-xs font-semibold">
          {(
            [
              ['overview', '全局洞察'],
              ['room', '当前任务群'],
              ['activity', '每日 / 每周活动'],
              ['agents', 'CLI 成员用量'],
              ['requests', '调用与缓存异常'],
            ] as Array<[TabKey, string]>
          ).map(([key, label]) => {
            const active = tab === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`relative flex items-center gap-1.5 py-3 transition ${
                  active ? 'text-[#C85A2B]' : 'text-[#6E5B4D] hover:text-[#2E221B]'
                }`}
              >
                <span>{label}</span>
                {key === 'requests' && kpi.anomalyCount > 0 && (
                  <span className="rounded-full bg-[#FFE4DC] px-1.5 py-0.5 text-[10px] font-bold text-[#C84B2B]">
                    {kpi.anomalyCount}
                  </span>
                )}
                {active && (
                  <span className="absolute right-0 bottom-0 left-0 h-0.5 rounded-full bg-[#E07A48]" />
                )}
              </button>
            );
          })}
        </div>

        {/* 主体内容滚动区 */}
        <div className="flex-1 space-y-4 overflow-y-auto p-6">
          {tab === 'overview' && (
            <>
              {/* 5h 与 7d 通道活跃脉搏双卡 */}
              <div className="rounded-2xl border border-[#EAE0D3] bg-white p-4 shadow-2xs">
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-xs font-bold text-[#2E221B]">
                    近 5 小时与近 7 天本机通道活跃分布
                  </span>
                  <span className="text-[11px] text-[#8C7767]">
                    近 5h 共 {data?.recent5hCalls ?? 0} 轮调用 ·{' '}
                    {formatCompactTokens(data?.recent5hTokens ?? 0)} Tokens
                  </span>
                </div>
                <div className="grid gap-3 md:grid-cols-2">
                  {pulsePools.map((pool, idx) => (
                    <div
                      key={pool.key}
                      className="space-y-2.5 rounded-xl border border-[#EFE6D9] bg-[#FCF9F4] p-3.5"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-[#3A2B20]">{pool.title}</span>
                        <span className="font-mono text-[11px] text-[#8C7767]">
                          {pool.calls} 轮
                        </span>
                      </div>
                      <div>
                        <div className="mb-1 flex justify-between text-[11px] text-[#6E5B4D]">
                          <span>近 5h 负载占比 ({formatCompactTokens(pool.h5Tok)})</span>
                          <span className="font-mono font-bold text-[#2E221B]">
                            {pool.h5Share}%
                          </span>
                        </div>
                        <div className="h-2 overflow-hidden rounded-full bg-[#EDE3D5]">
                          <div
                            className="h-full rounded-full transition-all"
                            style={{
                              width: `${pool.h5Share}%`,
                              backgroundColor: idx === 0 ? '#E07A48' : '#3F8E68',
                            }}
                          />
                        </div>
                      </div>
                      <div>
                        <div className="mb-1 flex justify-between text-[11px] text-[#6E5B4D]">
                          <span>近 7d 负载占比 ({formatCompactTokens(pool.d7Tok)})</span>
                          <span className="font-mono font-bold text-[#2E221B]">
                            {pool.d7Share}%
                          </span>
                        </div>
                        <div className="h-2 overflow-hidden rounded-full bg-[#EDE3D5]">
                          <div
                            className="h-full rounded-full transition-all"
                            style={{
                              width: `${pool.d7Share}%`,
                              backgroundColor: idx === 0 ? '#D96B38' : '#E5A952',
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* 5 格核心 KPI */}
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
                <div className="rounded-2xl border border-[#EAE0D3] bg-white p-4 shadow-2xs">
                  <div className="text-[11px] font-medium text-[#8C7767]">总 Token</div>
                  <div className="mt-1.5 font-mono text-2xl font-bold text-[#2E221B]">
                    {formatCompactTokens(kpi.totalTokens)}
                  </div>
                  <div className="mt-1.5 text-[11px] text-[#7A6555]">
                    入 {formatCompactTokens(kpi.inputTokens)} · 出{' '}
                    {formatCompactTokens(kpi.outputTokens)}
                  </div>
                </div>

                <div className="rounded-2xl border border-[#EAE0D3] bg-white p-4 shadow-2xs">
                  <div className="text-[11px] font-medium text-[#8C7767]">缓存命中率</div>
                  <div className="mt-1.5 font-mono text-2xl font-bold text-[#2B7351]">
                    {kpi.hitRate.toFixed(1)}%
                  </div>
                  <div className="mt-1.5 text-[11px] text-[#7A6555]">
                    命中 {formatCompactTokens(kpi.cachedTokens)} / 入{' '}
                    {formatCompactTokens(kpi.inputTokens)}
                  </div>
                </div>

                <div className="rounded-2xl border border-[#EAE0D3] bg-white p-4 shadow-2xs">
                  <div className="text-[11px] font-medium text-[#8C7767]">平均 / 峰值速率</div>
                  <div className="mt-1.5 font-mono text-2xl font-bold text-[#2E221B]">
                    {kpi.avgTps.toFixed(1)}{' '}
                    <span className="text-sm font-semibold text-[#7A6555]">tok/s</span>
                  </div>
                  <div className="mt-1.5 text-[11px] text-[#7A6555]">
                    Peak {kpi.peakTps.toFixed(1)} · 均耗 {formatDurationCompact(kpi.avgDurationMs)}
                  </div>
                </div>

                <div className="rounded-2xl border border-[#EAE0D3] bg-white p-4 shadow-2xs">
                  <div className="text-[11px] font-medium text-[#8C7767]">累计执行时长</div>
                  <div className="mt-1.5 font-mono text-2xl font-bold text-[#C85A2B]">
                    {formatDurationCompact(kpi.durationMs)}
                  </div>
                  <div className="mt-1.5 text-[11px] text-[#7A6555]">
                    原生精确统计占比 {kpi.exactRatio}%
                  </div>
                </div>

                <div className="rounded-2xl border border-[#EAE0D3] bg-white p-4 shadow-2xs">
                  <div className="text-[11px] font-medium text-[#8C7767]">调用与缓存异常</div>
                  <div className="mt-1.5 font-mono text-2xl font-bold text-[#2E221B]">
                    {kpi.calls}
                  </div>
                  <div className="mt-1.5 text-[11px] text-[#7A6555]">
                    异常 {kpi.anomalyCount} · 清零 {kpi.clearedCount} · 骤降 {kpi.droppedCount}
                  </div>
                </div>
              </div>

              {/* 多维用量趋势卡片（堆叠柱 / 折线自由切换） */}
              <div className="rounded-2xl border border-[#EAE0D3] bg-white p-4 shadow-2xs">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <TrendingUp className="h-4 w-4 text-[#E07A48]" />
                    <span className="text-xs font-bold text-[#2E221B]">多维用量趋势</span>
                    {trendMetric === 'tokens' && chartStyle === 'stacked' && (
                      <div className="ml-2 hidden items-center gap-3 text-[10px] text-[#7A6555] sm:flex">
                        <span className="flex items-center gap-1">
                          <i className="inline-block h-2 w-2 rounded-xs bg-[#3F8E68]" /> 缓存复用
                        </span>
                        <span className="flex items-center gap-1">
                          <i className="inline-block h-2 w-2 rounded-xs bg-[#E5A952]" /> 新增输入
                        </span>
                        <span className="flex items-center gap-1">
                          <i className="inline-block h-2 w-2 rounded-xs bg-[#E07A48]" /> 模型输出
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-0.5 rounded-xl border border-[#E6DBCD] bg-[#FAF5EC] p-0.5 text-[11px]">
                      {(
                        [
                          ['tokens', 'Token'],
                          ['calls', '调用数'],
                          ['tps', '速率'],
                          ['duration', '耗时(s)'],
                        ] as Array<[TrendMetricKey, string]>
                      ).map(([m, label]) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setTrendMetric(m)}
                          className={`rounded-lg px-2.5 py-1 font-medium transition ${
                            trendMetric === m
                              ? 'bg-white font-semibold text-[#C85A2B] shadow-2xs'
                              : 'text-[#6E5B4D] hover:text-[#2E221B]'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-0.5 rounded-xl border border-[#E6DBCD] bg-[#FAF5EC] p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setChartStyle('stacked')}
                        className={`rounded-lg px-2.5 py-1 font-medium transition ${
                          chartStyle === 'stacked'
                            ? 'bg-white font-semibold text-[#C85A2B] shadow-2xs'
                            : 'text-[#6E5B4D]'
                        }`}
                      >
                        堆叠柱
                      </button>
                      <button
                        type="button"
                        onClick={() => setChartStyle('line')}
                        className={`rounded-lg px-2.5 py-1 font-medium transition ${
                          chartStyle === 'line'
                            ? 'bg-white font-semibold text-[#C85A2B] shadow-2xs'
                            : 'text-[#6E5B4D]'
                        }`}
                      >
                        折线
                      </button>
                    </div>
                  </div>
                </div>

                {chartStyle === 'stacked' ? (
                  <div className="space-y-2">
                    <div className="flex h-48 items-end gap-1.5 border-b border-[#EFE6D9] pt-4 pb-2">
                      {trendSeries.map((b) => {
                        const pct = Math.max(b.value > 0 ? 3 : 0, (b.value / maxTrendValue) * 100);
                        const totTok = Math.max(1, b.total);
                        const cachedRatio = (b.cachedIn / totTok) * 100;
                        const freshRatio = (b.freshIn / totTok) * 100;
                        const outRatio = Math.max(0, 100 - cachedRatio - freshRatio);

                        return (
                          <div
                            key={b.key}
                            title={`${b.label} · ${
                              trendMetric === 'tokens'
                                ? `${formatCompactTokens(b.total)} Tokens`
                                : `${b.value}`
                            } (${b.calls} 轮)`}
                            className="group flex h-full flex-1 flex-col items-center justify-end"
                          >
                            <div
                              style={{ height: `${pct}%` }}
                              className="flex w-full max-w-8 flex-col justify-end overflow-hidden rounded-t-md transition-all group-hover:opacity-90"
                            >
                              {trendMetric === 'tokens' && b.total > 0 ? (
                                <>
                                  <div
                                    style={{ height: `${outRatio}%` }}
                                    className="w-full bg-[#E07A48]"
                                  />
                                  <div
                                    style={{ height: `${freshRatio}%` }}
                                    className="w-full bg-[#E5A952]"
                                  />
                                  <div
                                    style={{ height: `${cachedRatio}%` }}
                                    className="w-full bg-[#3F8E68]"
                                  />
                                </>
                              ) : (
                                <div className="h-full w-full bg-[#E07A48]" />
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <div className="flex justify-between px-1 font-mono text-[10px] text-[#8C7767]">
                      {trendSeries
                        .filter(
                          (_, idx) =>
                            trendSeries.length <= 14 ||
                            idx % Math.ceil(trendSeries.length / 8) === 0 ||
                            idx === trendSeries.length - 1,
                        )
                        .map((b) => (
                          <span key={b.key}>{b.label}</span>
                        ))}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <svg viewBox="0 0 720 180" className="h-48 w-full overflow-visible">
                      <defs>
                        <linearGradient id="amPrismArea" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#E07A48" stopOpacity="0.32" />
                          <stop offset="100%" stopColor="#E07A48" stopOpacity="0.02" />
                        </linearGradient>
                      </defs>
                      {[0.25, 0.5, 0.75, 1].map((line) => (
                        <line
                          key={line}
                          x1={0}
                          x2={720}
                          y1={168 * line}
                          y2={168 * line}
                          stroke="#EFE6D9"
                          strokeDasharray="3 3"
                        />
                      ))}
                      {(() => {
                        const n = Math.max(1, trendSeries.length - 1);
                        const pts = trendSeries.map((b, idx) => {
                          const x = (idx / n) * 704 + 8;
                          const y = 164 - (b.value / maxTrendValue) * 144;
                          return { x, y, b };
                        });
                        const poly = pts.map((p) => `${p.x},${p.y}`).join(' ');
                        const area = `8,168 ${poly} ${pts[pts.length - 1]?.x ?? 712},168`;
                        return (
                          <>
                            <polygon points={area} fill="url(#amPrismArea)" />
                            <polyline
                              fill="none"
                              stroke="#E07A48"
                              strokeWidth="2.5"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              points={poly}
                            />
                            {pts.map((p) => (
                              <circle
                                key={p.b.key}
                                cx={p.x}
                                cy={p.y}
                                r="3.5"
                                fill="#FFFFFF"
                                stroke="#C85A2B"
                                strokeWidth="2"
                              >
                                <title>{`${p.b.label}: ${p.b.value}`}</title>
                              </circle>
                            ))}
                          </>
                        );
                      })()}
                    </svg>
                    <div className="flex justify-between px-1 font-mono text-[10px] text-[#8C7767]">
                      {trendSeries
                        .filter(
                          (_, idx) =>
                            trendSeries.length <= 14 ||
                            idx % Math.ceil(trendSeries.length / 8) === 0 ||
                            idx === trendSeries.length - 1,
                        )
                        .map((b) => (
                          <span key={b.key}>{b.label}</span>
                        ))}
                    </div>
                  </div>
                )}
              </div>

              {/* CLI 速度与用量诊断表 */}
              <div className="rounded-2xl border border-[#EAE0D3] bg-white p-4 shadow-2xs">
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-xs font-bold text-[#2E221B]">CLI 伙伴速度与缓存诊断</span>
                  <span className="font-mono text-[11px] text-[#8C7767]">
                    {agentDiagnostics.length} active CLIs
                  </span>
                </div>
                {agentDiagnostics.length === 0 ? (
                  <div className="py-6 text-center text-xs text-[#8C7767]">
                    所选时间窗口内暂无 CLI 调用记录
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-[#EFE6D9] text-[11px] text-[#8C7767]">
                          <th className="pb-2 font-medium">CLI 成员</th>
                          <th className="pb-2 font-medium">调用轮次</th>
                          <th className="pb-2 font-medium">总 Token</th>
                          <th className="pb-2 font-medium">缓存命中率</th>
                          <th className="pb-2 font-medium">均速 / 峰值</th>
                          <th className="pb-2 font-medium">平均单轮耗时</th>
                          <th className="pb-2 font-medium">缓存异常</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F4ECE0]">
                        {agentDiagnostics.map((row) => {
                          const ag = agentById.get(row.agentId);
                          const hit =
                            row.inputTokens > 0
                              ? ((row.cachedTokens / row.inputTokens) * 100).toFixed(1)
                              : '0.0';
                          const avgTps =
                            row.durationMs > 0
                              ? (
                                  (row.outputTokens > 0 ? row.outputTokens : row.totalTokens) /
                                  (row.durationMs / 1000)
                                ).toFixed(1)
                              : '0.0';
                          return (
                            <tr key={row.agentId} className="hover:bg-[#FCF9F4]">
                              <td className="py-2.5">
                                <div className="flex items-center gap-2">
                                  <AgentAvatar
                                    agent={ag}
                                    nameFallback={row.agentName}
                                    size="xs"
                                  />
                                  <span className="font-semibold text-[#2E221B]">
                                    {row.agentName}
                                  </span>
                                </div>
                              </td>
                              <td className="py-2.5 font-mono text-[#4A3A2E]">{row.calls}</td>
                              <td className="py-2.5 font-mono font-semibold text-[#2E221B]">
                                {formatCompactTokens(row.totalTokens)}
                              </td>
                              <td className="py-2.5 font-mono text-[#2B7351]">{hit}%</td>
                              <td className="py-2.5 font-mono text-[#4A3A2E]">
                                {avgTps}/s · 峰 {row.peakTps.toFixed(1)}/s
                              </td>
                              <td className="py-2.5 font-mono text-[#6E5B4D]">
                                {formatDurationCompact(row.durationMs / Math.max(1, row.calls))}
                              </td>
                              <td className="py-2.5">
                                {row.anomalies === 0 ? (
                                  <span className="rounded-full bg-[#E7F7EE] px-2 py-0.5 text-[10px] font-semibold text-[#23704A]">
                                    0 异常
                                  </span>
                                ) : (
                                  <span className="rounded-full bg-[#FFF0E3] px-2 py-0.5 text-[10px] font-semibold text-[#C25624]">
                                    {row.anomalies} 次波动
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}

          {tab === 'room' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#EAE0D3] bg-white p-4 shadow-2xs">
                <div className="flex items-center gap-2 text-xs">
                  <Sparkles className="h-4 w-4 text-[#E07A48]" />
                  <span className="font-bold text-[#2E221B]">选择要透视的任务群：</span>
                </div>
                <select
                  value={selectedRoomId}
                  onChange={(e) => setSelectedRoomId(e.target.value)}
                  className="rounded-xl border border-[#DFD2C1] bg-[#FAF6F0] px-3 py-1.5 text-xs font-semibold text-[#2E221B] focus:border-[#E07A48] focus:outline-none"
                >
                  {rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.title}
                    </option>
                  ))}
                </select>
              </div>

              {roomBreakdown.list.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[#DFD2C1] bg-white/80 p-10 text-center text-xs text-[#8C7767]">
                  该任务群尚无 CLI 调用流水
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                    {(['negotiating', 'executing', 'completed', 'briefing'] as RoomStatus[]).map(
                      (p) => {
                        const st = roomBreakdown.byPhase.get(p) ?? {
                          tokens: 0,
                          calls: 0,
                          durationMs: 0,
                        };
                        return (
                          <div
                            key={p}
                            className="rounded-2xl border border-[#EAE0D3] bg-white p-4 shadow-2xs"
                          >
                            <div className="text-[11px] text-[#8C7767]">{PHASE_LABEL[p]}</div>
                            <div className="mt-1 font-mono text-xl font-bold text-[#2E221B]">
                              {formatCompactTokens(st.tokens)}
                            </div>
                            <div className="mt-1 text-[11px] text-[#7A6555]">
                              {st.calls} 轮 · {formatDurationCompact(st.durationMs)}
                            </div>
                          </div>
                        );
                      },
                    )}
                  </div>

                  <div className="rounded-2xl border border-[#EAE0D3] bg-white p-4 shadow-2xs">
                    <div className="mb-3 text-xs font-bold text-[#2E221B]">
                      单任务群上下文演进轨迹（共 {roomBreakdown.list.length} 步调用）
                    </div>
                    <div className="space-y-2">
                      {roomBreakdown.list.map((rec, i) => {
                        const maxRoomTok = Math.max(
                          1,
                          ...roomBreakdown.list.map((x) => x.totalTokens),
                        );
                        const w = Math.max(4, Math.round((rec.totalTokens / maxRoomTok) * 100));
                        return (
                          <div key={rec.id} className="flex items-center gap-3 text-xs">
                            <span className="w-7 shrink-0 font-mono text-[11px] text-[#8C7767]">
                              #{i + 1}
                            </span>
                            <span className="w-28 shrink-0 truncate font-semibold text-[#2E221B]">
                              {rec.agentName}
                            </span>
                            <span className="w-18 shrink-0 rounded-md bg-[#FAF5EC] px-1.5 py-0.5 text-center text-[10px] text-[#7A6555]">
                              {PHASE_LABEL[rec.phase]}
                            </span>
                            <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-[#F2E9DC]">
                              <div
                                style={{ width: `${w}%` }}
                                className="h-full rounded-full bg-gradient-to-r from-[#3F8E68] via-[#E5A952] to-[#E07A48]"
                              />
                            </div>
                            <span className="w-28 shrink-0 text-right font-mono text-[11px] text-[#4A3A2E]">
                              {formatCompactTokens(rec.totalTokens)} · {rec.cacheHitRate}%缓
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'activity' && (
            <div className="space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                {/* 今日 24 小时活动柱状图 */}
                <div className="rounded-2xl border border-[#EAE0D3] bg-white p-4 shadow-2xs">
                  <div className="mb-3 flex items-center justify-between">
                    <span className="text-xs font-bold text-[#2E221B]">今日 24 小时活动</span>
                    <span className="text-[11px] text-[#8C7767]">按本地时段统计</span>
                  </div>
                  <div className="flex h-40 items-end gap-1 pt-4">
                    {(() => {
                      const maxH = Math.max(1, ...activityCharts.hours.map((h) => h.tokens));
                      return activityCharts.hours.map((h) => {
                        const pct = h.tokens > 0 ? Math.max(6, (h.tokens / maxH) * 100) : 2;
                        return (
                          <div
                            key={h.hour}
                            title={`${String(h.hour).padStart(2, '0')}:00 · ${h.calls} 轮 · ${formatCompactTokens(h.tokens)}`}
                            className="flex h-full flex-1 flex-col items-center justify-end"
                          >
                            <div
                              style={{ height: `${pct}%` }}
                              className={`w-full rounded-t-md transition-all ${
                                h.tokens > 0 ? 'bg-[#E07A48]' : 'bg-[#EFE7DC]'
                              }`}
                            />
                          </div>
                        );
                      });
                    })()}
                  </div>
                  <div className="mt-2 flex justify-between font-mono text-[10px] text-[#8C7767]">
                    <span>00:00</span>
                    <span>04:00</span>
                    <span>08:00</span>
                    <span>12:00</span>
                    <span>16:00</span>
                    <span>20:00</span>
                  </div>
                </div>

                {/* 近 7 天活动分布 */}
                <div className="rounded-2xl border border-[#EAE0D3] bg-white p-4 shadow-2xs">
                  <div className="mb-3 flex items-center justify-between">
                    <span className="text-xs font-bold text-[#2E221B]">近 7 天活动分布</span>
                    <span className="text-[11px] text-[#8C7767]">每日 Token 吞吐</span>
                  </div>
                  <div className="flex h-40 items-end gap-3 pt-4">
                    {(() => {
                      const maxD = Math.max(1, ...activityCharts.last7.map((d) => d.tokens));
                      return activityCharts.last7.map((d) => {
                        const pct = d.tokens > 0 ? Math.max(6, (d.tokens / maxD) * 100) : 3;
                        return (
                          <div
                            key={d.date}
                            title={`${d.date} · ${d.calls} 轮 · ${formatCompactTokens(d.tokens)}`}
                            className="flex h-full flex-1 flex-col items-center justify-end"
                          >
                            <div
                              style={{ height: `${pct}%` }}
                              className={`w-full max-w-12 rounded-t-lg transition-all ${
                                d.tokens > 0 ? 'bg-[#3F8E68]' : 'bg-[#EFE7DC]'
                              }`}
                            />
                          </div>
                        );
                      });
                    })()}
                  </div>
                  <div className="mt-2 flex justify-between gap-3 font-mono text-[10px] text-[#8C7767]">
                    {activityCharts.last7.map((d) => (
                      <span key={d.date} className="flex-1 text-center">
                        {d.label}
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              {/* 53 周活跃热力图 */}
              <div className="rounded-2xl border border-[#EAE0D3] bg-white p-5 shadow-2xs">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Activity className="h-4 w-4 text-[#E07A48]" />
                    <span className="text-xs font-bold text-[#2E221B]">53 周活跃热力图</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] text-[#7A6555]">
                    <span>活跃天数: {activityCharts.activeDaysCount} · 低</span>
                    <i className="inline-block h-3 w-3 rounded-xs bg-[#EFE7DC]" />
                    <i className="inline-block h-3 w-3 rounded-xs bg-[#F8D5BA]" />
                    <i className="inline-block h-3 w-3 rounded-xs bg-[#F1AE80]" />
                    <i className="inline-block h-3 w-3 rounded-xs bg-[#E27D47]" />
                    <i className="inline-block h-3 w-3 rounded-xs bg-[#BF501F]" />
                    <span>高</span>
                  </div>
                </div>

                <div className="overflow-x-auto pb-1">
                  <div className="flex min-w-[740px] justify-between gap-1">
                    {activityCharts.weeks.map((col, wIdx) => (
                      <div key={wIdx} className="flex flex-col gap-1">
                        {col.map((cell) => (
                          <div
                            key={cell.date}
                            title={
                              cell.future
                                ? ''
                                : `${cell.date} · ${cell.calls} 轮调用 · ${formatCompactTokens(cell.tokens)} Tokens`
                            }
                            className={`h-3.5 w-3.5 rounded-[3px] transition-transform hover:scale-125 ${getHeatCellClass(
                              cell.tokens,
                              cell.calls,
                              cell.future,
                            )}`}
                          />
                        ))}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {tab === 'agents' && (
            <div className="space-y-3">
              {agentDiagnostics.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[#DFD2C1] bg-white/80 p-10 text-center text-xs text-[#8C7767]">
                  暂无 CLI 成员调用统计
                </div>
              ) : (
                agentDiagnostics.map((item) => {
                  const ag = agentById.get(item.agentId);
                  const tot = Math.max(1, item.totalTokens);
                  const cachedPct = (item.cachedTokens / tot) * 100;
                  const freshPct = (Math.max(0, item.inputTokens - item.cachedTokens) / tot) * 100;
                  const outPct = Math.max(0, 100 - cachedPct - freshPct);
                  return (
                    <div
                      key={item.agentId}
                      className="rounded-2xl border border-[#EAE0D3] bg-white p-4 shadow-2xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <AgentAvatar agent={ag} nameFallback={item.agentName} size="sm" />
                          <div>
                            <div className="text-sm font-bold text-[#2E221B]">{item.agentName}</div>
                            <div className="text-[11px] text-[#8C7767]">
                              协议：{ag?.protocol.toUpperCase() ?? 'CLI'} · 共 {item.calls} 轮调用 · 累计耗时{' '}
                              {formatDurationCompact(item.durationMs)}
                            </div>
                          </div>
                        </div>
                        <div className="text-right font-mono">
                          <div className="text-base font-bold text-[#2E221B]">
                            {formatCompactTokens(item.totalTokens)}
                          </div>
                          <div className="text-[11px] text-[#2B7351]">
                            缓存命中{' '}
                            {item.inputTokens > 0
                              ? ((item.cachedTokens / item.inputTokens) * 100).toFixed(1)
                              : '0.0'}
                            %
                          </div>
                        </div>
                      </div>

                      <div className="mt-3 flex h-2.5 w-full overflow-hidden rounded-full bg-[#EFE7DC]">
                        <div
                          style={{ width: `${cachedPct}%` }}
                          className="h-full bg-[#3F8E68]"
                          title={`缓存命中: ${formatCompactTokens(item.cachedTokens)}`}
                        />
                        <div
                          style={{ width: `${freshPct}%` }}
                          className="h-full bg-[#E5A952]"
                          title={`新增输入: ${formatCompactTokens(Math.max(0, item.inputTokens - item.cachedTokens))}`}
                        />
                        <div
                          style={{ width: `${outPct}%` }}
                          className="h-full bg-[#E07A48]"
                          title={`输出生成: ${formatCompactTokens(item.outputTokens)}`}
                        />
                      </div>

                      <div className="mt-2 flex flex-wrap justify-between gap-2 text-[11px] text-[#7A6555]">
                        <span>
                          缓存复用 {formatCompactTokens(item.cachedTokens)} · 新增输入{' '}
                          {formatCompactTokens(Math.max(0, item.inputTokens - item.cachedTokens))} · 输出{' '}
                          {formatCompactTokens(item.outputTokens)}
                        </span>
                        <span>峰值速率 {item.peakTps.toFixed(1)} tok/s</span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {tab === 'requests' && (
            <div className="rounded-2xl border border-[#EAE0D3] bg-white p-4 shadow-2xs">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1 rounded-2xl border border-[#E6DBCD] bg-[#FAF5EC] p-1 text-[11px]">
                  {(
                    [
                      ['all', `全部 (${filteredRecords.length})`],
                      ['anomalies', `缓存异常 (${kpi.anomalyCount})`],
                      ['cache_cleared', `清零 (Cleared) (${kpi.clearedCount})`],
                      ['cache_dropped', `骤降 (Dropped) (${kpi.droppedCount})`],
                      ['cache_missed', `未命中 (Missed) (${kpi.missedCount})`],
                    ] as Array<[DiagFilterKey, string]>
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setDiagFilter(k)}
                      className={`rounded-xl px-2.5 py-1 font-medium transition ${
                        diagFilter === k
                          ? 'bg-white font-semibold text-[#C85A2B] shadow-2xs ring-1 ring-[#F0C8A8]'
                          : 'text-[#6E5B4D] hover:text-[#2E221B]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="relative w-64">
                  <Search className="pointer-events-none absolute top-2 left-3 h-3.5 w-3.5 text-[#9E8B7C]" />
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜索 CLI / 任务群 / 阶段…"
                    className="w-full rounded-xl border border-[#E2D6C7] bg-[#FAF6F0] py-1.5 pr-3 pl-8 text-xs text-[#2E221B] placeholder-[#9E8B7C] focus:border-[#E07A48] focus:bg-white focus:outline-none"
                  />
                </div>
              </div>

              {tableRecords.length === 0 ? (
                <div className="py-10 text-center text-xs text-[#8C7767]">
                  当前筛选条件下没有匹配的请求记录
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-[#EFE6D9] text-[11px] text-[#8C7767]">
                        <th className="pb-2.5 font-medium">时间</th>
                        <th className="pb-2.5 font-medium">CLI 来源</th>
                        <th className="pb-2.5 font-medium">任务群与阶段</th>
                        <th className="pb-2.5 font-medium">输入 / 缓存 / 输出</th>
                        <th className="pb-2.5 font-medium">缓存命中</th>
                        <th className="pb-2.5 font-medium">速率 / 耗时</th>
                        <th className="pb-2.5 font-medium">状态诊断</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F4ECE0]">
                      {tableRecords.slice(0, 200).map((rec: UsageRecordDetail) => {
                        const diag = DIAG_META[rec.diagnostic];
                        const dt = new Date(rec.createdAt);
                        const stamp = `${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
                          dt.getDate(),
                        ).padStart(2, '0')} ${dt.toLocaleTimeString('zh-CN', {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}`;
                        return (
                          <tr key={rec.id} className="hover:bg-[#FCF9F4]">
                            <td className="py-2.5 font-mono text-[11px] text-[#6E5B4D]">{stamp}</td>
                            <td className="py-2.5">
                              <span className="inline-flex items-center gap-1.5 rounded-lg border border-[#E6DBCD] bg-[#FAF6F0] px-2 py-0.5 text-[11px] font-semibold text-[#3A2B20]">
                                {rec.agentName}
                              </span>
                              {rec.modelId && (
                                <div className="mt-0.5 truncate font-mono text-[10px] text-[#8C7767]">
                                  {rec.modelId}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5">
                              <div className="max-w-56 truncate font-medium text-[#2E221B]">
                                {rec.roomTitle || rec.roomId}
                              </div>
                              <div className="text-[10px] text-[#8C7767]">
                                {PHASE_LABEL[rec.phase]} · {rec.exact ? '原生精确' : '字符估算'}
                              </div>
                            </td>
                            <td className="py-2.5 font-mono text-[11px] text-[#3A2B20]">
                              {formatCompactTokens(rec.inputTokens)} /{' '}
                              <span className="text-[#2B7351]">
                                {formatCompactTokens(rec.cachedInputTokens)}
                              </span>{' '}
                              / {formatCompactTokens(rec.outputTokens)}
                            </td>
                            <td className="py-2.5 font-mono text-[11px] font-semibold text-[#2B7351]">
                              {rec.cacheHitRate.toFixed(1)}%
                            </td>
                            <td className="py-2.5 font-mono text-[11px] text-[#5A483B]">
                              {rec.tokensPerSec.toFixed(1)}/s ·{' '}
                              {formatDurationCompact(rec.durationMs)}
                            </td>
                            <td className="py-2.5">
                              <span
                                title={diag.label}
                                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${diag.badgeClass}`}
                              >
                                {rec.diagnostic === 'ok' ? (
                                  <CheckCircle2 className="h-3 w-3" />
                                ) : (
                                  <AlertTriangle className="h-3 w-3" />
                                )}
                                {diag.short}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
