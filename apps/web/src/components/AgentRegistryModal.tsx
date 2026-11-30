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
import { useState } from 'react';
import { api } from '../api';
import { AgentAvatar } from './AgentAvatar';
import { ModelPicker } from './ModelPicker';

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
    if (!window.confirm(`确定彻底删除「${agent.name}」吗？（删除后可随时重新扫描或手工添加）`)) return;
    try {
      await api.deleteAgent(agent.id);
      await onRefresh();
      setNotice({ type: 'ok', text: `已彻底移除 ${agent.name}` });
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2F241D]/35 backdrop-blur-xs p-4">
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-[#E6DBCD] bg-[#FCF9F4] shadow-[0_24px_60px_rgba(80,55,30,0.18)]">
        {/* 顶栏 */}
        <div className="flex items-center justify-between border-b border-[#EAE0D3] bg-[#F5EFE5] px-6 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-[#2E221B]">
              <Terminal className="h-4 w-4 text-[#D96B38]" />
              家庭成员管理 · 本机 CLI / ACP 花名册
            </h2>
            <p className="mt-0.5 text-xs text-[#7A6555]">
              100% 纯本机 CLI 驱动，零 API 账单；不用的随时隐藏或删除，新成员可手工或让 AI 帮你配
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-xl p-1.5 text-[#7A6555] hover:bg-[#EAE0D3] hover:text-[#2E221B]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 导航 Tab */}
        <div className="flex items-center gap-2 border-b border-[#EAE0D3] bg-[#FAF5EC] px-6 py-2.5 text-sm">
          <button
            onClick={() => {
              setTab('list');
              resetForm();
            }}
            className={`rounded-xl px-3.5 py-1.5 font-medium transition ${
              tab === 'list'
                ? 'bg-[#FFF0E3] text-[#C85A2B] shadow-xs ring-1 ring-[#F4C9A8]'
                : 'text-[#7A6555] hover:bg-[#EFE6D8] hover:text-[#2E221B]'
            }`}
          >
            成员花名册 ({agents.length})
          </button>
          <button
            onClick={() => setTab('add')}
            className={`flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 font-medium transition ${
              tab === 'add'
                ? 'bg-[#FFF0E3] text-[#C85A2B] shadow-xs ring-1 ring-[#F4C9A8]'
                : 'text-[#7A6555] hover:bg-[#EFE6D8] hover:text-[#2E221B]'
            }`}
          >
            <Plus className="h-3.5 w-3.5" />
            {editingId ? '编辑 CLI 配置' : '新增自定义 CLI / AI 帮配'}
          </button>
          <button
            onClick={() => {
              setTab('discover');
              void handleDiscover();
            }}
            className={`flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 font-medium transition ${
              tab === 'discover'
                ? 'bg-[#FFF0E3] text-[#C85A2B] shadow-xs ring-1 ring-[#F4C9A8]'
                : 'text-[#7A6555] hover:bg-[#EFE6D8] hover:text-[#2E221B]'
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
              className="ml-auto flex items-center gap-1.5 rounded-xl border border-[#E07A48]/40 bg-white px-3 py-1.5 text-xs font-semibold text-[#C85A2B] shadow-2xs transition hover:bg-[#FFF0E3] disabled:opacity-50"
            >
              {testingAll ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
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
                ? 'border-[#BCE2CE] bg-[#EFFAF4] text-[#266B4C]'
                : 'border-[#F3C2C2] bg-[#FFF2F2] text-[#B83B3B]'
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
                <div className="rounded-2xl border border-dashed border-[#DDD0BF] bg-white py-10 text-center text-sm text-[#8A7565]">
                  暂无已登记的本机 CLI，点击上方「扫描本机新 CLI」或「新增自定义 CLI」快速邀请进家门。
                </div>
              )}
              {agents.map((a) => (
                <div
                  key={a.id}
                  className={`flex flex-col gap-3 rounded-2xl border p-4 transition sm:flex-row sm:items-center sm:justify-between ${
                    a.enabled
                      ? 'border-[#EAE0D3] bg-white shadow-[0_2px_10px_rgba(120,85,50,0.04)]'
                      : 'border-[#EAE0D3]/70 bg-[#F5EFE6]/70 opacity-65'
                  }`}
                >
                  <div className="flex items-start gap-3.5">
                    <AgentAvatar agent={a} size="lg" />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-[#2E221B]">{a.name}</span>
                        <span className="rounded-md bg-[#F4ECE0] px-1.5 py-0.5 font-mono text-[11px] text-[#6E5B4D]">
                          @{a.slug}
                        </span>
                         <span className="rounded-md bg-[#FFF0E3] px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[#C85A2B]">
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
                          <span className="rounded-md bg-[#EAF8F1] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#2F7A57]">
                            推理:{a.preferredEffort}
                          </span>
                        )}
                        {!a.enabled && (
                          <span className="rounded-md bg-[#EAE0D3] px-1.5 py-0.5 text-[10px] text-[#6E5B4D]">
                            已隐藏
                          </span>
                        )}
                        <span
                          className={`text-[11px] font-medium ${
                            a.healthStatus === 'ok'
                              ? 'text-[#2F7A57]'
                              : a.healthStatus === 'error'
                                ? 'text-[#C94B4B]'
                                : a.detected
                                  ? 'text-[#B86A14]'
                                  : 'text-[#8C7767]'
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
                      <p className="mt-1 text-xs text-[#6E5B4D]">{a.capabilities.summary}</p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {a.capabilities.strengths.map((s) => (
                          <span
                            key={s}
                            className="rounded-lg bg-[#FAF5EC] border border-[#EDE2D3] px-2 py-0.5 text-[11px] text-[#665345]"
                          >
                            {s}
                          </span>
                        ))}
                        <span className="ml-1 truncate font-mono text-[10px] text-[#9E8B7C]">
                          {a.command}
                        </span>
                      </div>
                      {a.healthMessage && (
                        <p
                          className={`mt-1 text-[11px] ${
                            a.healthStatus === 'ok' ? 'text-[#2F7A57]' : 'text-[#C24141]'
                          }`}
                        >
                          最近自检：{a.healthMessage}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      onClick={() => void handleTest(a)}
                      disabled={testingId === a.id}
                      className="flex items-center gap-1 rounded-xl border border-[#E5D9C9] bg-[#FAF6F0] px-2.5 py-1.5 text-xs font-medium text-[#4A3A2E] hover:bg-[#F1E8DB] disabled:opacity-50"
                    >
                      {testingId === a.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D96B38]" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5 text-[#D9822B]" />
                      )}
                      连通测试
                    </button>
                    <button
                      onClick={() => openEdit(a)}
                      className="rounded-xl border border-[#E5D9C9] bg-[#FAF6F0] px-2.5 py-1.5 text-xs font-medium text-[#4A3A2E] hover:bg-[#F1E8DB]"
                    >
                      编辑
                    </button>
                    <button
                      onClick={() => void handleToggleEnabled(a)}
                      title={a.enabled ? '隐藏（不在建群选人列表中出现）' : '重新显示'}
                      className="flex items-center gap-1 rounded-xl border border-[#E5D9C9] bg-[#FAF6F0] px-2.5 py-1.5 text-xs font-medium text-[#4A3A2E] hover:bg-[#F1E8DB]"
                    >
                      {a.enabled ? (
                        <>
                          <EyeOff className="h-3.5 w-3.5 text-[#8A7565]" /> 隐藏
                        </>
                      ) : (
                        <>
                          <Eye className="h-3.5 w-3.5 text-[#35855E]" /> 显示
                        </>
                      )}
                    </button>
                    <button
                      onClick={() => void handleDelete(a)}
                      title="彻底删除"
                      className="rounded-xl border border-[#F3C8C8] bg-[#FFF4F4] p-1.5 text-[#C94B4B] hover:bg-[#FFE6E6]"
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
                <div className="rounded-2xl border border-[#F3D1B5] bg-[#FFF6EE] p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-sm font-semibold text-[#B95224]">
                      <Wand2 className="h-4 w-4" />
                      AI 帮配 AI 向导（不会配参数？让家里的老成员帮你填！）
                    </div>
                    <select
                      value={helperAgentId}
                      onChange={(e) => setHelperAgentId(e.target.value)}
                      className="rounded-xl border border-[#E6D5C3] bg-white px-2.5 py-1 text-xs text-[#3A2B20]"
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
                      className="rounded-xl border border-[#E6D5C3] bg-white px-3 py-2 text-xs text-[#2E221B] placeholder-[#A59283] focus:border-[#E07A48] focus:outline-none"
                    />
                    <input
                      value={aiHelpText}
                      onChange={(e) => setAiHelpText(e.target.value)}
                      placeholder="可选：粘贴该工具的 --help 输出片段，识别更准"
                      className="rounded-xl border border-[#E6D5C3] bg-white px-3 py-2 text-xs text-[#2E221B] placeholder-[#A59283] focus:border-[#E07A48] focus:outline-none"
                    />
                  </div>
                  <div className="mt-2.5 flex items-center justify-between">
                    <span className="text-[11px] text-[#7A6555]">
                      也可把 <code className="text-[#C85A2B]">docs/ADAPTER_SPEC.md</code> 发给任何 AI 生成 YAML 放到{' '}
                      <code>~/.am/adapters/</code>
                    </span>
                    <button
                      onClick={() => void handleAiGenerate()}
                      disabled={aiGenerating}
                      className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#E07A48] to-[#D16434] px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:opacity-95 disabled:opacity-50"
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
                  <span className="font-medium text-[#5A483B]">显示名称 *</span>
                  <input
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="如：Claude Code"
                    className="w-full rounded-xl border border-[#E2D6C7] bg-white px-3 py-2 text-sm text-[#2E221B]"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-[#5A483B]">短标识 @slug *</span>
                  <input
                    value={form.slug}
                    onChange={(e) => setForm({ ...form, slug: e.target.value })}
                    placeholder="如：claude（用于群里 @claude）"
                    className="w-full rounded-xl border border-[#E2D6C7] bg-white px-3 py-2 font-mono text-sm text-[#2E221B]"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-[#5A483B]">接入协议</span>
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
                    className="w-full rounded-xl border border-[#E2D6C7] bg-white px-3 py-2 text-sm text-[#2E221B]"
                  >
                    <option value="cli">Headless CLI（无头命令行）</option>
                    <option value="acp">ACP（Agent Client Protocol stdio）</option>
                  </select>
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-[#5A483B]">可执行命令或绝对路径 *</span>
                  <input
                    value={form.command}
                    onChange={(e) => setForm({ ...form, command: e.target.value })}
                    placeholder="如：codex 或 ~/.local/bin/my-cli"
                    className="w-full rounded-xl border border-[#E2D6C7] bg-white px-3 py-2 font-mono text-sm text-[#2E221B]"
                  />
                </label>
                <label className="space-y-1 text-xs sm:col-span-2">
                  <span className="font-medium text-[#5A483B]">
                    命令行参数模板（空格分隔，支持 {'{{prompt}}'} 与 {'{{cwd}}'}；ACP 协议通常留空或填 acp）
                  </span>
                  <input
                    value={argsText}
                    onChange={(e) => setArgsText(e.target.value)}
                    placeholder="例如：exec --json -C {{cwd}} {{prompt}}"
                    className="w-full rounded-xl border border-[#E2D6C7] bg-white px-3 py-2 font-mono text-sm text-[#2E221B]"
                  />
                </label>

                {form.protocol === 'cli' && (
                  <>
                    <label className="space-y-1 text-xs">
                      <span className="font-medium text-[#5A483B]">提示词传入方式</span>
                      <select
                        value={form.promptMode}
                        onChange={(e) =>
                          setForm({ ...form, promptMode: e.target.value as UpsertAgentInput['promptMode'] })
                        }
                        className="w-full rounded-xl border border-[#E2D6C7] bg-white px-3 py-2 text-sm text-[#2E221B]"
                      >
                        <option value="arg">命令行参数 ({'{{prompt}}'})</option>
                        <option value="stdin">标准输入 (stdin)</option>
                        <option value="file">临时文件 ({'{{promptFile}}'})</option>
                      </select>
                    </label>
                    <label className="space-y-1 text-xs">
                      <span className="font-medium text-[#5A483B]">输出流解析器</span>
                      <select
                        value={form.outputParser}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            outputParser: e.target.value as UpsertAgentInput['outputParser'],
                          })
                        }
                        className="w-full rounded-xl border border-[#E2D6C7] bg-white px-3 py-2 text-sm text-[#2E221B]"
                      >
                        <option value="plain_text">通用纯文本流 (Plain Text)</option>
                        <option value="codex_jsonl">Codex JSONL 事件流</option>
                        <option value="muse_jsonl">Muse JSONL 事件流</option>
                      </select>
                    </label>
                  </>
                )}

                <label className="space-y-1 text-xs sm:col-span-2">
                  <span className="font-medium text-[#5A483B]">能力画像简介（群里商量分工时大家都会看这段介绍）</span>
                  <input
                    value={form.capabilities.summary}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        capabilities: { ...form.capabilities, summary: e.target.value },
                      })
                    }
                    placeholder="例如：擅长架构设计、全栈开发与复杂 Bug 排查"
                    className="w-full rounded-xl border border-[#E2D6C7] bg-white px-3 py-2 text-sm text-[#2E221B]"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="font-medium text-[#5A483B]">擅长标签（逗号分隔）</span>
                  <input
                    value={strengthsText}
                    onChange={(e) => setStrengthsText(e.target.value)}
                    placeholder="如：后端重构, 单元测试, 安全审查"
                    className="w-full rounded-xl border border-[#E2D6C7] bg-white px-3 py-2 text-sm text-[#2E221B]"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-[#5A483B]">响应档位</span>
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
                    className="w-full rounded-xl border border-[#E2D6C7] bg-white px-3 py-2 text-sm text-[#2E221B]"
                  >
                    <option value="fast">极速响应（适合快评、调研）</option>
                    <option value="balanced">均衡主力（适合编码与日常交付）</option>
                    <option value="deep">深度推理（适合架构规划与复杂审查）</option>
                  </select>
                </label>

                <div className="space-y-1 text-xs">
                  <span className="font-medium text-[#5A483B]">默认模型（自动发现本机可用列表，也可手输）</span>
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
                  <span className="font-medium text-[#5A483B]">正式执行/审查推理强度</span>
                  <select
                    value={form.preferredEffort ?? 'auto'}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        preferredEffort: e.target.value as ReasoningEffort,
                      })
                    }
                    className="w-full rounded-xl border border-[#E2D6C7] bg-white px-3 py-2 text-sm text-[#2E221B]"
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
                  onClick={() => {
                    resetForm();
                    setTab('list');
                  }}
                  className="rounded-xl border border-[#E2D6C7] bg-white px-4 py-2 text-xs text-[#5A483B] hover:bg-[#F5EFE6]"
                >
                  取消
                </button>
                <button
                  onClick={() => void handleSaveForm()}
                  disabled={busy}
                  className="rounded-xl bg-gradient-to-r from-[#E07A48] to-[#D16434] px-5 py-2 text-xs font-semibold text-white shadow-sm hover:opacity-95 disabled:opacity-50"
                >
                  {busy ? '保存中…' : editingId ? '保存修改' : '加入花名册'}
                </button>
              </div>
            </div>
          )}

          {tab === 'discover' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between rounded-2xl border border-[#EAE0D3] bg-[#F5EFE6] px-4 py-3 text-xs text-[#6E5B4D]">
                <span>
                  扫描本机 PATH、<code>~/.local/bin</code> 及自定义 YAML 目录{' '}
                  <code className="text-[#C85A2B]">{adaptersDir}</code>
                </span>
                <button
                  onClick={() => void handleDiscover()}
                  disabled={scanning}
                  className="flex items-center gap-1 rounded-xl border border-[#DFD2C1] bg-white px-3 py-1.5 font-medium text-[#4A3A2E] hover:bg-[#FAF5EC]"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
                  重新扫描
                </button>
              </div>

              {candidates.map((c) => (
                <div
                  key={c.presetId}
                  className="flex items-center justify-between rounded-2xl border border-[#EAE0D3] bg-white p-4 shadow-xs"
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
                        <span className="font-semibold text-[#2E221B]">{c.name}</span>
                        <span className="rounded-md bg-[#FFF0E3] px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[#C85A2B]">
                          {c.protocol}
                        </span>
                        {c.detectedVersion && (
                          <span className="text-[11px] text-[#8A7565]">{c.detectedVersion}</span>
                        )}
                      </div>
                      <p className="mt-0.5 font-mono text-[11px] text-[#9E8B7C]">{c.detectedPath}</p>
                    </div>
                  </div>
                  {c.alreadyRegistered ? (
                    <span className="rounded-xl bg-[#EAF8F1] px-3 py-1.5 text-xs font-medium text-[#2F7A57]">
                      已在花名册中
                    </span>
                  ) : (
                    <button
                      onClick={() => void handleImportCandidate(c)}
                      className="flex items-center gap-1 rounded-xl bg-gradient-to-r from-[#E07A48] to-[#D16434] px-3 py-1.5 text-xs font-semibold text-white hover:opacity-95"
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
