import type { AgentConfig, UsageSummary } from '@am/shared';
import { BarChart3, Clock, Cpu } from 'lucide-react';

interface Props {
  usage: UsageSummary;
  agentById: Map<string, AgentConfig>;
  compact?: boolean;
  title?: string;
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function fmtDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${m}m ${rem}s`;
}

/**
 * CLI 用量统计卡片（用于任务完成群聊播报 & 右侧栏实时用量监测）
 * 严格区分 CLI 原生精确返回的 Token 与字符估算值，透明呈现调用轮数与耗时
 */
export function UsageSummaryCard({ usage, agentById, compact = false, title }: Props) {
  if (usage.totalCalls === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-800 p-4 text-center text-xs text-slate-500">
        本任务尚无 CLI 调用记录，开始协商或对话后会实时统计各成员用量
      </div>
    );
  }

  return (
    <div
      className={`overflow-hidden rounded-2xl border border-slate-700/70 bg-gradient-to-b from-[#141a29] to-[#0f131f] ${
        compact ? 'p-3' : 'my-2 p-4 shadow-lg'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BarChart3 className="h-4 w-4 text-cyan-400" />
          <span className="text-xs font-semibold text-white">
            {title ?? '本次任务 CLI 用量统计'}
          </span>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-slate-400">
          <span className="flex items-center gap-1">
            <Cpu className="h-3 w-3 text-indigo-400" />
            {usage.totalCalls} 轮调用
          </span>
          <span className="flex items-center gap-1">
            <Clock className="h-3 w-3 text-emerald-400" />
            {fmtDuration(usage.totalDurationMs)}
          </span>
        </div>
      </div>

      {/* 顶部总览指标 */}
      <div className="mt-3 grid grid-cols-3 gap-2">
        <div className="rounded-xl border border-slate-800 bg-[#0b0f19] px-2.5 py-2">
          <div className="text-[10px] text-slate-500">总 Token</div>
          <div className="mt-0.5 font-mono text-sm font-semibold text-white">
            {fmtTokens(usage.totalTokens)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-[#0b0f19] px-2.5 py-2">
          <div className="text-[10px] text-slate-500">输入 / 缓存</div>
          <div className="mt-0.5 font-mono text-xs font-medium text-sky-300">
            {fmtTokens(usage.totalInputTokens)}
            {usage.totalCachedInputTokens > 0 && (
              <span className="text-[10px] text-slate-400">
                {' '}
                / {fmtTokens(usage.totalCachedInputTokens)}
              </span>
            )}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-[#0b0f19] px-2.5 py-2">
          <div className="text-[10px] text-slate-500">输出</div>
          <div className="mt-0.5 font-mono text-xs font-medium text-emerald-300">
            {fmtTokens(usage.totalOutputTokens)}
          </div>
        </div>
      </div>

      {/* 分 CLI 明细与占比条 */}
      <div className="mt-3 space-y-2.5">
        {usage.byAgent.map((item) => {
          const agent = agentById.get(item.agentId);
          const pct = usage.totalTokens > 0 ? Math.max(4, Math.round((item.totalTokens / usage.totalTokens) * 100)) : 0;
          const color = agent?.avatarColor ?? '#6366f1';

          return (
            <div key={item.agentId} className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: color }}
                  />
                  <span className="truncate font-medium text-slate-200">{item.agentName}</span>
                  <span
                    className={`rounded px-1 py-0.5 text-[9px] ${
                      item.allExactTokens
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : item.hasExactTokens
                          ? 'bg-sky-500/15 text-sky-300'
                          : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {item.allExactTokens ? '原生精确' : item.hasExactTokens ? '混合统计' : '字符估算'}
                  </span>
                </div>
                <span className="shrink-0 font-mono text-[11px] text-slate-300">
                  {fmtTokens(item.totalTokens)} tok · {item.calls}次 · {fmtDuration(item.durationMs)}
                </span>
              </div>

              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800/90">
                <div
                  className="h-full rounded-full transition-all"
                  style={{ width: `${pct}%`, backgroundColor: color }}
                />
              </div>

              <div className="flex justify-between text-[10px] text-slate-500">
                <span>
                  入 {fmtTokens(item.inputTokens)}
                  {item.cachedInputTokens > 0 ? `（命中缓存 ${fmtTokens(item.cachedInputTokens)}）` : ''}
                  {' · '}出 {fmtTokens(item.outputTokens)}
                </span>
                <span>{pct}%</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
