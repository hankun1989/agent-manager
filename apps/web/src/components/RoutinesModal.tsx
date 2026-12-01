import type { AgentConfig, RoutineTask } from '@am/shared';
import { CalendarClock, Play, Plus, Power, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { api } from '../api';
import { AgentAvatar } from './AgentAvatar';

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
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2F241D]/35 backdrop-blur-xs p-4">
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-3xl border border-[#E6DBCD] bg-[#FCF9F4] shadow-[0_24px_60px_rgba(80,55,30,0.18)]">
        <div className="flex items-center justify-between border-b border-[#EAE0D3] bg-[#F5EFE5] px-6 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-[#2E221B]">
              <CalendarClock className="h-4 w-4 text-[#35855E]" />
              定时例行任务 (Routines · {routines.length})
            </h2>
            <p className="mt-0.5 text-xs text-[#7A6555]">
              按周期自动招呼小伙伴们开会：默认停在「等你拍板」，只读日报/巡检类可设为全自动完成
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-xl p-1.5 text-[#7A6555] hover:bg-[#EAE0D3] hover:text-[#2E221B]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 border-b border-[#EAE0D3] bg-[#FAF4EB] px-6 py-4 text-xs">
          <div className="grid gap-2.5 sm:grid-cols-2">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例行任务名（如：每日代码仓库巡检与风险日报）"
              className="rounded-xl border border-[#E2D6C7] bg-white px-3 py-2 text-[#2E221B] placeholder-[#A59283]"
            />
            <input
              value={workspaceDir}
              onChange={(e) => setWorkspaceDir(e.target.value)}
              placeholder="绑定目录（可选）"
              className="rounded-xl border border-[#E2D6C7] bg-white px-3 py-2 font-mono text-[#3A2B20] placeholder-[#A59283]"
            />
          </div>

          <textarea
            rows={2}
            value={objective}
            onChange={(e) => setObjective(e.target.value)}
            placeholder="任务要求：例如检查最近 24 小时提交记录、排查 TODO 和潜在风险，输出简明日报。"
            className="w-full resize-none rounded-xl border border-[#E2D6C7] bg-white px-3 py-2 text-[#2E221B] placeholder-[#A59283]"
          />

          <div className="grid gap-2.5 sm:grid-cols-3">
            <select
              value={scheduleKind}
              onChange={(e) => {
                const k = e.target.value as 'daily_time' | 'interval_minutes';
                setScheduleKind(k);
                setScheduleValue(k === 'daily_time' ? '09:00' : '60');
              }}
              className="rounded-xl border border-[#E2D6C7] bg-white px-2.5 py-2 text-[#3A2B20]"
            >
              <option value="daily_time">每天固定时间</option>
              <option value="interval_minutes">每隔 N 分钟</option>
            </select>

            <input
              value={scheduleValue}
              onChange={(e) => setScheduleValue(e.target.value)}
              placeholder={scheduleKind === 'daily_time' ? '09:00' : '60'}
              className="rounded-xl border border-[#E2D6C7] bg-white px-3 py-2 font-mono text-[#2E221B]"
            />

            <select
              value={approvalPolicy}
              onChange={(e) => setApprovalPolicy(e.target.value as 'wait_approval' | 'auto_execute')}
              className="rounded-xl border border-[#E2D6C7] bg-white px-2.5 py-2 text-[#3A2B20]"
            >
              <option value="wait_approval">协商完停在「待你拍板」（推荐）</option>
              <option value="auto_execute">全自动协商并执行（适合只读巡检）</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[#7A6555]">参与成员：</span>
              {enabledAgents.map((a) => {
                const active = memberIds.includes(a.id);
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => toggleMember(a.id)}
                    className={`flex items-center gap-1.5 rounded-xl border px-2 py-1 text-[11px] font-medium transition ${
                      active
                        ? 'border-[#E07A48] bg-[#FFF0E3] text-[#C85A2B]'
                        : 'border-[#E2D6C7] bg-white text-[#6E5B4D]'
                    }`}
                  >
                    <AgentAvatar agent={a} size="xs" />
                    {a.name}
                  </button>
                );
              })}
              <label className="ml-2 flex cursor-pointer items-center gap-1.5 text-[#5A483B]">
                <input
                  type="checkbox"
                  checked={useWorktree}
                  onChange={(e) => setUseWorktree(e.target.checked)}
                />
                独立 Worktree
              </label>
              <label className="ml-2 flex cursor-pointer items-center gap-1.5 text-[#5A483B]">
                <input
                  type="checkbox"
                  checked={syncMemory}
                  onChange={(e) => setSyncMemory(e.target.checked)}
                />
                同步共享记忆
              </label>
            </div>

            <button
              disabled={saving || !name.trim() || !objective.trim() || memberIds.length === 0}
              onClick={() => void handleCreate()}
              className="flex items-center gap-1 rounded-xl bg-gradient-to-r from-[#3F8E68] to-[#2F7A57] px-4 py-2 text-xs font-semibold text-white shadow-sm hover:opacity-95 disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" /> 创建例行任务
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-2.5 overflow-y-auto px-6 py-4">
          {routines.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#DFD2C1] bg-white py-10 text-center text-xs text-[#8C7767]">
              还没有定时例行任务。设一个每日巡检或晨间简报，让小伙伴们准点为你忙活。
            </div>
          ) : (
            routines.map((r) => (
              <div
                key={r.id}
                className={`flex flex-col gap-3 rounded-2xl border p-4 text-xs shadow-xs sm:flex-row sm:items-center sm:justify-between ${
                  r.enabled
                    ? 'border-[#EAE0D3] bg-white'
                    : 'border-[#EAE0D3]/60 bg-[#F5EFE6]/70 opacity-65'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-[#2E221B]">{r.name}</span>
                    <span className="rounded-md bg-[#EAF8F1] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#2F7A57]">
                      {r.scheduleKind === 'daily_time'
                        ? `每日 ${r.scheduleValue}`
                        : `每 ${r.scheduleValue} 分钟`}
                    </span>
                    <span className="rounded-md bg-[#F4ECE0] px-1.5 py-0.5 text-[10px] text-[#6E5B4D]">
                      {r.approvalPolicy === 'auto_execute' ? '自动执行' : '待人类拍板'}
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-[#6E5B4D]">{r.objective}</p>
                  <div className="mt-1.5 flex flex-wrap gap-3 text-[10px] text-[#9E8B7C]">
                    {r.nextRunAt && (
                      <span>下次触发：{new Date(r.nextRunAt).toLocaleString('zh-CN')}</span>
                    )}
                    {r.lastRoomId && (
                      <button
                        onClick={() => {
                          onOpenRoom(r.lastRoomId!);
                          onClose();
                        }}
                        className="font-medium text-[#C85A2B] hover:underline"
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
                    className="flex items-center gap-1 rounded-xl bg-gradient-to-r from-[#E07A48] to-[#D16434] px-3 py-1.5 text-xs font-semibold text-white hover:opacity-95 disabled:opacity-50"
                  >
                    <Play className="h-3 w-3" /> 立即试跑
                  </button>
                  <button
                    onClick={() => void handleToggle(r)}
                    title={r.enabled ? '暂停调度' : '恢复调度'}
                    className="rounded-xl border border-[#E2D6C7] bg-[#FAF6F0] p-1.5 text-[#5A483B] hover:bg-[#F0E6D8]"
                  >
                    <Power className={`h-3.5 w-3.5 ${r.enabled ? 'text-[#35855E]' : 'text-[#A59283]'}`} />
                  </button>
                  <button
                    onClick={() => void handleDelete(r.id)}
                    className="rounded-xl border border-[#F3C8C8] bg-[#FFF4F4] p-1.5 text-[#C94B4B] hover:bg-[#FFE6E6]"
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
