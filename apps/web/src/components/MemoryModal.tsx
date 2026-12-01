import type { MemoryCategory, MemoryEntry } from '@am/shared';
import { Brain, Pin, PinOff, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { toast } from './Toaster';

interface Props {
  memories: MemoryEntry[];
  defaultWorkspaceDir: string;
  onClose: () => void;
  onRefresh: () => Promise<void>;
}

const CAT_META: Record<MemoryCategory, { label: string; color: string }> = {
  preference: {
    label: '家庭/团队偏好',
    color: 'bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300',
  },
  architecture: {
    label: '架构约定',
    color: 'bg-violet-50 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300',
  },
  lesson: {
    label: '任务复盘',
    color: 'bg-am-ok-soft text-am-ok',
  },
  context: {
    label: '背景知识',
    color: 'bg-am-warn-soft text-am-warn',
  },
};

export function MemoryModal({ memories, defaultWorkspaceDir, onClose, onRefresh }: Props) {
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<MemoryCategory>('preference');
  const [scope, setScope] = useState<'global' | 'workspace'>('global');
  const [workspaceDir, setWorkspaceDir] = useState(defaultWorkspaceDir === '/' ? '' : defaultWorkspaceDir);
  const [pinned, setPinned] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleAdd = async () => {
    if (!title.trim() || !content.trim()) return;
    setSaving(true);
    try {
      await api.createMemory({
        workspaceDir: scope === 'global' ? '__global__' : workspaceDir.trim() || '__global__',
        category,
        title: title.trim(),
        content: content.trim(),
        pinned,
      });
      setTitle('');
      setContent('');
      await onRefresh();
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePin = async (m: MemoryEntry) => {
    await api.updateMemory(m.id, { pinned: !m.pinned });
    await onRefresh();
  };

  const handleDelete = async (id: string) => {
    await api.deleteMemory(id);
    await onRefresh();
    toast.info('已移除该条长期记忆');
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="am-modal-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-am-backdrop backdrop-blur-xs p-4"
    >
      <div className="am-modal-panel-enter flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-am-border-strong bg-am-popover shadow-am-popover">
        <div className="flex items-center justify-between border-b border-am-border bg-am-sidebar px-6 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-am-ink">
              <Brain className="h-4 w-4 text-am-accent" />
              跨任务长期记忆本 ({memories.length})
            </h2>
            <p className="mt-0.5 text-xs text-am-muted">
              绑定 Git 项目时自动与 Codex / Antigravity / T3 互通唯一的{' '}
              <code className="rounded bg-am-surface px-1 font-mono text-[11px] text-am-ink">docs/memory/STATE.md</code>
              （零重复存储）；也可在建群或群底栏随时切换「不同步记忆」
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-1.5 text-am-muted hover:bg-am-subtle hover:text-am-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-2.5 border-b border-am-border bg-am-subtle/60 px-6 py-4">
          <div className="grid gap-2 sm:grid-cols-3">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="记忆标题（如：面向孩子的画风与语气偏好）"
              className="rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 text-xs text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
            />
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as MemoryCategory)}
              className="rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 text-xs text-am-ink"
            >
              <option value="preference">家庭/团队偏好</option>
              <option value="architecture">架构约定</option>
              <option value="context">背景知识</option>
              <option value="lesson">任务复盘</option>
            </select>
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value as 'global' | 'workspace')}
              className="rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 text-xs text-am-ink"
            >
              <option value="global">全局通用（所有任务群生效）</option>
              <option value="workspace">仅指定项目目录生效</option>
            </select>
          </div>

          {scope === 'workspace' && (
            <input
              value={workspaceDir}
              onChange={(e) => setWorkspaceDir(e.target.value)}
              placeholder="绑定的项目目录路径"
              className="w-full rounded-xl border border-am-border-strong bg-am-surface px-3 py-1.5 font-mono text-xs text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
            />
          )}

          <div className="flex items-end gap-2">
            <textarea
              rows={2}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="写下希望每次拉群小伙伴都能牢记的习惯、规范或项目背景…"
              className="flex-1 resize-none rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 text-xs text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setPinned((p) => !p)}
              title="置顶优先注入"
              className={`rounded-xl border px-2.5 py-2 text-xs ${
                pinned
                  ? 'border-am-warn/35 bg-am-warn-soft text-am-warn'
                  : 'border-am-border-strong bg-am-surface text-am-muted'
              }`}
            >
              <Pin className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={saving || !title.trim() || !content.trim()}
              onClick={() => void handleAdd()}
              className="am-btn-primary flex items-center gap-1 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" /> 记下来
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-2.5 overflow-y-auto px-6 py-4">
          {memories.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-am-border-strong bg-am-surface/60 py-10 text-center text-xs text-am-muted">
              记忆本还是空的。可以在上方记下你的偏好，或完成一个任务群后系统会自动帮你记录复盘。
            </div>
          ) : (
            memories.map((m) => (
              <div
                key={m.id}
                className="am-paper-card rounded-2xl p-3.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${CAT_META[m.category].color}`}>
                      {CAT_META[m.category].label}
                    </span>
                    <span className="font-semibold text-am-ink">{m.title}</span>
                    {m.source === 'auto_room' && (
                      <span className="rounded-md bg-am-subtle px-1.5 py-0.5 text-[10px] text-am-muted">
                        自动复盘
                      </span>
                    )}
                    <span className="font-mono text-[10px] text-am-muted">
                      {m.workspaceDir === '__global__' ? '全局生效' : m.workspaceDir}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void handleTogglePin(m)}
                      className="rounded-lg p-1 text-am-muted hover:bg-am-subtle hover:text-am-ink"
                      title={m.pinned ? '取消置顶' : '置顶优先注入'}
                    >
                      {m.pinned ? (
                        <Pin className="h-3.5 w-3.5 text-am-warn" />
                      ) : (
                        <PinOff className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(m.id)}
                      className="rounded-lg p-1 text-am-muted hover:bg-am-danger-soft hover:text-am-danger"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <p className="mt-2 whitespace-pre-wrap leading-relaxed text-am-soft">{m.content}</p>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
