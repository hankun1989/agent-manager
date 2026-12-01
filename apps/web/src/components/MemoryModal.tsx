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
  preference: { label: '家庭/团队偏好', color: 'bg-[#EAF4FC] text-[#256699]' },
  architecture: { label: '架构约定', color: 'bg-[#F2EEFF] text-[#6C5CE7]' },
  lesson: { label: '任务复盘', color: 'bg-[#EAF8F1] text-[#2F7A57]' },
  context: { label: '背景知识', color: 'bg-[#FEF5E2] text-[#B86A14]' },
};

export function MemoryModal({ memories, defaultWorkspaceDir, onClose, onRefresh }: Props) {
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<MemoryCategory>('preference');
  const [scope, setScope] = useState<'global' | 'workspace'>('global');
  const [workspaceDir, setWorkspaceDir] = useState(defaultWorkspaceDir === '/' ? '' : defaultWorkspaceDir);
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2F241D]/35 backdrop-blur-xs p-4">
      <div className="flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-3xl border border-[#E6DBCD] bg-[#FCF9F4] shadow-[0_24px_60px_rgba(80,55,30,0.18)]">
        <div className="flex items-center justify-between border-b border-[#EAE0D3] bg-[#F5EFE5] px-6 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-[#2E221B]">
              <Brain className="h-4 w-4 text-[#7C5CE0]" />
              跨任务长期记忆本 ({memories.length})
            </h2>
            <p className="mt-0.5 text-xs text-[#7A6555]">
              绑定 Git 项目时自动与 Codex / Antigravity / T3 互通唯一的{' '}
              <code className="rounded bg-white/80 px-1 font-mono text-[11px]">docs/memory/STATE.md</code>
              （零重复存储）；也可在建群或群底栏随时切换「不同步记忆」
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-xl p-1.5 text-[#7A6555] hover:bg-[#EAE0D3] hover:text-[#2E221B]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-2.5 border-b border-[#EAE0D3] bg-[#FAF4EB] px-6 py-4">
          <div className="grid gap-2 sm:grid-cols-3">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="记忆标题（如：面向孩子的画风与语气偏好）"
              className="rounded-xl border border-[#E2D6C7] bg-white px-3 py-2 text-xs text-[#2E221B] placeholder-[#A59283]"
            />
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as MemoryCategory)}
              className="rounded-xl border border-[#E2D6C7] bg-white px-3 py-2 text-xs text-[#3A2B20]"
            >
              <option value="preference">家庭/团队偏好</option>
              <option value="architecture">架构约定</option>
              <option value="context">背景知识</option>
              <option value="lesson">任务复盘</option>
            </select>
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value as 'global' | 'workspace')}
              className="rounded-xl border border-[#E2D6C7] bg-white px-3 py-2 text-xs text-[#3A2B20]"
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
              className="w-full rounded-xl border border-[#E2D6C7] bg-white px-3 py-1.5 font-mono text-xs text-[#3A2B20]"
            />
          )}

          <div className="flex items-end gap-2">
            <textarea
              rows={2}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="写下希望每次拉群小伙伴都能牢记的习惯、规范或项目背景…"
              className="flex-1 resize-none rounded-xl border border-[#E2D6C7] bg-white px-3 py-2 text-xs text-[#2E221B] placeholder-[#A59283]"
            />
            <button
              onClick={() => setPinned((p) => !p)}
              title="置顶优先注入"
              className={`rounded-xl border px-2.5 py-2 text-xs ${
                pinned
                  ? 'border-[#F2C98A] bg-[#FEF5E2] text-[#B86A14]'
                  : 'border-[#E2D6C7] bg-white text-[#8C7767]'
              }`}
            >
              <Pin className="h-3.5 w-3.5" />
            </button>
            <button
              disabled={saving || !title.trim() || !content.trim()}
              onClick={() => void handleAdd()}
              className="flex items-center gap-1 rounded-xl bg-gradient-to-r from-[#E07A48] to-[#D16434] px-4 py-2 text-xs font-semibold text-white shadow-sm hover:opacity-95 disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" /> 记下来
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-2.5 overflow-y-auto px-6 py-4">
          {memories.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#DFD2C1] bg-white py-10 text-center text-xs text-[#8C7767]">
              记忆本还是空的。可以在上方记下你的偏好，或完成一个任务群后系统会自动帮你记录复盘。
            </div>
          ) : (
            memories.map((m) => (
              <div
                key={m.id}
                className="rounded-2xl border border-[#EAE0D3] bg-white p-3.5 text-xs shadow-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${CAT_META[m.category].color}`}>
                      {CAT_META[m.category].label}
                    </span>
                    <span className="font-semibold text-[#2E221B]">{m.title}</span>
                    {m.source === 'auto_room' && (
                      <span className="rounded-md bg-[#F4ECE0] px-1.5 py-0.5 text-[10px] text-[#7A6555]">
                        自动复盘
                      </span>
                    )}
                    <span className="font-mono text-[10px] text-[#9E8B7C]">
                      {m.workspaceDir === '__global__' ? '全局生效' : m.workspaceDir}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => void handleTogglePin(m)}
                      className="rounded-lg p-1 text-[#8C7767] hover:bg-[#F4ECE0]"
                      title={m.pinned ? '取消置顶' : '置顶优先注入'}
                    >
                      {m.pinned ? (
                        <Pin className="h-3.5 w-3.5 text-[#D9822B]" />
                      ) : (
                        <PinOff className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      onClick={() => void handleDelete(m.id)}
                      className="rounded-lg p-1 text-[#9E8B7C] hover:bg-[#FFF2F2] hover:text-[#C94B4B]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <p className="mt-2 whitespace-pre-wrap leading-relaxed text-[#5A483B]">{m.content}</p>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
