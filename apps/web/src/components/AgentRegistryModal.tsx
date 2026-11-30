import type { AgentConfig, DiscoveredCliCandidate, UpsertAgentInput } from '@am/shared';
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
  avatarColor: '#6366f1',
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
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // 自动扫描结果
  const [candidates, setCandidates] = useState<DiscoveredCliCandidate[]>([]);
  const [adaptersDir, setAdaptersDir] = useState('~/.am/adapters');
  const [scanning, setScanning] = useState(false);

  // 「AI 帮配 AI」向导状态
  const [helperAgentId, setHelperAgentId] = useState<string>(
    agents.find((a) => a.enabled && a.detected)?.id ?? agents[0]?.id ?? '',
  );
  const [aiDesc, setAiDesc] = useState('');
  const [aiHelpText, setAiHelpText] = useState('');
  const [aiGenerating, setAiGenerating] = useState(false);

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

  const handleSaveForm = async () => {
    if (!form.name.trim() || !form.slug.trim() || !form.command.trim()) {
      setNotice({ type: 'err', text: '名称、@slug 和本机命令路径为必填项' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const parsedArgs = argsText
        .trim()
        .split(/\s+/)
        .filter(Boolean);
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
      setNotice({ type: 'ok', text: `已将 ${cand.name} 加入你的工作台` });
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : String(err) });
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-700/60 bg-[#111520] shadow-2xl">
        {/* 顶栏 */}
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-white">
              <Terminal className="h-4 w-4 text-indigo-400" />
              本机 CLI / ACP 成员管理中心
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              100% 纯本机 CLI 驱动，零 API 账单；不用的随时隐藏或删除，新工具可手工或让 AI 帮你配
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 导航 Tab */}
        <div className="flex items-center gap-2 border-b border-slate-800 bg-[#0d111a] px-6 py-2.5 text-sm">
          <button
            onClick={() => {
              setTab('list');
              resetForm();
            }}
            className={`rounded-lg px-3 py-1.5 font-medium transition ${
              tab === 'list' ? 'bg-indigo-500/20 text-indigo-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            花名册 ({agents.length})
          </button>
          <button
            onClick={() => setTab('add')}
            className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition ${
              tab === 'add' ? 'bg-indigo-500/20 text-indigo-300' : 'text-slate-400 hover:text-slate-200'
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
            className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition ${
              tab === 'discover' ? 'bg-indigo-500/20 text-indigo-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
            扫描本机新 CLI
          </button>
        </div>

        {/* 反馈条 */}
        {notice && (
          <div
            className={`mx-6 mt-3 flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs ${
              notice.type === 'ok'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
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
                <div className="rounded-xl border border-dashed border-slate-700 py-10 text-center text-sm text-slate-400">
                  暂无已登记的本机 CLI，点击上方「扫描本机新 CLI」或「新增自定义 CLI」快速添加。
                </div>
              )}
              {agents.map((a) => (
                <div
                  key={a.id}
                  className={`flex flex-col gap-3 rounded-xl border p-4 transition sm:flex-row sm:items-center sm:justify-between ${
                    a.enabled
                      ? 'border-slate-800 bg-[#151a27]'
                      : 'border-slate-800/60 bg-[#10131d] opacity-60'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <div
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-xs font-bold text-white shadow"
                      style={{ backgroundColor: a.avatarColor }}
                    >
                      {a.icon}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-white">{a.name}</span>
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-slate-300">
                          @{a.slug}
                        </span>
                        <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium uppercase text-indigo-300">
                          {a.protocol}
                        </span>
                        {!a.enabled && (
                          <span className="rounded bg-slate-700/80 px-1.5 py-0.5 text-[10px] text-slate-300">
                            已隐藏
                          </span>
                        )}
                        <span
                          className={`text-[11px] ${
                            a.detected ? 'text-emerald-400' : 'text-amber-400'
                          }`}
                        >
                          {a.detected ? '● 本机已就绪' : '○ 未检测到命令'}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-400">{a.capabilities.summary}</p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {a.capabilities.strengths.map((s) => (
                          <span
                            key={s}
                            className="rounded-md bg-slate-800/90 px-2 py-0.5 text-[11px] text-slate-300"
                          >
                            {s}
                          </span>
                        ))}
                        <span className="ml-1 truncate font-mono text-[10px] text-slate-500">
                          {a.command}
                        </span>
                      </div>
                      {a.healthMessage && (
                        <p
                          className={`mt-1 text-[11px] ${
                            a.healthStatus === 'ok' ? 'text-emerald-400' : 'text-rose-400'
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
                      className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/70 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                    >
                      {testingId === a.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                      )}
                      连通测试
                    </button>
                    <button
                      onClick={() => openEdit(a)}
                      className="rounded-lg border border-slate-700 bg-slate-800/70 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                    >
                      编辑
                    </button>
                    <button
                      onClick={() => void handleToggleEnabled(a)}
                      title={a.enabled ? '隐藏（不在建群选人列表中出现）' : '重新显示'}
                      className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/70 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                    >
                      {a.enabled ? (
                        <>
                          <EyeOff className="h-3.5 w-3.5 text-slate-400" /> 隐藏
                        </>
                      ) : (
                        <>
                          <Eye className="h-3.5 w-3.5 text-emerald-400" /> 显示
                        </>
                      )}
                    </button>
                    <button
                      onClick={() => void handleDelete(a)}
                      title="彻底删除"
                      className="rounded-lg border border-rose-500/20 bg-rose-500/10 p-1.5 text-rose-400 hover:bg-rose-500/20"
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
              {/* 「AI 帮配 AI」向导区块 */}
              {!editingId && (
                <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/5 p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-sm font-semibold text-indigo-300">
                      <Wand2 className="h-4 w-4" />
                      AI 帮配 AI 向导（不会配参数？让已在线的 CLI 帮你填！）
                    </div>
                    <select
                      value={helperAgentId}
                      onChange={(e) => setHelperAgentId(e.target.value)}
                      className="rounded-lg border border-slate-700 bg-[#0d111a] px-2.5 py-1 text-xs text-slate-200"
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
                      className="rounded-lg border border-slate-700 bg-[#0d111a] px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
                    />
                    <input
                      value={aiHelpText}
                      onChange={(e) => setAiHelpText(e.target.value)}
                      placeholder="可选：粘贴该工具的 --help 输出片段，识别更准"
                      className="rounded-lg border border-slate-700 bg-[#0d111a] px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
                    />
                  </div>
                  <div className="mt-2.5 flex items-center justify-between">
                    <span className="text-[11px] text-slate-400">
                      也可把仓库里的 <code className="text-indigo-300">docs/ADAPTER_SPEC.md</code> 发给任何 AI 生成 YAML 放到{' '}
                      <code>~/.am/adapters/</code>
                    </span>
                    <button
                      onClick={() => void handleAiGenerate()}
                      disabled={aiGenerating}
                      className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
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

              {/* 表单本体 */}
              <div className="grid gap-3.5 sm:grid-cols-2">
                <label className="space-y-1 text-xs">
                  <span className="text-slate-300">显示名称 *</span>
                  <input
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="如：Claude Code"
                    className="w-full rounded-lg border border-slate-700 bg-[#0d111a] px-3 py-2 text-sm text-white"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="text-slate-300">短标识 @slug *</span>
                  <input
                    value={form.slug}
                    onChange={(e) => setForm({ ...form, slug: e.target.value })}
                    placeholder="如：claude（用于群里 @claude）"
                    className="w-full rounded-lg border border-slate-700 bg-[#0d111a] px-3 py-2 font-mono text-sm text-white"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="text-slate-300">接入协议</span>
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
                    className="w-full rounded-lg border border-slate-700 bg-[#0d111a] px-3 py-2 text-sm text-white"
                  >
                    <option value="cli">Headless CLI（无头命令行）</option>
                    <option value="acp">ACP（Agent Client Protocol stdio）</option>
                  </select>
                </label>
                <label className="space-y-1 text-xs">
                  <span className="text-slate-300">可执行命令或绝对路径 *</span>
                  <input
                    value={form.command}
                    onChange={(e) => setForm({ ...form, command: e.target.value })}
                    placeholder="如：codex 或 ~/.local/bin/my-cli"
                    className="w-full rounded-lg border border-slate-700 bg-[#0d111a] px-3 py-2 font-mono text-sm text-white"
                  />
                </label>
                <label className="space-y-1 text-xs sm:col-span-2">
                  <span className="text-slate-300">
                    命令行参数模板（空格分隔，支持 {'{{prompt}}'} 与 {'{{cwd}}'}；ACP 协议通常留空或填 acp）
                  </span>
                  <input
                    value={argsText}
                    onChange={(e) => setArgsText(e.target.value)}
                    placeholder="例如：exec --json -C {{cwd}} {{prompt}}"
                    className="w-full rounded-lg border border-slate-700 bg-[#0d111a] px-3 py-2 font-mono text-sm text-white"
                  />
                </label>

                {form.protocol === 'cli' && (
                  <>
                    <label className="space-y-1 text-xs">
                      <span className="text-slate-300">提示词传入方式</span>
                      <select
                        value={form.promptMode}
                        onChange={(e) =>
                          setForm({ ...form, promptMode: e.target.value as UpsertAgentInput['promptMode'] })
                        }
                        className="w-full rounded-lg border border-slate-700 bg-[#0d111a] px-3 py-2 text-sm text-white"
                      >
                        <option value="arg">命令行参数 ({'{{prompt}}'})</option>
                        <option value="stdin">标准输入 (stdin)</option>
                        <option value="file">临时文件 ({'{{promptFile}}'})</option>
                      </select>
                    </label>
                    <label className="space-y-1 text-xs">
                      <span className="text-slate-300">输出流解析器</span>
                      <select
                        value={form.outputParser}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            outputParser: e.target.value as UpsertAgentInput['outputParser'],
                          })
                        }
                        className="w-full rounded-lg border border-slate-700 bg-[#0d111a] px-3 py-2 text-sm text-white"
                      >
                        <option value="plain_text">通用纯文本流 (Plain Text)</option>
                        <option value="codex_jsonl">Codex JSONL 事件流</option>
                        <option value="muse_jsonl">Muse JSONL 事件流</option>
                      </select>
                    </label>
                  </>
                )}

                <label className="space-y-1 text-xs sm:col-span-2">
                  <span className="text-slate-300">能力画像简介（群里商量分工时大家都会看这段简历）</span>
                  <input
                    value={form.capabilities.summary}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        capabilities: { ...form.capabilities, summary: e.target.value },
                      })
                    }
                    placeholder="例如：擅长架构设计、全栈开发与复杂 Bug 排查"
                    className="w-full rounded-lg border border-slate-700 bg-[#0d111a] px-3 py-2 text-sm text-white"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="text-slate-300">擅长标签（逗号分隔）</span>
                  <input
                    value={strengthsText}
                    onChange={(e) => setStrengthsText(e.target.value)}
                    placeholder="如：后端重构, 单元测试, 安全审查"
                    className="w-full rounded-lg border border-slate-700 bg-[#0d111a] px-3 py-2 text-sm text-white"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="text-slate-300">响应档位</span>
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
                    className="w-full rounded-lg border border-slate-700 bg-[#0d111a] px-3 py-2 text-sm text-white"
                  >
                    <option value="fast">极速响应（适合快评、调研）</option>
                    <option value="balanced">均衡主力（适合编码与日常交付）</option>
                    <option value="deep">深度推理（适合架构规划与复杂审查）</option>
                  </select>
                </label>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  onClick={() => {
                    resetForm();
                    setTab('list');
                  }}
                  className="rounded-lg border border-slate-700 px-4 py-2 text-xs text-slate-300 hover:bg-slate-800"
                >
                  取消
                </button>
                <button
                  onClick={() => void handleSaveForm()}
                  disabled={busy}
                  className="rounded-lg bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  {busy ? '保存中…' : editingId ? '保存修改' : '添加至工作台'}
                </button>
              </div>
            </div>
          )}

          {tab === 'discover' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-[#0d111a] px-4 py-3 text-xs text-slate-400">
                <span>
                  扫描本机 PATH、<code>~/.local/bin</code> 及自定义 YAML 目录{' '}
                  <code className="text-indigo-300">{adaptersDir}</code>
                </span>
                <button
                  onClick={() => void handleDiscover()}
                  disabled={scanning}
                  className="flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-slate-200 hover:bg-slate-700"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
                  重新扫描
                </button>
              </div>

              {candidates.map((c) => (
                <div
                  key={c.presetId}
                  className="flex items-center justify-between rounded-xl border border-slate-800 bg-[#151a27] p-4"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-white">{c.name}</span>
                      <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] uppercase text-indigo-300">
                        {c.protocol}
                      </span>
                      {c.detectedVersion && (
                        <span className="text-[11px] text-slate-400">{c.detectedVersion}</span>
                      )}
                    </div>
                    <p className="mt-1 font-mono text-[11px] text-slate-500">{c.detectedPath}</p>
                  </div>
                  {c.alreadyRegistered ? (
                    <span className="rounded-lg bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-400">
                      已在花名册中
                    </span>
                  ) : (
                    <button
                      onClick={() => void handleImportCandidate(c)}
                      className="flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
                    >
                      <Plus className="h-3.5 w-3.5" /> 加入工作台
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
