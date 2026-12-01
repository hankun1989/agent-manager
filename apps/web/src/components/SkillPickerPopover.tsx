import type { SkillSummary } from '@am/shared';
import { Check, Search, Wand2 } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface Props {
  skills: SkillSummary[];
  selectedIds: string[];
  onToggleRoomSkill: (skillId: string) => void;
  onInsertInlineSkill?: (skillId: string) => void;
  onOpenManageModal: () => void;
}

/**
 * 聊天输入舱与房间工具栏专用的 Portal 技能挂载浮层（零裁切、支持常驻挂载与单条 $skill 插入）
 */
export function SkillPickerPopover({
  skills,
  selectedIds,
  onToggleRoomSkill,
  onInsertInlineSkill,
  onOpenManageModal,
}: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    placeUp: boolean;
    alignRight: boolean;
  }>({
    top: 0,
    left: 0,
    placeUp: true,
    alignRight: false,
  });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^\$/, '');
    const list = q
      ? skills.filter(
          (s) =>
            s.id.toLowerCase().includes(q) ||
            s.name.toLowerCase().includes(q) ||
            s.description.toLowerCase().includes(q),
        )
      : skills;
    // 已在本群启用的排在最前，方便一眼确认与开关
    return [...list].sort((a, b) => {
      const aOn = selectedSet.has(a.id) ? 0 : 1;
      const bOn = selectedSet.has(b.id) ? 0 : 1;
      if (aOn !== bOn) return aOn - bOn;
      return a.id.localeCompare(b.id);
    });
  }, [skills, query, selectedSet]);

  const computeCoords = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const popW = Math.min(340, window.innerWidth - 16);
    const popH = 380;
    const margin = 8;
    const placeUp = rect.top > popH || window.innerHeight - rect.bottom < rect.top;
    const top = placeUp ? Math.max(margin, rect.top - 6) : rect.bottom + 6;
    let left = rect.left;
    let alignRight = false;
    if (left + popW > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - popW - margin);
      alignRight = true;
    }
    setCoords({ top, left, placeUp, alignRight });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    computeCoords();
  }, [open, computeCoords]);

  useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onRelayout = () => computeCoords();

    document.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onRelayout);
    window.addEventListener('scroll', onRelayout, true);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onRelayout);
      window.removeEventListener('scroll', onRelayout, true);
    };
  }, [open, computeCoords]);

  const activeCount = selectedIds.length;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="为本任务群挂载跨 CLI 专业技能（Skills SOP），或在输入框插入 $skill 点名调用"
        className={`am-pressable flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-[8px] px-2 text-[11.5px] font-medium @[580px]/composer:px-2.5 ${
          activeCount > 0
            ? 'bg-am-accent-soft text-am-accent hover:opacity-90'
            : 'bg-am-subtle text-am-soft hover:bg-am-hover hover:text-am-ink'
        }`}
      >
        <Wand2 className="h-3 w-3" />
        <span className="am-tabular">
          {activeCount > 0 ? `技能 · ${activeCount}` : '技能'}
        </span>
      </button>

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            style={{
              position: 'fixed',
              top: coords.placeUp ? undefined : `${coords.top}px`,
              bottom: coords.placeUp ? `${window.innerHeight - coords.top}px` : undefined,
              left: `${coords.left}px`,
              width: `${Math.min(340, window.innerWidth - 16)}px`,
              transformOrigin: `${coords.placeUp ? 'bottom' : 'top'} ${coords.alignRight ? 'right' : 'left'}`,
            }}
            className="am-popover-enter z-[120] overflow-hidden rounded-2xl border border-am-border-strong bg-am-popover text-am-ink shadow-am-popover"
          >
            <div className="flex items-center justify-between border-b border-am-border px-3 py-2 text-[11px]">
              <span className="font-semibold text-am-ink">
                挂载专业技能 ({skills.length} 个可用)
              </span>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenManageModal();
                }}
                className="font-medium text-am-accent hover:underline"
              >
                技能库 / 安装 ↗
              </button>
            </div>

            <div className="border-b border-am-border p-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-am-muted" />
                <input
                  ref={searchInputRef}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索技能名、$slug 或适用场景…"
                  className="w-full rounded-lg border border-am-border-strong bg-am-subtle/70 py-1.5 pr-2.5 pl-7 text-xs text-am-ink placeholder-am-muted focus:border-am-accent focus:bg-am-surface focus:outline-none"
                />
              </div>
            </div>

            <div className="max-h-64 divide-y divide-am-border overflow-y-auto">
              {filtered.length === 0 ? (
                <div className="px-3 py-6 text-center text-xs text-am-muted">
                  未找到匹配的技能，可点击右上角「技能库 / 安装」新建或导入
                </div>
              ) : (
                filtered.map((sk) => {
                  const checked = selectedSet.has(sk.id);
                  return (
                    <div
                      key={sk.id}
                      className={`flex items-start gap-2.5 px-3 py-2 text-xs transition-colors duration-150 ${
                        checked ? 'bg-am-accent-soft/55' : 'hover:bg-am-subtle/70'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onToggleRoomSkill(sk.id)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[4px] border ${
                              checked
                                ? 'border-am-accent bg-am-accent text-white'
                                : 'border-am-border-strong bg-am-surface'
                            }`}
                          >
                            {checked && <Check className="h-2.5 w-2.5" />}
                          </span>
                          <span className="truncate font-semibold text-am-ink">{sk.name}</span>
                          <span className="shrink-0 font-mono text-[10px] text-am-muted">
                            ${sk.id}
                          </span>
                        </div>
                        <p className="mt-0.5 line-clamp-2 pl-5 text-[11px] leading-snug text-am-soft">
                          {sk.description}
                        </p>
                      </button>

                      {onInsertInlineSkill && (
                        <button
                          type="button"
                          onClick={() => {
                            onInsertInlineSkill(sk.id);
                            setOpen(false);
                          }}
                          title={`在输入框插入 $${sk.id}（仅单条消息点名生效）`}
                          className="shrink-0 rounded-md border border-am-border-strong bg-am-surface px-1.5 py-0.5 font-mono text-[10px] font-medium text-am-soft hover:bg-am-subtle hover:text-am-ink"
                        >
                          $插入
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            <div className="border-t border-am-border bg-am-sidebar px-3 py-1.5 text-[10.5px] text-am-muted">
              勾选 = 本群全员共享 SOP；点 <code className="font-mono">$插入</code> = 单条消息点名调用
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
