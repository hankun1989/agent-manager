import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { GitChangedFile, Room, RoomCheckpoint } from '@am/shared';
import { nanoid } from 'nanoid';
import { detectGitRepo } from './worktree.js';

const execFileAsync = promisify(execFile);

async function runGitEnv(
  cwd: string,
  args: string[],
  extraEnv?: Record<string, string>,
): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
    maxBuffer: 12 * 1024 * 1024,
  });
  return stdout.trimEnd();
}

/**
 * 在不污染真实 .git/index 与 git log 的前提下，捕获整个工作区（含未提交修改与新建未追踪文件）的精确 Git Tree 快照
 */
export async function captureRoomCheckpoint(
  room: Room,
  opts: {
    stepId?: string;
    stepOrder?: number;
    label: string;
    parentTreeSha?: string;
  },
): Promise<RoomCheckpoint | null> {
  const effectiveDir = room.worktreePath || room.workspaceDir;
  if (!effectiveDir) return null;

  const repoInfo = await detectGitRepo(effectiveDir);
  if (!repoInfo.isGitRepo || !repoInfo.repoRoot) return null;

  let headSha: string;
  try {
    headSha = (await runGitEnv(effectiveDir, ['rev-parse', '--verify', 'HEAD'])).trim();
  } catch {
    return null;
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'am-cp-idx-'));
  const tempIndex = path.join(tmpDir, 'index');

  try {
    const idxEnv = { GIT_INDEX_FILE: tempIndex };
    // 基于 HEAD 初始化临时索引并强制刷新 stat 缓存（防止同秒同字节修改触发 Git racy-git 漏检）
    await runGitEnv(effectiveDir, ['read-tree', headSha], idxEnv);
    await runGitEnv(effectiveDir, ['update-index', '--really-refresh'], idxEnv).catch(() => {});
    await runGitEnv(effectiveDir, ['add', '-A'], idxEnv);
    const treeSha = (await runGitEnv(effectiveDir, ['write-tree'], idxEnv)).trim();

    const compareBase = opts.parentTreeSha || headSha;
    let changedFilesCount = 0;
    try {
      const names = await runGitEnv(effectiveDir, ['diff', '--name-only', compareBase, treeSha]);
      changedFilesCount = names
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean).length;
    } catch {
      changedFilesCount = 0;
    }

    const cpId = `cp_${nanoid(8)}`;
    const commitSha = (
      await runGitEnv(effectiveDir, [
        'commit-tree',
        treeSha,
        '-p',
        headSha,
        '-m',
        `am-checkpoint:${cpId}:${opts.label}`,
      ])
    ).trim();

    const refName = `refs/am/checkpoints/${room.id}/${cpId}`;
    await runGitEnv(effectiveDir, ['update-ref', refName, commitSha]);

    return {
      id: cpId,
      roomId: room.id,
      stepId: opts.stepId,
      stepOrder: opts.stepOrder,
      label: opts.label,
      treeSha,
      commitSha,
      refName,
      parentTreeSha: opts.parentTreeSha ?? headSha,
      changedFilesCount,
      createdAt: new Date().toISOString(),
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * 查询某步骤 Checkpoint 相对于上一快照（或基线）产生的精确单步代码 Diff
 */
export async function getCheckpointStepDiff(
  room: Room,
  checkpoint: RoomCheckpoint,
): Promise<{ changedFiles: GitChangedFile[]; diffText: string }> {
  const effectiveDir = room.worktreePath || room.workspaceDir;
  if (!effectiveDir) return { changedFiles: [], diffText: '' };

  const base = checkpoint.parentTreeSha || 'HEAD';
  const nameStatus = await runGitEnv(effectiveDir, [
    'diff',
    '--name-status',
    base,
    checkpoint.treeSha,
  ]).catch(() => '');

  const changedFiles: GitChangedFile[] = nameStatus
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(/\t+/);
      return {
        status: parts[0] || 'M',
        path: parts[parts.length - 1] || '',
      };
    })
    .filter((f) => Boolean(f.path));

  const rawDiff = await runGitEnv(effectiveDir, ['diff', base, checkpoint.treeSha]).catch(() => '');
  const maxLen = 60_000;
  const diffText =
    rawDiff.length > maxLen
      ? `${rawDiff.slice(0, maxLen)}\n\n...（单步 Diff 过长，已截断前 60KB）`
      : rawDiff;

  return { changedFiles, diffText };
}

/**
 * 将工作区无损回滚到指定 Checkpoint 快照（回滚前先自动备份当前状态，支持后悔再恢复）
 */
export async function rollbackWorkspaceToCheckpoint(
  room: Room,
  target: RoomCheckpoint,
): Promise<{ backupCheckpoint: RoomCheckpoint | null; restoredFilesCount: number }> {
  const effectiveDir = room.worktreePath || room.workspaceDir;
  if (!effectiveDir) {
    throw new Error('当前任务群未绑定本地代码目录，无法执行检查点回滚');
  }

  const repoInfo = await detectGitRepo(effectiveDir);
  if (!repoInfo.isGitRepo || !repoInfo.repoRoot) {
    throw new Error('工作目录不是有效的 Git 仓库，无法执行检查点回滚');
  }

  // 1. 先给回滚前的工作区打一个安全备份快照，哪怕点错也可一键找回
  const backupCheckpoint = await captureRoomCheckpoint(room, {
    label: `回滚前自动备份（目标：${target.label}）`,
    parentTreeSha: target.treeSha,
  });

  const listTreeFiles = async (treeSha: string): Promise<Set<string>> => {
    const out = await runGitEnv(effectiveDir, ['ls-tree', '-r', '--name-only', treeSha]).catch(
      () => '',
    );
    return new Set(
      out
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
    );
  };

  const targetFiles = await listTreeFiles(target.treeSha);
  const currentFiles = backupCheckpoint ? await listTreeFiles(backupCheckpoint.treeSha) : new Set<string>();

  // 2. 删除在目标快照时尚不存在、后续新创建的文件（严格限制在工作目录内）
  const resolvedRoot = path.resolve(effectiveDir);
  for (const fileRel of currentFiles) {
    if (targetFiles.has(fileRel)) continue;
    const absTarget = path.resolve(resolvedRoot, fileRel);
    if (absTarget.startsWith(`${resolvedRoot}${path.sep}`)) {
      await fs.rm(absTarget, { force: true }).catch(() => {});
    }
  }

  // 3. 通过独立临时索引执行 read-tree + checkout-index -a -f 强制全量写回工作区（绕开同秒 stat 缓存且不污染真实 index）
  if (targetFiles.size > 0) {
    const checkoutTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'am-cp-out-'));
    const checkoutIdx = path.join(checkoutTmp, 'index');
    try {
      const outEnv = { GIT_INDEX_FILE: checkoutIdx };
      await runGitEnv(effectiveDir, ['read-tree', target.treeSha], outEnv);
      await runGitEnv(effectiveDir, ['checkout-index', '-a', '-f'], outEnv);
    } finally {
      await fs.rm(checkoutTmp, { recursive: true, force: true }).catch(() => {});
    }
  }
  await runGitEnv(effectiveDir, ['reset', '--mixed', 'HEAD']).catch(() => {});

  return {
    backupCheckpoint,
    restoredFilesCount: targetFiles.size,
  };
}

/** 清理房间关联的隐藏 refs/am/checkpoints/<roomId>/* 引用 */
export async function cleanupRoomCheckpoints(room: Room): Promise<void> {
  const effectiveDir = room.worktreePath || room.workspaceDir;
  if (!effectiveDir) return;
  const repoInfo = await detectGitRepo(room.workspaceDir || effectiveDir);
  if (!repoInfo.isGitRepo || !repoInfo.repoRoot) return;

  try {
    const refsOut = await runGitEnv(repoInfo.repoRoot, [
      'for-each-ref',
      '--format=%(refname)',
      `refs/am/checkpoints/${room.id}/`,
    ]);
    const refs = refsOut
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const ref of refs) {
      await runGitEnv(repoInfo.repoRoot, ['update-ref', '-d', ref]).catch(() => {});
    }
  } catch {
    // ignore
  }
}
