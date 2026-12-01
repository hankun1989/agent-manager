import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { GitChangedFile, Room, RoomGitStatus } from '@am/shared';

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout.trimEnd();
}

/** 检测目录是否位于有效的 Git 仓库中 */
export async function detectGitRepo(dir: string): Promise<{
  isGitRepo: boolean;
  repoRoot?: string;
  currentBranch?: string;
}> {
  if (!dir) return { isGitRepo: false };
  try {
    await fs.access(dir);
    const repoRoot = (await runGit(dir, ['rev-parse', '--show-toplevel'])).trim();
    const currentBranch = (await runGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
    return { isGitRepo: true, repoRoot, currentBranch };
  } catch {
    return { isGitRepo: false };
  }
}

/** 为指定任务群创建物理隔离的 Git Worktree 目录与独立分支 */
export async function createRoomWorktree(
  workspaceDir: string,
  roomId: string,
  dataDir: string,
): Promise<{ worktreePath: string; worktreeBranch: string; baseBranch: string }> {
  const info = await detectGitRepo(workspaceDir);
  if (!info.isGitRepo || !info.repoRoot || !info.currentBranch) {
    throw new Error(`目录「${workspaceDir}」不是有效的 Git 仓库，无法创建独立 Worktree 隔离`);
  }
  if (info.currentBranch === 'HEAD') {
    throw new Error('当前 Git 仓库处于游离 HEAD（detached HEAD）状态，请先切到具体分支再开启 Worktree 隔离');
  }

  // 确认仓库至少已有 1 次提交（空仓库无法拉出 worktree）
  try {
    await runGit(info.repoRoot, ['rev-parse', '--verify', 'HEAD']);
  } catch {
    throw new Error('当前 Git 仓库尚无任何提交（空仓库），请先完成首次 commit 再开启 Worktree 隔离');
  }

  const worktreesBase = path.join(dataDir, 'worktrees');
  await fs.mkdir(worktreesBase, { recursive: true });

  // 若房间曾创建过同名 Worktree 分支（如更换目录后切回），自动追加时间戳后缀避免分支名冲突
  let suffix = '';
  let worktreeBranch = `am/${roomId}`;
  let worktreePath = path.join(worktreesBase, roomId);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const branchExists = await runGit(info.repoRoot, [
      'show-ref',
      '--verify',
      '--quiet',
      `refs/heads/${worktreeBranch}`,
    ])
      .then(() => true)
      .catch(() => false);
    const dirExists = await fs
      .access(worktreePath)
      .then(() => true)
      .catch(() => false);
    if (!branchExists && !dirExists) break;
    suffix = `-${Date.now().toString(36).slice(-4)}${attempt > 0 ? attempt : ''}`;
    worktreeBranch = `am/${roomId}${suffix}`;
    worktreePath = path.join(worktreesBase, `${roomId}${suffix}`);
  }

  await runGit(info.repoRoot, ['worktree', 'add', '-b', worktreeBranch, worktreePath, info.currentBranch]);
  return {
    worktreePath,
    worktreeBranch,
    baseBranch: info.currentBranch,
  };
}

/** 清理任务群绑定的 Git Worktree 目录（并尝试安全清理已合并的孤立分支） */
export async function cleanupRoomWorktree(room: Room): Promise<void> {
  if (!room.worktreePath || !room.workspaceDir) return;
  const info = await detectGitRepo(room.workspaceDir);
  try {
    if (info.isGitRepo && info.repoRoot) {
      await runGit(info.repoRoot, ['worktree', 'remove', '--force', room.worktreePath]);
    }
  } catch {
    await fs.rm(room.worktreePath, { recursive: true, force: true }).catch(() => {});
  }
  if (info.isGitRepo && info.repoRoot) {
    await runGit(info.repoRoot, ['worktree', 'prune']).catch(() => {});
    // 使用 -d 安全删分支：仅当分支已合并时才清理，未合并成果仍保留在 Git 分支中不丢代码
    if (room.worktreeBranch) {
      await runGit(info.repoRoot, ['branch', '-d', room.worktreeBranch]).catch(() => {});
    }
  }
}

/**
 * 轻量提取工作区顶层结构快照（零外部工具开销，供协商阶段让成员结合真实项目目录提出靠谱分工）
 */
export async function buildWorkspaceSnapshot(dir?: string): Promise<string> {
  if (!dir) return '';
  try {
    const stat = await fs.stat(dir);
    if (!stat.isDirectory()) return '';
  } catch {
    return '';
  }

  const ignore = new Set(['.git', 'node_modules', 'dist', 'build', 'out', 'release', '.next', '.DS_Store']);
  const entries: string[] = [];
  try {
    const top = await fs.readdir(dir, { withFileTypes: true });
    for (const item of top.slice(0, 30)) {
      if (ignore.has(item.name)) continue;
      if (item.isDirectory()) {
        let subNames: string[] = [];
        try {
          const subs = await fs.readdir(path.join(dir, item.name), { withFileTypes: true });
          subNames = subs
            .filter((s) => !ignore.has(s.name))
            .slice(0, 8)
            .map((s) => (s.isDirectory() ? `${s.name}/` : s.name));
        } catch {
          // ignore
        }
        entries.push(
          subNames.length > 0 ? `- ${item.name}/ (${subNames.join(', ')})` : `- ${item.name}/`,
        );
      } else if (item.isFile()) {
        entries.push(`- ${item.name}`);
      }
    }
  } catch {
    return '';
  }
  return entries.length > 0 ? entries.join('\n') : '';
}

/**
 * 采集当前工作区/Worktree 的紧凑 Git Diff 摘要（自动注入给交叉审查员，杜绝“只听汇报不看真实代码改动”）
 */
export async function captureWorkspaceDiffForReview(room: Room, maxChars = 7000): Promise<string> {
  const status = await getRoomGitStatus(room);
  if (!status.isGitRepo) return '';
  if (status.changedFiles.length === 0 && !status.diffText.trim()) {
    return '（当前 Git 工作区无未提交变更或新增提交）';
  }
  const filesSummary = status.changedFiles
    .slice(0, 25)
    .map((f) => `  ${f.status} ${f.path}`)
    .join('\n');
  const diffSnippet =
    status.diffText.length > maxChars
      ? `${status.diffText.slice(0, maxChars)}\n...（Diff 已截断前 ${maxChars} 字符）`
      : status.diffText;
  return `变更文件 (${status.changedFiles.length} 个，领先提交 ${status.aheadCommits})：\n${filesSummary}\n\nDiff 详情：\n\`\`\`diff\n${diffSnippet}\n\`\`\``;
}

/** 读取任务群当前工作区（或独立 Worktree）的文件变更与 Diff 快照 */
export async function getRoomGitStatus(room: Room): Promise<RoomGitStatus> {
  const effectiveDir = room.worktreePath || room.workspaceDir;
  if (!effectiveDir) {
    return {
      isGitRepo: false,
      effectiveDir: '',
      usingWorktree: false,
      changedFiles: [],
      diffText: '',
      aheadCommits: 0,
    };
  }

  const info = await detectGitRepo(effectiveDir);
  if (!info.isGitRepo) {
    return {
      isGitRepo: false,
      effectiveDir,
      usingWorktree: Boolean(room.worktreePath),
      changedFiles: [],
      diffText: '',
      aheadCommits: 0,
    };
  }

  const porcelain = await runGit(effectiveDir, ['status', '--porcelain']);
  const changedFiles: GitChangedFile[] = porcelain
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => ({
      status: line.slice(0, 2).trim() || 'M',
      path: line.slice(3).trim(),
    }));

  // 汇总工作区未提交 Diff + 若在 Worktree 分支上则附加相对 baseBranch 的分支 Diff
  const diffParts: string[] = [];
  let aheadCommits = 0;

  if (room.worktreePath && room.baseBranch) {
    try {
      const countStr = await runGit(effectiveDir, [
        'rev-list',
        '--count',
        `${room.baseBranch}..HEAD`,
      ]);
      aheadCommits = Number(countStr.trim()) || 0;
      if (aheadCommits > 0) {
        const committedDiff = await runGit(effectiveDir, ['diff', `${room.baseBranch}...HEAD`]);
        if (committedDiff) diffParts.push(committedDiff);
      }
    } catch {
      // 忽略分支对比异常
    }
  }

  try {
    const workingDiff = await runGit(effectiveDir, ['diff', 'HEAD']);
    if (workingDiff) diffParts.push(workingDiff);
  } catch {
    const unstaged = await runGit(effectiveDir, ['diff']).catch(() => '');
    if (unstaged) diffParts.push(unstaged);
  }

  // 把新建未追踪的小文件也拼入可读 Diff 预览（使用 lstat 跳过符号链接，避免越界读盘）
  const untracked = changedFiles.filter((f) => f.status === '??').slice(0, 8);
  for (const file of untracked) {
    try {
      const fullPath = path.join(effectiveDir, file.path);
      const stat = await fs.lstat(fullPath);
      if (stat.isFile() && !stat.isSymbolicLink() && stat.size <= 32 * 1024) {
        const body = await fs.readFile(fullPath, 'utf8');
        const preview = body
          .split('\n')
          .slice(0, 80)
          .map((l) => `+${l}`)
          .join('\n');
        diffParts.push(`diff --git a/${file.path} b/${file.path}\nnew file\n--- /dev/null\n+++ b/${file.path}\n${preview}`);
      }
    } catch {
      // 跳过无法读取的文件
    }
  }

  const rawDiff = diffParts.join('\n\n');
  const maxLen = 60_000;
  const diffText =
    rawDiff.length > maxLen ? `${rawDiff.slice(0, maxLen)}\n\n...（Diff 过长，已截断显示前 60KB）` : rawDiff;

  return {
    isGitRepo: true,
    effectiveDir,
    usingWorktree: Boolean(room.worktreePath),
    branch: info.currentBranch,
    baseBranch: room.baseBranch,
    worktreePath: room.worktreePath,
    changedFiles,
    diffText,
    aheadCommits,
  };
}

/**
 * 将独立 Worktree 分支上的成果自动提交并一键合并回原仓库基础分支
 */
export async function mergeRoomWorktree(
  room: Room,
  commitMessage?: string,
): Promise<{ merged: boolean; message: string; mergedCommit?: string }> {
  if (!room.worktreePath || !room.worktreeBranch || !room.baseBranch || !room.workspaceDir) {
    throw new Error('当前任务群未启用独立 Git Worktree 隔离，无需跨分支合并');
  }
  if (room.baseBranch === 'HEAD') {
    throw new Error('基础分支为游离 HEAD，无法自动执行跨分支合并，请手动处理');
  }

  // 1. 前置校验主仓库干净度（在改动 Worktree 提交前就拦截，避免失败后留下多余提交）
  const mainInfo = await detectGitRepo(room.workspaceDir);
  if (!mainInfo.isGitRepo || !mainInfo.repoRoot) {
    throw new Error('原工作区不是有效的 Git 仓库');
  }
  const mainDirty = await runGit(mainInfo.repoRoot, ['status', '--porcelain']);
  if (mainDirty.trim()) {
    throw new Error('主工作区存在未提交改动，请先 commit 或 stash 后再执行一键合并');
  }

  // 2. 如 Worktree 中有未提交改动，提交到独立分支
  const wtStatus = await runGit(room.worktreePath, ['status', '--porcelain']);
  if (wtStatus.trim()) {
    await runGit(room.worktreePath, ['add', '-A']);
    const msg = commitMessage?.trim() || `chore(am): apply worktree deliverables for "${room.title}"`;
    await runGit(room.worktreePath, ['commit', '-m', msg]);
  }

  // 检查是否真的有新提交需要合并
  const aheadStr = await runGit(room.worktreePath, [
    'rev-list',
    '--count',
    `${room.baseBranch}..${room.worktreeBranch}`,
  ]);
  if ((Number(aheadStr.trim()) || 0) === 0) {
    return { merged: false, message: 'Worktree 分支目前没有新的代码变更需要合并' };
  }

  // 3. 在主仓库执行 --no-ff 合并，冲突时自动回滚保持主分支干净
  try {
    await runGit(mainInfo.repoRoot, ['checkout', room.baseBranch]);
    await runGit(mainInfo.repoRoot, [
      'merge',
      '--no-ff',
      room.worktreeBranch,
      '-m',
      `merge(am): ${room.title} (${room.worktreeBranch})`,
    ]);
    const mergedCommit = (await runGit(mainInfo.repoRoot, ['rev-parse', '--short', 'HEAD'])).trim();
    return {
      merged: true,
      mergedCommit,
      message: `已成功将 ${room.worktreeBranch} 合并回 ${room.baseBranch}（提交 ${mergedCommit}）`,
    };
  } catch (err) {
    await runGit(mainInfo.repoRoot, ['merge', '--abort']).catch(() => {});
    throw new Error(
      `合并到 ${room.baseBranch} 时发生冲突，已自动回滚保持主分支安全：${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}
