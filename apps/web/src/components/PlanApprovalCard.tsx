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
import { AgentAvatar } from './AgentAvatar';
import { ModelPicker } from './ModelPicker';

interface Props {
  plan: CollaborationPlan;
  members: AgentConfig[];
  isLatestPending: boolean;
  busy: boolean;
  onApprove: (editedPlan: CollaborationPlan) => Promise<void>;
  onRenegotiate: (feedback: string) => Promise<void>;
}

/**
 * 温暖明亮风《角色与流程拍板卡片》：支持就地微调角色/权限/步骤负责人，一键拍板开工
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
    // 正在本地微调草稿时，不因房间其他状态推送（如成员活动更新）覆盖用户编辑内容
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

  return (
    <div className="my-2 overflow-hidden rounded-3xl border border-[#F0C8A8] bg-white shadow-[0_8px_28px_rgba(160,105,60,0.10)]">
      {/* 卡片头部 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EFE4D6] bg-gradient-to-r from-[#FFF6EE] to-[#FDF9F3] px-5 py-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="rounded-lg bg-[#FFE6D1] px-2.5 py-0.5 text-[11px] font-semibold text-[#BF5322]">
              分工方案 v{draft.version}
            </span>
            {draft.approved ? (
              <span className="flex items-center gap-1 text-xs font-semibold text-[#2E7D58]">
                <CheckCircle2 className="h-3.5 w-3.5" /> 你已拍板锁定
              </span>
            ) : (
              <span className="text-xs font-semibold text-[#C97612]">大家商量好了，等你拍板</span>
            )}
          </div>
          <p className="mt-1.5 text-sm font-semibold text-[#2E221B]">{draft.summary}</p>
          <p className="mt-0.5 text-xs text-[#7A6555]">{draft.rationale}</p>
          {draft.consensusNotes && (
            <p className="mt-1.5 rounded-xl border border-[#F0DFCE] bg-white/80 px-2.5 py-1 text-[11px] text-[#6E5B4D]">
              <span className="font-semibold text-[#B86A14]">互评共识：</span>
              {draft.consensusNotes}
            </p>
          )}
        </div>

        {isLatestPending && !draft.approved && (
          <button
            onClick={() => setEditing((v) => !v)}
            className={`flex items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
              editing
                ? 'border-[#E07A48] bg-[#FFF0E3] text-[#C85A2B]'
                : 'border-[#E3D6C6] bg-white text-[#5A483B] hover:bg-[#FAF5EC]'
            }`}
          >
            <Edit3 className="h-3.5 w-3.5" />
            {editing ? '完成微调' : '手动调整角色/步骤'}
          </button>
        )}
      </div>

      {/* 动态角色分配区 */}
      <div className="border-b border-[#F0E6D9] px-5 py-4">
        <h4 className="mb-2.5 text-[11px] font-semibold tracking-wider text-[#8C7767] uppercase">
          商定的动态角色分配
        </h4>
        <div className="grid gap-2.5 sm:grid-cols-2">
          {draft.roles.map((r, idx) => (
            <div
              key={r.agentId}
              className="rounded-2xl border border-[#EDE2D4] bg-[#FCF9F4] p-3 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AgentAvatar agent={findMember(r.agentId)} nameFallback={r.agentName} size="xs" />
                  <span className="font-semibold text-[#2E221B]">{r.agentName}</span>
                </div>
                {editing ? (
                  <select
                    value={r.writeAccess}
                    onChange={(e) =>
                      updateRole(idx, {
                        writeAccess: e.target.value as 'read_only' | 'workspace_write',
                      })
                    }
                    className="rounded-lg border border-[#DFD2C1] bg-white px-1.5 py-0.5 text-[11px] text-[#3A2B20]"
                  >
                    <option value="read_only">只读模式</option>
                    <option value="workspace_write">可写工作区</option>
                  </select>
                ) : (
                  <span
                    className={`flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                      r.writeAccess === 'workspace_write'
                        ? 'bg-[#FEF3DF] text-[#B56A14]'
                        : 'bg-[#EFE7DC] text-[#7A6555]'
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
                    className="w-full rounded-lg border border-[#DFD2C1] bg-white px-2 py-1 text-xs font-medium text-[#C85A2B]"
                  />
                  <textarea
                    rows={2}
                    value={r.responsibilities}
                    onChange={(e) => updateRole(idx, { responsibilities: e.target.value })}
                    className="w-full resize-none rounded-lg border border-[#DFD2C1] bg-white px-2 py-1 text-[11px] text-[#5A483B]"
                  />
                </div>
              ) : (
                <>
                  <div className="mt-1.5 font-semibold text-[#C85A2B]">{r.roleTitle}</div>
                  <p className="mt-1 text-[11px] leading-relaxed text-[#6E5B4D]">
                    {r.responsibilities}
                  </p>
                </>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* 流程步骤区 */}
      <div className="px-5 py-4">
        <div className="mb-2.5 flex items-center justify-between">
          <h4 className="text-[11px] font-semibold tracking-wider text-[#8C7767] uppercase">
            协作执行流水线 ({draft.steps.length} 步)
          </h4>
          {editing && (
            <button
              onClick={addStep}
              className="flex items-center gap-1 rounded-lg bg-[#FFF0E3] px-2.5 py-1 text-[11px] font-medium text-[#C85A2B] hover:bg-[#FFE3CC]"
            >
              <Plus className="h-3 w-3" /> 增加步骤
            </button>
          )}
        </div>

        <div className="space-y-2">
          {draft.steps.map((s, idx) => (
            <div
              key={s.id}
              className="rounded-2xl border border-[#EDE2D4] bg-[#FCF9F4] px-3.5 py-2.5 text-xs"
            >
              {editing ? (
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold text-[#C85A2B]">#{idx + 1}</span>
                    <input
                      value={s.title}
                      onChange={(e) => updateStep(idx, { title: e.target.value })}
                      className="flex-1 rounded-lg border border-[#DFD2C1] bg-white px-2 py-1 text-xs font-medium text-[#2E221B]"
                    />
                    {draft.steps.length > 1 && (
                      <button
                        onClick={() => removeStep(idx)}
                        className="text-[#C94B4B] hover:text-[#A33636]"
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
                        className="w-full rounded-lg border border-[#DFD2C1] bg-white px-2 py-1 text-[11px] text-[#3A2B20]"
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
                        inheritLabel="模型：跟随本群设置"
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
                        className="w-full rounded-lg border border-[#DFD2C1] bg-white px-2 py-1 text-[11px] text-[#3A2B20]"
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
                    className="w-full resize-none rounded-lg border border-[#DFD2C1] bg-white px-2 py-1 text-[11px] text-[#5A483B]"
                  />
                </div>
              ) : (
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#FFE6D1] font-mono text-[11px] font-bold text-[#BF5322]">
                        {s.order}
                      </span>
                      <span className="font-semibold text-[#2E221B]">{s.title}</span>
                      {idx > 0 && Array.isArray(s.dependsOnOrders) && s.dependsOnOrders.length === 0 && (
                        <span className="rounded-md bg-[#EAF8F1] px-1.5 py-0.5 text-[10px] font-medium text-[#2F7A57]">
                          可并行
                        </span>
                      )}
                    </div>
                    <p className="mt-1 pl-7 text-[11px] text-[#6E5B4D]">{s.description}</p>
                    <p className="mt-1 pl-7 text-[11px] text-[#8C7767]">
                      预期产出：<span className="font-medium text-[#4A3A2E]">{s.expectedDeliverable}</span>
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1 text-[11px]">
                    <span className="rounded-lg bg-white border border-[#E6DBCD] px-2 py-0.5 font-medium text-[#3A2B20]">
                      主责：{findMember(s.assigneeAgentId)?.name ?? '未指定'}
                      {s.assigneeModelId ? ` · ${s.assigneeModelId}` : ''}
                    </span>
                    {s.reviewerAgentId && (
                      <span className="rounded-lg bg-[#FAF5EC] border border-[#E6DBCD] px-2 py-0.5 font-medium text-[#6E5B4D]">
                        审查：{findMember(s.reviewerAgentId)?.name ?? '未指定'}
                        {s.reviewerModelId ? ` · ${s.reviewerModelId}` : ''}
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
        <div className="border-t border-[#EFE4D6] bg-[#FAF4EB] px-5 py-3.5">
          {showFeedback && (
            <div className="mb-3 flex gap-2">
              <input
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                placeholder="输入修改意见，例如：让 Codex 和 Antigravity 互换角色，增加一步趣味测试"
                className="flex-1 rounded-2xl border border-[#DFD2C1] bg-white px-3.5 py-2 text-xs text-[#2E221B] placeholder-[#A59283] focus:border-[#E07A48] focus:outline-none"
              />
              <button
                disabled={busy || !feedback.trim()}
                onClick={() => void onRenegotiate(feedback)}
                className="rounded-2xl bg-[#D9822B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#C27120] disabled:opacity-50"
              >
                发送并重议
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              onClick={() => setShowFeedback((v) => !v)}
              disabled={busy}
              className="flex items-center gap-1.5 rounded-2xl border border-[#DFD2C1] bg-white px-3.5 py-2 text-xs font-medium text-[#5A483B] hover:bg-[#F3EBE0]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              打回重议分工
            </button>

            <button
              disabled={busy}
              onClick={() => void onApprove(draft)}
              className="flex items-center gap-1.5 rounded-2xl bg-gradient-to-r from-[#3F8E68] to-[#2F7A57] px-5 py-2 text-xs font-semibold text-white shadow-md shadow-[#3F8E68]/25 hover:opacity-95 disabled:opacity-50"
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
