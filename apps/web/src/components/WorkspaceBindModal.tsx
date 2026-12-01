import type { Room } from '@am/shared';
import { FolderOpen, GitBranch, Loader2, Shield, Unlink, X } from 'lucide-react';
import { useEffect, useState } from 'react';

interface Props {
  room: Room;
  recentWorkspaces: string[];
  /** 若由缺目录阻塞条触发，保存后自动触发重跑该步骤 */
  retryStepLabel?: string;
  onClose: () => void;
  onSave: (workspaceDir: string, useWorktree: boolean, autoRetryStep: boolean) => Promise<void>;
}

/**
 * 为已有任务群动态绑定、更换或解绑本地工作目录的模态面板
 */
export function WorkspaceBindModal({
  room,
  recentWorkspaces,
  retryStepLabel,
  onClose,
  onSave,
}: Props) {
  const [workspaceDir, setWorkspaceDir] = useState(
    room.workspaceDir && room.workspaceDir !== '/' ? room.workspaceDir : '',
  );
  const [useWorktree, setUseWorktree] = useState(Boolean(room.useWorktree));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, saving]);

  const handlePickDir = async () => {
    const picked = await window.amDesktop?.pickDirectory();
    if (picked) {
      setWorkspaceDir(picked);
      setError('');
    }
  };

  const handleSubmit = async (autoRetry: boolean) => {
    const clean = workspaceDir.trim();
    if (!clean && autoRetry) {
      setError('请先选择或粘贴一个有效的本地项目文件夹路径');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave(clean, Boolean(clean && useWorktree), autoRetry);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleUnbind = async () => {
    setSaving(true);
    setError('');
    try {
      await onSave('', false, false);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const isCurrentlyBound = Boolean(room.workspaceDir && room.workspaceDir !== '/');
  const shortDirLabel = (dir: string) => {
    const parts = dir.replace(/\\/g, '/').split('/').filter(Boolean);
    if (parts.length <= 2) return dir;
    return `…/${parts.slice(-2).join('/')}`;
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
      className="am-modal-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-am-backdrop p-4 backdrop-blur-xs"
    >
      <div className="am-modal-panel-enter w-full max-w-xl overflow-hidden rounded-2xl border border-am-border-strong bg-am-popover shadow-am-popover">
        <div className="flex items-center justify-between border-b border-am-border bg-am-sidebar px-5 py-3.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-am-ink">
            <FolderOpen className="h-4 w-4 text-am-accent" />
            <span>{isCurrentlyBound ? '更换工作目录' : '绑定本地工作目录'}</span>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="rounded-xl p-1 text-am-muted hover:bg-am-subtle hover:text-am-ink disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4 text-xs">
          {error && (
            <div className="rounded-xl border border-am-danger/30 bg-am-danger-soft px-3 py-2 text-xs text-am-danger">
              {error}
            </div>
          )}

          <p className="leading-relaxed text-am-soft">
            绑定本地项目目录后，本群已获授<strong>「可写工作区」</strong>权限的环节和直接{' '}
            <code className="rounded bg-am-subtle px-1 font-mono text-[11px] text-am-ink">@成员</code>{' '}
            指令即可直接读取、修改代码并运行验证；切换目录时会自动重置旧 CLI 会话上下文，避免路径错位。
          </p>

          <div className="space-y-2">
            <label className="block font-semibold text-am-soft">项目文件夹路径</label>
            <div className="flex gap-2">
              <input
                value={workspaceDir}
                onChange={(e) => {
                  setWorkspaceDir(e.target.value);
                  setError('');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && workspaceDir.trim() && !saving) {
                    e.preventDefault();
                    void handleSubmit(Boolean(retryStepLabel));
                  }
                }}
                placeholder="例如：/Users/yourname/Projects/my-app（支持 ~ 开头路径）"
                className="min-w-0 flex-1 rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 font-mono text-xs text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
                autoFocus
              />
              {window.amDesktop?.isElectron && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handlePickDir()}
                  className="am-pressable shrink-0 rounded-xl border border-am-border-strong bg-am-subtle px-3 py-2 text-xs font-medium text-am-soft hover:bg-am-hover hover:text-am-ink disabled:opacity-40"
                >
                  选择文件夹
                </button>
              )}
            </div>

            {recentWorkspaces.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span className="text-[11px] text-am-muted">最近使用：</span>
                {recentWorkspaces.map((dir) => {
                  const active = workspaceDir.trim() === dir;
                  return (
                    <button
                      key={dir}
                      type="button"
                      onClick={() => {
                        setWorkspaceDir(dir);
                        setError('');
                      }}
                      title={dir}
                      className={`am-pressable rounded-[8px] border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                        active
                          ? 'border-am-accent bg-am-accent-soft text-am-accent'
                          : 'border-am-border bg-am-surface text-am-soft hover:border-am-border-strong hover:text-am-ink'
                      }`}
                    >
                      {shortDirLabel(dir)}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {workspaceDir.trim() ? (
            <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-am-border bg-am-subtle/70 px-3 py-2.5 text-[11.5px] text-am-soft">
              <input
                type="checkbox"
                checked={useWorktree}
                onChange={(e) => setUseWorktree(e.target.checked)}
                className="mt-0.5"
              />
              <GitBranch className="mt-0.5 h-3.5 w-3.5 shrink-0 text-am-ok" />
              <span>
                开启独立 <strong>Git Worktree 隔离</strong>（从当前分支切出隔离分支运行改动，完结后可在右侧「Git」面板审查 Diff 并一键合并；要求该目录是已有提交的 Git 仓库）
              </span>
            </label>
          ) : (
            <div className="flex items-center gap-2 rounded-xl border border-am-border bg-am-subtle/60 px-3 py-2 text-[11.5px] text-am-muted">
              <Shield className="h-3.5 w-3.5 shrink-0" />
              <span>留空表示纯只读讨论模式，所有成员仅输出方案与补丁，不改动磁盘文件。</span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-am-border bg-am-sidebar px-5 py-3">
          <div>
            {isCurrentlyBound && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleUnbind()}
                className="am-pressable inline-flex items-center gap-1 rounded-[9px] px-2.5 py-1.5 text-xs font-medium text-am-muted hover:bg-am-danger-soft hover:text-am-danger disabled:opacity-40"
              >
                <Unlink className="h-3.5 w-3.5" />
                解绑（切回只读）
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="am-pressable rounded-[9px] border border-am-border-strong bg-am-surface px-3 py-1.5 text-xs font-medium text-am-soft hover:bg-am-subtle hover:text-am-ink disabled:opacity-40"
            >
              取消
            </button>

            {retryStepLabel ? (
              <>
                <button
                  type="button"
                  disabled={saving || !workspaceDir.trim()}
                  onClick={() => void handleSubmit(false)}
                  className="am-pressable rounded-[9px] border border-am-border-strong bg-am-surface px-3 py-1.5 text-xs font-medium text-am-ink hover:bg-am-subtle disabled:opacity-40"
                >
                  仅保存目录
                </button>
                <button
                  type="button"
                  disabled={saving || !workspaceDir.trim()}
                  onClick={() => void handleSubmit(true)}
                  className="am-btn-sage inline-flex items-center gap-1.5 rounded-[9px] px-3.5 py-1.5 text-xs font-semibold disabled:opacity-45"
                >
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  保存并重跑{retryStepLabel}
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSubmit(false)}
                className="am-btn-primary inline-flex items-center gap-1.5 rounded-[9px] px-4 py-1.5 text-xs font-semibold disabled:opacity-45"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                保存工作目录
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
