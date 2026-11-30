import type { MemoryCategory, MemoryEntry } from '@am/shared';
import { Brain, Pin, PinOff, Plus, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { api } from '../api';

interface Props {
  memories: MemoryEntry[];
  defaultWorkspaceDir: string;
  onClose: () => void;
  onRefresh: () => Promise<void>;
}

const CAT_META: Record<MemoryCategory, { label: string; color: string }> = {
  preference: { label: '团队偏好', color: 'bg-sky-500/15 text-sky-300' },
  architecture: { label: '架构约定', color: 'bg-violet-500/15 text-violet-300' },
  lesson: { label: '任务复盘', color: 'bg-emerald-500/15 text-emerald-300' },
  context: { label: '背景知识', color: 'bg-amber-500/15 text-amber-300' },
};

export function MemoryModal({ memories, defaultWorkspaceDir, onClose, onRefresh }: Props) {
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<MemoryCategory>('preference');
  const [scope, setScope] = useState<'global' | 'workspace'>('global');
  const [workspaceDir, setWorkspaceDir] = useState(defaultWorkspaceDir);
  const [pinned, setPinned] = useState(true);
  const [saving, setSaving] = useState(false);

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
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-700/60 bg-[#111520] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-white">
              <Brain className="h-4 w-4 text-violet-400" />
              跨任务长期记忆库 ({memories.length})
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              每个新任务群在协商与执行时会自动注入相关置顶与近期记忆；任务完成后也会自动沉淀复盘结论
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 新增长期记忆表单 */}
        <div className="space-y-2.5 border-b border-slate-800 bg-[#0d111a] px-6 py-4">
          <div className="grid gap-2 sm:grid-cols-3">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="记忆标题（如：代码风格偏好）"
              className="rounded-lg border border-slate-700 bg-[#141926] px-3 py-2 text-xs text-white placeholder-slate-500"
            />
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as MemoryCategory)}
              className="rounded-lg border border-slate-700 bg-[#141926] px-3 py-2 text-xs text-slate-200"
            >
              <option value="preference">团队偏好</option>
              <option value="architecture">架构约定</option>
              <option value="context">背景知识</option>
              <option value="lesson">任务复盘</option>
            </select>
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value as 'global' | 'workspace')}
              className="rounded-lg border border-slate-700 bg-[#141926] px-3 py-2 text-xs text-slate-200"
            >
              <option value="global">全局通用（所有任务群生效）</option>
              <option value="workspace">仅当前项目目录生效</option>
            </select>
          </div>

          {scope === 'workspace' && (
            <input
              value={workspaceDir}
              onChange={(e) => setWorkspaceDir(e.target.value)}
              placeholder="绑定的项目目录路径"
              className="w-full rounded-lg border border-slate-700 bg-[#141926] px-3 py-1.5 font-mono text-xs text-slate-200"
            />
          )}

          <div className="flex items-end gap-2">
            <textarea
              rows={2}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="写下希望每次拉群 AI 都能牢记的规范、技术栈约束或项目背景…"
              className="flex-1 resize-none rounded-lg border border-slate-700 bg-[#141926] px-3 py-2 text-xs text-white placeholder-slate-500"
            />
            <button
              onClick={() => setPinned((p) => !p)}
              title="置顶优先注入"
              className={`rounded-lg border px-2.5 py-2 text-xs ${
                pinned
                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                  : 'border-slate-700 text-slate-400'
              }`}
            >
              <Pin className="h-3.5 w-3.5" />
            </button>
            <button
              disabled={saving || !title.trim() || !content.trim()}
              onClick={() => void handleAdd()}
              className="flex items-center gap-1 rounded-lg bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" /> 保存记忆
            </button>
          </div>
        </div>

        {/* 记忆列表 */}
        <div className="flex-1 space-y-2.5 overflow-y-auto px-6 py-4">
          {memories.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 py-10 text-center text-xs text-slate-500">
              还没有长期记忆。你可以在上方手动录入项目习惯，或者完成一个任务群后系统会自动沉淀复盘。
            </div>
          ) : (
            memories.map((m) => (
              <div
                key={m.id}
                className="rounded-xl border border-slate-800 bg-[#151a27] p-3.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded px-1.5 py-0.5 text-[10px] ${CAT_META[m.category].color}`}>
                      {CAT_META[m.category].label}
                    </span>
                    <span className="font-semibold text-white">{m.title}</span>
                    {m.source === 'auto_room' && (
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                        自动复盘
                      </span>
                    )}
                    <span className="font-mono text-[10px] text-slate-500">
                      {m.workspaceDir === '__global__' ? '全局生效' : m.workspaceDir}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => void handleTogglePin(m)}
                      className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-amber-300"
                      title={m.pinned ? '取消置顶' : '置顶优先注入'}
                    >
                      {m.pinned ? (
                        <Pin className="h-3.5 w-3.5 text-amber-400" />
                      ) : (
                        <PinOff className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      onClick={() => void handleDelete(m.id)}
                      className="rounded p-1 text-slate-500 hover:bg-rose-500/15 hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <p className="mt-2 whitespace-pre-wrap leading-relaxed text-slate-300">{m.content}</p>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
