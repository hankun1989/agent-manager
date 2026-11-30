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

export function UsageSummaryCard({ usage, agentById, compact = false, title }: Props) {
  if (usage.totalCalls === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-[#DFD2C1] bg-white/80 p-4 text-center text-xs text-[#8C7767]">
        本任务尚无 CLI 调用记录，大家发言后会实时统计每位成员的用量
      </div>
    );
  }

  return (
    <div
      className={`overflow-hidden rounded-2xl border border-[#EAE0D3] bg-white shadow-[0_2px_10px_rgba(120,85,50,0.05)] ${
        compact ? 'p-3' : 'my-2 p-4'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BarChart3 className="h-4 w-4 text-[#D96B38]" />
          <span className="text-xs font-semibold text-[#2E221B]">
            {title ?? '本次任务 CLI 用量统计'}
          </span>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-[#7A6555]">
          <span className="flex items-center gap-1">
            <Cpu className="h-3 w-3 text-[#D96B38]" />
            {usage.totalCalls} 轮调用
          </span>
          <span className="flex items-center gap-1">
            <Clock className="h-3 w-3 text-[#35855E]" />
            {fmtDuration(usage.totalDurationMs)}
          </span>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-3 gap-2">
        <div className="rounded-xl border border-[#EFE4D6] bg-[#FCF8F2] px-2.5 py-2">
          <div className="text-[10px] text-[#8C7767]">总 Token</div>
          <div className="mt-0.5 font-mono text-sm font-bold text-[#2E221B]">
            {fmtTokens(usage.totalTokens)}
          </div>
        </div>
        <div className="rounded-xl border border-[#EFE4D6] bg-[#FCF8F2] px-2.5 py-2">
          <div className="text-[10px] text-[#8C7767]">输入 / 缓存</div>
          <div className="mt-0.5 font-mono text-xs font-semibold text-[#2E6FA3]">
            {fmtTokens(usage.totalInputTokens)}
            {usage.totalCachedInputTokens > 0 && (
              <span className="text-[10px] text-[#8C7767]">
                {' '}
                / {fmtTokens(usage.totalCachedInputTokens)}
              </span>
            )}
          </div>
        </div>
        <div className="rounded-xl border border-[#EFE4D6] bg-[#FCF8F2] px-2.5 py-2">
          <div className="text-[10px] text-[#8C7767]">输出</div>
          <div className="mt-0.5 font-mono text-xs font-semibold text-[#2F7A57]">
            {fmtTokens(usage.totalOutputTokens)}
          </div>
        </div>
      </div>

      <div className="mt-3 space-y-2.5">
        {usage.byAgent.map((item) => {
          const agent = agentById.get(item.agentId);
          const pct =
            usage.totalTokens > 0
              ? Math.max(4, Math.round((item.totalTokens / usage.totalTokens) * 100))
              : 0;
          const color = agent?.avatarColor ?? '#E07A48';

          return (
            <div key={item.agentId} className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex min-w-0 items-center gap-1.5">
                  <AgentAvatar agent={agent} nameFallback={item.agentName} size="xs" />
                  <span className="truncate font-medium text-[#2E221B]">{item.agentName}</span>
                  <span
                    className={`rounded px-1 py-0.5 text-[9px] font-medium ${
                      item.allExactTokens
                        ? 'bg-[#EAF8F1] text-[#2F7A57]'
                        : item.hasExactTokens
                          ? 'bg-[#EAF4FC] text-[#256699]'
                          : 'bg-[#F4ECE0] text-[#7A6555]'
                    }`}
                  >
                    {item.allExactTokens ? '原生精确' : item.hasExactTokens ? '混合统计' : '字符估算'}
                  </span>
                </div>
                <span className="shrink-0 font-mono text-[11px] text-[#5A483B]">
                  {fmtTokens(item.totalTokens)} · {item.calls}次 · {fmtDuration(item.durationMs)}
                </span>
              </div>

              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#F1E7D9]">
                <div
                  className="h-full rounded-full transition-all"
                  style={{ width: `${pct}%`, backgroundColor: color }}
                />
              </div>

              <div className="flex justify-between text-[10px] text-[#8C7767]">
                <span>
                  入 {fmtTokens(item.inputTokens)}
                  {item.cachedInputTokens > 0
                    ? `（新 ${fmtTokens(Math.max(0, item.inputTokens - item.cachedInputTokens))} + 缓存 ${fmtTokens(item.cachedInputTokens)}）`
                    : ''}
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
