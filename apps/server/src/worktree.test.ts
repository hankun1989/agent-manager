import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import type { Room } from '@am/shared';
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
