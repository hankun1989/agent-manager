import type { AgentModelCatalog, ModelOptionItem } from '@am/shared';
import { Check, ChevronDown, Cpu, Loader2, RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';

const clientCatalogCache = new Map<string, AgentModelCatalog>();

export function getCachedAgentCatalog(agentId?: string): AgentModelCatalog | undefined {
  if (!agentId) return undefined;
  return clientCatalogCache.get(agentId);
}

interface Props {
  /** 已注册成员 ID；新建尚未保存的成员可不传，此时提供手输与常见预设 */
  agentId?: string;
  /** 当前显式选中的模型 ID；空字符串或 undefined 表示跟随默认 */
  value?: string;
  onChange: (nextModelId: string | undefined, matchedOption?: ModelOptionItem) => void;
  /** 未显式指定时展示的默认文案，如 "跟随本机默认" 或 "跟随花名册 (gpt-6.2-sol)" */
  inheritLabel?: string;
  variant?: 'field' | 'compact';
  align?: 'left' | 'right';
  /** 下拉框展开方向：底部输入舱使用 up 向上弹出防止被窗口底边裁切 */
  placement?: 'down' | 'up';
  onCatalogLoaded?: (catalog: AgentModelCatalog) => void;
}

const SOURCE_BADGE: Record<ModelOptionItem['source'], string> = {
  acp: 'ACP 实时',
  cli: '本机列表',
  cache: '本地缓存',
  config: '本机配置',
  preset: '推荐',
};

/**
 * 温暖明亮客厅风统一模型选择器（按需懒拉取本机模型目录，未点开时 0 请求开销）
 */
export function ModelPicker({
  agentId,
  value,
  onChange,
  inheritLabel = '跟随默认',
  variant = 'compact',
  align = 'left',
  placement = 'down',
  onCatalogLoaded,
}: Props) {
  const [open, setOpen] = useState(false);
  const [catalog, setCatalog] = useState<AgentModelCatalog | undefined>(() =>
    agentId ? clientCatalogCache.get(agentId) : undefined,
  );
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [customDraft, setCustomDraft] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);

  const fetchCatalog = useCallback(
    async (force = false) => {
      if (!agentId) return;
      if (!force) {
        const cached = clientCatalogCache.get(agentId);
        if (cached) {
          setCatalog(cached);
          onCatalogLoaded?.(cached);
          return;
        }
      }
      setLoading(true);
      try {
        const { catalog: res } = await api.getAgentModels(agentId, force);
        clientCatalogCache.set(agentId, res);
        setCatalog(res);
        onCatalogLoaded?.(res);
      } catch {
        // 保持优雅降级，允许手动输入
      } finally {
        setLoading(false);
      }
    },
    [agentId, onCatalogLoaded],
  );

  // 编辑页 field 形态挂载时静默读取一次缓存/本机配置以展示「当前默认模型」
  useEffect(() => {
    if (variant === 'field' && agentId) {
      void fetchCatalog(false);
    }
  }, [variant, agentId, fetchCatalog]);

  useEffect(() => {
    if (!open) return;
    if (agentId) {
      void fetchCatalog(false);
    }
    const onDocDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, agentId, fetchCatalog]);

  const cleanVal = value?.trim() || undefined;
  const matchedOption = useMemo(
    () => catalog?.models.find((m) => m.id === cleanVal),
    [catalog, cleanVal],
  );

  const filteredModels = useMemo(() => {
    const list = catalog?.models ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (m) => m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q),
    );
  }, [catalog, query]);

  const displayButtonText = useMemo(() => {
    if (cleanVal) {
      return matchedOption ? matchedOption.label : cleanVal;
    }
    if (catalog?.nativeDefaultModel && inheritLabel.includes('本机')) {
      return `${inheritLabel} (${catalog.nativeDefaultModel})`;
    }
    return inheritLabel;
  }, [cleanVal, matchedOption, catalog?.nativeDefaultModel, inheritLabel]);

  const applyCustom = () => {
    const trimmed = customDraft.trim();
    if (!trimmed) return;
    onChange(trimmed, catalog?.models.find((m) => m.id === trimmed));
    setCustomDraft('');
    setOpen(false);
  };

  return (
    <div
      ref={rootRef}
      onClick={(e) => e.stopPropagation()}
      className={variant === 'field' ? 'relative w-full' : 'relative inline-block max-w-full'}
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className={
          variant === 'field'
            ? 'flex w-full items-center justify-between gap-2 rounded-xl border border-[#E2D6C7] bg-white px-3 py-2 text-left text-sm text-[#2E221B] transition hover:border-[#D5C3AE] focus:border-[#E07A48] focus:outline-none'
            : `inline-flex max-w-full items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-medium transition ${
                cleanVal
                  ? 'border-[#E5B899] bg-[#FFF4EB] text-[#B85021]'
                  : 'border-[#E6DBCD] bg-[#FAF6F0] text-[#5A483B] hover:border-[#E07A48] hover:bg-[#FFF6EE] hover:text-[#C85A2B]'
              }`
        }
      >
        <span className="flex min-w-0 items-center gap-1.5 truncate">
          <Cpu className="h-3 w-3 shrink-0 text-[#D96B38]" />
          <span className="truncate">{displayButtonText}</span>
        </span>
        <ChevronDown className="h-3 w-3 shrink-0 text-[#8C7767]" />
      </button>

      {open && (
        <div
          className={`absolute z-50 w-72 overflow-hidden rounded-2xl border border-[#E2D4C3] bg-[#FCF9F4] text-left shadow-[0_16px_42px_rgba(75,48,25,0.20)] ${
            align === 'right' ? 'right-0' : 'left-0'
          } ${placement === 'up' ? 'bottom-full mb-1.5' : 'top-full mt-1.5'}`}
        >
          {/* 顶部搜索与刷新栏 */}
          <div className="border-b border-[#EAE0D3] bg-[#F5EFE5] p-2">
            <div className="flex items-center gap-1.5">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-2 left-2.5 h-3 w-3 text-[#9E8B7C]" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索可选模型…"
                  className="w-full rounded-lg border border-[#E2D6C7] bg-white py-1 pr-2 pl-7 text-xs text-[#2E221B] placeholder-[#9E8B7C] focus:border-[#E07A48] focus:outline-none"
                />
              </div>
              {agentId && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void fetchCatalog(true)}
                  title="重新探测本机模型列表"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-[#E2D6C7] bg-white text-[#6E5B4D] hover:border-[#E07A48] hover:text-[#C85A2B]"
                >
                  <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                </button>
              )}
            </div>
            {catalog?.sourceLabel && (
              <div className="mt-1 flex items-center justify-between px-0.5 text-[10px] text-[#8C7767]">
                <span>来源：{catalog.sourceLabel}</span>
                {loading && (
                  <span className="inline-flex items-center gap-1 text-[#C85A2B]">
                    <Loader2 className="h-2.5 w-2.5 animate-spin" /> 读取中
                  </span>
                )}
              </div>
            )}
          </div>

          {/* 可选模型列表 */}
          <div className="max-h-56 overflow-y-auto p-1.5">
            <button
              type="button"
              onClick={() => {
                onChange(undefined, undefined);
                setOpen(false);
              }}
              className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition ${
                !cleanVal
                  ? 'bg-[#FFF0E3] font-semibold text-[#C85A2B]'
                  : 'text-[#3A2B20] hover:bg-[#F3ECE1]'
              }`}
            >
              <div className="min-w-0">
                <div className="truncate">{inheritLabel}</div>
                {catalog?.nativeDefaultModel && (
                  <div className="truncate font-mono text-[10px] font-normal text-[#8C7767]">
                    本机默认: {catalog.nativeDefaultModel}
                  </div>
                )}
              </div>
              {!cleanVal && <Check className="h-3.5 w-3.5 shrink-0 text-[#C85A2B]" />}
            </button>

            {filteredModels.map((m) => {
              const selected = cleanVal === m.id;
              const maxEff = m.efforts?.[m.efforts.length - 1];
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    onChange(m.id, m);
                    setOpen(false);
                  }}
                  className={`mt-0.5 flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs transition ${
                    selected
                      ? 'bg-[#FFF0E3] font-semibold text-[#C85A2B]'
                      : 'text-[#2E221B] hover:bg-[#F3ECE1]'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium">{m.label}</span>
                      <span className="shrink-0 rounded bg-[#EFE6D9] px-1 py-0.2 text-[9px] text-[#7A6555]">
                        {SOURCE_BADGE[m.source]}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 font-mono text-[10px] font-normal text-[#8C7767]">
                      <span className="truncate">{m.id}</span>
                      {maxEff && <span>· 最高 {maxEff}</span>}
                    </div>
                  </div>
                  {selected && <Check className="h-3.5 w-3.5 shrink-0 text-[#C85A2B]" />}
                </button>
              );
            })}

            {!loading && filteredModels.length === 0 && query.trim() && (
              <div className="py-3 text-center text-[11px] text-[#8C7767]">
                未匹配到模型，可在下方直接输入自定义 ID
              </div>
            )}
          </div>

          {/* 底部手动输入任意自定义模型 ID */}
          <div className="flex items-center gap-1.5 border-t border-[#EAE0D3] bg-[#F5EFE5] p-2">
            <input
              value={customDraft}
              onChange={(e) => setCustomDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  applyCustom();
                }
              }}
              placeholder="或输入自定义模型 ID…"
              className="min-w-0 flex-1 rounded-lg border border-[#E2D6C7] bg-white px-2.5 py-1 font-mono text-[11px] text-[#2E221B] placeholder-[#9E8B7C] focus:border-[#E07A48] focus:outline-none"
            />
            <button
              type="button"
              disabled={!customDraft.trim()}
              onClick={applyCustom}
              className="shrink-0 rounded-lg bg-[#E07A48] px-2.5 py-1 text-[11px] font-semibold text-white hover:opacity-95 disabled:opacity-40"
            >
              选用
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
