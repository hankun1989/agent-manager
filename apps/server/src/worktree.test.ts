import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import type { Room } from '@am/shared';
import {
  captureRoomCheckpoint,
  cleanupRoomCheckpoints,
  getCheckpointStepDiff,
  rollbackWorkspaceToCheckpoint,
} from './checkpoints.js';
import {
  cleanupRoomWorktree,
  createRoomWorktree,
  getRoomGitStatus,
  mergeRoomWorktree,
} from './worktree.js';

const execFileAsync = promisify(execFile);

test('Git Worktree 隔离创建、Diff 预览与一键合并回主分支完整验证', async () => {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'am-wt-test-'));
  const repoDir = path.join(baseDir, 'repo');
  const dataDir = path.join(baseDir, 'am-data');
  await fs.mkdir(repoDir, { recursive: true });

  try {
    await execFileAsync('git', ['init', '-b', 'main'], { cwd: repoDir });
    await execFileAsync('git', ['config', 'user.email', 'test@am.local'], { cwd: repoDir });
    await execFileAsync('git', ['config', 'user.name', 'AM Test'], { cwd: repoDir });
    await fs.writeFile(path.join(repoDir, 'hello.txt'), 'v1\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: repoDir });
    await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    const wt = await createRoomWorktree(repoDir, 'room_wt1', dataDir);
    assert.ok(wt);
    assert.equal(wt.baseBranch, 'main');
    assert.equal(wt.worktreeBranch, 'am/room_wt1');

    const room: Room = {
      id: 'room_wt1',
      title: 'Worktree 隔离测试',
      objective: '修改文件并合并',
      workspaceDir: repoDir,
      useWorktree: true,
      worktreePath: wt.worktreePath,
      worktreeBranch: wt.worktreeBranch,
      baseBranch: wt.baseBranch,
      status: 'executing',
      memberIds: [],
      currentStepIndex: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    // 在独立 Worktree 中修改文件，确认主目录保持干净不受影响
    await fs.writeFile(path.join(wt.worktreePath, 'hello.txt'), 'v1\nv2 from worktree\n', 'utf8');
    assert.equal(await fs.readFile(path.join(repoDir, 'hello.txt'), 'utf8'), 'v1\n');

    const gitStatus = await getRoomGitStatus(room);
    assert.equal(gitStatus.isGitRepo, true);
    assert.equal(gitStatus.usingWorktree, true);
    assert.equal(gitStatus.changedFiles.length, 1);
    assert.ok(gitStatus.diffText.includes('+v2 from worktree'));

    // 一键提交并合并回 main
    const mergeRes = await mergeRoomWorktree(room, 'feat: update hello from worktree');
    assert.equal(mergeRes.merged, true);
    assert.ok(mergeRes.mergedCommit);
    assert.equal(await fs.readFile(path.join(repoDir, 'hello.txt'), 'utf8'), 'v1\nv2 from worktree\n');

    await cleanupRoomWorktree(room);
  } finally {
    await fs.rm(baseDir, { recursive: true, force: true });
  }
});

test('P2 Git Checkpoints：零污染捕获单步快照、精确单步 Diff 与一键双向无损时光回滚', async () => {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'am-cp-test-'));
  const repoDir = path.join(baseDir, 'repo');
  await fs.mkdir(repoDir, { recursive: true });

  try {
    await execFileAsync('git', ['init', '-b', 'main'], { cwd: repoDir });
    await execFileAsync('git', ['config', 'user.email', 'test@am.local'], { cwd: repoDir });
    await execFileAsync('git', ['config', 'user.name', 'AM Test'], { cwd: repoDir });
    await fs.writeFile(path.join(repoDir, 'app.ts'), 'export const v = 1;\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: repoDir });
    await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    const room: Room = {
      id: 'room_cp1',
      title: 'Checkpoint 回滚测试',
      objective: '验证快照与无损回滚',
      workspaceDir: repoDir,
      status: 'executing',
      memberIds: [],
      currentStepIndex: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    // 1. 捕获开工前基线快照 cp0
    const cp0 = await captureRoomCheckpoint(room, { stepOrder: 0, label: '开工前基线' });
    assert.ok(cp0);
    assert.equal(cp0.changedFilesCount, 0);

    // 2. 模拟步骤 1 修改已有文件并创建新未追踪文件，捕获 cp1
    await fs.writeFile(path.join(repoDir, 'app.ts'), 'export const v = 2;\n', 'utf8');
    await fs.writeFile(path.join(repoDir, 'new-helper.ts'), 'export const h = true;\n', 'utf8');
    const cp1 = await captureRoomCheckpoint(room, {
      stepId: 'step_1',
      stepOrder: 1,
      label: '步骤 1 完成',
      parentTreeSha: cp0.treeSha,
    });
    assert.ok(cp1);
    assert.equal(cp1.changedFilesCount, 2);

    // 验证主分支 git log 零污染（仍只有初始 1 个提交）
    const { stdout: logCount } = await execFileAsync('git', ['rev-list', '--count', 'HEAD'], {
      cwd: repoDir,
    });
    assert.equal(logCount.trim(), '1');

    // 3. 验证单步 Diff 精确归因
    const stepDiff = await getCheckpointStepDiff(room, cp1);
    assert.equal(stepDiff.changedFiles.length, 2);
    assert.ok(stepDiff.diffText.includes('+export const v = 2;'));
    assert.ok(stepDiff.diffText.includes('+export const h = true;'));

    // 4. 一键无损回滚到基线 cp0：修改还原为 v=1，新增未追踪文件被清理，同时生成 backupCheckpoint
    const rb = await rollbackWorkspaceToCheckpoint(room, cp0);
    assert.ok(rb.backupCheckpoint);
    assert.equal(await fs.readFile(path.join(repoDir, 'app.ts'), 'utf8'), 'export const v = 1;\n');
    await assert.rejects(() => fs.access(path.join(repoDir, 'new-helper.ts')));

    // 5. 后悔药验证：再回滚到自动备份快照 backupCheckpoint，所有改动与新文件完好找回！
    await rollbackWorkspaceToCheckpoint(room, rb.backupCheckpoint!);
    assert.equal(await fs.readFile(path.join(repoDir, 'app.ts'), 'utf8'), 'export const v = 2;\n');
    assert.equal(
      await fs.readFile(path.join(repoDir, 'new-helper.ts'), 'utf8'),
      'export const h = true;\n',
    );

    await cleanupRoomCheckpoints(room);
  } finally {
    await fs.rm(baseDir, { recursive: true, force: true });
  }
});
