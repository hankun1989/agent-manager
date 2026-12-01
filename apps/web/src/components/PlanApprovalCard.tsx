import type { AgentConfig, CollaborationPlan, RoleAssignment, WorkflowStep } from '@am/shared';
import {
  AlertTriangle,
  CheckCircle2,
  Edit3,
  FolderOpen,
  Plus,
  RefreshCw,
  Shield,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { AgentAvatar } from './AgentAvatar';
import { ModelPicker } from './ModelPicker';

interface Props {
  plan: CollaborationPlan;
  members: AgentConfig[];
  workspaceDir?: string;
  isLatestPending: boolean;
  busy: boolean;
  onApprove: (editedPlan: CollaborationPlan) => Promise<void>;
  onRenegotiate: (feedback: string) => Promise<void>;
  onBindWorkspace?: () => void;
}

/**
 * 核心决策焦点 ——《立项拍板书页》（自适应纯白日光与石墨深色模式）
 */
export function PlanApprovalCard({
  plan,
  members,
  workspaceDir,
  isLatestPending,
  busy,
  onApprove,
  onRenegotiate,
  onBindWorkspace,
}: Props) {
  const [draft, setDraft] = useState<CollaborationPlan>(plan);
  const [editing, setEditing] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [showFeedback, setShowFeedback] = useState(false);

  useEffect(() => {
    setDraft((prev) => {
      if (editing && prev.version === plan.version && prev.approved === plan.approved) {
        return prev;
      }
      return plan;
    });
  }, [plan, editing]);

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

  const findMember = (id?: string) => members.find((m) => m.id === id);
  const isActionable = isLatestPending && !draft.approved;
  const hasBoundWorkspace = Boolean(workspaceDir && workspaceDir !== '/');
  const planRequestsWrite =
    draft.roles.some((r) => r.writeAccess === 'workspace_write') ||
    draft.steps.some((s) => s.writeAccess === 'workspace_write');
  const showMissingWorkspaceWarning = isActionable && planRequestsWrite && !hasBoundWorkspace;

  return (
    <section
      className={`my-3 overflow-hidden rounded-2xl transition-colors duration-150 ${
        isActionable
          ? 'am-paper-card border-am-border-strong'
          : 'border border-am-border bg-am-sidebar/65'
      }`}
    >
      {isActionable && (
        <div className="h-[3px] w-full bg-gradient-to-r from-am-accent to-am-ok" />
      )}

      {/* 眉头摘要 */}
      <div className="border-b border-am-border px-6 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`am-tabular rounded-[6px] px-2 py-0.5 text-[11px] font-semibold ${
                  draft.approved
                    ? 'bg-am-ok-soft text-am-ok'
                    : 'bg-am-accent-soft text-am-accent'
                }`}
              >
                {draft.approved ? `已拍板锁定 · v${draft.version}` : `等你拍板 · 方案 v${draft.version}`}
              </span>
              {draft.approved ? (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-am-ok">
                  <CheckCircle2 className="h-3.5 w-3.5" /> 按此分工推进（后续可直接发话或 @成员 干活）
                </span>
              ) : (
                <span className="text-xs text-am-muted">成员已收敛共识，确认后立即按角色开工</span>
              )}
            </div>

            <h3 className="mt-2 text-[17.5px] leading-[25px] font-semibold tracking-[-0.015em] text-am-ink">
              {draft.summary}
            </h3>
            <p className="mt-1 text-[13px] leading-relaxed text-am-soft">{draft.rationale}</p>
            {draft.consensusNotes && (
              <div className="mt-2.5 rounded-[10px] border border-am-border bg-am-subtle/65 px-3 py-2 text-[12px] leading-relaxed text-am-soft">
                <span className="font-semibold text-am-ink">互评收敛：</span>
                {draft.consensusNotes}
              </div>
            )}
          </div>

          {isActionable && (
            <button
              type="button"
              onClick={() => setEditing((v) => !v)}
              className={`am-pressable flex shrink-0 items-center gap-1.5 rounded-[9px] border px-3 py-1.5 text-xs font-medium ${
                editing
                  ? 'border-am-accent bg-am-accent-soft text-am-accent'
                  : 'border-am-border-strong bg-am-subtle text-am-soft hover:bg-am-hover hover:text-am-ink'
              }`}
            >
              <Edit3 className="h-3.5 w-3.5" />
              {editing ? '完成微调' : '微调角色 / 步骤'}
            </button>
          )}
        </div>
      </div>

      {/* 角色分工席位 */}
      <div className="border-b border-am-border px-6 py-4">
        <div className="mb-2 text-[11px] font-semibold tracking-wider text-am-muted uppercase">
          角色分工席位
        </div>
        <div className="divide-y divide-am-border">
          {draft.roles.map((r, idx) => (
            <div key={r.agentId} className="py-2.5 first:pt-1 last:pb-0">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  <div className="pt-0.5">
                    <AgentAvatar agent={findMember(r.agentId)} nameFallback={r.agentName} size="sm" />
                  </div>
                  {editing ? (
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] font-semibold text-am-ink">{r.agentName}</span>
                        <input
                          value={r.roleTitle}
                          onChange={(e) => updateRole(idx, { roleTitle: e.target.value })}
                          className="flex-1 rounded-[8px] border border-am-border-strong bg-am-subtle px-2 py-1 text-xs font-medium text-am-accent"
                        />
                      </div>
                      <textarea
                        rows={2}
                        value={r.responsibilities}
                        onChange={(e) => updateRole(idx, { responsibilities: e.target.value })}
                        className="w-full resize-none rounded-[8px] border border-am-border-strong bg-am-subtle px-2 py-1 text-xs text-am-soft"
                      />
                    </div>
                  ) : (
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[13px] font-semibold text-am-ink">{r.agentName}</span>
                        <span className="text-xs font-medium text-am-accent">· {r.roleTitle}</span>
                      </div>
                      <p className="mt-0.5 text-[12px] leading-relaxed text-am-soft">
                        {r.responsibilities}
                      </p>
                    </div>
                  )}
                </div>

                {editing ? (
                  <select
                    value={r.writeAccess}
                    onChange={(e) =>
                      updateRole(idx, {
                        writeAccess: e.target.value as 'read_only' | 'workspace_write',
                      })
                    }
                    className="rounded-[8px] border border-am-border-strong bg-am-subtle px-2 py-1 text-[11px] text-am-ink"
                  >
                    <option value="read_only">只读模式</option>
                    <option value="workspace_write">可写工作区</option>
                  </select>
                ) : (
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 rounded-[6px] px-2 py-0.5 text-[11px] font-medium ${
                      r.writeAccess === 'workspace_write'
                        ? 'bg-am-warn-soft text-am-warn'
                        : 'bg-am-subtle text-am-muted'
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
            </div>
          ))}
        </div>
      </div>

      {/* 串联步骤轴 */}
      <div className="px-6 py-4">
        <div className="mb-3 flex items-center justify-between">
          <span className="am-tabular text-[11px] font-semibold tracking-wider text-am-muted uppercase">
            执行步骤流水线 ({draft.steps.length} 步)
          </span>
          {editing && (
            <button
              type="button"
              onClick={addStep}
              className="am-pressable flex items-center gap-1 rounded-[8px] bg-am-subtle px-2.5 py-1 text-[11px] font-medium text-am-ink hover:bg-am-hover"
            >
              <Plus className="h-3 w-3" /> 增加步骤
            </button>
          )}
        </div>

        <div className="relative space-y-3 before:absolute before:top-3 before:bottom-3 before:left-[11px] before:w-px before:bg-am-border-strong">
          {draft.steps.map((s, idx) => (
            <div key={s.id} className="relative pl-8">
              <span
                className={`am-tabular absolute top-0.5 left-0 flex h-[23px] w-[23px] items-center justify-center rounded-full border font-mono text-[10px] font-semibold ${
                  s.status === 'done'
                    ? 'border-am-ok bg-am-ok-soft text-am-ok'
                    : 'border-am-border-strong bg-am-surface text-am-soft'
                }`}
              >
                {String(s.order).padStart(2, '0')}
              </span>

              {editing ? (
                <div className="space-y-2 rounded-xl border border-am-border-strong bg-am-subtle/65 p-3">
                  <div className="flex items-center gap-2">
                    <input
                      value={s.title}
                      onChange={(e) => updateStep(idx, { title: e.target.value })}
                      className="flex-1 rounded-[8px] border border-am-border-strong bg-am-surface px-2.5 py-1 text-xs font-medium text-am-ink"
                    />
                    {draft.steps.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removeStep(idx)}
                        className="rounded p-1 text-am-danger hover:bg-am-danger-soft"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="space-y-1">
                      <select
                        value={s.assigneeAgentId}
                        onChange={(e) =>
                          updateStep(idx, {
                            assigneeAgentId: e.target.value,
                            assigneeModelId: undefined,
                          })
                        }
                        className="w-full rounded-[8px] border border-am-border-strong bg-am-surface px-2 py-1 text-[11px] text-am-ink"
                      >
                        {members.map((m) => (
                          <option key={m.id} value={m.id}>
                            负责人：{m.name}
                          </option>
                        ))}
                      </select>
                      <ModelPicker
                        agentId={s.assigneeAgentId}
                        value={s.assigneeModelId}
                        inheritLabel="模型：跟随本群"
                        variant="compact"
                        onChange={(nextModel) => updateStep(idx, { assigneeModelId: nextModel })}
                      />
                    </div>
                    <div className="space-y-1">
                      <select
                        value={s.reviewerAgentId ?? ''}
                        onChange={(e) =>
                          updateStep(idx, {
                            reviewerAgentId: e.target.value || undefined,
                            reviewerModelId: undefined,
                          })
                        }
                        className="w-full rounded-[8px] border border-am-border-strong bg-am-surface px-2 py-1 text-[11px] text-am-ink"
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
                      {s.reviewerAgentId && (
                        <ModelPicker
                          agentId={s.reviewerAgentId}
                          value={s.reviewerModelId}
                          inheritLabel="审查模型：跟随本群"
                          variant="compact"
                          onChange={(nextModel) => updateStep(idx, { reviewerModelId: nextModel })}
                        />
                      )}
                    </div>
                  </div>
                  <textarea
                    rows={2}
                    value={s.description}
                    onChange={(e) => updateStep(idx, { description: e.target.value })}
                    className="w-full resize-none rounded-[8px] border border-am-border-strong bg-am-surface px-2.5 py-1 text-xs text-am-soft"
                  />
                </div>
              ) : (
                <div className="flex flex-wrap items-start justify-between gap-2 pb-1">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-semibold text-am-ink">{s.title}</span>
                      {idx > 0 && Array.isArray(s.dependsOnOrders) && s.dependsOnOrders.length === 0 && (
                        <span className="rounded-[5px] bg-am-ok-soft px-1.5 py-0.5 text-[10px] font-medium text-am-ok">
                          并行只读
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[12px] leading-relaxed text-am-soft">{s.description}</p>
                    <p className="mt-0.5 text-[11px] text-am-muted">
                      交付物：<span className="font-medium text-am-ink">{s.expectedDeliverable}</span>
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-[11px]">
                    {isActionable ? (
                      <>
                        <div className="flex items-center gap-1">
                          <span className="text-am-muted">
                            {findMember(s.assigneeAgentId)?.name ?? '负责人'}:
                          </span>
                          <ModelPicker
                            agentId={s.assigneeAgentId}
                            value={s.assigneeModelId}
                            inheritLabel="默认模型"
                            variant="compact"
                            align="right"
                            onChange={(nextModel) => updateStep(idx, { assigneeModelId: nextModel })}
                          />
                        </div>
                        {s.reviewerAgentId && (
                          <span className="rounded-[6px] bg-am-subtle px-2 py-0.5 text-am-soft">
                            审查: {findMember(s.reviewerAgentId)?.name}
                            {s.reviewerModelId ? ` (${s.reviewerModelId})` : ''}
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <span className="rounded-[6px] bg-am-subtle px-2 py-0.5 font-medium text-am-ink">
                          {findMember(s.assigneeAgentId)?.name ?? '未指定'}
                          {s.assigneeModelId ? ` · ${s.assigneeModelId}` : ''}
                        </span>
                        {s.reviewerAgentId && (
                          <span className="rounded-[6px] bg-am-subtle/75 px-2 py-0.5 text-am-soft">
                            → 审查 {findMember(s.reviewerAgentId)?.name}
                          </span>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* 拍板操作底栏 */}
      {isActionable && (
        <div className="border-t border-am-border bg-am-subtle/60 px-6 py-3.5">
          {showMissingWorkspaceWarning && (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-am-warn/35 bg-am-warn-soft px-3.5 py-2.5 text-xs">
              <div className="flex min-w-0 flex-1 items-start gap-2 text-am-warn">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="leading-relaxed">
                  <strong>尚未绑定本地工作目录</strong>：当前方案包含「可写工作区」角色，若直接开工将自动降级为只读模式（无法直接修改本地代码，容易触发审查阻塞）。
                </span>
              </div>
              {onBindWorkspace && (
                <button
                  type="button"
                  onClick={onBindWorkspace}
                  className="am-pressable inline-flex shrink-0 items-center gap-1.5 rounded-[9px] border border-am-warn/40 bg-am-surface px-3 py-1.5 text-[11.5px] font-semibold text-am-warn hover:bg-am-warn/10"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  立即绑定工作目录
                </button>
              )}
            </div>
          )}

          {showFeedback && (
            <div className="mb-3 flex gap-2">
              <input
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && feedback.trim() && !busy) {
                    e.preventDefault();
                    void onRenegotiate(feedback);
                  }
                }}
                placeholder="输入修改意见，例如：让 Codex 和 Antigravity 互换角色，增加一步回归验证"
                className="flex-1 rounded-[10px] border border-am-border-strong bg-am-surface px-3.5 py-2 text-xs text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
              />
              <button
                type="button"
                disabled={busy || !feedback.trim()}
                onClick={() => void onRenegotiate(feedback)}
                className="am-btn-primary rounded-[10px] px-4 py-2 text-xs font-semibold disabled:opacity-45"
              >
                发送重议
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowFeedback((v) => !v)}
              disabled={busy}
              className="am-pressable flex items-center gap-1.5 rounded-[10px] px-3 py-2 text-xs font-medium text-am-soft hover:bg-am-hover hover:text-am-ink"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              提意见重排分工
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => void onApprove(draft)}
              className="am-btn-sage flex h-10 items-center gap-2 rounded-[11px] px-5 text-[13px] font-semibold disabled:opacity-50"
            >
              <CheckCircle2 className="h-4 w-4" />
              拍板并开工
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
