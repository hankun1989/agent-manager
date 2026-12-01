import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** 格式化本地带时区偏移的 ISO 时间（如 2026-12-01T08:10:00+08:00） */
function formatLocalIsoNow(): string {
  const d = new Date();
  const offMin = -d.getTimezoneOffset();
  const sign = offMin >= 0 ? '+' : '-';
  const absMin = Math.abs(offMin);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(
    d.getMinutes(),
  )}:${pad(d.getSeconds())}${sign}${pad(Math.floor(absMin / 60))}:${pad(absMin % 60)}`;
}

async function resolveGitRoot(cwd?: string): Promise<string | null> {
  if (!cwd || !cwd.trim() || cwd === '/') return null;
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      timeout: 2500,
    });
    const root = stdout.trim();
    return root || null;
  } catch {
    return null;
  }
}

async function getGitHeadMeta(gitRoot: string): Promise<{ shortSha: string; branch: string }> {
  let shortSha = 'uncommitted';
  let branch = 'main';
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: gitRoot,
      timeout: 2000,
    });
    if (stdout.trim()) shortSha = stdout.trim();
  } catch {
    // 空仓库尚无 commit 时保持 uncommitted
  }
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: gitRoot,
      timeout: 2000,
    });
    if (stdout.trim()) branch = stdout.trim();
  } catch {
    // ignore
  }
  return { shortSha, branch };
}

/**
 * 读取工作区唯一的跨工具共享记忆文件 <gitRoot>/docs/memory/STATE.md
 * 严格遵循 shared-memory-sync 规范（T3 Code / Codex / Antigravity / Agent Manager 四端互通）
 */
export async function readSharedStateMd(
  cwd?: string,
): Promise<{ filePath: string; content: string } | null> {
  if (!cwd || !cwd.trim() || cwd === '/') return null;
  const gitRoot = (await resolveGitRoot(cwd)) ?? cwd;
  const stateFile = path.join(gitRoot, 'docs', 'memory', 'STATE.md');
  try {
    const raw = await fs.readFile(stateFile, 'utf8');
    if (!raw.trim()) return null;
    return { filePath: stateFile, content: raw.slice(0, 6000) };
  } catch {
    return null;
  }
}

/**
 * 在开启记忆同步时，原地更新 <gitRoot>/docs/memory/STATE.md（严格 <= 150 行、滚动保留最近 5 条摘要、绝不重复建多文件）
 */
export async function syncSharedStateMd(params: {
  cwd?: string;
  roomTitle: string;
  summaryLine: string;
  hasCodeChanges: boolean;
}): Promise<{ synced: boolean; filePath?: string }> {
  const gitRoot = await resolveGitRoot(params.cwd);
  if (!gitRoot) return { synced: false };

  const stateFile = path.join(gitRoot, 'docs', 'memory', 'STATE.md');
  let existingRaw: string | null = null;
  try {
    existingRaw = await fs.readFile(stateFile, 'utf8');
  } catch {
    existingRaw = null;
  }

  // 遵循 UNINITIALIZED 规则：若仓库尚未建立 STATE.md 且本次只是纯问答/无实质文件改动，则不主动新建文件
  if (existingRaw === null && !params.hasCodeChanges) {
    return { synced: false };
  }

  const { shortSha, branch } = await getGitHeadMeta(gitRoot);
  const nowIso = formatLocalIsoNow();
  const datePart = nowIso.slice(0, 10);
  const cleanTitle = params.roomTitle.replace(/\s+/g, ' ').trim();
  const cleanSummary = params.summaryLine.replace(/\s+/g, ' ').trim().slice(0, 160);
  const bullet = `- \`${shortSha}\`（${datePart} · AM「${cleanTitle}」）：${cleanSummary}`;

  const frontmatter = [
    '---',
    `last_updated_at: ${nowIso}`,
    'last_updated_by: Agent Manager (AM)',
    `last_synced_commit: ${shortSha}`,
    `branch: ${branch}`,
    '---',
  ].join('\n');

  let nextContent: string;
  if (!existingRaw || !existingRaw.trim()) {
    nextContent = [
      frontmatter,
      '',
      '# 项目共享记忆（Single Source of Truth）',
      '',
      '## 当前焦点与状态',
      `- 最近通过 Agent Manager 完成「${cleanTitle}」：${cleanSummary}`,
      '',
      '## 生效中的核心设计决策',
      '- 跨工具共享记忆由 T3 Code、Codex、Antigravity 与 Agent Manager 通过本文件唯一互通，不重复建档。',
      '',
      '## 最近变更摘要（滚动仅保留最新 5 条）',
      bullet,
      '',
    ].join('\n');
  } else {
    // 1. 替换或前置 YAML Frontmatter
    const stripped = existingRaw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, '');
    const lines = stripped.split(/\r?\n/);

    // 2. 定位「最近变更摘要」小节并原地滚动保留最新 5 条
    const recentHeaderIdx = lines.findIndex((l) => /^##\s+.*最近变更摘要/.test(l));
    if (recentHeaderIdx !== -1) {
      let endIdx = lines.length;
      for (let i = recentHeaderIdx + 1; i < lines.length; i += 1) {
        if (/^##\s+/.test(lines[i])) {
          endIdx = i;
          break;
        }
      }
      const existingBullets = lines
        .slice(recentHeaderIdx + 1, endIdx)
        .map((l) => l.trim())
        .filter((l) => l.startsWith('- '));
      // 去重同标题连续刷新，追加最新一条后只保留最近 5 条
      const deduped = existingBullets.filter((b) => !b.includes(`AM「${cleanTitle}」`));
      const rolled = [...deduped, bullet].slice(-5);
      lines.splice(recentHeaderIdx + 1, endIdx - (recentHeaderIdx + 1), ...rolled, '');
    } else {
      lines.push('', '## 最近变更摘要（滚动仅保留最新 5 条）', bullet, '');
    }

    // 3. 严格控制总行数 <= 150 行
    const bodyLines = lines.slice(0, 140);
    nextContent = `${frontmatter}\n\n${bodyLines.join('\n').trim()}\n`;
  }

  await fs.mkdir(path.dirname(stateFile), { recursive: true });
  await fs.writeFile(stateFile, nextContent, 'utf8');
  return { synced: true, filePath: stateFile };
}

/**
 * 当用户为当前任务群开启「不同步记忆（无痕模式）」时：
 * 在执行可写 CLI 前先为 STATE.md 拍字节级快照；即便子 CLI 因本机全局 AGENTS.md/GEMINI.md 规则误改了 STATE.md，也立即无损还原！
 */
export async function withStateMdGuardWhenDisabled<T>(
  cwd: string | undefined,
  syncEnabled: boolean,
  fn: () => Promise<T>,
): Promise<T> {
  if (syncEnabled || !cwd || !cwd.trim() || cwd === '/') {
    return fn();
  }
  const gitRoot = (await resolveGitRoot(cwd)) ?? cwd;
  const stateFile = path.join(gitRoot, 'docs', 'memory', 'STATE.md');
  const memDir = path.dirname(stateFile);
  const docsDir = path.dirname(memDir);

  let existedBefore = false;
  let beforeBytes: Buffer | null = null;
  let memDirExistedBefore = false;
  let docsDirExistedBefore = false;

  try {
    await fs.access(docsDir);
    docsDirExistedBefore = true;
  } catch {
    docsDirExistedBefore = false;
  }
  try {
    await fs.access(memDir);
    memDirExistedBefore = true;
  } catch {
    memDirExistedBefore = false;
  }
  try {
    beforeBytes = await fs.readFile(stateFile);
    existedBefore = true;
  } catch {
    existedBefore = false;
  }

  try {
    return await fn();
  } finally {
    try {
      if (existedBefore && beforeBytes !== null) {
        const currentBytes = await fs.readFile(stateFile).catch(() => null);
        if (!currentBytes || !currentBytes.equals(beforeBytes)) {
          await fs.mkdir(memDir, { recursive: true });
          await fs.writeFile(stateFile, beforeBytes);
        }
      } else {
        await fs.rm(stateFile, { force: true }).catch(() => undefined);
        if (!memDirExistedBefore) {
          await fs.rmdir(memDir).catch(() => undefined);
        }
        if (!docsDirExistedBefore) {
          await fs.rmdir(docsDir).catch(() => undefined);
        }
      }
    } catch {
      // ignore restore errors
    }
  }
}
