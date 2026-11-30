import type { AgentConfig, CreateRoomInput } from '@am/shared';
import { FolderOpen, GitBranch, Rocket, Users, X } from 'lucide-react';
import { useState } from 'react';
import { AgentAvatar } from './AgentAvatar';

interface Props {
  agents: AgentConfig[];
  defaultWorkspaceDir: string;
  onClose: () => void;
  onCreate: (input: CreateRoomInput) => Promise<void>;
}

export function CreateRoomModal({ agents, defaultWorkspaceDir, onClose, onCreate }: Props) {
  const visibleAgents = agents.filter((a) => a.enabled);
  const [title, setTitle] = useState('');
  const [objective, setObjective] = useState('');
  const [workspaceDir, setWorkspaceDir] = useState(defaultWorkspaceDir === '/' ? '' : defaultWorkspaceDir);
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
      setError('请至少邀请 1 位已启用的 CLI 成员入座');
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2F241D]/35 backdrop-blur-xs p-4">
      <div className="w-full max-w-2xl overflow-hidden rounded-3xl border border-[#E6DBCD] bg-[#FCF9F4] shadow-[0_24px_60px_rgba(80,55,30,0.18)]">
        <div className="flex items-center justify-between border-b border-[#EAE0D3] bg-[#F5EFE5] px-6 py-4">
          <div className="flex items-center gap-2 text-base font-semibold text-[#2E221B]">
            <Users className="h-4 w-4 text-[#D96B38]" />
            拉一个新协作群 · 大家坐下来商量
          </div>
          <button
            onClick={onClose}
            className="rounded-xl p-1.5 text-[#7A6555] hover:bg-[#EAE0D3] hover:text-[#2E221B]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-6 py-5">
          {error && (
            <div className="rounded-2xl border border-[#F3C2C2] bg-[#FFF2F2] px-3.5 py-2 text-xs text-[#B83B3B]">
              {error}
            </div>
          )}

          <label className="block space-y-1.5 text-xs">
            <span className="font-semibold text-[#4A3A2E]">这次想一起做什么？ *</span>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：做一个孩子喜欢的趣味识字小游戏 / 重构博客搜索模块"
              className="w-full rounded-2xl border border-[#E2D6C7] bg-white px-3.5 py-2.5 text-sm text-[#2E221B] placeholder-[#A59283] focus:border-[#E07A48] focus:outline-none"
            />
          </label>

          <label className="block space-y-1.5 text-xs">
            <span className="font-semibold text-[#4A3A2E]">详细想法与目标（大家会据此自荐角色并分工）*</span>
            <textarea
              rows={4}
              value={objective}
              onChange={(e) => setObjective(e.target.value)}
              placeholder="把你的目标、面向人群、技术偏好或验收标准告诉大家。建群后大家会先在群里商量谁干哪一环，等你点头拍板再开干。"
              className="w-full resize-none rounded-2xl border border-[#E2D6C7] bg-white px-3.5 py-2.5 text-sm text-[#2E221B] placeholder-[#A59283] focus:border-[#E07A48] focus:outline-none"
            />
          </label>

          <div className="space-y-2 text-xs">
            <span className="flex items-center gap-1.5 font-semibold text-[#4A3A2E]">
              <FolderOpen className="h-3.5 w-3.5 text-[#8A7565]" />
              绑定本地项目文件夹（可选，纯策划/脑暴可留空）
            </span>
            <div className="flex gap-2">
              <input
                value={workspaceDir}
                onChange={(e) => setWorkspaceDir(e.target.value)}
                placeholder="例如：/Users/yourname/Projects/my-app（留空则纯方案协作）"
                className="flex-1 rounded-2xl border border-[#E2D6C7] bg-white px-3.5 py-2 font-mono text-xs text-[#3A2B20] placeholder-[#A59283] focus:border-[#E07A48] focus:outline-none"
              />
              {window.amDesktop?.isElectron && (
                <button
                  type="button"
                  onClick={() => void handlePickDir()}
                  className="rounded-2xl border border-[#DFD2C1] bg-[#F5EFE6] px-3.5 py-2 text-xs font-medium text-[#4A3A2E] hover:bg-[#EBE1D3]"
                >
                  选择目录
                </button>
              )}
            </div>
            {workspaceDir.trim() && (
              <label className="flex cursor-pointer items-center gap-2 rounded-2xl border border-[#E6DBCD] bg-[#FAF4EB] px-3 py-2 text-[11px] text-[#5A483B]">
                <input
                  type="checkbox"
                  checked={useWorktree}
                  onChange={(e) => setUseWorktree(e.target.checked)}
                />
                <GitBranch className="h-3.5 w-3.5 text-[#35855E]" />
                <span>
                  开启独立 <strong>Git Worktree 隔离</strong>（自动切出隔离分支，完结后可在右侧 Diff 预览并一键合并）
                </span>
              </label>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-[#4A3A2E]">
                邀请进群的小伙伴（已选 {selectedIds.length} 位）
              </span>
              {selectedIds.length > 0 && (
                <div className="flex items-center gap-1.5">
                  <span className="text-[#7A6555]">方案整理员：</span>
                  <select
                    value={facilitatorId}
                    onChange={(e) => setFacilitatorId(e.target.value)}
                    className="rounded-xl border border-[#E2D6C7] bg-white px-2.5 py-1 text-xs text-[#3A2B20]"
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
              <div className="rounded-2xl border border-dashed border-[#E6B88A] bg-[#FFF7ED] p-4 text-xs text-[#A8591C]">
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
                      className={`flex items-start gap-3 rounded-2xl border p-3 text-left transition ${
                        active
                          ? 'border-[#E07A48] bg-[#FFF4EB] ring-2 ring-[#E07A48]/20'
                          : 'border-[#EAE0D3] bg-white hover:border-[#D9C9B6]'
                      }`}
                    >
                      <AgentAvatar agent={a} size="md" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-semibold text-[#2E221B]">{a.name}</span>
                          <span className="rounded-md bg-[#F4ECE0] px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[#7A6555]">
                            {a.protocol}
                          </span>
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-[11px] text-[#6E5B4D]">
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

        <div className="flex items-center justify-end gap-2 border-t border-[#EAE0D3] bg-[#F5EFE5] px-6 py-3.5">
          <button
            onClick={onClose}
            className="rounded-2xl border border-[#DFD2C1] bg-white px-4 py-2 text-xs font-medium text-[#5A483B] hover:bg-[#FAF5EC]"
          >
            取消
          </button>
          <button
            onClick={() => void handleSubmit()}
            disabled={submitting || visibleAgents.length === 0}
            className="flex items-center gap-1.5 rounded-2xl bg-gradient-to-r from-[#E07A48] to-[#D16434] px-5 py-2 text-xs font-semibold text-white shadow-md shadow-[#E07A48]/25 hover:opacity-95 disabled:opacity-50"
          >
            <Rocket className="h-3.5 w-3.5" />
            {submitting ? '正在拉群…' : '建群并召集大家商量分工'}
          </button>
        </div>
      </div>
    </div>
  );
}
