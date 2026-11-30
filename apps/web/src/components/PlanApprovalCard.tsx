import type { AgentConfig, CollaborationPlan, RoleAssignment, WorkflowStep } from '@am/shared';
import {
  CheckCircle2,
  Edit3,
  Plus,
  RefreshCw,
  Shield,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { useEffect, useState } from 'react';

interface Props {
  plan: CollaborationPlan;
  members: AgentConfig[];
  isLatestPending: boolean;
  busy: boolean;
  onApprove: (editedPlan: CollaborationPlan) => Promise<void>;
  onRenegotiate: (feedback: string) => Promise<void>;
}

/**
 * 群内可交互《角色与流程拍板卡片》：支持就地微调角色/权限/步骤负责人，再一键拍板开工
 */
export function PlanApprovalCard({
  plan,
  members,
  isLatestPending,
  busy,
  onApprove,
  onRenegotiate,
}: Props) {
  const [draft, setDraft] = useState<CollaborationPlan>(plan);
  const [editing, setEditing] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [showFeedback, setShowFeedback] = useState(false);

  useEffect(() => {
    setDraft(plan);
  }, [plan]);

  const updateRole = (idx: number, patch: Partial<RoleAssignment>) => {
    setDraft((prev) => ({
      ...prev,
      roles: prev.roles.map((r, i) => (i === idx ? { ...r, ...patch } : r)),
    }));
  };

  const updateStep = (idx: number, patch: Partial<WorkflowStep>) => {
    setDraft((prev) => ({
      ...prev,
      steps: prev.steps.map((s, i) => (i === idx ? { ...s, ...patch } : s)),
    }));
  };

  const addStep = () => {
    const firstMember = members[0];
    if (!firstMember) return;
    setDraft((prev) => ({
      ...prev,
      steps: [
        ...prev.steps,
        {
          id: `step_custom_${Date.now()}`,
          order: prev.steps.length + 1,
          title: '新增协作环节',
          description: '填写具体要求',
          assigneeAgentId: firstMember.id,
          expectedDeliverable: '阶段交付说明',
          status: 'pending',
        },
      ],
    }));
  };

  const removeStep = (idx: number) => {
    setDraft((prev) => ({
      ...prev,
      steps: prev.steps
        .filter((_, i) => i !== idx)
        .map((s, i) => ({ ...s, order: i + 1 })),
    }));
  };

  const memberName = (id?: string) => members.find((m) => m.id === id)?.name ?? '未指定';

  return (
    <div className="my-2 overflow-hidden rounded-2xl border border-indigo-500/35 bg-gradient-to-b from-[#161c2e] to-[#111521] shadow-xl">
      {/* 卡片头部 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/90 px-5 py-3.5">
        <div>
          <div className="flex items-center gap-2">
            <span className="rounded-md bg-indigo-500/20 px-2 py-0.5 text-[11px] font-semibold text-indigo-300">
              分工方案 v{draft.version}
            </span>
            {draft.approved ? (
              <span className="flex items-center gap-1 text-xs font-medium text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5" /> 你已拍板锁定
              </span>
            ) : (
              <span className="text-xs font-medium text-amber-300">等待你拍板确认</span>
            )}
          </div>
          <p className="mt-1 text-sm font-medium text-white">{draft.summary}</p>
          <p className="mt-0.5 text-xs text-slate-400">{draft.rationale}</p>
        </div>

        {isLatestPending && !draft.approved && (
          <button
            onClick={() => setEditing((v) => !v)}
            className={`flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs transition ${
              editing
                ? 'border-indigo-500 bg-indigo-500/20 text-indigo-200'
                : 'border-slate-700 bg-slate-800/70 text-slate-300 hover:bg-slate-700'
            }`}
          >
            <Edit3 className="h-3.5 w-3.5" />
            {editing ? '完成微调' : '手动调整角色/步骤'}
          </button>
        )}
      </div>

      {/* 动态角色分配区 */}
      <div className="border-b border-slate-800/70 px-5 py-3.5">
        <h4 className="mb-2.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
          商定的动态角色分配
        </h4>
        <div className="grid gap-2.5 sm:grid-cols-2">
          {draft.roles.map((r, idx) => (
            <div
              key={r.agentId}
              className="rounded-xl border border-slate-800 bg-[#0d111a]/90 p-3 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-white">{r.agentName}</span>
                {editing ? (
                  <select
                    value={r.writeAccess}
                    onChange={(e) =>
                      updateRole(idx, {
                        writeAccess: e.target.value as 'read_only' | 'workspace_write',
                      })
                    }
                    className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[11px] text-slate-200"
                  >
                    <option value="read_only">只读模式</option>
                    <option value="workspace_write">可写工作区</option>
                  </select>
                ) : (
                  <span
                    className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${
                      r.writeAccess === 'workspace_write'
                        ? 'bg-amber-500/15 text-amber-300'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {r.writeAccess === 'workspace_write' ? (
                      <>
                        <ShieldAlert className="h-3 w-3" /> 可写工作区
                      </>
                    ) : (
                      <>
                        <Shield className="h-3 w-3" /> 只读
                      </>
                    )}
                  </span>
                )}
              </div>

              {editing ? (
                <div className="mt-2 space-y-1.5">
                  <input
                    value={r.roleTitle}
                    onChange={(e) => updateRole(idx, { roleTitle: e.target.value })}
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs font-medium text-indigo-300"
                  />
                  <textarea
                    rows={2}
                    value={r.responsibilities}
                    onChange={(e) => updateRole(idx, { responsibilities: e.target.value })}
                    className="w-full resize-none rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300"
                  />
                </div>
              ) : (
                <>
                  <div className="mt-1 font-medium text-indigo-300">{r.roleTitle}</div>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                    {r.responsibilities}
                  </p>
                </>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* 流程步骤区 */}
      <div className="px-5 py-3.5">
        <div className="mb-2.5 flex items-center justify-between">
          <h4 className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
            协作执行流水线 ({draft.steps.length} 步)
          </h4>
          {editing && (
            <button
              onClick={addStep}
              className="flex items-center gap-1 rounded-md bg-slate-800 px-2 py-1 text-[11px] text-indigo-300 hover:bg-slate-700"
            >
              <Plus className="h-3 w-3" /> 增加步骤
            </button>
          )}
        </div>

        <div className="space-y-2">
          {draft.steps.map((s, idx) => (
            <div
              key={s.id}
              className="rounded-xl border border-slate-800 bg-[#0d111a]/80 px-3.5 py-2.5 text-xs"
            >
              {editing ? (
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-indigo-400">#{idx + 1}</span>
                    <input
                      value={s.title}
                      onChange={(e) => updateStep(idx, { title: e.target.value })}
                      className="flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs font-medium text-white"
                    />
                    {draft.steps.length > 1 && (
                      <button
                        onClick={() => removeStep(idx)}
                        className="text-rose-400 hover:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <select
                      value={s.assigneeAgentId}
                      onChange={(e) => updateStep(idx, { assigneeAgentId: e.target.value })}
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200"
                    >
                      {members.map((m) => (
                        <option key={m.id} value={m.id}>
                          负责人：{m.name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={s.reviewerAgentId ?? ''}
                      onChange={(e) =>
                        updateStep(idx, { reviewerAgentId: e.target.value || undefined })
                      }
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200"
                    >
                      <option value="">无自动交叉审查</option>
                      {members
                        .filter((m) => m.id !== s.assigneeAgentId)
                        .map((m) => (
                          <option key={m.id} value={m.id}>
                            审查员：{m.name}
                          </option>
                        ))}
                    </select>
                  </div>
                  <textarea
                    rows={2}
                    value={s.description}
                    onChange={(e) => updateStep(idx, { description: e.target.value })}
                    className="w-full resize-none rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300"
                  />
                </div>
              ) : (
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-500/20 font-mono text-[11px] font-semibold text-indigo-300">
                        {s.order}
                      </span>
                      <span className="font-medium text-white">{s.title}</span>
                    </div>
                    <p className="mt-1 pl-7 text-[11px] text-slate-400">{s.description}</p>
                    <p className="mt-1 pl-7 text-[11px] text-slate-500">
                      预期产出：<span className="text-slate-300">{s.expectedDeliverable}</span>
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1 text-[11px]">
                    <span className="rounded-md bg-slate-800 px-2 py-0.5 text-slate-200">
                      主责：{memberName(s.assigneeAgentId)}
                    </span>
                    {s.reviewerAgentId && (
                      <span className="rounded-md bg-purple-500/15 px-2 py-0.5 text-purple-300">
                        审查：{memberName(s.reviewerAgentId)}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* 拍板操作底栏 */}
      {isLatestPending && !draft.approved && (
        <div className="border-t border-slate-800 bg-[#0d111a]/90 px-5 py-3.5">
          {showFeedback && (
            <div className="mb-3 flex gap-2">
              <input
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                placeholder="输入修改意见，例如：让 Codex 和 Antigravity 互换角色，增加一步单元测试"
                className="flex-1 rounded-xl border border-slate-700 bg-[#151a27] px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
              />
              <button
                disabled={busy || !feedback.trim()}
                onClick={() => void onRenegotiate(feedback)}
                className="rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-amber-500 disabled:opacity-50"
              >
                发送并重议
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              onClick={() => setShowFeedback((v) => !v)}
              disabled={busy}
              className="flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3.5 py-2 text-xs text-slate-200 hover:bg-slate-700"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              打回重议分工
            </button>

            <button
              disabled={busy}
              onClick={() => void onApprove(draft)}
              className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-500 px-5 py-2 text-xs font-semibold text-white shadow-lg shadow-emerald-600/25 hover:from-emerald-500 hover:to-teal-400 disabled:opacity-50"
            >
              <CheckCircle2 className="h-4 w-4" />
              拍板批准，按此角色分工开工
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
