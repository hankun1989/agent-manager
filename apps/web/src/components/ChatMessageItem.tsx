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

/** 带语言标签与右上角一键复制按钮的光学代码块容器 */
function PrismCodePre({ children }: { children?: ReactNode }) {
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
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="my-2.5 overflow-hidden rounded-xl border border-[#E6D8C7] bg-[#F8F2E8]">
      <div className="flex items-center justify-between border-b border-[#EAE0D2] bg-[#F2E9DC]/85 px-3 py-1.5 text-[10px]">
        <span className="font-mono font-semibold tracking-wider text-[#8C7767]">
          {lang || 'CODE'}
        </span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 rounded-md border border-[#DFD2C1] bg-white/90 px-2 py-0.5 font-medium text-[#5A483B] transition hover:border-[#E07A48] hover:text-[#C85A2B]"
        >
          {copied ? <Check className="h-2.5 w-2.5 text-[#2F7A57]" /> : <Copy className="h-2.5 w-2.5" />}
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
  pre: ({ children }) => <PrismCodePre>{children}</PrismCodePre>,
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
  actionBusy: boolean;
  onApprovePlan: (editedPlan: CollaborationPlan) => Promise<void>;
  onRenegotiate: (feedback: string) => Promise<void>;
  onRespondPermission: (permId: string, decision: 'approve' | 'reject') => Promise<void>;
}

/**
 * 独立 memo 化的单条消息组件：隔离高频流式 delta 与秒表跳动，避免长对话整树重渲染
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
  actionBusy,
  onApprovePlan,
  onRenegotiate,
  onRespondPermission,
}: Props) {
  const [isThinkingOpen, setIsThinkingOpen] = useState(false);
  const [traceCopied, setTraceCopied] = useState(false);
  const [permBusy, setPermBusy] = useState(false);

  const traceStepCount = useMemo(() => countTraceSteps(msg.thinking), [msg.thinking]);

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
      <div className="my-2 overflow-hidden rounded-3xl border border-[#F0B892] bg-[#FFF9F3] shadow-[0_8px_24px_rgba(180,95,40,0.10)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F2DFCF] bg-gradient-to-r from-[#FFF0E2] to-[#FFF8F1] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-[#C85A2B]" />
            <span className="text-xs font-bold text-[#2E221B]">
              {perm.agentName} 请求敏感操作授权
            </span>
            <span
              className={`rounded-md px-2 py-0.5 text-[10px] font-semibold ${
                perm.riskLevel === 'high'
                  ? 'bg-[#FFE4E4] text-[#B83B3B]'
                  : 'bg-[#FEF3DF] text-[#B86A14]'
              }`}
            >
              {perm.riskLevel === 'high' ? '高危命令' : '跨区路径'}
            </span>
          </div>
          {perm.status === 'approved' && (
            <span className="flex items-center gap-1 text-xs font-semibold text-[#2E7D58]">
              <CheckCircle2 className="h-3.5 w-3.5" /> 你已允许本次操作
            </span>
          )}
          {perm.status === 'rejected' && (
            <span className="flex items-center gap-1 text-xs font-semibold text-[#B83B3B]">
              <XCircle className="h-3.5 w-3.5" /> 已拒绝该操作
            </span>
          )}
          {perm.status === 'cancelled' && (
            <span className="text-xs font-medium text-[#8C7767]">已随任务暂停取消</span>
          )}
        </div>
        <div className="space-y-2 px-5 py-3.5 text-xs">
          <div className="font-semibold text-[#4A3A2E]">操作：{perm.toolTitle}</div>
          <pre className="overflow-x-auto rounded-xl border border-[#EDE0D1] bg-white px-3 py-2 font-mono text-[11px] whitespace-pre-wrap text-[#5A483B]">
            {perm.detail}
          </pre>
          {isPending && (
            <div className="flex items-center justify-end gap-2 pt-1.5">
              <button
                type="button"
                disabled={permBusy}
                onClick={() => void handleDecision('reject')}
                className="rounded-2xl border border-[#E5C9C9] bg-white px-4 py-1.5 text-xs font-semibold text-[#B83B3B] hover:bg-[#FFF2F2] disabled:opacity-50"
              >
                拒绝此操作
              </button>
              <button
                type="button"
                disabled={permBusy}
                onClick={() => void handleDecision('approve')}
                className="rounded-2xl bg-gradient-to-r from-[#3F8E68] to-[#2F7A57] px-4 py-1.5 text-xs font-semibold text-white shadow-sm hover:opacity-95 disabled:opacity-50"
              >
                {permBusy ? '确认中…' : '允许本次执行'}
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (msg.kind === 'plan_card' && msg.metadata?.plan) {
    const cardPlan = msg.metadata.plan as CollaborationPlan;
    return (
      <PlanApprovalCard
        plan={isLatestPendingPlan && latestRoomPlan ? latestRoomPlan : cardPlan}
        members={activeMembers}
        isLatestPending={isLatestPendingPlan}
        busy={actionBusy}
        onApprove={onApprovePlan}
        onRenegotiate={onRenegotiate}
      />
    );
  }

  if (msg.kind === 'usage_card' && msg.metadata?.usage) {
    return (
      <UsageSummaryCard
        usage={msg.metadata.usage as UsageSummary}
        agentById={agentById}
        title="任务完结 · 各 CLI 用量统计报告"
      />
    );
  }

  if (msg.senderType === 'system') {
    const isErr = msg.kind === 'error';
    const isStepStart = msg.kind === 'step_start';
    return (
      <div
        className={`rounded-2xl border px-4 py-2.5 text-xs ${
          isErr
            ? 'border-[#F3C2C2] bg-[#FFF3F3] text-[#B83B3B]'
            : isStepStart
              ? 'border-[#BCE2CE] bg-[#EFFAF4] text-[#266B4C]'
              : 'border-[#EAE0D3] bg-[#F6F0E6] text-[#665345]'
        }`}
      >
        <div className="am-markdown">
          <Markdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>
            {msg.content}
          </Markdown>
        </div>
      </div>
    );
  }

  if (msg.senderType === 'user') {
    const msgAtts = (msg.metadata?.attachments as AttachmentItem[] | undefined) ?? [];
    return (
      <div className="flex justify-end">
        <div className="max-w-[82%] rounded-3xl rounded-tr-md border border-[#F4C9A8] bg-[#FFF0E3] px-4 py-3 text-sm text-[#3B281B] shadow-[0_2px_10px_rgba(200,110,50,0.08)]">
          <div className="mb-1 flex items-center justify-end gap-2 text-[11px] text-[#C05A2B]">
            <span className="font-semibold">{msg.senderName}</span>
          </div>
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

  const isErrBubble = msg.kind === 'error';
  const isMsgStreaming = !isErrBubble && (Boolean(msg.metadata?.streaming) || Boolean(activity));
  const startedIso = String(activity?.startedAt ?? msg.metadata?.startedAt ?? msg.createdAt);
  const elapsedLabel = formatElapsed(startedIso, liveNowMs ?? Date.now());
  const finishedDurationMs =
    typeof msg.metadata?.durationMs === 'number' ? msg.metadata.durationMs : undefined;
  const liveDetail =
    activity?.detail || extractLatestThoughtLine(msg.thinking) || '正在唤醒进程并梳理上下文…';

  return (
    <div className="flex items-start gap-3">
      <div
        className={`relative shrink-0 rounded-2xl transition ${
          isMsgStreaming ? 'ring-2 ring-[#E07A48]/45 animate-pulse' : ''
        }`}
      >
        <AgentAvatar agent={agent} nameFallback={msg.senderName} size="md" />
      </div>
      <div
        className={`min-w-0 flex-1 rounded-3xl rounded-tl-md border px-4 py-3 shadow-[0_2px_10px_rgba(120,85,50,0.05)] transition ${
          isErrBubble
            ? 'border-[#F3C8C8] bg-[#FFF6F6]'
            : isMsgStreaming
              ? 'border-[#E07A48]/55 bg-white ring-1 ring-[#F4C9A8]/55'
              : 'border-[#EAE0D3] bg-white'
        }`}
      >
        <div className="mb-1.5 flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold text-[#2E221B]">{msg.senderName}</span>
          {msg.roleBadge && (
            <span className="rounded-lg bg-[#FFF0E3] px-2 py-0.5 text-[10px] font-semibold text-[#C85A2B]">
              {msg.roleBadge}
            </span>
          )}
          {typeof msg.metadata?.modelId === 'string' && msg.metadata.modelId && (
            <span className="rounded-md border border-[#E8DECFC0] bg-[#FAF5EC] px-1.5 py-0.5 font-mono text-[10px] text-[#6E5B4D]">
              {msg.metadata.modelId}
            </span>
          )}
          {isMsgStreaming ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-[#F0C8A8] bg-[#FFF4EB] px-2 py-0.5 text-[10px] font-semibold text-[#C85A2B]">
              <Loader2 className="h-2.5 w-2.5 animate-spin" />
              正在工作 · {elapsedLabel}
            </span>
          ) : finishedDurationMs ? (
            <span className="rounded-full bg-[#F4ECE0] px-2 py-0.5 text-[10px] text-[#7A6555]">
              已执行 {(finishedDurationMs / 1000).toFixed(1)}s
            </span>
          ) : null}
          <span className="text-[10px] text-[#A28F80]">
            {new Date(msg.createdAt).toLocaleTimeString('zh-CN', {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            })}
          </span>
        </div>

        {(Boolean(msg.thinking) || isMsgStreaming) && (
          <div className="mb-2.5 overflow-hidden rounded-xl border border-[#EDE2D3] bg-[#FAF6F0]">
            <button
              type="button"
              onClick={() => setIsThinkingOpen((v) => !v)}
              className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-[11px] font-medium text-[#6E5B4D] transition hover:bg-[#F5EDE1] hover:text-[#2E221B]"
            >
              {isMsgStreaming ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#E07A48]" />
              ) : (
                <Sparkles className="h-3 w-3 shrink-0 text-[#D97736]" />
              )}
              <span className="shrink-0 font-semibold text-[#4A3A2E]">
                {isMsgStreaming
                  ? `正在思考与调用工具 · ${elapsedLabel}`
                  : `已思考${finishedDurationMs ? ` ${(finishedDurationMs / 1000).toFixed(1)}s` : ''} · ${traceStepCount} 条轨迹`}
              </span>
              {!isThinkingOpen && (
                <span className="ml-1 min-w-0 flex-1 truncate font-mono text-[10px] font-normal text-[#8C7767]">
                  · {liveDetail}
                </span>
              )}
              <span className="ml-auto flex shrink-0 items-center gap-0.5 text-[10px] text-[#9E8B7C]">
                {isThinkingOpen ? '收起' : '展开明细'}
                {isThinkingOpen ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <ChevronRight className="h-3 w-3" />
                )}
              </span>
            </button>
            {isMsgStreaming && <div className="am-shimmer-bar h-0.5 w-full" />}
            {isThinkingOpen && msg.thinking && (
              <div className="border-t border-[#EDE2D3] bg-[#FCF9F4]">
                <div className="flex items-center justify-between border-b border-[#F2E9DC] px-3 py-1 text-[10px] text-[#8C7767]">
                  <span>原始思考与工具执行日志</span>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(msg.thinking ?? '');
                      setTraceCopied(true);
                      setTimeout(() => setTraceCopied(false), 1500);
                    }}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-white hover:text-[#C85A2B]"
                  >
                    <Copy className="h-2.5 w-2.5" />
                    {traceCopied ? '已复制' : '复制轨迹'}
                  </button>
                </div>
                <pre className="max-h-60 overflow-y-auto px-3 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-[#6E5B4D]">
                  {msg.thinking}
                </pre>
              </div>
            )}
          </div>
        )}

        {!msg.content && isMsgStreaming ? (
          <div className="flex items-center gap-2 text-xs text-[#6E5B4D]">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#E07A48]" />
            <span className="truncate">{liveDetail}</span>
          </div>
        ) : (
          <>
            <div className={`am-markdown ${isErrBubble ? 'text-[#B83B3B]' : ''}`}>
              <Markdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>
                {msg.content}
              </Markdown>
            </div>
            {isMsgStreaming && Boolean(msg.content.trim()) && (
              <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-[#F2D9C2] bg-[#FFF8F2] px-3 py-1.5 text-[11px] text-[#8C5B38]">
                <span className="flex min-w-0 items-center gap-1.5">
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[#E07A48]" />
                  <span className="truncate">
                    <strong>{msg.senderName}</strong> 正在继续执行：{liveDetail}
                  </span>
                </span>
                <span className="shrink-0 font-mono text-[10px] text-[#B86A14]">{elapsedLabel}</span>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
});
