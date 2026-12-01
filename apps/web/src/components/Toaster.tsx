import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type ToastTone = 'success' | 'error' | 'info' | 'warn';

export interface ToastItem {
  id: string;
  tone: ToastTone;
  title: string;
  description?: string;
  durationMs: number;
  entered?: boolean;
  leaving?: boolean;
}

export interface ConfirmOptions {
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'warn' | 'primary';
}

interface PendingConfirm extends ConfirmOptions {
  resolve: (ok: boolean) => void;
}

type ToastListener = (item: Omit<ToastItem, 'id' | 'entered' | 'leaving'>) => void;
type ConfirmListener = (req: PendingConfirm) => void;

let toastListener: ToastListener | null = null;
let confirmListener: ConfirmListener | null = null;
let seq = 0;

function emitToast(tone: ToastTone, title: string, description?: string, durationMs = 3200) {
  if (!toastListener) return;
  toastListener({ tone, title, description, durationMs });
}

/**
 * 全局轻量非阻塞提示 API（零外部依赖，Sonner 风格物理堆叠）
 */
export const toast = {
  success: (title: string, description?: string, durationMs = 2800) =>
    emitToast('success', title, description, durationMs),
  error: (title: string, description?: string, durationMs = 4600) =>
    emitToast('error', title, description, durationMs),
  info: (title: string, description?: string, durationMs = 2800) =>
    emitToast('info', title, description, durationMs),
  warn: (title: string, description?: string, durationMs = 3800) =>
    emitToast('warn', title, description, durationMs),
};

/**
 * 原生 macOS 质感非阻塞确认弹窗（全面替代原生阻塞式 window.confirm）
 */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  if (!confirmListener) {
    return Promise.resolve(window.confirm(options.description ? `${options.title}\n\n${options.description}` : options.title));
  }
  return new Promise<boolean>((resolve) => {
    confirmListener?.({ ...options, resolve });
  });
}

const MAX_VISIBLE_TOASTS = 3;
const CARD_HEIGHT_EST = 62;
const EXPANDED_GAP = 8;

/**
 * 挂载在应用根节点的堆叠式轻提示与确认弹窗容器
 * 遵循 Emil Kowalski (Sonner) 曲线：400ms cubic-bezier(0.23, 1, 0.32, 1)，悬停扇形展开并暂停倒计时
 */
export function Toaster() {
  const [items, setItems] = useState<ToastItem[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);

  const hoveredRef = useRef(false);
  hoveredRef.current = expanded;
  const timersRef = useRef<Map<string, number>>(new Map());
  const confirmBtnRef = useRef<HTMLButtonElement>(null);

  const dismissToast = useCallback((id: string) => {
    const existingTimer = timersRef.current.get(id);
    if (existingTimer) {
      window.clearTimeout(existingTimer);
      timersRef.current.delete(id);
    }
    setItems((prev) => prev.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    window.setTimeout(() => {
      setItems((prev) => prev.filter((t) => t.id !== id));
    }, 220);
  }, []);

  const scheduleDismiss = useCallback(
    (id: string, durationMs: number) => {
      const prev = timersRef.current.get(id);
      if (prev) window.clearTimeout(prev);
      const timer = window.setTimeout(() => {
        if (hoveredRef.current) {
          scheduleDismiss(id, 1400);
          return;
        }
        dismissToast(id);
      }, durationMs);
      timersRef.current.set(id, timer);
    },
    [dismissToast],
  );

  useEffect(() => {
    toastListener = (payload) => {
      seq += 1;
      const id = `am_toast_${Date.now()}_${seq}`;
      const nextItem: ToastItem = { id, entered: false, ...payload };
      setItems((prev) => [nextItem, ...prev].slice(0, 5));
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          setItems((prev) => prev.map((t) => (t.id === id ? { ...t, entered: true } : t)));
        });
      });
      scheduleDismiss(id, payload.durationMs);
    };
    confirmListener = (req) => {
      setPendingConfirm((prev) => {
        if (prev) prev.resolve(false);
        return req;
      });
    };
    return () => {
      toastListener = null;
      confirmListener = null;
      for (const t of timersRef.current.values()) {
        window.clearTimeout(t);
      }
      timersRef.current.clear();
    };
  }, [scheduleDismiss]);

  const settleConfirm = useCallback((ok: boolean) => {
    setPendingConfirm((prev) => {
      if (prev) prev.resolve(ok);
      return null;
    });
  }, []);

  useEffect(() => {
    if (!pendingConfirm) return;
    const raf = window.requestAnimationFrame(() => {
      confirmBtnRef.current?.focus();
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        settleConfirm(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [pendingConfirm, settleConfirm]);

  if (typeof document === 'undefined') return null;

  const visibleItems = items.slice(0, MAX_VISIBLE_TOASTS);

  return createPortal(
    <>
      {/* 右下角 Sonner 风格物理堆叠轻提示 */}
      {visibleItems.length > 0 && (
        <section
          aria-label="系统通知"
          onMouseEnter={() => setExpanded(true)}
          onMouseLeave={() => setExpanded(false)}
          className="pointer-events-none fixed right-4 bottom-4 z-[180] flex w-[340px] max-w-[calc(100vw-2rem)] flex-col items-end"
          style={{
            height: expanded
              ? `${visibleItems.length * (CARD_HEIGHT_EST + EXPANDED_GAP)}px`
              : `${CARD_HEIGHT_EST + (visibleItems.length - 1) * 10}px`,
            transition: 'height 320ms var(--am-ease-out)',
          }}
        >
          {visibleItems.map((item, idx) => {
            const yOffset = expanded
              ? -(idx * (CARD_HEIGHT_EST + EXPANDED_GAP))
              : -(idx * 10);
            const scale = expanded ? 1 : 1 - idx * 0.045;
            const notEnteredYet = item.entered === false && !item.leaving;
            const opacity =
              item.leaving || notEnteredYet
                ? 0
                : idx >= MAX_VISIBLE_TOASTS
                  ? 0
                  : 1 - (expanded ? 0 : idx * 0.14);

            return (
              <div
                key={item.id}
                role="status"
                aria-live="polite"
                style={{
                  zIndex: MAX_VISIBLE_TOASTS - idx,
                  opacity,
                  transform: item.leaving
                    ? 'translate3d(0, 10px, 0) scale(0.96)'
                    : notEnteredYet
                      ? 'translate3d(0, 14px, 0) scale(0.96)'
                      : `translate3d(0, ${yOffset}px, 0) scale(${scale})`,
                  transition:
                    'transform 380ms var(--am-ease-out), opacity 220ms var(--am-ease-out)',
                }}
                className="am-toast-card pointer-events-auto absolute right-0 bottom-0 flex w-full items-start gap-2.5 rounded-[13px] border border-am-border-strong bg-am-popover px-3.5 py-2.5 text-xs text-am-ink shadow-am-popover"
              >
                <span className="mt-0.5 shrink-0">
                  {item.tone === 'success' && <CheckCircle2 className="h-4 w-4 text-am-ok" />}
                  {item.tone === 'error' && <XCircle className="h-4 w-4 text-am-danger" />}
                  {item.tone === 'warn' && <AlertTriangle className="h-4 w-4 text-am-warn" />}
                  {item.tone === 'info' && <Info className="h-4 w-4 text-am-accent" />}
                </span>

                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12.5px] font-semibold leading-snug text-am-ink">
                    {item.title}
                  </div>
                  {item.description && (
                    <div className="mt-0.5 line-clamp-2 text-[11.5px] leading-relaxed text-am-soft">
                      {item.description}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => dismissToast(item.id)}
                  aria-label="关闭通知"
                  className="shrink-0 rounded-[6px] p-1 text-am-muted transition-colors duration-150 hover:bg-am-subtle hover:text-am-ink"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </section>
      )}

      {/* 原生 macOS Sheet 风格非阻塞确认对话框 */}
      {pendingConfirm && (
        <div
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) settleConfirm(false);
          }}
          className="am-modal-backdrop-enter fixed inset-0 z-[170] flex items-center justify-center bg-am-backdrop p-4 backdrop-blur-xs"
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="am-confirm-title"
            className="am-modal-panel-enter w-full max-w-[400px] overflow-hidden rounded-2xl border border-am-border-strong bg-am-popover p-5 text-am-ink shadow-am-popover"
          >
            <div className="flex items-start gap-3">
              <div
                className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] ${
                  pendingConfirm.tone === 'danger'
                    ? 'bg-am-danger-soft text-am-danger'
                    : pendingConfirm.tone === 'warn'
                      ? 'bg-am-warn-soft text-am-warn'
                      : 'bg-am-accent-soft text-am-accent'
                }`}
              >
                <AlertTriangle className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1">
                <h3
                  id="am-confirm-title"
                  className="text-[14px] font-semibold leading-snug text-am-ink"
                >
                  {pendingConfirm.title}
                </h3>
                {pendingConfirm.description && (
                  <p className="mt-1.5 text-[12.5px] leading-relaxed text-am-soft">
                    {pendingConfirm.description}
                  </p>
                )}
              </div>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => settleConfirm(false)}
                className="am-pressable h-8 rounded-[9px] border border-am-border-strong bg-am-surface px-3.5 text-xs font-medium text-am-soft hover:bg-am-subtle hover:text-am-ink"
              >
                {pendingConfirm.cancelLabel ?? '取消'}
              </button>
              <button
                ref={confirmBtnRef}
                type="button"
                onClick={() => settleConfirm(true)}
                className={
                  pendingConfirm.tone === 'danger'
                    ? 'am-pressable h-8 rounded-[9px] bg-am-danger px-3.5 text-xs font-semibold text-white shadow-2xs hover:opacity-92'
                    : pendingConfirm.tone === 'warn'
                      ? 'am-pressable h-8 rounded-[9px] bg-am-warn px-3.5 text-xs font-semibold text-white shadow-2xs hover:opacity-92'
                      : 'am-btn-primary h-8 rounded-[9px] px-3.5 text-xs font-semibold'
                }
              >
                {pendingConfirm.confirmLabel ?? '确认'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>,
    document.body,
  );
}
