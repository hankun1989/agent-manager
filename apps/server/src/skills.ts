import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expandHomePath } from '@am/drivers';
import type {
  CreateSkillInput,
  SkillDetail,
  SkillSourceKind,
  SkillSummary,
} from '@am/shared';
import YAML from 'yaml';

interface SkillRootEntry {
  dir: string;
  source: SkillSourceKind;
  sourceLabel: string;
}

interface ParsedSkillFile {
  name?: string;
  description?: string;
  body: string;
  raw: string;
}

const CACHE_TTL_MS = 5_000;
const catalogCache = new Map<string, { expiresAt: number; items: SkillSummary[] }>();

export function invalidateSkillsCache() {
  catalogCache.clear();
}

/** 规范化技能短标识（小写字母、数字、连字符与下划线） */
export function normalizeSkillSlug(raw: string): string {
  return raw
    .trim()
    .replace(/^\$+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** 解析 SKILL.md 顶部的 YAML Frontmatter 与正文 */
export function parseSkillMarkdown(raw: string): ParsedSkillFile {
  const normalized = raw.replace(/\r\n/g, '\n');
  let name: string | undefined;
  let description: string | undefined;
  let body = normalized;

  if (normalized.startsWith('---\n')) {
    const endIdx = normalized.indexOf('\n---', 4);
    if (endIdx !== -1) {
      const fmText = normalized.slice(4, endIdx);
      const rest = normalized.slice(endIdx + 4).replace(/^\n+/, '');
      body = rest;
      try {
        const parsed = YAML.parse(fmText) as Record<string, unknown> | null;
        if (parsed && typeof parsed === 'object') {
          if (typeof parsed.name === 'string' && parsed.name.trim()) {
            name = parsed.name.trim();
          }
          if (typeof parsed.description === 'string' && parsed.description.trim()) {
            description = parsed.description.trim().replace(/\s+/g, ' ');
          }
        }
      } catch {
        // 容忍非严格 YAML frontmatter，回退正则提取
        const nameMatch = fmText.match(/^name:\s*['"]?(.+?)['"]?\s*$/m);
        const descMatch = fmText.match(/^description:\s*['"]?(.+?)['"]?\s*$/m);
        if (nameMatch?.[1]) name = nameMatch[1].trim();
        if (descMatch?.[1]) description = descMatch[1].trim();
      }
    }
  }

  if (!name) {
    const h1 = body.match(/^#\s+(.+)$/m);
    if (h1?.[1]) name = h1[1].trim();
  }

  if (!description) {
    const firstPara = body
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('#') && !l.startsWith('```') && !l.startsWith('>'));
    if (firstPara) {
      description = firstPara.slice(0, 200);
    }
  }

  return { name, description, body: body.trim(), raw: normalized };
}

async function dirExists(p: string): Promise<boolean> {
  try {
    const st = await fs.stat(p);
    return st.isDirectory();
  } catch {
    return false;
  }
}

async function fileExists(p: string): Promise<boolean> {
  try {
    const st = await fs.stat(p);
    return st.isFile();
  } catch {
    return false;
  }
}

/** 汇总所有技能搜索根目录（支持 AM_SKILLS_DIRS 环境变量用于沙箱隔离测试，绝不重复拷贝文件） */
function collectSkillRoots(options: { workspaceDir?: string; dataDir: string }): SkillRootEntry[] {
  const roots: SkillRootEntry[] = [];
  const ws = options.workspaceDir?.trim() ? expandHomePath(options.workspaceDir.trim()) : '';

  if (ws && ws !== '/') {
    roots.push(
      { dir: path.join(ws, '.agents', 'skills'), source: 'workspace', sourceLabel: '项目技能 (.agents)' },
      { dir: path.join(ws, '.codex', 'skills'), source: 'workspace', sourceLabel: '项目技能 (.codex)' },
      { dir: path.join(ws, '.claude', 'skills'), source: 'workspace', sourceLabel: '项目技能 (.claude)' },
      { dir: path.join(ws, 'skills'), source: 'workspace', sourceLabel: '项目技能 (skills/)' },
    );
  }

  roots.push({
    dir: path.join(options.dataDir, 'skills'),
    source: 'am',
    sourceLabel: 'AM 技能库',
  });

  // 支持测试环境显式覆盖全局技能扫描目录，保证单测 100% 确定性与零宿主机耦合
  const customEnvDirs = process.env.AM_SKILLS_DIRS;
  if (customEnvDirs !== undefined) {
    for (const seg of customEnvDirs.split(path.delimiter).map((s) => s.trim()).filter(Boolean)) {
      roots.push({
        dir: expandHomePath(seg),
        source: 'agents',
        sourceLabel: '自定义技能目录',
      });
    }
    return roots;
  }

  const home = os.homedir();
  roots.push(
    { dir: path.join(home, '.agents', 'skills'), source: 'agents', sourceLabel: '公共技能 (~/.agents)' },
    { dir: path.join(home, '.codex', 'skills'), source: 'codex', sourceLabel: 'Codex (~/.codex)' },
    { dir: path.join(home, '.claude', 'skills'), source: 'claude', sourceLabel: 'Claude (~/.claude)' },
  );

  return roots;
}

/**
 * 零拷贝扫描本机与当前项目可用的全部 Skills（自动对软链接同源技能去重）
 */
export async function discoverAvailableSkills(options: {
  workspaceDir?: string;
  dataDir: string;
  refresh?: boolean;
}): Promise<SkillSummary[]> {
  const cacheKey = `${options.dataDir}::${options.workspaceDir ?? ''}::${process.env.AM_SKILLS_DIRS ?? ''}`;
  const now = Date.now();
  if (!options.refresh) {
    const hit = catalogCache.get(cacheKey);
    if (hit && hit.expiresAt > now) {
      return hit.items;
    }
  }

  const roots = collectSkillRoots(options);
  const seenIds = new Set<string>();
  const seenRealFiles = new Set<string>();
  const results: SkillSummary[] = [];

  for (const root of roots) {
    if (!(await dirExists(root.dir))) continue;
    let entries;
    try {
      entries = await fs.readdir(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      // 忽略隐藏目录（如 .system / .DS_Store）
      if (entry.name.startsWith('.')) continue;
      const candidateDir = path.join(root.dir, entry.name);
      if (!(await dirExists(candidateDir))) continue;

      const skillMdPath = path.join(candidateDir, 'SKILL.md');
      if (!(await fileExists(skillMdPath))) continue;

      let realSkillMd = skillMdPath;
      let realSkillDir = candidateDir;
      try {
        realSkillMd = await fs.realpath(skillMdPath);
        realSkillDir = path.dirname(realSkillMd);
      } catch {
        // ignore realpath error
      }

      const id = normalizeSkillSlug(entry.name);
      if (!id || seenIds.has(id) || seenRealFiles.has(realSkillMd)) continue;

      let rawText = '';
      try {
        rawText = await fs.readFile(realSkillMd, 'utf8');
      } catch {
        continue;
      }

      const parsed = parseSkillMarkdown(rawText);
      const [hasScripts, hasReferences] = await Promise.all([
        dirExists(path.join(realSkillDir, 'scripts')),
        dirExists(path.join(realSkillDir, 'references')),
      ]);

      seenIds.add(id);
      seenRealFiles.add(realSkillMd);
      results.push({
        id,
        name: parsed.name || entry.name,
        description: parsed.description || '本地专业工作流技能（SKILL.md）',
        source: root.source,
        sourceLabel: root.sourceLabel,
        skillFilePath: realSkillMd,
        skillDirPath: realSkillDir,
        hasScripts,
        hasReferences,
      });
    }
  }

  catalogCache.set(cacheKey, { expiresAt: now + CACHE_TTL_MS, items: results });
  return results;
}

/** 读取指定 Skill 的完整详情与 SKILL.md 内容 */
export async function getSkillDetailById(
  skillId: string,
  options: { workspaceDir?: string; dataDir: string },
): Promise<(SkillDetail & { bodyMarkdown: string }) | null> {
  const cleanId = normalizeSkillSlug(skillId);
  if (!cleanId) return null;
  const all = await discoverAvailableSkills(options);
  const found = all.find((s) => s.id === cleanId);
  if (!found) return null;

  try {
    const raw = await fs.readFile(found.skillFilePath, 'utf8');
    const parsed = parseSkillMarkdown(raw);
    return {
      ...found,
      content: parsed.raw,
      bodyMarkdown: parsed.body,
    };
  } catch {
    return null;
  }
}

/**
 * 在 AM 中直接创建自定义 Skill（写入 <dataDir>/skills/<slug>/SKILL.md，可选同步软链到 ~/.agents/skills）
 */
export async function createCustomSkill(
  input: CreateSkillInput,
  dataDir: string,
): Promise<SkillSummary> {
  const slug = normalizeSkillSlug(input.slug || input.name);
  if (!slug) {
    throw new Error('技能标识（slug）不合法，请使用英文字母、数字或连字符');
  }
  const name = input.name.trim() || slug;
  const description = input.description.trim() || `${name} 标准执行规范`;
  const body = input.bodyMarkdown.trim();
  if (!body) {
    throw new Error('请填写技能的核心指令内容（SKILL.md 正文）');
  }

  const baseRoot = path.resolve(dataDir, 'skills');
  const targetDir = path.resolve(baseRoot, slug);
  if (!targetDir.startsWith(`${baseRoot}${path.sep}`)) {
    throw new Error('非法的技能目录路径');
  }

  await fs.mkdir(targetDir, { recursive: true });
  const frontmatter = YAML.stringify({ name, description }).trim();
  const fullMarkdown = body.startsWith('---\n')
    ? body
    : `---\n${frontmatter}\n---\n\n${body}\n`;

  const skillFile = path.join(targetDir, 'SKILL.md');
  await fs.writeFile(skillFile, fullMarkdown, 'utf8');

  if (input.shareToGlobalAgents && process.env.AM_SKILLS_DIRS === undefined) {
    const globalDir = path.join(os.homedir(), '.agents', 'skills');
    const linkPath = path.join(globalDir, slug);
    try {
      await fs.mkdir(globalDir, { recursive: true });
      const exists = await fs.lstat(linkPath).then(() => true).catch(() => false);
      if (!exists) {
        await fs.symlink(targetDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
      }
    } catch {
      // 软链可选，不影响主创建成功
    }
  }

  invalidateSkillsCache();
  const refreshed = await discoverAvailableSkills({ dataDir, refresh: true });
  const created = refreshed.find((s) => s.id === slug);
  if (!created) {
    throw new Error('创建技能后读取失败');
  }
  return created;
}

/**
 * 零拷贝导入本机任意路径的现有 Skill 文件夹（在 <dataDir>/skills 下建立目录软链接，绝不复制两份）
 */
export async function importSkillFromLocalPath(
  rawPath: string,
  dataDir: string,
): Promise<SkillSummary> {
  const expanded = path.resolve(expandHomePath(rawPath.trim()));
  const isFile = await fileExists(expanded);
  const sourceDir = isFile && path.basename(expanded) === 'SKILL.md' ? path.dirname(expanded) : expanded;
  const skillMd = path.join(sourceDir, 'SKILL.md');

  if (!(await fileExists(skillMd))) {
    throw new Error(`未在路径中找到 SKILL.md：${sourceDir}`);
  }

  const slug = normalizeSkillSlug(path.basename(sourceDir));
  if (!slug) {
    throw new Error('无法从文件夹名称提取有效的技能标识');
  }

  const baseRoot = path.resolve(dataDir, 'skills');
  await fs.mkdir(baseRoot, { recursive: true });
  const linkTarget = path.resolve(baseRoot, slug);
  if (!linkTarget.startsWith(`${baseRoot}${path.sep}`)) {
    throw new Error('非法的技能链接目标');
  }

  const realSourceDir = await fs.realpath(sourceDir);
  if (realSourceDir !== linkTarget) {
    const existingStat = await fs.lstat(linkTarget).catch(() => null);
    if (existingStat) {
      if (existingStat.isSymbolicLink()) {
        await fs.unlink(linkTarget);
      } else {
        throw new Error(`AM 技能库中已存在同名实体技能「${slug}」`);
      }
    }
    await fs.symlink(realSourceDir, linkTarget, process.platform === 'win32' ? 'junction' : 'dir');
  }

  invalidateSkillsCache();
  const refreshed = await discoverAvailableSkills({ dataDir, refresh: true });
  const imported = refreshed.find((s) => s.id === slug);
  if (!imported) {
    throw new Error('导入技能成功但索引刷新未命中');
  }
  return imported;
}

/** 删除 AM 技能库下自建或软链导入的技能（绝不触碰 ~/.codex 或 ~/.agents 原文件） */
export async function removeAmManagedSkill(slugRaw: string, dataDir: string): Promise<boolean> {
  const slug = normalizeSkillSlug(slugRaw);
  if (!slug) return false;
  const baseRoot = path.resolve(dataDir, 'skills');
  const target = path.resolve(baseRoot, slug);
  if (!target.startsWith(`${baseRoot}${path.sep}`)) return false;

  const st = await fs.lstat(target).catch(() => null);
  if (!st) return false;
  if (st.isSymbolicLink()) {
    await fs.unlink(target);
  } else {
    await fs.rm(target, { recursive: true, force: true });
  }
  invalidateSkillsCache();
  return true;
}

/** 从文本中提取用户通过 $skill-slug 显式点名的技能标识 */
export function extractInlineSkillMentions(texts: Array<string | undefined>): string[] {
  const found = new Set<string>();
  const re = /(?:^|[\s,，。；;（(])\$([a-zA-Z0-9][a-zA-Z0-9-_]{1,63})(?![a-zA-Z0-9-_])/g;
  for (const text of texts) {
    if (!text) continue;
    for (const m of text.matchAll(re)) {
      const id = normalizeSkillSlug(m[1] ?? '');
      if (id) found.add(id);
    }
  }
  return Array.from(found);
}

/**
 * 解析当前回合需要注入给各 CLI 成员的激活技能详情列表
 * （合并：房间常驻 skillIds + 单条消息覆盖 skillIds + 文本内联 $skill 点名）
 */
export async function resolveActiveSkills(params: {
  roomSkillIds?: string[];
  overrideSkillIds?: string[];
  inlineTexts?: Array<string | undefined>;
  workspaceDir?: string;
  dataDir: string;
}): Promise<Array<SkillDetail & { bodyMarkdown: string }>> {
  const inlineIds = extractInlineSkillMentions(params.inlineTexts ?? []);
  const mergedIds = Array.from(
    new Set(
      [...(params.roomSkillIds ?? []), ...(params.overrideSkillIds ?? []), ...inlineIds]
        .map((id) => normalizeSkillSlug(id))
        .filter(Boolean),
    ),
  ).slice(0, 6);

  if (mergedIds.length === 0) return [];

  const catalog = await discoverAvailableSkills({
    workspaceDir: params.workspaceDir,
    dataDir: params.dataDir,
  });
  const byId = new Map(catalog.map((s) => [s.id, s]));

  const loaded: Array<SkillDetail & { bodyMarkdown: string }> = [];
  for (const id of mergedIds) {
    const summary = byId.get(id);
    if (!summary) continue;
    try {
      const raw = await fs.readFile(summary.skillFilePath, 'utf8');
      const parsed = parseSkillMarkdown(raw);
      loaded.push({
        ...summary,
        content: parsed.raw,
        bodyMarkdown: parsed.body,
      });
    } catch {
      // 忽略单个损坏文件
    }
  }
  return loaded;
}

/**
 * 按当前协作阶段（协商拆解 vs 正式执行/审查/直驱对话）格式化跨 CLI 统一技能 SOP 注入块
 */
export function formatActiveSkillsPromptBlock(
  skills: Array<SkillDetail & { bodyMarkdown: string }>,
  mode: 'negotiate' | 'execute' | 'review',
): string {
  if (!skills || skills.length === 0) return '';

  const perSkillBudget =
    mode === 'negotiate'
      ? Math.min(2000, Math.floor(5200 / skills.length))
      : mode === 'review'
        ? Math.min(2400, Math.floor(6000 / skills.length))
        : Math.min(4200, Math.floor(10_000 / skills.length));

  const sections = skills.map((sk, idx) => {
    const extras: string[] = [];
    if (sk.hasScripts) extras.push(`含可执行辅助脚本目录 \`${path.join(sk.skillDirPath, 'scripts')}\``);
    if (sk.hasReferences) extras.push(`含参考资料目录 \`${path.join(sk.skillDirPath, 'references')}\``);
    const truncated = sk.bodyMarkdown.length > perSkillBudget;
    const excerpt = truncated
      ? `${sk.bodyMarkdown.slice(0, perSkillBudget)}\n…（完整规范请按需直接读取 \`${sk.skillFilePath}\`）`
      : sk.bodyMarkdown;

    return `### 技能 ${idx + 1}：${sk.name}（\`$${sk.id}\`）
- 适用说明：${sk.description}
- 本地路径：\`${sk.skillFilePath}\`${extras.length > 0 ? `（${extras.join('；')}）` : ''}
- 核心 SOP 规范：
${excerpt}`;
  });

  if (mode === 'negotiate') {
    return `\n【本次任务启用的专业技能库（Skills SOP · 请严格按技能标准工序拆解角色、步骤与交付标准）】\n${sections.join(
      '\n\n',
    )}\n`;
  }
  if (mode === 'review') {
    return `\n【本任务绑定的专业技能验收标准（Skills SOP · 请对照核验交付物是否符合规范）】\n${sections.join(
      '\n\n',
    )}\n`;
  }
  return `\n【本次任务强制启用的专业技能（Skills SOP · 跨 CLI 全员共享，请严格遵循执行）】\n${sections.join(
    '\n\n',
  )}\n`;
}
