import type { AgentConfig, CreateRoomInput } from '@am/shared';
import { FolderOpen, GitBranch, Rocket, Users, X } from 'lucide-react';
import { useState } from 'react';

interface Props {
  agents: AgentConfig[];
  defaultWorkspaceDir: string;
  onClose: () => void;
  onCreate: (input: CreateRoomInput) => Promise<void>;
}

export function CreateRoomModal({ agents, defaultWorkspaceDir, onClose, onCreate }: Props) {
  // 仅显示未隐藏（enabled=true）的 CLI 成员
  const visibleAgents = agents.filter((a) => a.enabled);
  const [title, setTitle] = useState('');
  const [objective, setObjective] = useState('');
  const [workspaceDir, setWorkspaceDir] = useState(defaultWorkspaceDir);
  const [useWorktree, setUseWorktree] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    visibleAgents.slice(0, Math.min(3, visibleAgents.length)).map((a) => a.id),
  );
  const [facilitatorId, setFacilitatorId] = useState<string>(visibleAgents[0]?.id ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handlePickDir = async () => {
    const picked = await window.amDesktop?.pickDirectory();
    if (picked) setWorkspaceDir(picked);
  };

  const toggleMember = (id: string) => {
    setSelectedIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      if (!next.includes(facilitatorId)) {
        setFacilitatorId(next[0] ?? '');
      }
      return next;
    });
  };

  const handleSubmit = async () => {
    if (!title.trim() || !objective.trim()) {
      setError('请填写任务标题和具体需求');
      return;
    }
    if (selectedIds.length === 0) {
      setError('请至少拉取 1 位已启用的 CLI 成员进群');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await onCreate({
        title: title.trim(),
        objective: objective.trim(),
        workspaceDir: workspaceDir.trim(),
        useWorktree: useWorktree && Boolean(workspaceDir.trim()),
        memberIds: selectedIds,
        facilitatorId: facilitatorId || selectedIds[0],
        autoStartNegotiation: true,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-700/60 bg-[#111520] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div className="flex items-center gap-2 text-base font-semibold text-white">
            <Users className="h-4 w-4 text-indigo-400" />
            新建项目工作群
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-6 py-5">
          {error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <label className="block space-y-1.5 text-xs">
            <span className="font-medium text-slate-300">任务标题 *</span>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：给我的博客增加全文搜索功能 / 调研 2026 多智能体架构方案"
              className="w-full rounded-xl border border-slate-700 bg-[#0d111a] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
          </label>

          <label className="block space-y-1.5 text-xs">
            <span className="font-medium text-slate-300">详细需求说明（群成员将据此自荐角色与分工）*</span>
            <textarea
              rows={4}
              value={objective}
              onChange={(e) => setObjective(e.target.value)}
              placeholder="描述你想完成什么、技术栈偏好、验收标准等。建群后大家会先在群里商量谁干哪一环，再交给你拍板。"
              className="w-full resize-none rounded-xl border border-slate-700 bg-[#0d111a] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
          </label>

          <div className="space-y-2 text-xs">
            <span className="flex items-center gap-1.5 font-medium text-slate-300">
              <FolderOpen className="h-3.5 w-3.5 text-slate-400" />
              绑定本地工作目录（可选，留空则为纯方案/文档协作模式）
            </span>
            <div className="flex gap-2">
              <input
                value={workspaceDir}
                onChange={(e) => setWorkspaceDir(e.target.value)}
                placeholder="/path/to/your/project"
                className="flex-1 rounded-xl border border-slate-700 bg-[#0d111a] px-3.5 py-2 font-mono text-xs text-slate-200 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
              />
              {window.amDesktop?.isElectron && (
                <button
                  type="button"
                  onClick={() => void handlePickDir()}
                  className="rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-slate-200 hover:bg-slate-700"
                >
                  选择目录
                </button>
              )}
            </div>
            {workspaceDir.trim() && (
              <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-800 bg-[#0d111a]/80 px-3 py-2 text-[11px] text-slate-300">
                <input
                  type="checkbox"
                  checked={useWorktree}
                  onChange={(e) => setUseWorktree(e.target.checked)}
                />
                <GitBranch className="h-3.5 w-3.5 text-emerald-400" />
                <span>
                  开启独立 <strong>Git Worktree 隔离</strong>（自动切出隔离分支干活，完结后可在右侧 Diff 预览并一键合并回主分支）
                </span>
              </label>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-300">
                召集进群的 CLI 成员（已选 {selectedIds.length} 位，仅展示未隐藏成员）
              </span>
              {selectedIds.length > 0 && (
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-400">草案汇总员：</span>
                  <select
                    value={facilitatorId}
                    onChange={(e) => setFacilitatorId(e.target.value)}
                    className="rounded-lg border border-slate-700 bg-[#0d111a] px-2 py-1 text-xs text-slate-200"
                  >
                    {visibleAgents
                      .filter((a) => selectedIds.includes(a.id))
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                  </select>
                </div>
              )}
            </div>

            {visibleAgents.length === 0 ? (
              <div className="rounded-xl border border-dashed border-amber-500/40 bg-amber-500/5 p-4 text-xs text-amber-300">
                当前没有启用的 CLI 成员。请先打开「管理本机 CLI」启用或添加至少一个工具。
              </div>
            ) : (
              <div className="grid gap-2.5 sm:grid-cols-2">
                {visibleAgents.map((a) => {
                  const active = selectedIds.includes(a.id);
                  return (
                    <button
                      type="button"
                      key={a.id}
                      onClick={() => toggleMember(a.id)}
                      className={`flex items-start gap-3 rounded-xl border p-3 text-left transition ${
                        active
                          ? 'border-indigo-500/70 bg-indigo-500/12 ring-1 ring-indigo-500/30'
                          : 'border-slate-800 bg-[#151a27] hover:border-slate-700'
                      }`}
                    >
                      <div
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[11px] font-bold text-white"
                        style={{ backgroundColor: a.avatarColor }}
                      >
                        {a.icon}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-medium text-white">{a.name}</span>
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-400">
                            {a.protocol}
                          </span>
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-[11px] text-slate-400">
                          {a.capabilities.summary}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-800 bg-[#0d111a] px-6 py-3.5">
          <button
            onClick={onClose}
            className="rounded-xl border border-slate-700 px-4 py-2 text-xs text-slate-300 hover:bg-slate-800"
          >
            取消
          </button>
          <button
            onClick={() => void handleSubmit()}
            disabled={submitting || visibleAgents.length === 0}
            className="flex items-center gap-1.5 rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white shadow-lg shadow-indigo-500/20 hover:bg-indigo-500 disabled:opacity-50"
          >
            <Rocket className="h-3.5 w-3.5" />
            {submitting ? '正在拉群…' : '建群并召集大家商量分工'}
          </button>
        </div>
      </div>
    </div>
  );
}
