import type {
  AgentConfig,
  AttachmentItem,
  CreateRoomInput,
  ReasoningEffort,
  RoomMemberModelChoice,
  SkillSummary,
} from '@am/shared';
import {
  Brain,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Link2,
  Paperclip,
  Rocket,
  Upload,
  Users,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { processDataTransfer, processFileList } from '../attachments';
import { AgentAvatar } from './AgentAvatar';
import { AttachmentList } from './AttachmentList';
import { ModelPicker } from './ModelPicker';
import { SkillPickerPopover } from './SkillPickerPopover';
import { toast } from './Toaster';

interface Props {
  agents: AgentConfig[];
  skills?: SkillSummary[];
  defaultWorkspaceDir: string;
  recentWorkspaces?: string[];
  onOpenSkillsModal?: () => void;
  onClose: () => void;
  onCreate: (input: CreateRoomInput) => Promise<void>;
}

/** 默认优先挑选 Antigravity 作为出方案主控，其次回退首位成员 */
function pickDefaultPlannerId(pool: AgentConfig[]): string {
  const agy = pool.find(
    (a) => a.slug.toLowerCase() === 'antigravity' || a.name.toLowerCase().includes('antigravity'),
  );
  return agy?.id ?? pool[0]?.id ?? '';
}

export function CreateRoomModal({
  agents,
  skills = [],
  defaultWorkspaceDir,
  recentWorkspaces = [],
  onOpenSkillsModal,
  onClose,
  onCreate,
}: Props) {
  const visibleAgents = agents.filter((a) => a.enabled);
  const [title, setTitle] = useState('');
  const [objective, setObjective] = useState('');
  const [workspaceDir, setWorkspaceDir] = useState(defaultWorkspaceDir === '/' ? '' : defaultWorkspaceDir);
  const [useWorktree, setUseWorktree] = useState(false);
  const [syncMemory, setSyncMemory] = useState(true);
  const [fastNegotiation, setFastNegotiation] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('am.create.negotiationMode') === 'fast';
    } catch {
      return false;
    }
  });
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>([]);
  const [executionEffort, setExecutionEffort] = useState<ReasoningEffort>('auto');
  const [memberModels, setMemberModels] = useState<Record<string, RoomMemberModelChoice>>({});
  const [attachments, setAttachments] = useState<AttachmentItem[]>([]);
  const [showPathInput, setShowPathInput] = useState(false);
  const [pathDraft, setPathDraft] = useState('');
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>(() => {
    const healthy = visibleAgents.filter((a) => a.healthStatus !== 'error');
    const pool = healthy.length > 0 ? healthy : visibleAgents;
    return pool.slice(0, Math.min(3, pool.length)).map((a) => a.id);
  });
  const [facilitatorId, setFacilitatorId] = useState<string>(() => {
    const healthy = visibleAgents.filter((a) => a.healthStatus !== 'error');
    const pool = (healthy.length > 0 ? healthy : visibleAgents).slice(0, 3);
    return pickDefaultPlannerId(pool);
  });
  const plannerManualRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handlePickDir = async () => {
    const picked = await window.amDesktop?.pickDirectory();
    if (picked) setWorkspaceDir(picked);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setDragging(false);
    setUploading(true);
    setError('');
    try {
      const added = await processDataTransfer('new_room', e.dataTransfer);
      if (added.length > 0) setAttachments((prev) => [...prev, ...added]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  };

  const handleSelectFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    setError('');
    try {
      const list = Array.from(files).map((file) => ({
        file,
        relativePath: file.webkitRelativePath || undefined,
      }));
      const added = await processFileList('new_room', list);
      setAttachments((prev) => [...prev, ...added]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  };

  const handleAddPathRef = async () => {
    const paths = pathDraft
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    if (paths.length === 0) return;
    setUploading(true);
    setError('');
    try {
      const res = await api.referencePaths(paths);
      setAttachments((prev) => [...prev, ...res.attachments]);
      setPathDraft('');
      setShowPathInput(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  };

  const toggleMember = (id: string) => {
    setSelectedIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      const nextAgents = visibleAgents.filter((a) => next.includes(a.id));
      if (!next.includes(facilitatorId) || !plannerManualRef.current) {
        setFacilitatorId(pickDefaultPlannerId(nextAgents));
      }
      return next;
    });
  };

  const toggleFastNegotiation = (checked: boolean) => {
    setFastNegotiation(checked);
    try {
      window.localStorage.setItem('am.create.negotiationMode', checked ? 'fast' : 'roundtable');
    } catch {
      // ignore
    }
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
      const filteredMemberModels: Record<string, RoomMemberModelChoice> = {};
      for (const id of selectedIds) {
        const ch = memberModels[id];
        if (ch?.modelId?.trim()) {
          filteredMemberModels[id] = { modelId: ch.modelId.trim() };
        }
      }
      await onCreate({
        title: title.trim(),
        objective: objective.trim(),
        workspaceDir: workspaceDir.trim(),
        useWorktree: useWorktree && Boolean(workspaceDir.trim()),
        syncMemory,
        negotiationMode: fastNegotiation ? 'fast' : 'roundtable',
        skillIds: selectedSkillIds.length > 0 ? selectedSkillIds : undefined,
        executionEffort: executionEffort === 'auto' ? undefined : executionEffort,
        memberModelChoices:
          Object.keys(filteredMemberModels).length > 0 ? filteredMemberModels : undefined,
        memberIds: selectedIds,
        facilitatorId: facilitatorId || selectedIds[0],
        autoStartNegotiation: true,
        attachments: attachments.length > 0 ? attachments : undefined,
      });
      toast.success('协作群已创建', '成员正在就位准备开始讨论分工');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="am-modal-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-am-backdrop backdrop-blur-xs p-4"
    >
      <div
        onDragEnter={(e) => {
          e.preventDefault();
          dragDepthRef.current += 1;
          setDragging(true);
        }}
        onDragOver={(e) => e.preventDefault()}
        onDragLeave={() => {
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) setDragging(false);
        }}
        onDrop={(e) => void handleDrop(e)}
        className="am-modal-panel-enter relative flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-am-border-strong bg-am-popover shadow-am-popover"
      >
        {dragging && (
          <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center border-2 border-dashed border-am-accent bg-am-surface/95">
            <Upload className="h-9 w-9 text-am-accent" />
            <div className="mt-2 text-sm font-semibold text-am-ink">
              松手即可添加参考文件 / 照片 / 表格 / 文件夹
            </div>
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            void handleSelectFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={folderInputRef}
          type="file"
          multiple
          webkitdirectory=""
          className="hidden"
          onChange={(e) => {
            void handleSelectFiles(e.target.files);
            e.target.value = '';
          }}
        />

        <div className="flex items-center justify-between border-b border-am-border bg-am-sidebar px-6 py-4">
          <div className="flex items-center gap-2 text-base font-semibold text-am-ink">
            <Users className="h-4 w-4 text-am-accent" />
            拉一个新协作群 · 大家坐下来商量
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-1.5 text-am-muted hover:bg-am-subtle hover:text-am-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {error && (
            <div className="rounded-2xl border border-am-danger/30 bg-am-danger-soft px-3.5 py-2 text-xs text-am-danger">
              {error}
            </div>
          )}

          <label className="block space-y-1.5 text-xs">
            <span className="font-semibold text-am-soft">这次想一起做什么？ *</span>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：做一个孩子喜欢的趣味识字小游戏 / 重构博客搜索模块"
              className="w-full rounded-2xl border border-am-border-strong bg-am-surface px-3.5 py-2.5 text-sm text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
            />
          </label>

          <label className="block space-y-1.5 text-xs">
            <span className="font-semibold text-am-soft">详细想法与目标（大家会据此自荐角色并分工）*</span>
            <textarea
              rows={4}
              value={objective}
              onChange={(e) => setObjective(e.target.value)}
              placeholder="把你的目标、面向人群、技术偏好或验收标准告诉大家。建群后大家会先在群里商量谁干哪一环，等你点头拍板再开干。"
              className="w-full resize-none rounded-2xl border border-am-border-strong bg-am-surface px-3.5 py-2.5 text-sm text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
            />
          </label>

          {/* 初始附件与本机路径引用区（支持拖放文件/照片/表格/文件夹） */}
          <div className="space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-am-soft">
                参考资料（可直接拖入文件 / 照片 / 表格 / 文件夹，或引用路径）
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex items-center gap-1 rounded-xl border border-am-border-strong bg-am-surface px-2.5 py-1 text-[11px] text-am-soft hover:bg-am-subtle hover:text-am-ink"
                >
                  <Paperclip className="h-3 w-3 text-am-accent" /> 文件/照片/表格
                </button>
                <button
                  type="button"
                  onClick={() => folderInputRef.current?.click()}
                  className="flex items-center gap-1 rounded-xl border border-am-border-strong bg-am-surface px-2.5 py-1 text-[11px] text-am-soft hover:bg-am-subtle hover:text-am-ink"
                >
                  <FolderPlus className="h-3 w-3 text-am-warn" /> 文件夹
                </button>
                <button
                  type="button"
                  onClick={() => setShowPathInput((v) => !v)}
                  className="flex items-center gap-1 rounded-xl border border-am-border-strong bg-am-surface px-2.5 py-1 text-[11px] text-am-soft hover:bg-am-subtle hover:text-am-ink"
                >
                  <Link2 className="h-3 w-3 text-am-ok" /> 引用路径
                </button>
              </div>
            </div>

            {showPathInput && (
              <div className="flex gap-2">
                <input
                  value={pathDraft}
                  onChange={(e) => setPathDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleAddPathRef();
                    }
                  }}
                  placeholder="粘贴本机路径，如 ~/Desktop/数据表.xlsx 或 /Users/you/docs，回车添加"
                  className="flex-1 rounded-xl border border-am-border-strong bg-am-surface px-3 py-1.5 font-mono text-xs text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
                />
                <button
                  type="button"
                  disabled={uploading || !pathDraft.trim()}
                  onClick={() => void handleAddPathRef()}
                  className="am-btn-sage rounded-xl px-3 py-1.5 text-[11px] font-semibold disabled:opacity-40"
                >
                  引用
                </button>
              </div>
            )}

            {uploading && <div className="text-[11px] text-am-accent">正在解析并添加附件…</div>}
            <AttachmentList
              items={attachments}
              compact
              onRemove={(id) => setAttachments((prev) => prev.filter((a) => a.id !== id))}
            />
          </div>

          <div className="space-y-2 text-xs">
            <span className="flex items-center gap-1.5 font-semibold text-am-soft">
              <FolderOpen className="h-3.5 w-3.5 text-am-muted" />
              绑定本地项目文件夹（可选，纯策划/脑暴可留空）
            </span>
            <div className="flex gap-2">
              <input
                value={workspaceDir}
                onChange={(e) => setWorkspaceDir(e.target.value)}
                placeholder="例如：/Users/yourname/Projects/my-app（留空则纯方案协作）"
                className="flex-1 rounded-2xl border border-am-border-strong bg-am-surface px-3.5 py-2 font-mono text-xs text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
              />
              {window.amDesktop?.isElectron && (
                <button
                  type="button"
                  onClick={() => void handlePickDir()}
                  className="rounded-2xl border border-am-border-strong bg-am-subtle px-3.5 py-2 text-xs font-medium text-am-soft hover:bg-am-hover hover:text-am-ink"
                >
                  选择目录
                </button>
              )}
            </div>
            {recentWorkspaces.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-am-muted">最近项目：</span>
                {recentWorkspaces.slice(0, 4).map((dir) => {
                  const parts = dir.replace(/\\/g, '/').split('/').filter(Boolean);
                  const shortLabel =
                    parts.length <= 2 ? dir : `…/${parts.slice(-2).join('/')}`;
                  const active = workspaceDir.trim() === dir;
                  return (
                    <button
                      key={dir}
                      type="button"
                      onClick={() => setWorkspaceDir(dir)}
                      title={dir}
                      className={`am-pressable rounded-[8px] border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                        active
                          ? 'border-am-accent bg-am-accent-soft text-am-accent'
                          : 'border-am-border bg-am-surface text-am-soft hover:border-am-border-strong hover:text-am-ink'
                      }`}
                    >
                      {shortLabel}
                    </button>
                  );
                })}
              </div>
            )}
            {workspaceDir.trim() ? (
              <label className="flex cursor-pointer items-center gap-2 rounded-2xl border border-am-border bg-am-subtle/70 px-3 py-2 text-[11px] text-am-soft">
                <input
                  type="checkbox"
                  checked={useWorktree}
                  onChange={(e) => setUseWorktree(e.target.checked)}
                />
                <GitBranch className="h-3.5 w-3.5 text-am-ok" />
                <span>
                  开启独立 <strong>Git Worktree 隔离</strong>（自动切出隔离分支，完结后可在右侧 Diff 预览并一键合并）
                </span>
              </label>
            ) : (
              <p className="text-[11px] text-am-muted">
                当前未绑定本地目录：成员将默认处于<strong>只读讨论模式</strong>（不可直接修改代码；入群后也可在顶部随时一键补绑）。
              </p>
            )}

            <label className="flex cursor-pointer items-center justify-between gap-2 rounded-2xl border border-am-border bg-am-subtle/70 px-3 py-2 text-[11px] text-am-soft">
              <span className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={syncMemory}
                  onChange={(e) => setSyncMemory(e.target.checked)}
                />
                <Brain className="h-3.5 w-3.5 text-am-ok" />
                <span>
                  <strong>同步共享记忆</strong>（与 Codex / Antigravity / T3 互通{' '}
                  <code className="rounded bg-am-surface px-1 font-mono text-[10px] text-am-ink">
                    docs/memory/STATE.md
                  </code>
                  ；取消勾选则本次无痕不同步）
                </span>
              </span>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  syncMemory
                    ? 'bg-am-ok-soft text-am-ok'
                    : 'bg-am-surface text-am-muted'
                }`}
              >
                {syncMemory ? '已开启' : '不同步'}
              </span>
            </label>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-am-border bg-am-subtle/70 px-3 py-2 text-[11px] text-am-soft">
              <span className="flex items-center gap-1.5">
                <Wand2 className="h-3.5 w-3.5 text-am-accent" />
                <span>
                  <strong>挂载专业技能 Skills</strong>（可选：让群内全体成员按标准 SOP 拆解分工与交付）
                </span>
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {selectedSkillIds.map((sid) => (
                  <button
                    key={sid}
                    type="button"
                    onClick={() =>
                      setSelectedSkillIds((prev) => prev.filter((item) => item !== sid))
                    }
                    className="inline-flex items-center gap-1 rounded-md bg-am-accent-soft px-2 py-0.5 font-mono text-[10.5px] font-medium text-am-accent"
                    title="点击移除该技能"
                  >
                    ${sid}
                    <X className="h-2.5 w-2.5" />
                  </button>
                ))}
                <SkillPickerPopover
                  skills={skills}
                  selectedIds={selectedSkillIds}
                  onToggleRoomSkill={(sid) =>
                    setSelectedSkillIds((prev) =>
                      prev.includes(sid) ? prev.filter((x) => x !== sid) : [...prev, sid],
                    )
                  }
                  onOpenManageModal={() => {
                    onOpenSkillsModal?.();
                  }}
                />
              </div>
            </div>

            <div className="space-y-2 rounded-2xl border border-am-border bg-am-subtle/70 px-3 py-2.5 text-[11px] text-am-soft">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={fastNegotiation}
                    onChange={(e) => toggleFastNegotiation(e.target.checked)}
                  />
                  <Zap
                    className={`h-3.5 w-3.5 shrink-0 ${
                      fastNegotiation ? 'text-am-accent' : 'text-am-muted'
                    }`}
                  />
                  <span>
                    <strong>跳过开场互评（极速出方案）</strong>
                    <span className="ml-1 text-am-muted">
                      由指定主控一步出 2~3 步精简草案，省约 70% 协商 Token
                    </span>
                  </span>
                </label>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    fastNegotiation
                      ? 'bg-am-accent-soft text-am-accent'
                      : 'bg-am-surface text-am-muted'
                  }`}
                >
                  {fastNegotiation ? '⚡ 极速一步' : '圆桌互评'}
                </span>
              </div>

              {selectedIds.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-am-border/70 pt-2">
                  <span className="text-am-muted">
                    {fastNegotiation
                      ? '由谁直接出方案（默认优先 Antigravity，可自由指定）：'
                      : '圆桌议程整理员（默认优先 Antigravity，可自由指定）：'}
                  </span>
                  <select
                    value={facilitatorId}
                    onChange={(e) => {
                      plannerManualRef.current = true;
                      setFacilitatorId(e.target.value);
                    }}
                    className="rounded-xl border border-am-border-strong bg-am-surface px-2.5 py-1 text-xs font-medium text-am-ink"
                  >
                    {visibleAgents
                      .filter((a) => selectedIds.includes(a.id))
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                          {a.slug.toLowerCase() === 'antigravity' ? '（推荐默认）' : ''}
                        </option>
                      ))}
                  </select>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-am-border bg-am-subtle/70 px-3 py-2 text-[11px] text-am-soft">
              <span>
                <strong>执行与审查推理深度</strong>（协商阶段自动轻量提速，拍板开工后按此档位调度）
              </span>
              <select
                value={executionEffort}
                onChange={(e) => setExecutionEffort(e.target.value as ReasoningEffort)}
                className="rounded-xl border border-am-border-strong bg-am-surface px-2.5 py-1 text-xs font-medium text-am-ink"
              >
                <option value="auto">均衡自适应（沿用成员默认）</option>
                <option value="high">深度攻坚（全员拉升至 High）</option>
                <option value="xhigh">极限推演（最强思考 XHigh）</option>
              </select>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-am-soft">
                邀请进群的小伙伴（已选 {selectedIds.length} 位）
              </span>
            </div>

            {visibleAgents.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-am-warn/40 bg-am-warn-soft p-4 text-xs text-am-warn">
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
                          ? 'border-am-accent/50 bg-am-accent-soft ring-2 ring-am-accent/15'
                          : 'border-am-border bg-am-surface hover:border-am-border-strong'
                      }`}
                    >
                      <AgentAvatar agent={a} size="md" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-sm font-semibold text-am-ink">{a.name}</span>
                          <div className="flex items-center gap-1">
                            {a.healthStatus === 'ok' && (
                              <span className="rounded-md bg-am-ok-soft px-1.5 py-0.5 text-[10px] font-semibold text-am-ok">
                                可用
                              </span>
                            )}
                            {a.healthStatus === 'error' && (
                              <span className="rounded-md bg-am-danger-soft px-1.5 py-0.5 text-[10px] font-semibold text-am-danger">
                                需登录
                              </span>
                            )}
                            <span className="rounded-md bg-am-subtle px-1.5 py-0.5 text-[10px] font-semibold uppercase text-am-muted">
                              {a.protocol}
                            </span>
                          </div>
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-[11px] text-am-soft">
                          {a.capabilities.summary}
                        </p>
                        {active && (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="mt-2 flex items-center gap-1.5 border-t border-am-border pt-1.5 text-[10px] text-am-muted"
                          >
                            <span className="shrink-0">本群模型:</span>
                            <ModelPicker
                              agentId={a.id}
                              value={memberModels[a.id]?.modelId}
                              inheritLabel={
                                a.defaultModel ? `花名册 (${a.defaultModel})` : '跟随本机默认'
                              }
                              variant="compact"
                              placement="up"
                              onChange={(nextModel) =>
                                setMemberModels((prev) => ({
                                  ...prev,
                                  [a.id]: { modelId: nextModel },
                                }))
                              }
                            />
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-am-border bg-am-sidebar px-6 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-2xl border border-am-border-strong bg-am-surface px-4 py-2 text-xs font-medium text-am-soft hover:bg-am-subtle hover:text-am-ink"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={submitting || visibleAgents.length === 0}
            className="am-btn-primary flex items-center gap-1.5 rounded-2xl px-5 py-2 text-xs font-semibold disabled:opacity-50"
          >
            {fastNegotiation ? <Zap className="h-3.5 w-3.5" /> : <Rocket className="h-3.5 w-3.5" />}
            {submitting
              ? '正在拉群…'
              : fastNegotiation
                ? '建群并极速出方案'
                : '建群并召集大家商量分工'}
          </button>
        </div>
      </div>
    </div>
  );
}
