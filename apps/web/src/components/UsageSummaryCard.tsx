import type { AgentConfig, UsageSummary } from '@am/shared';
import { BarChart3, Clock, Cpu } from 'lucide-react';
import { AgentAvatar } from './AgentAvatar';

interface Props {
  usage: UsageSummary;
  agentById: Map<string, AgentConfig>;
  compact?: boolean;
  title?: string;
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function fmtDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${m}m ${rem}s`;
}

/** 窄栏专用紧凑耗时：满 1 分钟收敛为 Nm，确保与出入摘要稳稳落在一行不参差换行 */
function fmtDurationCompact(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.round(sec / 60);
  if (m >= 60) {
    const h = Math.floor(m / 60);
    const remM = m % 60;
    return `${h}h${remM > 0 ? `${remM}m` : ''}`;
  }
  return `${m}m`;
}

export function UsageSummaryCard({ usage, agentById, compact = false, title }: Props) {
  if (usage.totalCalls === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-am-border-strong bg-am-surface/60 p-4 text-center text-xs text-am-muted">
        本任务尚无 CLI 调用记录，大家发言后会实时统计每位成员的用量
      </div>
    );
  }

  // 若历史库中存在分桶记录导致 cached > input，避免计算出超过 100% 的失真命中率
  const hasValidCacheRate =
    usage.totalInputTokens > 0 &&
    usage.totalCachedInputTokens > 0 &&
    usage.totalCachedInputTokens <= usage.totalInputTokens;
  const cacheHitPct = hasValidCacheRate
    ? Math.round((usage.totalCachedInputTokens / usage.totalInputTokens) * 100)
    : null;

  return (
    <div
      className={`am-paper-card @container/usage overflow-hidden rounded-2xl ${
        compact ? 'p-3' : 'my-2 p-4'
      }`}
    >
      {/* 顶栏：标题与轮次耗时，窄宽自动柔和换行不裁词 */}
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <BarChart3 className="h-3.5 w-3.5 shrink-0 text-am-accent" />
          <span className="truncate text-[12px] font-semibold text-am-ink">
            {title ?? '本次任务 CLI 用量统计'}
          </span>
        </div>
        <div className="am-tabular flex shrink-0 items-center gap-2.5 whitespace-nowrap text-[10.5px] text-am-muted">
          <span className="inline-flex items-center gap-1">
            <Cpu className="h-3 w-3 text-am-accent" />
            {usage.totalCalls} 轮
          </span>
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3 w-3 text-am-ok" />
            {fmtDuration(usage.totalDurationMs)}
          </span>
        </div>
      </div>

      {/* 窄容器 KPI（< 340px 内宽，覆盖 240px–390px 右栏）：主数字置顶 + 无盒中盒两列分项 */}
      <div className="am-tabular mt-2.5 rounded-xl border border-am-border bg-am-subtle/55 px-3 py-2.5 @[340px]/usage:hidden">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[10.5px] font-medium text-am-muted">总 Token</span>
          {cacheHitPct !== null && (
            <span className="shrink-0 whitespace-nowrap rounded-md bg-am-ok-soft px-1.5 py-0.5 font-mono text-[10px] font-medium text-am-ok">
              缓存 {cacheHitPct}%
            </span>
          )}
        </div>
        <div className="mt-0.5 whitespace-nowrap font-mono text-[19px] leading-tight font-bold tracking-tight text-am-ink">
          {fmtTokens(usage.totalTokens)}
        </div>

        <div className="mt-2 grid grid-cols-2 gap-2 border-t border-am-border pt-2">
          <div className="min-w-0">
            <div className="text-[10px] text-am-muted">输入</div>
            <div className="mt-0.5 truncate font-mono text-[12px] font-semibold text-am-ink">
              {fmtTokens(usage.totalInputTokens)}
            </div>
          </div>
          <div className="min-w-0 border-l border-am-border pl-2.5">
            <div className="text-[10px] text-am-muted">输出</div>
            <div className="mt-0.5 truncate font-mono text-[12px] font-semibold text-am-ok">
              {fmtTokens(usage.totalOutputTokens)}
            </div>
          </div>
        </div>

        {usage.totalCachedInputTokens > 0 && (
          <div className="mt-2 flex items-center justify-between gap-2 border-t border-am-border pt-1.5 text-[10.5px]">
            <span className="text-am-muted">缓存读</span>
            <span className="whitespace-nowrap font-mono font-medium text-am-soft">
              {fmtTokens(usage.totalCachedInputTokens)}
            </span>
          </div>
        )}
      </div>

      {/* 宽容器 KPI（>= 340px 内宽，适用于宽右栏与中栏完结报告）：清爽三列分项，缓存独立副行 */}
      <div className="am-tabular mt-3 hidden grid-cols-3 gap-2 @[340px]/usage:grid">
        <div className="min-w-0 rounded-xl border border-am-border bg-am-subtle/60 px-3 py-2">
          <div className="text-[10.5px] text-am-muted">总 Token</div>
          <div className="mt-0.5 truncate font-mono text-[15px] font-bold text-am-ink">
            {fmtTokens(usage.totalTokens)}
          </div>
        </div>
        <div className="min-w-0 rounded-xl border border-am-border bg-am-subtle/60 px-3 py-2">
          <div className="flex items-center justify-between gap-1 text-[10.5px] text-am-muted">
            <span>输入</span>
            {cacheHitPct !== null && (
              <span className="font-mono text-[10px] font-medium text-am-ok">{cacheHitPct}% 缓存</span>
            )}
          </div>
          <div className="mt-0.5 truncate font-mono text-[13.5px] font-semibold text-am-ink">
            {fmtTokens(usage.totalInputTokens)}
          </div>
          {usage.totalCachedInputTokens > 0 && (
            <div className="mt-0.5 truncate font-mono text-[10px] text-am-muted">
              缓存读 {fmtTokens(usage.totalCachedInputTokens)}
            </div>
          )}
        </div>
        <div className="min-w-0 rounded-xl border border-am-border bg-am-subtle/60 px-3 py-2">
          <div className="text-[10.5px] text-am-muted">输出</div>
          <div className="mt-0.5 truncate font-mono text-[13.5px] font-semibold text-am-ok">
            {fmtTokens(usage.totalOutputTokens)}
          </div>
        </div>
      </div>

      {/* 成员明细列表 */}
      <div className="mt-3 space-y-3">
        {usage.byAgent.map((item) => {
          const agent = agentById.get(item.agentId);
          const rawPct =
            usage.totalTokens > 0 ? (item.totalTokens / usage.totalTokens) * 100 : 0;
          // 仅进度条保留 4% 最小可视长度，文字严格展示真实占比（极小份额显示 <1%）
          const barPct =
            usage.totalTokens > 0 ? Math.max(4, Math.min(100, Math.round(rawPct))) : 0;
          const pctLabel =
            rawPct > 0 && rawPct < 1 ? '<1%' : `${Math.round(rawPct)}%`;
          const color = agent?.avatarColor ?? '#CF5932';

          const precisionLabel = item.allExactTokens
            ? '原生精确'
            : item.hasExactTokens
              ? '混合统计'
              : '字符估算';
          const precisionDotColor = item.allExactTokens
            ? 'bg-am-ok'
            : item.hasExactTokens
              ? 'bg-am-warn'
              : 'bg-am-muted';
          const precisionPillTone = item.allExactTokens
            ? 'text-am-ok @[260px]/usage:bg-am-ok-soft'
            : item.hasExactTokens
              ? 'text-am-warn @[260px]/usage:bg-am-warn-soft'
              : 'text-am-muted @[260px]/usage:bg-am-subtle';

          // 兼容早期分桶历史记录（cached > input 时不输出误导性的「新 0」）
          const isLegacySplitBucket = item.cachedInputTokens > item.inputTokens;
          const freshInput = Math.max(0, item.inputTokens - item.cachedInputTokens);
          const detailTooltip =
            item.cachedInputTokens > 0
              ? isLegacySplitBucket
                ? `${item.agentName}（${precisionLabel}）· 未缓存输入 ${fmtTokens(item.inputTokens)} · 缓存读 ${fmtTokens(item.cachedInputTokens)} · 输出 ${fmtTokens(item.outputTokens)}`
                : `${item.agentName}（${precisionLabel}）· 总输入 ${fmtTokens(item.inputTokens)}（新 ${fmtTokens(freshInput)} + 缓存 ${fmtTokens(item.cachedInputTokens)}）· 输出 ${fmtTokens(item.outputTokens)}`
              : `${item.agentName}（${precisionLabel}）· 输入 ${fmtTokens(item.inputTokens)} · 输出 ${fmtTokens(item.outputTokens)}`;

          return (
            <div key={item.agentId} className="space-y-1.5">
              {/* 第一行：身份与成员主 Token（单节点胶囊 0fr↔1fr 丝滑折叠为圆点，拖拽变窄不再突然消失） */}
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 text-xs">
                <div
                  className="flex min-w-0 items-center gap-1.5"
                  title={`${item.agentName} · ${precisionLabel}`}
                >
                  <AgentAvatar agent={agent} nameFallback={item.agentName} size="xs" />
                  <span className="min-w-0 truncate text-[12.5px] font-medium text-am-ink">
                    {item.agentName}
                  </span>
                  <span
                    title={precisionLabel}
                    className={`inline-flex shrink-0 items-center rounded-full bg-transparent px-0 py-0 text-[9.5px] font-medium transition-[padding,background-color] duration-220 ease-[var(--am-ease-out)] motion-reduce:transition-none @[260px]/usage:px-1.5 @[260px]/usage:py-0.5 ${precisionPillTone}`}
                  >
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${precisionDotColor}`} />
                    <span className="grid grid-cols-[0fr] opacity-0 transition-[grid-template-columns,opacity,margin] duration-220 ease-[var(--am-ease-out)] motion-reduce:transition-none @[260px]/usage:ml-1 @[260px]/usage:grid-cols-[1fr] @[260px]/usage:opacity-100">
                      <span className="overflow-hidden whitespace-nowrap">{precisionLabel}</span>
                    </span>
                  </span>
                </div>

                <div className="am-tabular flex shrink-0 items-center whitespace-nowrap font-mono">
                  <span className="text-[12px] font-semibold text-am-ink">
                    {fmtTokens(item.totalTokens)}
                  </span>
                  <span className="grid grid-cols-[0fr] text-[11px] text-am-muted opacity-0 transition-[grid-template-columns,opacity,margin] duration-220 ease-[var(--am-ease-out)] motion-reduce:transition-none @[340px]/usage:ml-1.5 @[340px]/usage:grid-cols-[1fr] @[340px]/usage:opacity-100">
                    <span className="overflow-hidden whitespace-nowrap">
                      · {item.calls}次 · {fmtDuration(item.durationMs)}
                    </span>
                  </span>
                </div>
              </div>

              {/* 第二行：进度条 + 右对齐真实占比 */}
              <div className="flex items-center gap-2">
                <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-am-subtle">
                  <div
                    className="h-full rounded-full transition-[width] duration-300"
                    style={{ width: `${barPct}%`, backgroundColor: color }}
                  />
                </div>
                <span className="am-tabular w-7 shrink-0 text-right font-mono text-[10.5px] font-medium text-am-muted">
                  {pctLabel}
                </span>
              </div>

              {/* 第三行（窄容器）：左侧次数耗时，右侧简洁出入摘要，完整拆分悬停可见 */}
              <div
                title={detailTooltip}
                className="am-tabular flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px] text-am-muted @[340px]/usage:hidden"
              >
                <span className="whitespace-nowrap">
                  {item.calls}次 · {fmtDurationCompact(item.durationMs)}
                </span>
                <span className="whitespace-nowrap font-mono">
                  入 {fmtTokens(item.inputTokens)} · 出 {fmtTokens(item.outputTokens)}
                </span>
              </div>

              {/* 第三行（宽容器）：独立不折断的分项标签 */}
              <div
                title={detailTooltip}
                className="am-tabular hidden flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[10.5px] text-am-muted @[340px]/usage:flex"
              >
                {isLegacySplitBucket ? (
                  <>
                    <span className="whitespace-nowrap">未缓存 {fmtTokens(item.inputTokens)}</span>
                    <span className="whitespace-nowrap text-am-ok">
                      缓存读 {fmtTokens(item.cachedInputTokens)}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="whitespace-nowrap">入 {fmtTokens(item.inputTokens)}</span>
                    {item.cachedInputTokens > 0 && (
                      <span className="whitespace-nowrap">
                        新 {fmtTokens(freshInput)} · 缓 {fmtTokens(item.cachedInputTokens)}
                      </span>
                    )}
                  </>
                )}
                <span className="whitespace-nowrap">出 {fmtTokens(item.outputTokens)}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
