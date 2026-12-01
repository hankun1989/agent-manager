import type { SkillDetail, SkillSummary } from '@am/shared';
import {
  Check,
  FolderOpen,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api } from '../api';
import { confirmDialog, toast } from './Toaster';

interface Props {
  skills: SkillSummary[];
  workspaceDir?: string;
  activeRoomTitle?: string;
  activeRoomSkillIds?: string[];
  onToggleRoomSkill?: (skillId: string) => void;
  onRefresh: (force?: boolean) => Promise<void>;
  onClose: () => void;
}

const DEFAULT_SKILL_TEMPLATE = `## 适用场景
说明该技能解决什么问题、何时优先启用。

## 标准工作流（SOP）
1. **调研与边界确认**：先核查哪些上下文或文件。
2. **核心实施标准**：遵循哪些架构、设计或代码质量准则。
3. **自检与验收清单**：交付前必须验证哪些指标或测试。
`;

export function SkillsModal({
  skills,
  workspaceDir,
  activeRoomTitle,
  activeRoomSkillIds = [],
  onToggleRoomSkill,
  onRefresh,
  onClose,
}: Props) {
  const [tab, setTab] = useState<'browse' | 'install'>('browse');
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string>(skills[0]?.id ?? '');
  const [detail, setDetail] = useState<SkillDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // 安装 / 新建表单状态
  const [importPath, setImportPath] = useState('');
  const [newName, setNewName] = useState('');
  const [newSlug, setNewSlug] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newBody, setNewBody] = useState(DEFAULT_SKILL_TEMPLATE);
  const [shareGlobal, setShareGlobal] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const activeSet = useMemo(() => new Set(activeRoomSkillIds), [activeRoomSkillIds]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^\$/, '');
    return skills.filter((s) => {
      if (sourceFilter !== 'all' && s.source !== sourceFilter) return false;
      if (!q) return true;
      return (
        s.id.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q)
      );
    });
  }, [skills, sourceFilter, query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    if (filtered.length > 0 && !filtered.some((s) => s.id === selectedId)) {
      setSelectedId(filtered[0].id);
    }
  }, [filtered, selectedId]);

  useEffect(() => {
    if (!selectedId || tab !== 'browse') {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setLoadingDetail(true);
    api
      .getSkillDetail(selectedId, workspaceDir)
      .then((res) => {
        if (!cancelled) setDetail(res.skill);
      })
      .catch(() => {
        if (!cancelled) setDetail(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, workspaceDir, tab]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh(true);
    } finally {
      setRefreshing(false);
    }
  };

  const handlePickSkillDir = async () => {
    const picked = await window.amDesktop?.pickDirectory();
    if (picked) setImportPath(picked);
  };

  const handleImportLocal = async () => {
    if (!importPath.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const { skill } = await api.importSkillPath(importPath.trim());
      await onRefresh(true);
      setImportPath('');
      setSelectedId(skill.id);
      setTab('browse');
      setNotice({
        type: 'ok',
        text: `已零拷贝软链导入技能「${skill.name}」（$${skill.id}），现在全群 CLI 成员均可共享调用！`,
      });
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCustom = async () => {
    if (!newName.trim() || !newBody.trim()) {
      setNotice({ type: 'err', text: '请填写技能名称和 SKILL.md 核心 SOP 正文' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const { skill } = await api.createSkill({
        name: newName.trim(),
        slug: newSlug.trim() || newName.trim(),
        description: newDesc.trim(),
        bodyMarkdown: newBody,
        shareToGlobalAgents: shareGlobal,
      });
      await onRefresh(true);
      setNewName('');
      setNewSlug('');
      setNewDesc('');
      setNewBody(DEFAULT_SKILL_TEMPLATE);
      setSelectedId(skill.id);
      setTab('browse');
      setNotice({
        type: 'ok',
        text: `已创建技能「${skill.name}」（$${skill.id}）${
          shareGlobal ? '，并同步软链至 ~/.agents/skills 供三端互通' : ''
        }！`,
      });
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteAmSkill = async (sk: SkillSummary) => {
    const ok = await confirmDialog({
      title: `从 AM 技能库移除「${sk.name}」？`,
      description: '仅移除 AM 托管副本与软链，外部原目录文件不会被删除。',
      confirmLabel: '确认移除',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await api.deleteSkill(sk.id);
      await onRefresh(true);
      setNotice({ type: 'ok', text: `已移除 ${sk.name}` });
      toast.success(`已移除技能「${sk.name}」`);
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : String(err) });
    }
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="am-modal-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-am-backdrop p-4 backdrop-blur-xs"
    >
      <div className="am-modal-panel-enter flex h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-am-border-strong bg-am-popover shadow-am-popover">
        {/* 顶栏 */}
        <div className="flex items-center justify-between border-b border-am-border bg-am-sidebar px-6 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-am-ink">
              <Wand2 className="h-4 w-4 text-am-accent" />
              跨 CLI 共享技能库 (Skills · {skills.length})
            </h2>
            <p className="mt-0.5 text-xs text-am-muted">
              零拷贝自动聚合 <code className="font-mono">~/.agents/skills</code>、
              <code className="font-mono">~/.codex/skills</code> 与项目技能，让 Codex、Antigravity、Grok 全员按同一套专业 SOP 拆解分工与验收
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

        {/* 二级导航栏 */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-am-border bg-am-subtle/60 px-6 py-2.5 text-xs">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTab('browse')}
              className={`rounded-xl px-3.5 py-1.5 font-semibold transition ${
                tab === 'browse'
                  ? 'bg-am-surface text-am-ink shadow-2xs ring-1 ring-am-border-strong'
                  : 'text-am-muted hover:text-am-ink'
              }`}
            >
              浏览与挂载技能 ({skills.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('install')}
              className={`flex items-center gap-1 rounded-xl px-3.5 py-1.5 font-semibold transition ${
                tab === 'install'
                  ? 'bg-am-surface text-am-ink shadow-2xs ring-1 ring-am-border-strong'
                  : 'text-am-muted hover:text-am-ink'
              }`}
            >
              <Plus className="h-3.5 w-3.5" /> 导入本地技能 / 新建 SOP
            </button>
          </div>

          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            className="flex items-center gap-1 rounded-xl border border-am-border-strong bg-am-surface px-3 py-1.5 font-medium text-am-soft hover:bg-am-subtle hover:text-am-ink"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            重新扫描本机目录
          </button>
        </div>

        {notice && (
          <div
            className={`mx-6 mt-3 rounded-2xl border px-3.5 py-2 text-xs ${
              notice.type === 'ok'
                ? 'border-am-ok/30 bg-am-ok-soft text-am-ok'
                : 'border-am-danger/30 bg-am-danger-soft text-am-danger'
            }`}
          >
            {notice.text}
          </div>
        )}

        {tab === 'browse' ? (
          <div className="grid min-h-0 flex-1 md:grid-cols-[340px_minmax(0,1fr)]">
            {/* 左列：搜索 + 来源过滤 + 技能列表 */}
            <div className="flex min-h-0 flex-col border-r border-am-border bg-am-sidebar/50">
              <div className="space-y-2 border-b border-am-border p-3">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-am-muted" />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="搜索技能名称、$slug 或关键词…"
                    className="w-full rounded-xl border border-am-border-strong bg-am-surface py-1.5 pr-3 pl-8 text-xs text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
                  />
                </div>
                <div className="flex flex-wrap gap-1 text-[11px]">
                  {(
                    [
                      ['all', '全部'],
                      ['agents', '公共 (~/.agents)'],
                      ['codex', 'Codex (~/.codex)'],
                      ['workspace', '当前项目'],
                      ['am', 'AM 自建/导入'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setSourceFilter(key)}
                      className={`rounded-lg px-2 py-0.5 font-medium transition ${
                        sourceFilter === key
                          ? 'bg-am-selected font-semibold text-am-ink'
                          : 'text-am-muted hover:text-am-ink'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex-1 divide-y divide-am-border overflow-y-auto">
                {filtered.length === 0 ? (
                  <div className="px-4 py-10 text-center text-xs text-am-muted">
                    未找到匹配的技能
                  </div>
                ) : (
                  filtered.map((sk) => {
                    const isSelected = sk.id === selectedId;
                    const isMounted = activeSet.has(sk.id);
                    return (
                      <button
                        key={sk.id}
                        type="button"
                        onClick={() => setSelectedId(sk.id)}
                        className={`w-full px-3.5 py-2.5 text-left transition ${
                          isSelected
                            ? 'bg-am-selected text-am-ink'
                            : 'hover:bg-am-subtle/70'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-semibold text-am-ink">
                            {sk.name}
                          </span>
                          {isMounted && (
                            <span className="shrink-0 rounded-full bg-am-accent-soft px-1.5 py-0.5 text-[10px] font-semibold text-am-accent">
                              本群已启用
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10px] text-am-muted">
                          <span>${sk.id}</span>
                          <span>·</span>
                          <span>{sk.sourceLabel}</span>
                        </div>
                        <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-am-soft">
                          {sk.description}
                        </p>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* 右列：SKILL.md 详情预览与一键挂载 */}
            <div className="flex min-h-0 flex-col overflow-y-auto bg-am-canvas p-5">
              {loadingDetail ? (
                <div className="flex flex-1 items-center justify-center gap-2 text-xs text-am-muted">
                  <Loader2 className="h-4 w-4 animate-spin" /> 正在读取 SKILL.md…
                </div>
              ) : !detail ? (
                <div className="flex flex-1 items-center justify-center text-xs text-am-muted">
                  从左侧选择任意技能查看完整工作流规范（SKILL.md）
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-am-border pb-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-bold text-am-ink">{detail.name}</h3>
                        <code className="rounded-md bg-am-subtle px-2 py-0.5 font-mono text-xs text-am-accent">
                          ${detail.id}
                        </code>
                        <span className="rounded-md border border-am-border bg-am-surface px-2 py-0.5 text-[11px] text-am-muted">
                          {detail.sourceLabel}
                        </span>
                        {detail.hasScripts && (
                          <span className="rounded-md bg-am-ok-soft px-2 py-0.5 text-[10.5px] font-medium text-am-ok">
                            含 scripts/
                          </span>
                        )}
                        {detail.hasReferences && (
                          <span className="rounded-md bg-am-subtle px-2 py-0.5 text-[10.5px] font-medium text-am-soft">
                            含 references/
                          </span>
                        )}
                      </div>
                      <p className="mt-1.5 text-xs leading-relaxed text-am-soft">
                        {detail.description}
                      </p>
                      <div className="mt-1.5 truncate font-mono text-[10.5px] text-am-muted">
                        路径：{detail.skillFilePath}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {onToggleRoomSkill && activeRoomTitle && (
                        <button
                          type="button"
                          onClick={() => onToggleRoomSkill(detail.id)}
                          className={
                            activeSet.has(detail.id)
                              ? 'am-pressable flex items-center gap-1.5 rounded-xl border border-am-accent/35 bg-am-accent-soft px-3.5 py-2 text-xs font-semibold text-am-accent'
                              : 'am-btn-primary flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold'
                          }
                        >
                          {activeSet.has(detail.id) ? (
                            <>
                              <Check className="h-3.5 w-3.5" /> 已在「{activeRoomTitle}」启用
                            </>
                          ) : (
                            <>
                              <Wand2 className="h-3.5 w-3.5" /> 在当前房间启用
                            </>
                          )}
                        </button>
                      )}
                      {detail.source === 'am' && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteAmSkill(detail)}
                          title="从 AM 技能库移除"
                          className="rounded-xl border border-am-danger/30 bg-am-danger-soft p-2 text-am-danger hover:opacity-90"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="am-markdown text-xs">
                    <Markdown remarkPlugins={[remarkGfm]}>{detail.content}</Markdown>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5 text-xs">
            {/* 方式一：零拷贝导入本机现成技能目录 */}
            <div className="am-paper-card space-y-2.5 rounded-2xl p-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-am-ink">
                <Link2 className="h-4 w-4 text-am-ok" />
                方式一：零拷贝导入本机已有 Skill 目录（推荐）
              </div>
              <p className="text-am-muted">
                粘贴任何包含 <code className="font-mono">SKILL.md</code> 的本地目录（如从 GitHub 克隆下来的技能包），AM 会通过目录软链接接入，不占用双倍磁盘、原目录更新即刻同步。
              </p>
              <div className="flex gap-2">
                <input
                  value={importPath}
                  onChange={(e) => setImportPath(e.target.value)}
                  placeholder="例如：~/Downloads/my-awesome-skill 或 /path/to/skill/SKILL.md"
                  className="flex-1 rounded-xl border border-am-border-strong bg-am-surface px-3.5 py-2 font-mono text-xs text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
                />
                {window.amDesktop?.isElectron && (
                  <button
                    type="button"
                    onClick={() => void handlePickSkillDir()}
                    className="flex items-center gap-1 rounded-xl border border-am-border-strong bg-am-subtle px-3 py-2 font-medium text-am-soft hover:bg-am-hover hover:text-am-ink"
                  >
                    <FolderOpen className="h-3.5 w-3.5" /> 选择文件夹
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy || !importPath.trim()}
                  onClick={() => void handleImportLocal()}
                  className="am-btn-sage rounded-xl px-4 py-2 font-semibold disabled:opacity-40"
                >
                  软链导入
                </button>
              </div>
            </div>

            {/* 方式二：直接在 AM 编写新技能 SOP */}
            <div className="am-paper-card space-y-3 rounded-2xl p-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-am-ink">
                <Wand2 className="h-4 w-4 text-am-accent" />
                方式二：新建自定义协作技能（编写 SKILL.md）
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="font-medium text-am-soft">技能名称 *</span>
                  <input
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="例如：儿童绘本风前端规范 / 严格安全审计 SOP"
                    className="w-full rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 text-xs text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-am-soft">调用标识 $slug（选填，默认按英文/拼音规范化）</span>
                  <input
                    value={newSlug}
                    onChange={(e) => setNewSlug(e.target.value)}
                    placeholder="例如：security-audit-sop（群内可用 $security-audit-sop 调用）"
                    className="w-full rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 font-mono text-xs text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="font-medium text-am-soft">一句话适用说明</span>
                <input
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="简要说明该技能解决什么任务、交付标准是什么…"
                  className="w-full rounded-xl border border-am-border-strong bg-am-surface px-3 py-2 text-xs text-am-ink placeholder-am-muted focus:border-am-accent focus:outline-none"
                />
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-am-soft">SKILL.md 正文规范（Markdown） *</span>
                <textarea
                  rows={9}
                  value={newBody}
                  onChange={(e) => setNewBody(e.target.value)}
                  className="w-full rounded-xl border border-am-border-strong bg-am-surface p-3 font-mono text-xs leading-relaxed text-am-ink focus:border-am-accent focus:outline-none"
                />
              </label>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <label className="flex cursor-pointer items-center gap-2 text-am-soft">
                  <input
                    type="checkbox"
                    checked={shareGlobal}
                    onChange={(e) => setShareGlobal(e.target.checked)}
                  />
                  <span>
                    同时软链到 <code className="font-mono">~/.agents/skills/</code>（让 Codex / Antigravity / T3 Code 单独使用时也能直接调用）
                  </span>
                </label>

                <button
                  type="button"
                  disabled={busy || !newName.trim() || !newBody.trim()}
                  onClick={() => void handleCreateCustom()}
                  className="am-btn-primary flex items-center gap-1.5 rounded-xl px-5 py-2 text-xs font-semibold disabled:opacity-45"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {busy ? '正在保存…' : '创建并加入技能库'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
