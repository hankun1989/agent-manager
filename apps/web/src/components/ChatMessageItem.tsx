import type {
  AgentConfig,
  AttachmentItem,
  ChatMessage,
  CollaborationPlan,
  PendingPermissionRequest,
  RoomActivityItem,
  UsageSummary,
} from '@am/shared';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
  ShieldAlert,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { isValidElement, memo, useMemo, useState, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { AgentAvatar } from './AgentAvatar';
import { AttachmentList } from './AttachmentList';
import { PlanApprovalCard } from './PlanApprovalCard';
import { toast } from './Toaster';
import { UsageSummaryCard } from './UsageSummaryCard';

export function formatElapsed(startedIso?: string, nowMs = Date.now()): string {
  if (!startedIso) return '0s';
  const sec = Math.max(0, Math.floor((nowMs - new Date(startedIso).getTime()) / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m${String(s).padStart(2, '0')}s`;
}

function extractLatestThoughtLine(thinking?: string): string {
  if (!thinking) return '';
  const lines = thinking
    .split('\n')
    .map((l) => l.replace(/[*`#>]+/g, '').trim())
    .filter(Boolean);
  const last = lines[lines.length - 1] ?? '';
  if (!last) return '';
  const cleaned = last.replace(/\/bin\/(?:z?sh|bash)\s+-l?c\s+['"]?(.*?)['"]?$/, '$1').trim();
  return cleaned.length > 76 ? `${cleaned.slice(0, 74)}…` : cleaned;
}

function countTraceSteps(thinking?: string): number {
  if (!thinking) return 0;
  return thinking
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean).length;
}

function extractTextFromReactNode(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractTextFromReactNode).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractTextFromReactNode(node.props.children);
  }
  return '';
}

/** 双态自适应代码块容器（含语言标签与右上角复制按钮） */
function StudioCodePre({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);

  const { lang, rawCode } = useMemo(() => {
    let detectedLang = '';
    if (isValidElement<{ className?: string; children?: ReactNode }>(children)) {
      const cls = children.props.className ?? '';
      const m = cls.match(/language-([a-z0-9_+-]+)/i);
      if (m?.[1]) detectedLang = m[1].toUpperCase();
    }
    return {
      lang: detectedLang,
      rawCode: extractTextFromReactNode(children).replace(/\n$/, ''),
    };
  }, [children]);

  const handleCopy = async () => {
    if (!rawCode) return;
    await navigator.clipboard.writeText(rawCode);
    setCopied(true);
    toast.success('已复制代码片段', lang ? `${lang} 代码已写入剪贴板` : undefined);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div
      style={{ backgroundColor: 'var(--am-code-bg)' }}
      className="my-2.5 overflow-hidden rounded-xl border border-am-border"
    >
      <div
        style={{ backgroundColor: 'var(--am-code-head)' }}
        className="flex items-center justify-between border-b border-am-border px-3 py-1.5 text-[10px]"
      >
        <span className="font-mono font-semibold tracking-wider text-am-muted">
          {lang || 'CODE'}
        </span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="am-pressable inline-flex items-center gap-1 rounded-[6px] border border-am-border bg-am-surface px-2 py-0.5 font-medium text-am-soft hover:border-am-border-strong hover:text-am-ink"
        >
          {copied ? <Check className="h-2.5 w-2.5 text-am-ok" /> : <Copy className="h-2.5 w-2.5" />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre className="!my-0 !rounded-none !border-0 !bg-transparent px-3.5 py-2.5">
        {children}
      </pre>
    </div>
  );
}

const MARKDOWN_COMPONENTS: Components = {
  pre: ({ children }) => <StudioCodePre>{children}</StudioCodePre>,
};

interface Props {
  msg: ChatMessage;
  agent?: AgentConfig;
  agentById: Map<string, AgentConfig>;
  activeMembers: AgentConfig[];
  activity?: RoomActivityItem;
  /** 仅流式进行中的消息才传入动态跳动的 nowMs，确保已完成消息零重渲染 */
  liveNowMs?: number;
  isLatestPendingPlan: boolean;
  latestRoomPlan?: CollaborationPlan;
  workspaceDir?: string;
  actionBusy: boolean;
  onApprovePlan: (editedPlan: CollaborationPlan) => Promise<void>;
  onRenegotiate: (feedback: string) => Promise<void>;
  onOpenBindWorkspace?: () => void;
  onRespondPermission: (permId: string, decision: 'approve' | 'reject') => Promise<void>;
}

/**
 * 独立 memo 化的单条消息组件：
 * 去盒化文档排版（自适应纯白日光与石墨深色模式）
 */
export const ChatMessageItem = memo(function ChatMessageItem({
  msg,
  agent,
  agentById,
  activeMembers,
  activity,
  liveNowMs,
  isLatestPendingPlan,
  latestRoomPlan,
  workspaceDir,
  actionBusy,
  onApprovePlan,
  onRenegotiate,
  onOpenBindWorkspace,
  onRespondPermission,
}: Props) {
  const [isThinkingOpen, setIsThinkingOpen] = useState(false);
  const [traceCopied, setTraceCopied] = useState(false);
  const [permBusy, setPermBusy] = useState(false);

  const traceStepCount = useMemo(() => countTraceSteps(msg.thinking), [msg.thinking]);

  // 1. 高危/跨区操作交互式授权卡
  if (msg.kind === 'permission_card' && msg.metadata?.permission) {
    const perm = msg.metadata.permission as PendingPermissionRequest;
    const isPending = perm.status === 'pending';
    const handleDecision = async (decision: 'approve' | 'reject') => {
      if (permBusy || !isPending) return;
      setPermBusy(true);
      try {
        await onRespondPermission(perm.id, decision);
      } finally {
        setPermBusy(false);
      }
    };

    return (
      <div className="am-paper-card my-2 overflow-hidden rounded-2xl border-am-warn/40">
        <div className="h-0.5 w-full bg-am-warn" />
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-am-border bg-am-warn-soft/50 px-5 py-3">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-am-warn" />
            <span className="text-[13px] font-semibold text-am-ink">
              {perm.agentName} 请求敏感操作授权
            </span>
            <span
              className={`rounded-[6px] px-2 py-0.5 text-[10px] font-semibold ${
                perm.riskLevel === 'high'
                  ? 'bg-am-danger-soft text-am-danger'
                  : 'bg-am-warn-soft text-am-warn'
              }`}
            >
              {perm.riskLevel === 'high' ? '高危命令' : '跨区路径'}
            </span>
          </div>
          {perm.status === 'approved' && (
            <span className="flex items-center gap-1 text-xs font-semibold text-am-ok">
              <CheckCircle2 className="h-3.5 w-3.5" /> 已允许执行
            </span>
          )}
          {perm.status === 'rejected' && (
            <span className="flex items-center gap-1 text-xs font-semibold text-am-danger">
              <XCircle className="h-3.5 w-3.5" /> 已拒绝执行
            </span>
          )}
          {perm.status === 'cancelled' && (
            <span className="text-xs font-medium text-am-muted">已随任务暂停取消</span>
          )}
        </div>
        <div className="space-y-2.5 px-5 py-3.5 text-xs">
          <div className="font-medium text-am-soft">操作：{perm.toolTitle}</div>
          <pre className="overflow-x-auto rounded-[10px] border border-am-border bg-am-subtle px-3 py-2 font-mono text-[11px] whitespace-pre-wrap text-am-ink">
            {perm.detail}
          </pre>
          {isPending && (
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={permBusy}
                onClick={() => void handleDecision('reject')}
                className="am-pressable rounded-[10px] border border-am-danger/30 bg-am-surface px-3.5 py-1.5 text-xs font-medium text-am-danger hover:bg-am-danger-soft disabled:opacity-50"
              >
                拒绝此操作
              </button>
              <button
                type="button"
                disabled={permBusy}
                onClick={() => void handleDecision('approve')}
                className="am-btn-sage rounded-[10px] px-4 py-1.5 text-xs font-semibold disabled:opacity-50"
              >
                {permBusy ? '确认中…' : '允许本次执行'}
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // 2. 立项拍板书页
  if (msg.kind === 'plan_card' && msg.metadata?.plan) {
    const cardPlan = msg.metadata.plan as CollaborationPlan;
    return (
      <PlanApprovalCard
        plan={isLatestPendingPlan && latestRoomPlan ? latestRoomPlan : cardPlan}
        members={activeMembers}
        workspaceDir={workspaceDir}
        isLatestPending={isLatestPendingPlan}
        busy={actionBusy}
        onApprove={onApprovePlan}
        onRenegotiate={onRenegotiate}
        onBindWorkspace={onOpenBindWorkspace}
      />
    );
  }

  // 3. 任务完结用量报告卡
  if (msg.kind === 'usage_card' && msg.metadata?.usage) {
    return (
      <UsageSummaryCard
        usage={msg.metadata.usage as UsageSummary}
        agentById={agentById}
        title="任务完结 · 各 CLI 用量统计报告"
      />
    );
  }

  // 4. 系统消息：错误保持醒目提示面，常规阶段推进收束为精致分隔线
  if (msg.senderType === 'system') {
    if (msg.kind === 'error') {
      return (
        <div className="my-1.5 flex items-start gap-2.5 rounded-xl border border-am-danger/30 bg-am-danger-soft px-4 py-2.5 text-xs text-am-danger">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <div className="min-w-0 flex-1 am-markdown [&_p]:!text-xs [&_p]:!text-am-danger">
            <Markdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>
              {msg.content}
            </Markdown>
          </div>
        </div>
      );
    }

    const isStepStart = msg.kind === 'step_start';
    return (
      <div className="my-2 flex items-center gap-3 py-1">
        <div className="h-px w-6 shrink-0 bg-am-border-strong" />
        <div className="flex min-w-0 flex-1 items-baseline gap-2 text-[12px] leading-relaxed text-am-soft">
          <span
            className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
              isStepStart ? 'bg-am-ok' : 'bg-am-muted'
            }`}
          />
          <div className="min-w-0 flex-1 [&_code]:rounded [&_code]:bg-am-subtle [&_code]:px-1 [&_code]:font-mono [&_code]:text-[11px] [&_code]:text-am-ink [&_p]:inline [&_strong]:font-semibold [&_strong]:text-am-ink">
            <Markdown remarkPlugins={[remarkGfm]}>{msg.content}</Markdown>
          </div>
        </div>
        <div className="h-px flex-1 bg-am-border" />
      </div>
    );
  }

  // 5. 用户发言：现代纯净气泡（浅色极简浅灰石色、深色石墨气泡，类似 Codex / Linear 质感）
  if (msg.senderType === 'user') {
    const msgAtts = (msg.metadata?.attachments as AttachmentItem[] | undefined) ?? [];
    return (
      <div className="my-1.5 flex justify-end">
        <div className="max-w-[80%] rounded-2xl rounded-tr-[5px] border border-am-border bg-am-user-bubble px-4 py-2.5 text-[14.5px] text-am-ink">
          {msg.content && (
            <div className="am-markdown">
              <Markdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>
                {msg.content}
              </Markdown>
            </div>
          )}
          {msgAtts.length > 0 && <AttachmentList items={msgAtts} />}
        </div>
      </div>
    );
  }

  // 6. Agent 成员发言：去盒化直接落在纯净画布上
  const isErrBubble = msg.kind === 'error';
  const isMsgStreaming = !isErrBubble && (Boolean(msg.metadata?.streaming) || Boolean(activity));
  const startedIso = String(activity?.startedAt ?? msg.metadata?.startedAt ?? msg.createdAt);
  const elapsedLabel = formatElapsed(startedIso, liveNowMs ?? Date.now());
  const finishedDurationMs =
    typeof msg.metadata?.durationMs === 'number' ? msg.metadata.durationMs : undefined;
  const liveDetail =
    activity?.detail || extractLatestThoughtLine(msg.thinking) || '正在梳理上下文…';
  const modelId = typeof msg.metadata?.modelId === 'string' ? msg.metadata.modelId : '';

  return (
    <article className="grid grid-cols-[32px_minmax(0,1fr)] items-start gap-3.5 py-2">
      <div className="pt-0.5">
        <AgentAvatar
          agent={agent}
          nameFallback={msg.senderName}
          size="md"
          working={isMsgStreaming}
        />
      </div>

      <div className="min-w-0">
        <header className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-[13px] font-semibold text-am-ink">{msg.senderName}</span>
          {msg.roleBadge && (
            <span className="rounded-[5px] bg-am-subtle px-1.5 py-0.5 text-[11px] font-medium text-am-soft">
              {msg.roleBadge}
            </span>
          )}
          {modelId && <span className="font-mono text-[11px] text-am-muted">{modelId}</span>}
          <span className="am-tabular text-[11px] text-am-muted">
            {isMsgStreaming ? (
              <span className="inline-flex items-center gap-1 font-medium text-am-ok">
                <Loader2 className="h-2.5 w-2.5 animate-spin" />
                运行中 {elapsedLabel}
              </span>
            ) : (
              <>
                {finishedDurationMs ? `${(finishedDurationMs / 1000).toFixed(1)}s · ` : ''}
                {new Date(msg.createdAt).toLocaleTimeString('zh-CN', {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </>
            )}
          </span>
        </header>

        {(Boolean(msg.thinking) || isMsgStreaming) && (
          <div className="mb-2">
            <button
              type="button"
              onClick={() => setIsThinkingOpen((v) => !v)}
              className="inline-flex max-w-full items-center gap-1.5 rounded-[8px] px-2 py-1 -ml-2 text-left text-[12px] text-am-soft transition-colors duration-150 hover:bg-am-subtle hover:text-am-ink"
            >
              {isThinkingOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-am-muted" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-am-muted" />
              )}
              {isMsgStreaming ? <Sparkles className="h-3 w-3 shrink-0 text-am-accent" /> : null}
              <span className="am-tabular shrink-0 font-medium">
                {isMsgStreaming
                  ? '正在思考与调用工具'
                  : `思考过程${traceStepCount > 0 ? ` (${traceStepCount} 步)` : ''}`}
              </span>
              {!isThinkingOpen && (
                <span className="min-w-0 truncate font-mono text-[11px] text-am-muted">
                  {liveDetail}
                </span>
              )}
            </button>

            {isThinkingOpen && msg.thinking && (
              <div className="mt-1.5 overflow-hidden rounded-xl border border-am-border bg-am-subtle/60">
                <div className="flex items-center justify-between border-b border-am-border px-3 py-1 text-[10px] text-am-muted">
                  <span>思考与工具调用轨迹</span>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(msg.thinking ?? '');
                      setTraceCopied(true);
                      toast.success('已复制思考轨迹');
                      setTimeout(() => setTraceCopied(false), 1500);
                    }}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-am-surface hover:text-am-ink"
                  >
                    <Copy className="h-2.5 w-2.5" />
                    {traceCopied ? '已复制' : '复制'}
                  </button>
                </div>
                <pre className="max-h-60 overflow-y-auto px-3 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-am-soft">
                  {msg.thinking}
                </pre>
              </div>
            )}
          </div>
        )}

        {isErrBubble ? (
          <div className="rounded-xl border border-am-danger/30 bg-am-danger-soft px-3.5 py-2.5 text-xs text-am-danger">
            <div className="am-markdown [&_p]:!text-am-danger">
              <Markdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>
                {msg.content}
              </Markdown>
            </div>
          </div>
        ) : !msg.content && isMsgStreaming ? (
          <div className="flex items-center gap-2 py-0.5 text-[13px] text-am-muted">
            <span className="truncate">{liveDetail}</span>
          </div>
        ) : (
          <div className="max-w-[74ch]">
            <div className="am-markdown">
              <Markdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>
                {msg.content}
              </Markdown>
            </div>
          </div>
        )}
      </div>
    </article>
  );
});
