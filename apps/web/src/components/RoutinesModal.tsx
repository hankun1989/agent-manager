import type { AgentConfig, RoutineTask } from '@am/shared';
import { CalendarClock, Play, Plus, Power, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { AgentAvatar } from './AgentAvatar';
import { toast } from './Toaster';

interface Props {
  routines: RoutineTask[];
  agents: AgentConfig[];
  defaultWorkspaceDir: string;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onOpenRoom: (roomId: string) => void;
}

export function RoutinesModal({
  routines,
  agents,
  defaultWorkspaceDir,
  onClose,
  onRefresh,
  onOpenRoom,
}: Props) {
  const enabledAgents = agents.filter((a) => a.enabled);
  const [name, setName] = useState('');
  const [objective, setObjective] = useState('');
  const [workspaceDir, setWorkspaceDir] = useState(defaultWorkspaceDir === '/' ? '' : defaultWorkspaceDir);
  const [useWorktree, setUseWorktree] = useState(false);
  const [syncMemory, setSyncMemory] = useState(true);
  const [scheduleKind, setScheduleKind] = useState<'daily_time' | 'interval_minutes'>('daily_time');
  const [scheduleValue, setScheduleValue] = useState('09:00');
  const [approvalPolicy, setApprovalPolicy] = useState<'wait_approval' | 'auto_execute'>('wait_approval');
  const [memberIds, setMemberIds] = useState<string[]>(() =>
    enabledAgents.slice(0, Math.min(2, enabledAgents.length)).map((a) => a.id),
  );
  const [runningId, setRunningId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const toggleMember = (id: string) => {
    setMemberIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleCreate = async () => {
    if (!name.trim() || !objective.trim() || memberIds.length === 0) return;
    setSaving(true);
    try {
      await api.createRoutine({
        name: name.trim(),
        objective: objective.trim(),
        workspaceDir: workspaceDir.trim(),
        useWorktree,
        syncMemory,
        memberIds,
        scheduleKind,
        scheduleValue,
        approvalPolicy,
        enabled: true,
      });
      setName('');
      setObjective('');
      await onRefresh();
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (r: RoutineTask) => {
    await api.updateRoutine(r.id, { enabled: !r.enabled });
    await onRefresh();
  };

  const handleRunNow = async (r: RoutineTask) => {
    setRunningId(r.id);
    try {
      const res = await api.runRoutineNow(r.id);
      await onRefresh();
      onOpenRoom(res.room.id);
      onClose();
    } finally {
      setRunningId(null);
    }
  };

  const handleDelete = async (id: string) => {
    await api.deleteRoutine(id);
    await onRefresh();
    toast.info('已移除例行任务');
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="am-modal-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-am-backdrop backdrop-blur-xs p-4"
    >
      <div className="am-modal-panel-enter flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-am-border-strong bg-am-popover shadow-am-popover">
        <div className="flex items-center justify-between border-b border-am-border bg-am-sidebar px-6 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-am-ink">
              <CalendarClock className="h-4 w-4 text-am-ok" />
              定时例行任务 (Routines · {routines.length})
            </h2>
            <p className="mt-0.5 text-xs text-am-muted">
              按周期自动招呼小伙伴们开会：默认停在「等你拍板」，只读日报/巡检类可设为全自动完成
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

        <div className="space-y-3 border-b border-am-border bg-am-subtle/60 px-6 py-4 text-xs">
          <div className="grid gap-2.5 sm:grid-cols-2">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例行任务名（如：每日代码仓库巡检与风险日报）"
              className="rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
            />
            <input
              value={workspaceDir}
              onChange={(e) => setWorkspaceDir(e.target.value)}
              placeholder="绑定目录（可选）"
              className="rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 font-mono text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
            />
          </div>

          <textarea
            rows={2}
            value={objective}
            onChange={(e) => setObjective(e.target.value)}
            placeholder="任务要求：例如检查最近 24 小时提交记录、排查 TODO 和潜在风险，输出简明日报。"
            className="w-full resize-none rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
          />

          <div className="grid gap-2.5 sm:grid-cols-3">
            <select
              value={scheduleKind}
              onChange={(e) => {
                const k = e.target.value as 'daily_time' | 'interval_minutes';
                setScheduleKind(k);
                setScheduleValue(k === 'daily_time' ? '09:00' : '60');
              }}
              className="rounded-xl border border-am-border-strong bg-am-surface px-2.5 py-2 text-am-ink"
            >
              <option value="daily_time">每天固定时间</option>
              <option value="interval_minutes">每隔 N 分钟</option>
            </select>

            <input
              value={scheduleValue}
              onChange={(e) => setScheduleValue(e.target.value)}
              placeholder={scheduleKind === 'daily_time' ? '09:00' : '60'}
              className="rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 font-mono text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
            />

            <select
              value={approvalPolicy}
              onChange={(e) => setApprovalPolicy(e.target.value as 'wait_approval' | 'auto_execute')}
              className="rounded-xl border border-am-border-strong bg-am-surface px-2.5 py-2 text-am-ink"
            >
              <option value="wait_approval">协商完停在「待你拍板」（推荐）</option>
              <option value="auto_execute">全自动协商并执行（适合只读巡检）</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-am-muted">参与成员：</span>
              {enabledAgents.map((a) => {
                const active = memberIds.includes(a.id);
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => toggleMember(a.id)}
                    className={`flex items-center gap-1.5 rounded-xl border px-2 py-1 text-[11px] font-medium transition ${
                      active
                        ? 'border-am-accent/45 bg-am-accent-soft text-am-accent'
                        : 'border-am-border-strong bg-am-surface text-am-soft'
                    }`}
                  >
                    <AgentAvatar agent={a} size="xs" />
                    {a.name}
                  </button>
                );
              })}
              <label className="ml-2 flex cursor-pointer items-center gap-1.5 text-am-soft">
                <input
                  type="checkbox"
                  checked={useWorktree}
                  onChange={(e) => setUseWorktree(e.target.checked)}
                />
                独立 Worktree
              </label>
              <label className="ml-2 flex cursor-pointer items-center gap-1.5 text-am-soft">
                <input
                  type="checkbox"
                  checked={syncMemory}
                  onChange={(e) => setSyncMemory(e.target.checked)}
                />
                同步共享记忆
              </label>
            </div>

            <button
              type="button"
              disabled={saving || !name.trim() || !objective.trim() || memberIds.length === 0}
              onClick={() => void handleCreate()}
              className="am-btn-sage flex items-center gap-1 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" /> 创建例行任务
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-2.5 overflow-y-auto px-6 py-4">
          {routines.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-am-border-strong bg-am-surface/60 py-10 text-center text-xs text-am-muted">
              还没有定时例行任务。设一个每日巡检或晨间简报，让小伙伴们准点为你忙活。
            </div>
          ) : (
            routines.map((r) => (
              <div
                key={r.id}
                className={`flex flex-col gap-3 rounded-2xl border p-4 text-xs sm:flex-row sm:items-center sm:justify-between ${
                  r.enabled
                    ? 'am-paper-card'
                    : 'border-am-border bg-am-subtle/60 opacity-65'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-am-ink">{r.name}</span>
                    <span className="rounded-md bg-am-ok-soft px-1.5 py-0.5 font-mono text-[10px] font-medium text-am-ok">
                      {r.scheduleKind === 'daily_time'
                        ? `每日 ${r.scheduleValue}`
                        : `每 ${r.scheduleValue} 分钟`}
                    </span>
                    <span className="rounded-md bg-am-subtle px-1.5 py-0.5 text-[10px] text-am-soft">
                      {r.approvalPolicy === 'auto_execute' ? '自动执行' : '待人类拍板'}
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-am-soft">{r.objective}</p>
                  <div className="mt-1.5 flex flex-wrap gap-3 text-[10px] text-am-muted">
                    {r.nextRunAt && (
                      <span>下次触发：{new Date(r.nextRunAt).toLocaleString('zh-CN')}</span>
                    )}
                    {r.lastRoomId && (
                      <button
                        type="button"
                        onClick={() => {
                          onOpenRoom(r.lastRoomId!);
                          onClose();
                        }}
                        className="font-medium text-am-accent hover:underline"
                      >
                        查看上次生成的任务群 →
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    disabled={runningId === r.id}
                    onClick={() => void handleRunNow(r)}
                    className="am-btn-primary flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                  >
                    <Play className="h-3 w-3" /> 立即试跑
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleToggle(r)}
                    title={r.enabled ? '暂停调度' : '恢复调度'}
                    className="rounded-xl border border-am-border-strong bg-am-surface p-1.5 text-am-soft hover:bg-am-subtle hover:text-am-ink"
                  >
                    <Power className={`h-3.5 w-3.5 ${r.enabled ? 'text-am-ok' : 'text-am-muted'}`} />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(r.id)}
                    className="rounded-xl border border-am-danger/30 bg-am-danger-soft p-1.5 text-am-danger hover:opacity-90"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
