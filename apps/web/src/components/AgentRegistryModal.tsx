import type {
  AgentConfig,
  AgentModelCatalog,
  DiscoveredCliCandidate,
  ReasoningEffort,
  UpsertAgentInput,
} from '@am/shared';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Terminal,
  Trash2,
  Wand2,
  X,
  XCircle,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { AgentAvatar } from './AgentAvatar';
import { ModelPicker } from './ModelPicker';
import { confirmDialog, toast } from './Toaster';

interface Props {
  agents: AgentConfig[];
  onClose: () => void;
  onRefresh: () => Promise<void>;
}

const EMPTY_FORM: UpsertAgentInput = {
  name: '',
  slug: '',
  protocol: 'cli',
  command: '',
  args: ['{{prompt}}'],
  promptMode: 'arg',
  outputParser: 'plain_text',
  readOnlyArgs: [],
  writeArgs: [],
  defaultModel: '',
  preferredEffort: 'auto',
  avatarColor: '#E07A48',
  icon: '',
  enabled: true,
  capabilities: {
    summary: '',
    strengths: [],
    canEditFiles: true,
    canRunCommands: true,
    speedTier: 'balanced',
  },
};

export function AgentRegistryModal({ agents, onClose, onRefresh }: Props) {
  const [tab, setTab] = useState<'list' | 'add' | 'discover'>('list');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<UpsertAgentInput>(EMPTY_FORM);
  const [argsText, setArgsText] = useState('{{prompt}}');
  const [strengthsText, setStrengthsText] = useState('');
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testingAll, setTestingAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [candidates, setCandidates] = useState<DiscoveredCliCandidate[]>([]);
  const [adaptersDir, setAdaptersDir] = useState('~/.am/adapters');
  const [scanning, setScanning] = useState(false);

  const [helperAgentId, setHelperAgentId] = useState<string>(
    agents.find((a) => a.enabled && a.detected)?.id ?? agents[0]?.id ?? '',
  );
  const [aiDesc, setAiDesc] = useState('');
  const [aiHelpText, setAiHelpText] = useState('');
  const [aiGenerating, setAiGenerating] = useState(false);
  const [editingCatalog, setEditingCatalog] = useState<AgentModelCatalog | null>(null);

  const handleQuickChangeDefaultModel = async (agent: AgentConfig, nextModel?: string) => {
    try {
      await api.updateAgent(agent.id, { defaultModel: nextModel ?? '' });
      await onRefresh();
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : String(err) });
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const openEdit = (agent: AgentConfig) => {
    setEditingId(agent.id);
    setForm({
      name: agent.name,
      slug: agent.slug,
      protocol: agent.protocol,
      command: agent.command,
      args: agent.args,
      promptMode: agent.promptMode,
      outputParser: agent.outputParser,
      readOnlyArgs: agent.readOnlyArgs,
      writeArgs: agent.writeArgs,
      defaultModel: agent.defaultModel ?? '',
      preferredEffort: agent.preferredEffort ?? 'auto',
      avatarColor: agent.avatarColor,
      icon: agent.icon,
      enabled: agent.enabled,
      capabilities: { ...agent.capabilities },
    });
    setArgsText(agent.args.join(' '));
    setStrengthsText(agent.capabilities.strengths.join(', '));
    setNotice(null);
    setTab('add');
  };

  const resetForm = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setArgsText('{{prompt}}');
    setStrengthsText('');
  };

  const handleToggleEnabled = async (agent: AgentConfig) => {
    try {
      await api.updateAgent(agent.id, { enabled: !agent.enabled });
      await onRefresh();
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleDelete = async (agent: AgentConfig) => {
    const ok = await confirmDialog({
      title: `彻底移除「${agent.name}」？`,
      description: '移除后仍可随时通过本机自动扫描或手动配置重新添加。',
      confirmLabel: '确认移除',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await api.deleteAgent(agent.id);
      await onRefresh();
      setNotice({ type: 'ok', text: `已彻底移除 ${agent.name}` });
      toast.success(`已从花名册移除「${agent.name}」`);
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleTest = async (agent: AgentConfig) => {
    setTestingId(agent.id);
    setNotice(null);
    try {
      const res = await api.testAgent(agent.id);
      await onRefresh();
      setNotice({
        type: res.ok ? 'ok' : 'err',
        text: `${agent.name} 自检结果：${res.message}`,
      });
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setTestingId(null);
    }
  };

  const handleTestAll = async () => {
    if (agents.length === 0 || testingAll) return;
    setTestingAll(true);
    setNotice(null);
    try {
      const results = await Promise.all(
        agents.map(async (a) => {
          try {
            const res = await api.testAgent(a.id);
            return { name: a.name, ok: res.ok };
          } catch {
            return { name: a.name, ok: false };
          }
        }),
      );
      await onRefresh();
      const okNames = results.filter((r) => r.ok).map((r) => r.name);
      const failNames = results.filter((r) => !r.ok).map((r) => r.name);
      setNotice({
        type: failNames.length === 0 ? 'ok' : okNames.length > 0 ? 'ok' : 'err',
        text:
          failNames.length === 0
            ? `全员实测通过！共 ${okNames.length} 位全部可用（${okNames.join('、')}）`
            : `实测完成：可用 ${okNames.length} 位（${okNames.join('、') || '无'}）；需登录或排查 ${failNames.length} 位（${failNames.join('、')}，详情见卡片下方提示）`,
      });
    } finally {
      setTestingAll(false);
    }
  };

  const handleSaveForm = async () => {
    if (!form.name.trim() || !form.slug.trim() || !form.command.trim()) {
      setNotice({ type: 'err', text: '名称、@slug 和本机命令路径为必填项' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const parsedArgs = argsText.trim().split(/\s+/).filter(Boolean);
      const parsedStrengths = strengthsText
        .split(/[,，、]/)
        .map((s) => s.trim())
        .filter(Boolean);

      const payload: UpsertAgentInput = {
        ...form,
        args: form.protocol === 'acp' ? (argsText.trim() ? parsedArgs : []) : parsedArgs,
        promptMode: form.protocol === 'acp' ? 'acp' : form.promptMode,
        outputParser: form.protocol === 'acp' ? 'acp_rpc' : form.outputParser,
        icon: (form.icon || form.name.slice(0, 2)).toUpperCase(),
        capabilities: {
          ...form.capabilities,
          summary: form.capabilities.summary.trim() || '本地 CLI 智能体成员',
          strengths: parsedStrengths.length > 0 ? parsedStrengths : ['通用协作'],
        },
      };

      if (editingId) {
        await api.updateAgent(editingId, payload);
        setNotice({ type: 'ok', text: `已更新「${payload.name}」配置` });
      } else {
        await api.createAgent(payload);
        setNotice({ type: 'ok', text: `已新增 CLI 成员「${payload.name}」` });
      }
      resetForm();
      await onRefresh();
      setTab('list');
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleAiGenerate = async () => {
    if (!helperAgentId) {
      setNotice({ type: 'err', text: '请先确保本机至少有一个已在线的 CLI 成员来充当配置助手' });
      return;
    }
    if (!aiDesc.trim()) {
      setNotice({ type: 'err', text: '请输入想接入的工具描述，例如：帮我接入本机的 gemini cli' });
      return;
    }
    setAiGenerating(true);
    setNotice(null);
    try {
      const { suggestion, yamlPath } = await api.aiConfigureAgent({
        helperAgentId,
        description: aiDesc,
        helpText: aiHelpText,
        saveYaml: true,
      });
      setForm({
        ...EMPTY_FORM,
        ...suggestion,
        capabilities: {
          ...EMPTY_FORM.capabilities,
          ...(suggestion.capabilities ?? {}),
        },
      });
      setArgsText((suggestion.args ?? []).join(' '));
      setStrengthsText((suggestion.capabilities?.strengths ?? []).join(', '));
      setNotice({
        type: 'ok',
        text: `AI 已自动填充配置${yamlPath ? `（并同步备份至 ${yamlPath}）` : ''}，核对无误后点击下方“保存”即可！`,
      });
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setAiGenerating(false);
    }
  };

  const handleDiscover = async () => {
    setScanning(true);
    setNotice(null);
    try {
      const res = await api.discoverAgents();
      setCandidates(res.candidates);
      setAdaptersDir(res.adaptersDir);
      await onRefresh();
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setScanning(false);
    }
  };

  const handleImportCandidate = async (cand: DiscoveredCliCandidate) => {
    try {
      await api.createAgent(cand.preset);
      await onRefresh();
      setCandidates((prev) =>
        prev.map((c) => (c.slug === cand.slug ? { ...c, alreadyRegistered: true } : c)),
      );
      setNotice({ type: 'ok', text: `已将 ${cand.name} 加入家庭成员花名册` });
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : String(err) });
    }
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="am-modal-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-am-backdrop backdrop-blur-xs p-4"
    >
      <div className="am-modal-panel-enter flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-am-border-strong bg-am-popover shadow-am-popover">
        {/* 顶栏 */}
        <div className="flex items-center justify-between border-b border-am-border bg-am-sidebar px-6 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-am-ink">
              <Terminal className="h-4 w-4 text-am-accent" />
              成员管理 · 本机 CLI / ACP 花名册
            </h2>
            <p className="mt-0.5 text-xs text-am-muted">
              100% 纯本机 CLI 驱动，零 API 账单；不用的随时隐藏或删除，新成员可手工或让 AI 帮你配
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

        {/* 导航 Tab */}
        <div className="flex items-center gap-2 border-b border-am-border bg-am-subtle/60 px-6 py-2.5 text-sm">
          <button
            type="button"
            onClick={() => {
              setTab('list');
              resetForm();
            }}
            className={`rounded-xl px-3.5 py-1.5 font-medium transition ${
              tab === 'list'
                ? 'bg-am-surface text-am-ink shadow-xs ring-1 ring-am-border-strong'
                : 'text-am-muted hover:bg-am-subtle hover:text-am-ink'
            }`}
          >
            成员花名册 ({agents.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('add')}
            className={`flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 font-medium transition ${
              tab === 'add'
                ? 'bg-am-surface text-am-ink shadow-xs ring-1 ring-am-border-strong'
                : 'text-am-muted hover:bg-am-subtle hover:text-am-ink'
            }`}
          >
            <Plus className="h-3.5 w-3.5" />
            {editingId ? '编辑 CLI 配置' : '新增自定义 CLI / AI 帮配'}
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('discover');
              void handleDiscover();
            }}
            className={`flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 font-medium transition ${
              tab === 'discover'
                ? 'bg-am-surface text-am-ink shadow-xs ring-1 ring-am-border-strong'
                : 'text-am-muted hover:bg-am-subtle hover:text-am-ink'
            }`}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
            扫描本机新 CLI
          </button>

          {agents.length > 0 && (
            <button
              type="button"
              disabled={testingAll || Boolean(testingId)}
              onClick={() => void handleTestAll()}
              className="ml-auto flex items-center gap-1.5 rounded-xl border border-am-border-strong bg-am-surface px-3 py-1.5 text-xs font-semibold text-am-ink shadow-2xs transition hover:bg-am-subtle disabled:opacity-50"
            >
              {testingAll ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-am-accent" />
              ) : (
                <Sparkles className="h-3.5 w-3.5 text-am-accent" />
              )}
              {testingAll ? '正在逐一实测…' : '一键全员实测'}
            </button>
          )}
        </div>

        {/* 反馈条 */}
        {notice && (
          <div
            className={`mx-6 mt-3 flex items-center gap-2 rounded-2xl border px-3.5 py-2.5 text-xs ${
              notice.type === 'ok'
                ? 'border-am-ok/30 bg-am-ok-soft text-am-ok'
                : 'border-am-danger/30 bg-am-danger-soft text-am-danger'
            }`}
          >
            {notice.type === 'ok' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <XCircle className="h-4 w-4 shrink-0" />
            )}
            <span className="break-all">{notice.text}</span>
          </div>
        )}

        {/* 主内容区 */}
        <div className="flex-1 overflow-y-auto px-6 py-4">
          {tab === 'list' && (
            <div className="space-y-3">
              {agents.length === 0 && (
                <div className="rounded-2xl border border-dashed border-am-border-strong bg-am-surface/60 py-10 text-center text-sm text-am-muted">
                  暂无已登记的本机 CLI，点击上方「扫描本机新 CLI」或「新增自定义 CLI」快速邀请进家门。
                </div>
              )}
              {agents.map((a) => (
                <div
                  key={a.id}
                  className={`flex flex-col gap-3 rounded-2xl border p-4 transition sm:flex-row sm:items-center sm:justify-between ${
                    a.enabled
                      ? 'am-paper-card'
                      : 'border-am-border bg-am-subtle/60 opacity-65'
                  }`}
                >
                  <div className="flex items-start gap-3.5">
                    <AgentAvatar agent={a} size="lg" />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-am-ink">{a.name}</span>
                        <span className="rounded-md bg-am-subtle px-1.5 py-0.5 font-mono text-[11px] text-am-soft">
                          @{a.slug}
                        </span>
                        <span className="rounded-md bg-am-accent-soft px-1.5 py-0.5 text-[10px] font-semibold uppercase text-am-accent">
                          {a.protocol}
                        </span>
                        <ModelPicker
                          agentId={a.id}
                          value={a.defaultModel}
                          inheritLabel="跟随本机默认"
                          variant="compact"
                          onChange={(nextModel) => void handleQuickChangeDefaultModel(a, nextModel)}
                        />
                        {a.preferredEffort && a.preferredEffort !== 'auto' && (
                          <span className="rounded-md bg-am-ok-soft px-1.5 py-0.5 font-mono text-[10px] font-medium text-am-ok">
                            推理:{a.preferredEffort}
                          </span>
                        )}
                        {!a.enabled && (
                          <span className="rounded-md bg-am-subtle px-1.5 py-0.5 text-[10px] text-am-muted">
                            已隐藏
                          </span>
                        )}
                        <span
                          className={`text-[11px] font-medium ${
                            a.healthStatus === 'ok'
                              ? 'text-am-ok'
                              : a.healthStatus === 'error'
                                ? 'text-am-danger'
                                : a.detected
                                  ? 'text-am-warn'
                                  : 'text-am-muted'
                          }`}
                        >
                          {a.healthStatus === 'ok'
                            ? '● 实测可用'
                            : a.healthStatus === 'error'
                              ? '● 需登录 / 不可用'
                              : a.detected
                                ? '● 已安装 · 待测连通'
                                : '○ 未安装命令'}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-am-soft">{a.capabilities.summary}</p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {a.capabilities.strengths.map((s) => (
                          <span
                            key={s}
                            className="rounded-lg border border-am-border bg-am-subtle/70 px-2 py-0.5 text-[11px] text-am-soft"
                          >
                            {s}
                          </span>
                        ))}
                        <span className="ml-1 truncate font-mono text-[10px] text-am-muted">
                          {a.command}
                        </span>
                      </div>
                      {a.healthMessage && (
                        <p
                          className={`mt-1 text-[11px] ${
                            a.healthStatus === 'ok' ? 'text-am-ok' : 'text-am-danger'
                          }`}
                        >
                          最近自检：{a.healthMessage}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleTest(a)}
                      disabled={testingId === a.id}
                      className="flex items-center gap-1 rounded-xl border border-am-border-strong bg-am-surface px-2.5 py-1.5 text-xs font-medium text-am-soft hover:bg-am-subtle hover:text-am-ink disabled:opacity-50"
                    >
                      {testingId === a.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-am-accent" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5 text-am-accent" />
                      )}
                      连通测试
                    </button>
                    <button
                      type="button"
                      onClick={() => openEdit(a)}
                      className="rounded-xl border border-am-border-strong bg-am-surface px-2.5 py-1.5 text-xs font-medium text-am-soft hover:bg-am-subtle hover:text-am-ink"
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleEnabled(a)}
                      title={a.enabled ? '隐藏（不在建群选人列表中出现）' : '重新显示'}
                      className="flex items-center gap-1 rounded-xl border border-am-border-strong bg-am-surface px-2.5 py-1.5 text-xs font-medium text-am-soft hover:bg-am-subtle hover:text-am-ink"
                    >
                      {a.enabled ? (
                        <>
                          <EyeOff className="h-3.5 w-3.5 text-am-muted" /> 隐藏
                        </>
                      ) : (
                        <>
                          <Eye className="h-3.5 w-3.5 text-am-ok" /> 显示
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(a)}
                      title="彻底删除"
                      className="rounded-xl border border-am-danger/30 bg-am-danger-soft p-1.5 text-am-danger hover:opacity-90"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {tab === 'add' && (
            <div className="space-y-5">
              {!editingId && (
                <div className="rounded-2xl border border-am-accent/25 bg-am-accent-soft p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-sm font-semibold text-am-accent">
                      <Wand2 className="h-4 w-4" />
                      AI 帮配向导（不会配参数？让已接入的成员帮你填！）
                    </div>
                    <select
                      value={helperAgentId}
                      onChange={(e) => setHelperAgentId(e.target.value)}
                      className="rounded-xl border border-am-border-strong bg-am-surface px-2.5 py-1 text-xs text-am-ink"
                    >
                      {agents.map((a) => (
                        <option key={a.id} value={a.id}>
                          助手：{a.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    <input
                      value={aiDesc}
                      onChange={(e) => setAiDesc(e.target.value)}
                      placeholder="例如：帮我把本机的 claude 或 gemini cli 接进来"
                      className="rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 text-xs text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
                    />
                    <input
                      value={aiHelpText}
                      onChange={(e) => setAiHelpText(e.target.value)}
                      placeholder="可选：粘贴该工具的 --help 输出片段，识别更准"
                      className="rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 text-xs text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
                    />
                  </div>
                  <div className="mt-2.5 flex items-center justify-between">
                    <span className="text-[11px] text-am-soft">
                      也可把 <code className="text-am-accent">docs/ADAPTER_SPEC.md</code> 发给任何 AI 生成 YAML 放到{' '}
                      <code>~/.am/adapters/</code>
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleAiGenerate()}
                      disabled={aiGenerating}
                      className="am-btn-primary flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
                    >
                      {aiGenerating ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      {aiGenerating ? '正在请助手分析生成…' : '自动生成并回填表单'}
                    </button>
                  </div>
                </div>
              )}

              <div className="grid gap-3.5 sm:grid-cols-2">
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-am-soft">显示名称 *</span>
                  <input
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="如：Claude Code"
                    className="w-full rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 text-sm text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-am-soft">短标识 @slug *</span>
                  <input
                    value={form.slug}
                    onChange={(e) => setForm({ ...form, slug: e.target.value })}
                    placeholder="如：claude（用于群里 @claude）"
                    className="w-full rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 font-mono text-sm text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-am-soft">接入协议</span>
                  <select
                    value={form.protocol}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        protocol: e.target.value as 'cli' | 'acp',
                        promptMode: e.target.value === 'acp' ? 'acp' : 'arg',
                        outputParser: e.target.value === 'acp' ? 'acp_rpc' : 'plain_text',
                      })
                    }
                    className="w-full rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 text-sm text-am-ink"
                  >
                    <option value="cli">Headless CLI（无头命令行）</option>
                    <option value="acp">ACP（Agent Client Protocol stdio）</option>
                  </select>
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-am-soft">可执行命令或绝对路径 *</span>
                  <input
                    value={form.command}
                    onChange={(e) => setForm({ ...form, command: e.target.value })}
                    placeholder="如：codex 或 ~/.local/bin/my-cli"
                    className="w-full rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 font-mono text-sm text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
                  />
                </label>
                <label className="space-y-1 text-xs sm:col-span-2">
                  <span className="font-medium text-am-soft">
                    命令行参数模板（空格分隔，支持 {'{{prompt}}'} 与 {'{{cwd}}'}；ACP 协议通常留空或填 acp）
                  </span>
                  <input
                    value={argsText}
                    onChange={(e) => setArgsText(e.target.value)}
                    placeholder="例如：exec --json -C {{cwd}} {{prompt}}"
                    className="w-full rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 font-mono text-sm text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
                  />
                </label>

                {form.protocol === 'cli' && (
                  <>
                    <label className="space-y-1 text-xs">
                      <span className="font-medium text-am-soft">提示词传入方式</span>
                      <select
                        value={form.promptMode}
                        onChange={(e) =>
                          setForm({ ...form, promptMode: e.target.value as UpsertAgentInput['promptMode'] })
                        }
                        className="w-full rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 text-sm text-am-ink"
                      >
                        <option value="arg">命令行参数 ({'{{prompt}}'})</option>
                        <option value="stdin">标准输入 (stdin)</option>
                        <option value="file">临时文件 ({'{{promptFile}}'})</option>
                      </select>
                    </label>
                    <label className="space-y-1 text-xs">
                      <span className="font-medium text-am-soft">输出流解析器</span>
                      <select
                        value={form.outputParser}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            outputParser: e.target.value as UpsertAgentInput['outputParser'],
                          })
                        }
                        className="w-full rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 text-sm text-am-ink"
                      >
                        <option value="plain_text">通用纯文本流 (Plain Text)</option>
                        <option value="codex_jsonl">Codex JSONL 事件流</option>
                        <option value="muse_jsonl">Muse JSONL 事件流</option>
                      </select>
                    </label>
                  </>
                )}

                <label className="space-y-1 text-xs sm:col-span-2">
                  <span className="font-medium text-am-soft">能力画像简介（群里商量分工时大家都会看这段介绍）</span>
                  <input
                    value={form.capabilities.summary}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        capabilities: { ...form.capabilities, summary: e.target.value },
                      })
                    }
                    placeholder="例如：擅长架构设计、全栈开发与复杂 Bug 排查"
                    className="w-full rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 text-sm text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="font-medium text-am-soft">擅长标签（逗号分隔）</span>
                  <input
                    value={strengthsText}
                    onChange={(e) => setStrengthsText(e.target.value)}
                    placeholder="如：后端重构, 单元测试, 安全审查"
                    className="w-full rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 text-sm text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-am-soft">响应档位</span>
                  <select
                    value={form.capabilities.speedTier}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        capabilities: {
                          ...form.capabilities,
                          speedTier: e.target.value as 'fast' | 'balanced' | 'deep',
                        },
                      })
                    }
                    className="w-full rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 text-sm text-am-ink"
                  >
                    <option value="fast">极速响应（适合快评、调研）</option>
                    <option value="balanced">均衡主力（适合编码与日常交付）</option>
                    <option value="deep">深度推理（适合架构规划与复杂审查）</option>
                  </select>
                </label>

                <div className="space-y-1 text-xs">
                  <span className="font-medium text-am-soft">默认模型（自动发现本机可用列表，也可手输）</span>
                  <ModelPicker
                    agentId={editingId ?? undefined}
                    value={form.defaultModel}
                    inheritLabel="跟随本机 CLI 默认"
                    variant="field"
                    onCatalogLoaded={(cat) => setEditingCatalog(cat)}
                    onChange={(nextModel, opt) => {
                      const supported = opt?.efforts;
                      const curEff = form.preferredEffort ?? 'auto';
                      const keepEff =
                        curEff === 'auto' || !supported || supported.includes(curEff)
                          ? curEff
                          : (opt?.defaultEffort ?? 'auto');
                      setForm({
                        ...form,
                        defaultModel: nextModel ?? '',
                        preferredEffort: keepEff,
                      });
                    }}
                  />
                </div>

                <label className="space-y-1 text-xs">
                  <span className="font-medium text-am-soft">正式执行/审查推理强度</span>
                  <select
                    value={form.preferredEffort ?? 'auto'}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        preferredEffort: e.target.value as ReasoningEffort,
                      })
                    }
                    className="w-full rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 text-sm text-am-ink"
                  >
                    <option value="auto">自动（沿用工具或模型默认设置）</option>
                    {(() => {
                      const matched = editingCatalog?.models.find(
                        (m) => m.id === form.defaultModel?.trim(),
                      );
                      const allowed = matched?.efforts ?? [
                        'low',
                        'medium',
                        'high',
                        'xhigh',
                        'max',
                        'ultra',
                      ];
                      const labels: Record<string, string> = {
                        low: '轻量快速 (low)',
                        medium: '均衡标准 (medium)',
                        high: '深度推理 (high)',
                        xhigh: '高强推演 (xhigh)',
                        max: '满血推演 (max)',
                        ultra: '极限深思 (ultra)',
                      };
                      return allowed.map((eff) => (
                        <option key={eff} value={eff}>
                          {labels[eff] ?? eff}
                        </option>
                      ));
                    })()}
                  </select>
                </label>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    resetForm();
                    setTab('list');
                  }}
                  className="rounded-xl border border-am-border-strong bg-am-surface px-4 py-2 text-xs text-am-soft hover:bg-am-subtle hover:text-am-ink"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveForm()}
                  disabled={busy}
                  className="am-btn-primary rounded-xl px-5 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  {busy ? '保存中…' : editingId ? '保存修改' : '加入花名册'}
                </button>
              </div>
            </div>
          )}

          {tab === 'discover' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between rounded-2xl border border-am-border bg-am-subtle/70 px-4 py-3 text-xs text-am-soft">
                <span>
                  扫描本机 PATH、<code>~/.local/bin</code> 及自定义 YAML 目录{' '}
                  <code className="text-am-accent">{adaptersDir}</code>
                </span>
                <button
                  type="button"
                  onClick={() => void handleDiscover()}
                  disabled={scanning}
                  className="flex items-center gap-1 rounded-xl border border-am-border-strong bg-am-surface px-3 py-1.5 font-medium text-am-soft hover:bg-am-subtle hover:text-am-ink"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
                  重新扫描
                </button>
              </div>

              {candidates.map((c) => (
                <div
                  key={c.presetId}
                  className="am-paper-card flex items-center justify-between rounded-2xl p-4"
                >
                  <div className="flex items-center gap-3">
                    <AgentAvatar
                      agent={{
                        name: c.name,
                        slug: c.slug,
                        command: c.command,
                        avatarColor: c.preset.avatarColor ?? '#E07A48',
                        icon: c.preset.icon ?? c.name.slice(0, 2),
                      }}
                      size="md"
                    />
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-am-ink">{c.name}</span>
                        <span className="rounded-md bg-am-accent-soft px-1.5 py-0.5 text-[10px] font-semibold uppercase text-am-accent">
                          {c.protocol}
                        </span>
                        {c.detectedVersion && (
                          <span className="text-[11px] text-am-muted">{c.detectedVersion}</span>
                        )}
                      </div>
                      <p className="mt-0.5 font-mono text-[11px] text-am-muted">{c.detectedPath}</p>
                    </div>
                  </div>
                  {c.alreadyRegistered ? (
                    <span className="rounded-xl bg-am-ok-soft px-3 py-1.5 text-xs font-medium text-am-ok">
                      已在花名册中
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleImportCandidate(c)}
                      className="am-btn-primary flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold"
                    >
                      <Plus className="h-3.5 w-3.5" /> 加入花名册
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
