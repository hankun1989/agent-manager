import type { AgentModelCatalog, ModelOptionItem } from '@am/shared';
import { Check, ChevronDown, Cpu, Loader2, RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
  acp: 'ACP',
  cli: 'CLI',
  cache: '本机',
  config: '配置',
  preset: '推荐',
};

/**
 * 阳光书房纸面风模型选择器（Portal 顶层视口自适应定位，彻底消除窄边栏与 overflow-hidden 裁切）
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
  const [activeIndex, setActiveIndex] = useState(0);
  const [customDraft, setCustomDraft] = useState('');
  const [coords, setCoords] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 280,
  });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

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

  const updatePosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const popW = Math.min(288, window.innerWidth - 20);
    const estH = 316;
    let left = align === 'right' ? rect.right - popW : rect.left;
    left = Math.max(10, Math.min(left, window.innerWidth - popW - 10));

    const preferUp =
      placement === 'up' ||
      (rect.bottom + estH > window.innerHeight - 10 && rect.top > estH + 12);
    const top = preferUp ? Math.max(10, rect.top - 6) : rect.bottom + 6;
    setCoords({ top, left, width: popW });
  }, [align, placement]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    if (agentId) {
      void fetchCatalog(false);
    }
    const raf = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        popoverRef.current &&
        !popoverRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onViewportChange = () => updatePosition();
    document.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [open, agentId, fetchCatalog, updatePosition]);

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

  // 键盘上下键索引：0 表示顶部「跟随默认」，1..N 对应 filteredModels
  useEffect(() => {
    setActiveIndex(query.trim() && filteredModels.length > 0 ? 1 : 0);
  }, [query, filteredModels.length]);

  const displayButtonText = useMemo(() => {
    if (cleanVal) {
      return matchedOption ? matchedOption.label : cleanVal;
    }
    if (catalog?.nativeDefaultModel && inheritLabel.includes('本机')) {
      return `${inheritLabel} (${catalog.nativeDefaultModel})`;
    }
    return inheritLabel;
  }, [cleanVal, matchedOption, catalog?.nativeDefaultModel, inheritLabel]);

  const closeAndRestoreFocus = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  const applyCustom = () => {
    const trimmed = customDraft.trim();
    if (!trimmed) return;
    onChange(trimmed, catalog?.models.find((m) => m.id === trimmed));
    setCustomDraft('');
    closeAndRestoreFocus();
  };

  const isUp = useMemo(() => {
    const btn = triggerRef.current;
    if (!btn) return placement === 'up';
    const rect = btn.getBoundingClientRect();
    return (
      placement === 'up' ||
      (rect.bottom + 316 > window.innerHeight - 10 && rect.top > 328)
    );
  }, [placement, open]);

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className={variant === 'field' ? 'relative w-full' : 'relative inline-block max-w-full'}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className={
          variant === 'field'
            ? 'flex w-full items-center justify-between gap-2 rounded-[10px] border border-am-border-strong bg-am-surface px-3 py-2 text-left text-[13px] text-am-ink shadow-2xs transition-colors duration-150 hover:bg-am-subtle focus:border-am-accent focus:outline-none'
            : `am-pressable inline-flex max-w-full items-center gap-1 rounded-[8px] border px-2 py-0.5 text-[11px] font-medium ${
                cleanVal
                  ? 'border-am-accent/35 bg-am-accent-soft text-am-accent'
                  : 'border-am-border bg-am-subtle text-am-soft hover:border-am-border-strong hover:bg-am-surface hover:text-am-ink'
              }`
        }
      >
        <span className="flex min-w-0 items-center gap-1.5 truncate">
          <Cpu className="h-3 w-3 shrink-0 text-am-accent" />
          <span className="truncate">{displayButtonText}</span>
        </span>
        <ChevronDown className="h-3 w-3 shrink-0 text-am-muted" />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              left: `${coords.left}px`,
              top: isUp ? undefined : `${coords.top}px`,
              bottom: isUp ? `${window.innerHeight - coords.top}px` : undefined,
              width: `${coords.width}px`,
              transformOrigin: `${isUp ? 'bottom' : 'top'} ${align === 'right' ? 'right' : 'left'}`,
            }}
            className="am-popover-enter z-[120] overflow-hidden rounded-2xl border border-am-border-strong bg-am-popover text-left shadow-am-popover"
          >
            {/* 顶部搜索与刷新栏 */}
            <div className="border-b border-am-border bg-am-subtle/60 p-2">
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute top-2 left-2.5 h-3 w-3 text-am-muted" />
                  <input
                    ref={searchInputRef}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      const total = 1 + filteredModels.length;
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        setActiveIndex((prev) => (prev + 1) % total);
                      } else if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        setActiveIndex((prev) => (prev - 1 + total) % total);
                      } else if (e.key === 'Enter') {
                        e.preventDefault();
                        if (activeIndex === 0) {
                          onChange(undefined, undefined);
                          closeAndRestoreFocus();
                        } else {
                          const target = filteredModels[activeIndex - 1];
                          if (target) {
                            onChange(target.id, target);
                            closeAndRestoreFocus();
                          } else if (query.trim()) {
                            onChange(query.trim(), undefined);
                            setQuery('');
                            closeAndRestoreFocus();
                          }
                        }
                      }
                    }}
                    placeholder="搜索模型（↑↓ 选择，回车确认）…"
                    className="w-full rounded-[8px] border border-am-border bg-am-surface py-1 pr-2 pl-7 text-xs text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
                  />
                </div>
                {agentId && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void fetchCatalog(true)}
                    title="重新探测本机模型列表"
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[8px] border border-am-border bg-am-surface text-am-soft hover:border-am-accent hover:text-am-accent"
                  >
                    <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                  </button>
                )}
              </div>
              {catalog?.sourceLabel && (
                <div className="mt-1 flex items-center justify-between px-0.5 text-[10px] text-am-muted">
                  <span>{catalog.sourceLabel}</span>
                  {loading && (
                    <span className="inline-flex items-center gap-1 text-am-accent">
                      <Loader2 className="h-2.5 w-2.5 animate-spin" /> 探测中
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* 可选模型列表 */}
            <div className="max-h-56 overflow-y-auto p-1.5" role="listbox">
              <button
                type="button"
                onMouseEnter={() => setActiveIndex(0)}
                onClick={() => {
                  onChange(undefined, undefined);
                  closeAndRestoreFocus();
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-[10px] px-2.5 py-1.5 text-left text-xs transition-colors duration-150 ${
                  !cleanVal
                    ? 'bg-am-selected font-semibold text-am-ink'
                    : activeIndex === 0
                      ? 'bg-am-subtle text-am-ink'
                      : 'text-am-ink hover:bg-am-subtle'
                }`}
              >
                <div className="min-w-0">
                  <div className="truncate">{inheritLabel}</div>
                  {catalog?.nativeDefaultModel && (
                    <div className="truncate font-mono text-[10px] font-normal text-am-muted">
                      本机默认: {catalog.nativeDefaultModel}
                    </div>
                  )}
                </div>
                {!cleanVal && <Check className="h-3.5 w-3.5 shrink-0 text-am-ok" />}
              </button>

              {filteredModels.map((m, idx) => {
                const selected = cleanVal === m.id;
                const highlighted = activeIndex === idx + 1;
                const maxEff = m.efforts?.[m.efforts.length - 1];
                return (
                  <button
                    key={m.id}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx + 1)}
                    onClick={() => {
                      onChange(m.id, m);
                      closeAndRestoreFocus();
                    }}
                    className={`mt-0.5 flex w-full items-center justify-between gap-2 rounded-[10px] px-2.5 py-1.5 text-left text-xs transition-colors duration-150 ${
                      selected
                        ? 'bg-am-selected font-semibold text-am-ink'
                        : highlighted
                          ? 'bg-am-subtle text-am-ink'
                          : 'text-am-ink hover:bg-am-subtle'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium">{m.label}</span>
                        <span className="shrink-0 rounded bg-am-subtle px-1 py-0.2 text-[9px] text-am-muted">
                          {SOURCE_BADGE[m.source]}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 font-mono text-[10px] font-normal text-am-muted">
                        <span className="truncate">{m.id}</span>
                        {maxEff && <span>· {maxEff}</span>}
                      </div>
                    </div>
                    {selected && <Check className="h-3.5 w-3.5 shrink-0 text-am-ok" />}
                  </button>
                );
              })}

              {!loading && filteredModels.length === 0 && query.trim() && (
                <div className="py-3 text-center text-[11px] text-am-muted">
                  未找到匹配模型，可在下方直接输入 ID
                </div>
              )}
            </div>

            {/* 底部手动输入任意自定义模型 ID */}
            <div className="flex items-center gap-1.5 border-t border-am-border bg-am-subtle/60 p-2">
              <input
                value={customDraft}
                onChange={(e) => setCustomDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    applyCustom();
                  }
                }}
                placeholder="或手动输入模型 ID…"
                className="min-w-0 flex-1 rounded-[8px] border border-am-border bg-am-surface px-2.5 py-1 font-mono text-[11px] text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
              />
              <button
                type="button"
                disabled={!customDraft.trim()}
                onClick={applyCustom}
                className="am-btn-primary shrink-0 rounded-[8px] px-2.5 py-1 text-[11px] font-semibold disabled:opacity-40"
              >
                选用
              </button>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
