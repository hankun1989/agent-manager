import type { AgentConfig, RoutineTask } from '@am/shared';
import { CalendarClock, Play, Plus, Power, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { api } from '../api';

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
  const [workspaceDir, setWorkspaceDir] = useState(defaultWorkspaceDir);
  const [useWorktree, setUseWorktree] = useState(false);
  const [scheduleKind, setScheduleKind] = useState<'daily_time' | 'interval_minutes'>('daily_time');
  const [scheduleValue, setScheduleValue] = useState('09:00');
  const [approvalPolicy, setApprovalPolicy] = useState<'wait_approval' | 'auto_execute'>('wait_approval');
  const [memberIds, setMemberIds] = useState<string[]>(() =>
    enabledAgents.slice(0, Math.min(2, enabledAgents.length)).map((a) => a.id),
  );
  const [runningId, setRunningId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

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
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-700/60 bg-[#111520] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-white">
              <CalendarClock className="h-4 w-4 text-emerald-400" />
              定时例行任务中心 (Routines · {routines.length})
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              借鉴 OpenBot 例行巡检理念：按周期自动拉群协商，默认停在「待你拍板」，只读巡检类可设为全自动执行
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 新建例行任务表单 */}
        <div className="space-y-3 border-b border-slate-800 bg-[#0d111a] px-6 py-4 text-xs">
          <div className="grid gap-2.5 sm:grid-cols-2">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例行任务名（如：每日代码仓库巡检与风险日报）"
              className="rounded-lg border border-slate-700 bg-[#141926] px-3 py-2 text-white placeholder-slate-500"
            />
            <input
              value={workspaceDir}
              onChange={(e) => setWorkspaceDir(e.target.value)}
              placeholder="绑定目录（可选）"
              className="rounded-lg border border-slate-700 bg-[#141926] px-3 py-2 font-mono text-slate-200 placeholder-slate-500"
            />
          </div>

          <textarea
            rows={2}
            value={objective}
            onChange={(e) => setObjective(e.target.value)}
            placeholder="任务要求：例如检查最近 24 小时提交记录、排查 TODO 和潜在安全风险，输出简明日报。"
            className="w-full resize-none rounded-lg border border-slate-700 bg-[#141926] px-3 py-2 text-white placeholder-slate-500"
          />

          <div className="grid gap-2.5 sm:grid-cols-3">
            <select
              value={scheduleKind}
              onChange={(e) => {
                const k = e.target.value as 'daily_time' | 'interval_minutes';
                setScheduleKind(k);
                setScheduleValue(k === 'daily_time' ? '09:00' : '60');
              }}
              className="rounded-lg border border-slate-700 bg-[#141926] px-2.5 py-2 text-slate-200"
            >
              <option value="daily_time">每天固定时间</option>
              <option value="interval_minutes">每隔 N 分钟</option>
            </select>

            <input
              value={scheduleValue}
              onChange={(e) => setScheduleValue(e.target.value)}
              placeholder={scheduleKind === 'daily_time' ? '09:00' : '60'}
              className="rounded-lg border border-slate-700 bg-[#141926] px-3 py-2 font-mono text-white"
            />

            <select
              value={approvalPolicy}
              onChange={(e) => setApprovalPolicy(e.target.value as 'wait_approval' | 'auto_execute')}
              className="rounded-lg border border-slate-700 bg-[#141926] px-2.5 py-2 text-slate-200"
            >
              <option value="wait_approval">协商完停在「待你拍板」（推荐）</option>
              <option value="auto_execute">全自动协商并执行（适合只读巡检）</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-slate-400">参与成员：</span>
              {enabledAgents.map((a) => {
                const active = memberIds.includes(a.id);
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => toggleMember(a.id)}
                    className={`rounded-md border px-2 py-1 text-[11px] ${
                      active
                        ? 'border-indigo-500 bg-indigo-500/20 text-indigo-200'
                        : 'border-slate-700 text-slate-400'
                    }`}
                  >
                    {a.name}
                  </button>
                );
              })}
              <label className="ml-2 flex cursor-pointer items-center gap-1.5 text-slate-300">
                <input
                  type="checkbox"
                  checked={useWorktree}
                  onChange={(e) => setUseWorktree(e.target.checked)}
                />
                独立 Git Worktree
              </label>
            </div>

            <button
              disabled={saving || !name.trim() || !objective.trim() || memberIds.length === 0}
              onClick={() => void handleCreate()}
              className="flex items-center gap-1 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" /> 创建例行任务
            </button>
          </div>
        </div>

        {/* 例行任务列表 */}
        <div className="flex-1 space-y-2.5 overflow-y-auto px-6 py-4">
          {routines.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 py-10 text-center text-xs text-slate-500">
              还没有定时例行任务。创建一个每日巡检或定期总结任务，让本机 CLI 团队准点帮你干活。
            </div>
          ) : (
            routines.map((r) => (
              <div
                key={r.id}
                className={`flex flex-col gap-3 rounded-xl border p-4 text-xs sm:flex-row sm:items-center sm:justify-between ${
                  r.enabled
                    ? 'border-slate-800 bg-[#151a27]'
                    : 'border-slate-800/50 bg-[#10131d] opacity-60'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-white">{r.name}</span>
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                      {r.scheduleKind === 'daily_time'
                        ? `每日 ${r.scheduleValue}`
                        : `每 ${r.scheduleValue} 分钟`}
                    </span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                      {r.approvalPolicy === 'auto_execute' ? '自动执行' : '待人类拍板'}
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-slate-400">{r.objective}</p>
                  <div className="mt-1.5 flex flex-wrap gap-3 text-[10px] text-slate-500">
                    {r.nextRunAt && (
                      <span>下次触发：{new Date(r.nextRunAt).toLocaleString('zh-CN')}</span>
                    )}
                    {r.lastRoomId && (
                      <button
                        onClick={() => {
                          onOpenRoom(r.lastRoomId!);
                          onClose();
                        }}
                        className="text-indigo-400 hover:underline"
                      >
                        查看上次生成的任务群 →
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    disabled={runningId === r.id}
                    onClick={() => void handleRunNow(r)}
                    className="flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                  >
                    <Play className="h-3 w-3" /> 立即试跑
                  </button>
                  <button
                    onClick={() => void handleToggle(r)}
                    title={r.enabled ? '暂停调度' : '恢复调度'}
                    className="rounded-lg border border-slate-700 bg-slate-800/80 p-1.5 text-slate-300 hover:bg-slate-700"
                  >
                    <Power className={`h-3.5 w-3.5 ${r.enabled ? 'text-emerald-400' : 'text-slate-500'}`} />
                  </button>
                  <button
                    onClick={() => void handleDelete(r.id)}
                    className="rounded-lg border border-rose-500/20 bg-rose-500/10 p-1.5 text-rose-400 hover:bg-rose-500/20"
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
