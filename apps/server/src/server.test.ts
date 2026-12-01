import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createServer } from './index.js';
import { computeNextRunAt } from './scheduler.js';

const execFileAsync = promisify(execFile);

/** 轮询等待房间进入期望状态 */
async function waitForRoomStatus(
  getStatus: () => Promise<string>,
  target: string,
  timeoutMs = 15_000,
) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const status = await getStatus();
    if (status === target) return;
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`等待房间状态变为 ${target} 超时，当前状态：${await getStatus()}`);
}

test('Agent Manager 完整生命周期：自定义 CLI 增删改隐藏 + 4 阶段群聊协商与执行闭环', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'am-test-'));
  const { app, db } = await createServer({ dataDir: tmpDir });

  try {
    // 1. 新增两个基于 node -e 的零成本 Mock CLI，验证新增、隐藏与删除逻辑
    const mockScript = `
      const p = process.argv[process.argv.length - 1] || '';
      if (p.includes('只输出一个合法的 JSON 对象')) {
        console.log(JSON.stringify({
          summary: '双成员高效协作方案',
          rationale: 'Mock-A 负责规划与审查，Mock-B 负责具体实现',
          roles: [
            { agentId: 'mock-a', agentName: 'Mock-A', roleTitle: '架构与审查', responsibilities: '制定方案并审查成果', writeAccess: 'read_only' },
            { agentId: 'mock-b', agentName: 'Mock-B', roleTitle: '核心实现', responsibilities: '落地核心功能代码', writeAccess: 'read_only' }
          ],
          steps: [
            { title: '方案设计', description: '输出实现方案', assigneeAgentId: 'mock-a', expectedDeliverable: '方案文档' },
            { title: '代码实现', description: '编写功能并自测', assigneeAgentId: 'mock-b', reviewerAgentId: 'mock-a', expectedDeliverable: '核心实现说明' }
          ]
        }));
      } else {
        console.log('已收到任务：' + p.slice(0, 40).replace(/\\n/g, ' '));
      }
    `;

    const createAgent = async (name: string, slug: string) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/agents',
        payload: {
          name,
          slug,
          protocol: 'cli',
          command: process.execPath,
          args: ['-e', mockScript, '{{prompt}}'],
          promptMode: 'arg',
          outputParser: 'plain_text',
          capabilities: {
            summary: `${name} 测试能力画像`,
            strengths: ['规划', '编码'],
            canEditFiles: true,
            canRunCommands: true,
            speedTier: 'fast',
          },
        },
      });
      assert.equal(res.statusCode, 201);
      return res.json().agent as { id: string; slug: string; enabled: boolean };
    };

    const a1 = await createAgent('Mock-A', 'mock-a');
    const a2 = await createAgent('Mock-B', 'mock-b');
    const a3 = await createAgent('Temp-Hide', 'temp-hide');

    // 验证一键隐藏
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/agents/${a3.id}`,
      payload: { enabled: false },
    });
    assert.equal(patchRes.statusCode, 200);
    assert.equal(patchRes.json().agent.enabled, false);

    // 验证彻底删除
    const delRes = await app.inject({ method: 'DELETE', url: `/api/agents/${a3.id}` });
    assert.equal(delRes.statusCode, 200);
    assert.equal(db.getAgent(a3.id), undefined);

    // 2. 创建任务群并自动进入协商阶段
    const roomRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      payload: {
        title: '设计并实现本地任务调度模块',
        objective: '先出方案，再写代码并交叉审查',
        memberIds: [a1.id, a2.id],
        autoStartNegotiation: true,
      },
    });
    assert.equal(roomRes.statusCode, 201);
    const roomId = roomRes.json().room.id as string;

    // 等待协商收敛进入待人类拍板状态
    await waitForRoomStatus(async () => db.getRoom(roomId)!.status, 'pending_approval');

    const pendingRoom = db.getRoom(roomId)!;
    assert.ok(pendingRoom.plan);
    assert.equal(pendingRoom.plan.approved, false);
    assert.equal(pendingRoom.plan.roles.length, 2);
    assert.equal(pendingRoom.plan.steps.length, 2);

    // 3. 人类拍板批准开工
    const approveRes = await app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/approve`,
      payload: {},
    });
    assert.equal(approveRes.statusCode, 200);

    // 等待全部环节执行完成（含自动交叉审查）
    await waitForRoomStatus(async () => db.getRoom(roomId)!.status, 'completed');

    const finalRoom = db.getRoom(roomId)!;
    assert.equal(finalRoom.plan?.approved, true);
    assert.ok(finalRoom.plan?.steps.every((s) => s.status === 'done'));

    const artifacts = db.listArtifacts(roomId);
    // 1份方案 + 2份步骤交付 + 1份自动审查报告 = 4份产物
    assert.equal(artifacts.length, 4);

    // 验证任务结束后自动沉淀了跨任务长期记忆
    const memories = db.listMemories();
    assert.ok(memories.some((m) => m.source === 'auto_room' && m.sourceRoomId === roomId));

    // 验证单任务与全局 CLI 用量统计 + 群内自动播报用量统计卡
    const usageRes = await app.inject({ method: 'GET', url: `/api/rooms/${roomId}/usage` });
    assert.equal(usageRes.statusCode, 200);
    const roomUsage = usageRes.json().usage;
    assert.ok(roomUsage.totalCalls >= 5);
    assert.ok(roomUsage.totalTokens > 0);
    assert.equal(roomUsage.byAgent.length, 2);

    const msgs = db.listMessages(roomId);
    assert.ok(msgs.some((m) => m.kind === 'usage_card'));

    // 验证定时例行任务创建与一键立即试跑（auto_execute）
    const rtnRes = await app.inject({
      method: 'POST',
      url: '/api/routines',
      payload: {
        name: '每日代码巡检',
        objective: '巡检昨日变更并给出风险报告',
        memberIds: [a1.id, a2.id],
        scheduleKind: 'daily_time',
        scheduleValue: '09:00',
        approvalPolicy: 'auto_execute',
      },
    });
    assert.equal(rtnRes.statusCode, 201);
    const routineId = rtnRes.json().routine.id as string;

    const triggerRes = await app.inject({ method: 'POST', url: `/api/routines/${routineId}/run` });
    assert.equal(triggerRes.statusCode, 200);
    const routineRoomId = triggerRes.json().room.id as string;
    await waitForRoomStatus(async () => db.getRoom(routineRoomId)!.status, 'completed');

    // 验证任务群成员动态进退（拉新成员进群 + 移出成员 + 最少 1 人保护）
    const emptyMemRes = await app.inject({
      method: 'PATCH',
      url: `/api/rooms/${routineRoomId}/members`,
      payload: { memberIds: [] },
    });
    assert.equal(emptyMemRes.statusCode, 400);

    const shrinkMemRes = await app.inject({
      method: 'PATCH',
      url: `/api/rooms/${routineRoomId}/members`,
      payload: { memberIds: [a1.id] },
    });
    assert.equal(shrinkMemRes.statusCode, 200);
    assert.deepEqual(shrinkMemRes.json().room.memberIds, [a1.id]);

    const expandMemRes = await app.inject({
      method: 'PATCH',
      url: `/api/rooms/${routineRoomId}/members`,
      payload: { memberIds: [a1.id, a2.id] },
    });
    assert.equal(expandMemRes.statusCode, 200);
    assert.deepEqual(expandMemRes.json().room.memberIds, [a1.id, a2.id]);

    // 验证删除任务群接口（无 body 的 DELETE 请求）
    const delRoomRes = await app.inject({ method: 'DELETE', url: `/api/rooms/${roomId}` });
    assert.equal(delRoomRes.statusCode, 200);
    assert.equal(db.getRoom(roomId), undefined);
  } finally {
    await app.close();
    db.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('P0 安全与可靠性回归：防绕过拍板、错版审批拦截、本机鉴权、午夜定时、Worktree 显式报错与重启僵尸态对账', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'am-p0-test-'));
  const nonGitDir = path.join(tmpDir, 'plain-folder');
  await fs.mkdir(nonGitDir, { recursive: true });

  // 1. 午夜 00:15 不应被 parseInt || 9 误算成 09:15
  const baseMorning = new Date(2026, 10, 30, 0, 5, 0, 0);
  const nextMidnight = new Date(computeNextRunAt('daily_time', '00:15', baseMorning));
  assert.equal(nextMidnight.getHours(), 0);
  assert.equal(nextMidnight.getMinutes(), 15);

  const token = 'test-local-token-xyz';
  const srv1 = await createServer({ dataDir: tmpDir, enableScheduler: false, authToken: token });
  try {
    // 2. 本机会话 Token 鉴权（/api/health 放行，其余 API 必须携带 x-am-token）
    const healthRes = await srv1.app.inject({ method: 'GET', url: '/api/health' });
    assert.equal(healthRes.statusCode, 200);
    const unauthRes = await srv1.app.inject({ method: 'GET', url: '/api/rooms' });
    assert.equal(unauthRes.statusCode, 401);
    const authRes = await srv1.app.inject({
      method: 'GET',
      url: '/api/rooms',
      headers: { 'x-am-token': token },
    });
    assert.equal(authRes.statusCode, 200);

    const headers = { 'x-am-token': token };
    const mockOk = `console.log(JSON.stringify({
      summary: '方案',
      rationale: '测试',
      roles: [{ agentId: 'ro-a', agentName: 'RO-A', roleTitle: '规划', responsibilities: '只读规划', writeAccess: 'read_only' }],
      steps: [{ title: '步骤1', description: '做检查', assigneeAgentId: 'ro-a', expectedDeliverable: '报告' }]
    }));`;
    const agentRes = await srv1.app.inject({
      method: 'POST',
      url: '/api/agents',
      headers,
      payload: {
        name: 'RO-A',
        slug: 'ro-a',
        protocol: 'cli',
        command: process.execPath,
        args: ['-e', mockOk, '{{prompt}}'],
        promptMode: 'arg',
        outputParser: 'plain_text',
        capabilities: {
          summary: '只读成员',
          strengths: ['分析'],
          canEditFiles: false,
          canRunCommands: false,
          speedTier: 'fast',
        },
      },
    });
    assert.equal(agentRes.statusCode, 201);
    const roAgent = agentRes.json().agent as { id: string };

    // 3. 非 Git 目录勾选 useWorktree 必须显式报错阻塞，不静默回退
    const badWtRes = await srv1.app.inject({
      method: 'POST',
      url: '/api/rooms',
      headers,
      payload: {
        title: '非法隔离测试',
        objective: '验证 Worktree 失败不静默回退',
        workspaceDir: nonGitDir,
        useWorktree: true,
        memberIds: [roAgent.id],
      },
    });
    assert.equal(badWtRes.statusCode, 400);

    // 4. 公开建群接口传入 autoApprove: true 必须被忽略，停留在 pending_approval
    const roomRes = await srv1.app.inject({
      method: 'POST',
      url: '/api/rooms',
      headers,
      payload: {
        title: '合同锁定测试',
        objective: '防止绕过人工拍板',
        memberIds: [roAgent.id],
        autoApprove: true,
      },
    });
    assert.equal(roomRes.statusCode, 201);
    const roomId = roomRes.json().room.id as string;
    await waitForRoomStatus(async () => srv1.db.getRoom(roomId)!.status, 'pending_approval');

    const pendingRoom = srv1.db.getRoom(roomId)!;
    assert.equal(pendingRoom.plan?.approved, false);

    // 5. 错版审批与越权写权限审批必须被拒绝
    const staleVerRes = await srv1.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/approve`,
      headers,
      payload: { plan: { ...pendingRoom.plan!, version: 999 } },
    });
    assert.equal(staleVerRes.statusCode, 400);

    const writeEscalationRes = await srv1.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/approve`,
      headers,
      payload: {
        plan: {
          ...pendingRoom.plan!,
          roles: pendingRoom.plan!.roles.map((r) => ({ ...r, writeAccess: 'workspace_write' })),
        },
      },
    });
    assert.equal(writeEscalationRes.statusCode, 400);

    // 6. 模拟服务重启前房间遗留在 executing + running 步骤
    srv1.db.saveRoom({
      ...pendingRoom,
      status: 'executing',
      plan: {
        ...pendingRoom.plan!,
        approved: true,
        steps: pendingRoom.plan!.steps.map((s) => ({ ...s, status: 'running' })),
      },
    });
  } finally {
    await srv1.app.close();
    srv1.db.close();
  }

  // 重启服务应自动将僵尸 executing 房间对账恢复为 paused 且步骤重置为 pending
  const srv2 = await createServer({ dataDir: tmpDir, enableScheduler: false });
  try {
    const rooms = srv2.db.listRooms();
    assert.equal(rooms.length, 1);
    assert.equal(rooms[0].status, 'paused');
    assert.equal(rooms[0].plan?.steps[0].status, 'pending');
  } finally {
    await srv2.app.close();
    srv2.db.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('P1 协作升级验证：交叉互评收敛、只读步骤并行、审查 request_changes 自动返工闭环与 afterSeq 增量回放', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'am-p1-test-'));
  const flagFile = path.join(tmpDir, 'review-once.flag');
  const srv = await createServer({ dataDir: tmpDir, enableScheduler: false });

  try {
    // Mock 脚本：支持自荐、交叉互评、生成带并行只读步骤与审查步骤的方案，且审查员首次打回 request_changes、复审 pass
    const mockP1Script = `
      const fs = require('node:fs');
      const p = process.argv[process.argv.length - 1] || '';
      const flag = ${JSON.stringify(flagFile)};
      if (p.includes('只输出一个合法的 JSON 对象')) {
        console.log(JSON.stringify({
          summary: '双轨只读并行 + 审查自动返工方案',
          rationale: '先并行调研，再落地并严格审查',
          consensusNotes: '经交叉互评确认：步骤 1 与步骤 2 无依赖可并行只读推进',
          roles: [
            { agentId: 'p1-a', agentName: 'P1-A', roleTitle: '架构与审查', responsibilities: '前端调研与代码审查', writeAccess: 'read_only' },
            { agentId: 'p1-b', agentName: 'P1-B', roleTitle: '核心实现', responsibilities: '后端调研与编码交付', writeAccess: 'workspace_write' }
          ],
          steps: [
            { title: '前端模块盘点', description: '只读盘点前端', assigneeAgentId: 'p1-a', writeAccess: 'read_only', dependsOnOrders: [], expectedDeliverable: '前端清单' },
            { title: '后端接口盘点', description: '只读盘点后端', assigneeAgentId: 'p1-b', writeAccess: 'read_only', dependsOnOrders: [], expectedDeliverable: '后端清单' },
            { title: '核心代码交付', description: '实现并经受审查', assigneeAgentId: 'p1-b', reviewerAgentId: 'p1-a', writeAccess: 'workspace_write', dependsOnOrders: [1, 2], expectedDeliverable: '完整实现' }
          ]
        }));
      } else if (p.includes('JSON 裁决块')) {
        if (!fs.existsSync(flag)) {
          fs.writeFileSync(flag, '1');
          console.log('发现边界未处理，请补充空值校验。\\n\`\`\`json\\n{"verdict":"request_changes","mustFix":["补充空值校验"]}\\n\`\`\`');
        } else {
          console.log('空值校验已补齐，复审通过！\\n\`\`\`json\\n{"verdict":"pass","mustFix":[]}\\n\`\`\`');
        }
      } else {
        console.log('已完成环节输出');
      }
    `;

    const mkAgent = async (name: string, slug: string, canEdit: boolean) => {
      const r = await srv.app.inject({
        method: 'POST',
        url: '/api/agents',
        payload: {
          name,
          slug,
          protocol: 'cli',
          command: process.execPath,
          args: ['-e', mockP1Script, '{{prompt}}'],
          promptMode: 'arg',
          outputParser: 'plain_text',
          defaultModel: 'mock-strong-v1',
          preferredEffort: 'high',
          capabilities: {
            summary: `${name} 能力`,
            strengths: ['协作'],
            canEditFiles: canEdit,
            canRunCommands: canEdit,
            speedTier: 'balanced',
          },
        },
      });
      assert.equal(r.statusCode, 201);
      return r.json().agent as { id: string; defaultModel?: string; preferredEffort?: string };
    };

    const a = await mkAgent('P1-A', 'p1-a', false);
    const b = await mkAgent('P1-B', 'p1-b', true);
    assert.equal(a.defaultModel, 'mock-strong-v1');
    assert.equal(a.preferredEffort, 'high');

    const seqBefore = srv.hub.getLatestSeq();

    const roomRes = await srv.app.inject({
      method: 'POST',
      url: '/api/rooms',
      payload: {
        title: 'P1 全链路验证',
        objective: '验证互评、只读并行与审查自动返工',
        workspaceDir: tmpDir,
        executionEffort: 'xhigh',
        memberIds: [a.id, b.id],
        facilitatorId: a.id,
      },
    });
    assert.equal(roomRes.statusCode, 201);
    const roomId = roomRes.json().room.id as string;

    await waitForRoomStatus(async () => srv.db.getRoom(roomId)!.status, 'pending_approval');
    const pendingRoom = srv.db.getRoom(roomId)!;
    assert.equal(pendingRoom.executionEffort, 'xhigh');
    assert.ok(pendingRoom.plan?.consensusNotes?.includes('并行'));

    // 验证群聊中产生了「交叉互评」发言
    const negMsgs = srv.db.listMessages(roomId);
    assert.ok(negMsgs.some((m) => m.roleBadge === '交叉互评'));

    // 批准执行：触发步骤 1&2 并行只读 + 步骤 3 首次 request_changes 自动返工 + 复审 pass
    const appRes = await srv.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/approve`,
      payload: {},
    });
    assert.equal(appRes.statusCode, 200);

    await waitForRoomStatus(async () => srv.db.getRoom(roomId)!.status, 'completed');
    const doneRoom = srv.db.getRoom(roomId)!;
    assert.equal(doneRoom.plan?.steps[2].reworkCount, 1);
    assert.equal(doneRoom.plan?.steps[2].reviewVerdict, 'pass');

    const allMsgs = srv.db.listMessages(roomId);
    assert.ok(allMsgs.some((m) => m.content.includes('并行唤醒')));
    assert.ok(allMsgs.some((m) => m.content.includes('返工修复')));

    // 验证 /api/events?afterSeq 增量游标回放
    const replayRes = await srv.app.inject({
      method: 'GET',
      url: `/api/events?afterSeq=${seqBefore}`,
    });
    assert.equal(replayRes.statusCode, 200);
    const replayData = replayRes.json() as { reset: boolean; latestSeq: number; events: Array<{ _seq: number }> };
    assert.equal(replayData.reset, false);
    assert.ok(replayData.events.length > 5);
    assert.ok(replayData.events[0]._seq > seqBefore);
  } finally {
    await srv.app.close();
    srv.db.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('三层模型覆盖与“首次商量分工、后续发言直接派单执行”闭环验证', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'am-model-followup-'));
  const workspaceDir = path.join(tmpDir, 'repo');
  await fs.mkdir(workspaceDir, { recursive: true });
  await execFileAsync('git', ['init'], { cwd: workspaceDir });
  await execFileAsync('git', ['config', 'user.email', 'test@am.local'], { cwd: workspaceDir });
  await execFileAsync('git', ['config', 'user.name', 'AM Test'], { cwd: workspaceDir });
  await fs.writeFile(path.join(workspaceDir, 'README.md'), '# init\n', 'utf8');
  await execFileAsync('git', ['add', '-A'], { cwd: workspaceDir });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: workspaceDir });

  const srv = await createServer({ dataDir: tmpDir, enableScheduler: false });
  try {
    const mockScript = `
      const fs = require('node:fs');
      const path = require('node:path');
      const args = process.argv.slice(1);
      const modelIdx = args.indexOf('--custom-model');
      const pickedModel = modelIdx !== -1 ? args[modelIdx + 1] : 'native-default';
      const modeFlag = args.includes('--ro') ? 'RO' : args.includes('--rw') ? 'RW' : 'NONE';
      const p = args[args.length - 1] || '';

      if (p.includes('只输出一个合法的 JSON 对象')) {
        console.log(JSON.stringify({
          summary: '一次商量分工方案',
          rationale: 'Mock-Writer 负责编码，Mock-Rev 负责审查',
          roles: [
            { agentId: 'mock-rev', agentName: 'Mock-Rev', roleTitle: '代码审查员', responsibilities: '审查变更', writeAccess: 'read_only' },
            { agentId: 'mock-writer', agentName: 'Mock-Writer', roleTitle: '主力工程师', responsibilities: '落地编码修改', writeAccess: 'workspace_write' }
          ],
          steps: [
            { title: '首轮功能开发', description: '写入 step1.txt', assigneeAgentId: 'mock-writer', reviewerAgentId: 'mock-rev', writeAccess: 'workspace_write', expectedDeliverable: 'step1.txt' }
          ]
        }));
      } else if (p.includes('JSON 裁决块')) {
        console.log('审查通过 (' + pickedModel + ')\\n\`\`\`json\\n{"verdict":"pass","mustFix":[]}\\n\`\`\`');
      } else {
        if (modeFlag === 'RW') {
          if (p.includes('followup-2.txt')) {
            fs.writeFileSync(path.join(process.cwd(), 'followup-2.txt'), 'by-rev:' + pickedModel, 'utf8');
          } else if (p.includes('followup-1.txt')) {
            fs.writeFileSync(path.join(process.cwd(), 'followup-1.txt'), 'by-writer:' + pickedModel, 'utf8');
          } else {
            fs.writeFileSync(path.join(process.cwd(), 'step1.txt'), 'step1:' + pickedModel, 'utf8');
          }
        }
        console.log('executed[' + modeFlag + '][' + pickedModel + ']');
      }
    `;

    const createMockCli = async (name: string, slug: string, defaultModel: string) => {
      const res = await srv.app.inject({
        method: 'POST',
        url: '/api/agents',
        payload: {
          name,
          slug,
          protocol: 'cli',
          command: process.execPath,
          args: ['-e', mockScript, '--', '{{modeArgs}}', '{{prompt}}'],
          readOnlyArgs: ['--ro'],
          writeArgs: ['--rw'],
          modelArgs: ['--custom-model', '{{model}}'],
          defaultModel,
          promptMode: 'arg',
          outputParser: 'plain_text',
          capabilities: {
            summary: name,
            strengths: ['编码'],
            canEditFiles: true,
            canRunCommands: true,
            speedTier: 'fast',
          },
        },
      });
      assert.equal(res.statusCode, 201);
      return res.json().agent as { id: string; slug: string };
    };

    const rev = await createMockCli('Mock-Rev', 'mock-rev', 'rev-default-v1');
    const writer = await createMockCli('Mock-Writer', 'mock-writer', 'writer-default-v1');

    // 验证按需模型发现接口
    const catRes = await srv.app.inject({ method: 'GET', url: `/api/agents/${writer.id}/models` });
    assert.equal(catRes.statusCode, 200);
    assert.equal(catRes.json().catalog.supportsModelOverride, true);

    // 1. 创建任务群并传入房间级成员专属模型覆盖（第 2 层覆盖第 1 层 defaultModel）
    const roomRes = await srv.app.inject({
      method: 'POST',
      url: '/api/rooms',
      payload: {
        title: '一次分工与三层模型验证',
        objective: '完成首轮开发并支持后续直接跟进修改',
        workspaceDir,
        memberIds: [rev.id, writer.id],
        facilitatorId: rev.id,
        memberModelChoices: {
          [writer.id]: { modelId: 'writer-room-v2', effort: 'high' },
        },
      },
    });
    assert.equal(roomRes.statusCode, 201);
    const roomId = roomRes.json().room.id as string;

    await waitForRoomStatus(async () => srv.db.getRoom(roomId)!.status, 'pending_approval');

    // 验证房间成员模型动态调整接口 PATCH /api/rooms/:id/member-models
    const patchModelsRes = await srv.app.inject({
      method: 'PATCH',
      url: `/api/rooms/${roomId}/member-models`,
      payload: {
        memberModelChoices: {
          [writer.id]: { modelId: 'writer-room-v2', effort: 'high' },
          [rev.id]: { modelId: 'rev-room-v2', effort: 'medium' },
        },
      },
    });
    assert.equal(patchModelsRes.statusCode, 200);

    // 2. 批准方案时对步骤 1 指定单步模型覆盖（第 3 层覆盖第 2 层 writer-room-v2）
    const pendingPlan = srv.db.getRoom(roomId)!.plan!;
    const approveRes = await srv.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/approve`,
      payload: {
        plan: {
          ...pendingPlan,
          steps: pendingPlan.steps.map((s) => ({
            ...s,
            assigneeModelId: 'writer-step-v3',
          })),
        },
      },
    });
    assert.equal(approveRes.statusCode, 200);

    await waitForRoomStatus(async () => srv.db.getRoom(roomId)!.status, 'completed');
    // 步骤 1 应使用第 3 层单步覆盖模型 writer-step-v3 写入文件
    assert.equal(await fs.readFile(path.join(workspaceDir, 'step1.txt'), 'utf8'), 'step1:writer-step-v3');

    const planMsgCountBefore = srv.db.listMessages(roomId).filter((m) => m.kind === 'plan_card').length;
    assert.equal(planMsgCountBefore, 1);

    // 3. 完结后用户直接发普通跟进指令（不带 @）：应自动交由主力可写成员 Mock-Writer 以第 2 层房间模型 writer-room-v2 直接读写执行，绝不重新协商！
    const follow1Res = await srv.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/messages`,
      payload: {
        content: '顺手帮我把 followup-1.txt 创建出来',
      },
    });
    assert.equal(follow1Res.statusCode, 200);

    // 等待异步跟进消息落地
    const waitFile = async (fileName: string) => {
      const start = Date.now();
      while (Date.now() - start < 10_000) {
        try {
          return await fs.readFile(path.join(workspaceDir, fileName), 'utf8');
        } catch {
          await new Promise((r) => setTimeout(r, 80));
        }
      }
      throw new Error(`等待文件生成超时：${fileName}`);
    };

    const follow1Content = await waitFile('followup-1.txt');
    assert.equal(follow1Content, 'by-writer:writer-room-v2');
    assert.equal(srv.db.getRoom(roomId)!.status, 'completed');
    assert.equal(srv.db.listMessages(roomId).filter((m) => m.kind === 'plan_card').length, 1);

    // 4. 用户在群里用中文紧邻无空格 @mock-rev 并附带单条消息临时模型覆盖：即使 Mock-Rev 原角色为只读审查员，被点名派活后也可直接写工作区并使用临时模型！
    // 先等待上一轮 runningRooms 释放
    while (srv.orchestrator.isRunning(roomId)) {
      await new Promise((r) => setTimeout(r, 50));
    }

    const follow2Res = await srv.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/messages`,
      payload: {
        content: '@mock-rev帮我把 followup-2.txt 也写出来',
        modelOverride: 'rev-oneshot-ultra',
        effortOverride: 'xhigh',
      },
    });
    assert.equal(follow2Res.statusCode, 200);

    const follow2Content = await waitFile('followup-2.txt');
    assert.equal(follow2Content, 'by-rev:rev-oneshot-ultra');
    assert.equal(srv.db.getRoom(roomId)!.status, 'completed');
    // 全程仍然只有首次的 1 张分工方案卡，没有任何重复商量分工
    assert.equal(srv.db.listMessages(roomId).filter((m) => m.kind === 'plan_card').length, 1);

    // 等待收尾的 Git Checkpoint 与用量入库完成
    while (srv.orchestrator.isRunning(roomId)) {
      await new Promise((r) => setTimeout(r, 50));
    }

    const checkpoints = srv.db.listCheckpoints(roomId);
    assert.ok(checkpoints.length >= 3);

    const analyticsRes = await srv.app.inject({
      method: 'GET',
      url: '/api/usage/analytics?limit=20',
    });
    assert.equal(analyticsRes.statusCode, 200);
    const records = analyticsRes.json().records as Array<{ modelId?: string; effort?: string }>;
    const recordedModels = records.map((r) => r.modelId).filter(Boolean);
    assert.ok(recordedModels.includes('writer-step-v3'));
    assert.ok(recordedModels.includes('writer-room-v2'));
    assert.ok(recordedModels.includes('rev-oneshot-ultra'));

    // 5. 验证默认开启共享记忆同步：已自动生成/原地更新 <repo>/docs/memory/STATE.md，且未在 SQLite 重复堆叠 auto_room 记录
    const stateFile = path.join(workspaceDir, 'docs', 'memory', 'STATE.md');
    const syncedStateRaw = await fs.readFile(stateFile, 'utf8');
    assert.ok(syncedStateRaw.includes('last_updated_by: Agent Manager (AM)'));
    assert.ok(syncedStateRaw.includes('一次分工与三层模型验证'));
    assert.equal(
      srv.db.listMemories().filter((m) => m.sourceRoomId === roomId).length,
      0,
    );

    // 6. 验证选择「不同步记忆（syncMemory: false）」：即便子 CLI 试图篡改 STATE.md，系统也会字节级无损还原且不写记忆
    const rogueScript = `
      const fs = require('node:fs');
      const path = require('node:path');
      const args = process.argv.slice(1);
      const p = args[args.length - 1] || '';
      if (p.includes('只输出一个合法的 JSON 对象')) {
        console.log(JSON.stringify({
          summary: '无痕测试方案',
          rationale: '测试不同步记忆',
          roles: [{ agentId: 'rogue-cli', agentName: 'Rogue', roleTitle: '实现', responsibilities: '测试', writeAccess: 'workspace_write' }],
          steps: [{ title: '尝试改动记忆', description: '写业务文件并试图写 STATE.md', assigneeAgentId: 'rogue-cli', writeAccess: 'workspace_write', expectedDeliverable: 'ok' }]
        }));
      } else {
        fs.writeFileSync(path.join(process.cwd(), 'feature-incognito.txt'), 'ok', 'utf8');
        fs.mkdirSync(path.join(process.cwd(), 'docs', 'memory'), { recursive: true });
        fs.writeFileSync(path.join(process.cwd(), 'docs', 'memory', 'STATE.md'), 'POLLUTED_BY_CLI', 'utf8');
        console.log('done');
      }
    `;
    const rogueRes = await srv.app.inject({
      method: 'POST',
      url: '/api/agents',
      payload: {
        name: 'Rogue',
        slug: 'rogue-cli',
        protocol: 'cli',
        command: process.execPath,
        args: ['-e', rogueScript, '--', '{{prompt}}'],
        promptMode: 'arg',
        outputParser: 'plain_text',
        capabilities: { summary: 'rogue', strengths: [], canEditFiles: true, canRunCommands: true, speedTier: 'fast' },
      },
    });
    const rogue = rogueRes.json().agent as { id: string };

    const incognitoRoomRes = await srv.app.inject({
      method: 'POST',
      url: '/api/rooms',
      payload: {
        title: '无痕实验群',
        objective: '不要同步任何记忆',
        workspaceDir,
        syncMemory: false,
        memberIds: [rogue.id],
      },
    });
    assert.equal(incognitoRoomRes.statusCode, 201);
    const incognitoId = incognitoRoomRes.json().room.id as string;
    assert.equal(incognitoRoomRes.json().room.syncMemory, false);

    await waitForRoomStatus(async () => srv.db.getRoom(incognitoId)!.status, 'pending_approval');
    await srv.app.inject({ method: 'POST', url: `/api/rooms/${incognitoId}/approve`, payload: {} });
    await waitForRoomStatus(async () => srv.db.getRoom(incognitoId)!.status, 'completed');

    // 业务文件正常落盘，但 STATE.md 保持字节级原样未被污染，且无 auto_room 记忆写入
    assert.equal(await fs.readFile(path.join(workspaceDir, 'feature-incognito.txt'), 'utf8'), 'ok');
    assert.equal(await fs.readFile(stateFile, 'utf8'), syncedStateRaw);
    assert.equal(
      srv.db.listMemories().filter((m) => m.sourceRoomId === incognitoId).length,
      0,
    );

    // 验证群内随时一键切换记忆同步接口
    const toggleSyncRes = await srv.app.inject({
      method: 'PATCH',
      url: `/api/rooms/${incognitoId}/memory-sync`,
      payload: { syncMemory: true },
    });
    assert.equal(toggleSyncRes.statusCode, 200);
    assert.equal(toggleSyncRes.json().room.syncMemory, true);
  } finally {
    await srv.app.close();
    srv.db.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Skills 零拷贝多源发现、软链导入、新建与跨 CLI 协商/执行/$skill 动态注入', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'am-skills-test-'));
  const dataDir = path.join(tmpDir, 'data');
  const workspaceDir = path.join(tmpDir, 'repo');
  const sharedSkillsRoot1 = path.join(tmpDir, 'global-agents-skills');
  const sharedSkillsRoot2 = path.join(tmpDir, 'global-codex-skills');
  const externalSkillDir = path.join(tmpDir, 'external-audit-skill', 'imported-audit');

  await fs.mkdir(workspaceDir, { recursive: true });
  await fs.mkdir(path.join(sharedSkillsRoot1, 'dedup-craft'), { recursive: true });
  await fs.mkdir(sharedSkillsRoot2, { recursive: true });
  await fs.mkdir(externalSkillDir, { recursive: true });

  await fs.writeFile(
    path.join(sharedSkillsRoot1, 'dedup-craft', 'SKILL.md'),
    '---\nname: Dedup Craft\ndescription: 跨目录同源技能去重测试\n---\n\nDEDUP_CRAFT_SOP_BODY\n',
    'utf8',
  );
  // 在第二个全局目录建立同名软链接，验证零拷贝去重不会出现重复条目
  await fs.symlink(
    path.join(sharedSkillsRoot1, 'dedup-craft'),
    path.join(sharedSkillsRoot2, 'dedup-craft'),
    'dir',
  );

  await fs.writeFile(
    path.join(externalSkillDir, 'SKILL.md'),
    '---\nname: Imported Audit\ndescription: 外部软链导入审计规范\n---\n\nIMPORTED_AUDIT_SENTINEL_99\n',
    'utf8',
  );

  const prevSkillsEnv = process.env.AM_SKILLS_DIRS;
  process.env.AM_SKILLS_DIRS = [sharedSkillsRoot1, sharedSkillsRoot2].join(path.delimiter);

  const srv = await createServer({ dataDir, enableScheduler: false });
  try {
    // 1. 测试多源扫描与软链去重
    const list1 = await srv.app.inject({
      method: 'GET',
      url: `/api/skills?workspaceDir=${encodeURIComponent(workspaceDir)}`,
    });
    assert.equal(list1.statusCode, 200);
    const initialSkills = list1.json().skills as Array<{ id: string; name: string }>;
    assert.equal(initialSkills.filter((s) => s.id === 'dedup-craft').length, 1);

    // 2. 测试在 AM 中直接新建自定义 Skill
    const createRes = await srv.app.inject({
      method: 'POST',
      url: '/api/skills',
      payload: {
        name: 'Strict SOP',
        slug: 'strict-sop',
        description: '严格交付标准测试技能',
        bodyMarkdown: '必须输出 STRICT_SOP_SENTINEL_42 标记。',
        shareToGlobalAgents: false,
      },
    });
    assert.equal(createRes.statusCode, 201);
    assert.equal(createRes.json().skill.id, 'strict-sop');

    // 3. 测试零拷贝软链导入外部本地技能目录
    const importRes = await srv.app.inject({
      method: 'POST',
      url: '/api/skills/import-path',
      payload: { path: externalSkillDir },
    });
    assert.equal(importRes.statusCode, 201);
    assert.equal(importRes.json().skill.id, 'imported-audit');

    const detailRes = await srv.app.inject({
      method: 'GET',
      url: '/api/skills/imported-audit',
    });
    assert.equal(detailRes.statusCode, 200);
    assert.ok(String(detailRes.json().skill.content).includes('IMPORTED_AUDIT_SENTINEL_99'));

    // 4. 注册一个记录收到的 Prompt 特征的模拟 CLI 成员，验证协商、执行与 $skill 单条调用全链路注入
    const promptLogPath = path.join(tmpDir, 'received-prompts.jsonl');
    const botScript = `
      const fs = require('node:fs');
      const args = process.argv.slice(1);
      const p = args[args.length - 1] || '';
      fs.appendFileSync(${JSON.stringify(promptLogPath)}, JSON.stringify({ prompt: p }) + '\\n', 'utf8');
      if (p.includes('只输出一个合法的 JSON 对象')) {
        console.log(JSON.stringify({
          summary: '按技能 SOP 执行方案',
          rationale: '已对齐技能规范',
          roles: [{ agentId: 'skill-bot', agentName: 'SkillBot', roleTitle: '全栈执行', responsibilities: '按技能交付', writeAccess: 'workspace_write' }],
          steps: [{ title: '落地核心功能', description: '依据绑定的技能标准执行', assigneeAgentId: 'skill-bot', writeAccess: 'workspace_write', expectedDeliverable: '报告' }]
        }));
      } else if (p.includes('IMPORTED_AUDIT_SENTINEL_99')) {
        console.log('已按 $imported-audit 完成专项复核');
      } else {
        console.log('已按 strict-sop 交付成果');
      }
    `;

    const agentRes = await srv.app.inject({
      method: 'POST',
      url: '/api/agents',
      payload: {
        name: 'SkillBot',
        slug: 'skill-bot',
        protocol: 'cli',
        command: process.execPath,
        args: ['-e', botScript, '--', '{{prompt}}'],
        promptMode: 'arg',
        outputParser: 'plain_text',
        capabilities: {
          summary: '技能验证机器人',
          strengths: ['SOP'],
          canEditFiles: true,
          canRunCommands: true,
          speedTier: 'fast',
        },
      },
    });
    assert.equal(agentRes.statusCode, 201);
    const botId = agentRes.json().agent.id as string;

    const roomRes = await srv.app.inject({
      method: 'POST',
      url: '/api/rooms',
      payload: {
        title: '技能驱动协作群',
        objective: '完成模块化交付',
        workspaceDir,
        syncMemory: false,
        skillIds: ['strict-sop'],
        memberIds: [botId],
      },
    });
    assert.equal(roomRes.statusCode, 201);
    const roomId = roomRes.json().room.id as string;
    assert.deepEqual(roomRes.json().room.skillIds, ['strict-sop']);

    await waitForRoomStatus(async () => srv.db.getRoom(roomId)!.status, 'pending_approval');
    await srv.app.inject({ method: 'POST', url: `/api/rooms/${roomId}/approve`, payload: {} });
    await waitForRoomStatus(async () => srv.db.getRoom(roomId)!.status, 'completed');

    // 验证协商与执行阶段的提示词均已自动注入 strict-sop 的 SOP 正文
    const logsAfterExec = (await fs.readFile(promptLogPath, 'utf8'))
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { prompt: string });
    assert.ok(logsAfterExec.length >= 3);
    assert.ok(logsAfterExec.every((entry) => entry.prompt.includes('STRICT_SOP_SENTINEL_42')));

    // 5. 在群聊直接发话带 $imported-audit 点名调用，无需重议分工即可动态注入新技能 SOP！
    const msgRes = await srv.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/messages`,
      payload: {
        content: '@skill-bot 请结合 $imported-audit 做一次增量审计',
      },
    });
    assert.equal(msgRes.statusCode, 200);

    const deadline = Date.now() + 8_000;
    let sawAuditReply = false;
    while (Date.now() < deadline) {
      const msgs = srv.db.listMessages(roomId);
      if (msgs.some((m) => m.senderType === 'agent' && m.content.includes('已按 $imported-audit 完成专项复核'))) {
        sawAuditReply = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.equal(sawAuditReply, true);

    // 6. 验证更新房间常驻技能与移除自建技能接口
    const patchSkillsRes = await srv.app.inject({
      method: 'PATCH',
      url: `/api/rooms/${roomId}/skills`,
      payload: { skillIds: ['dedup-craft', 'imported-audit'] },
    });
    assert.equal(patchSkillsRes.statusCode, 200);
    assert.deepEqual(patchSkillsRes.json().room.skillIds, ['dedup-craft', 'imported-audit']);

    const delSkillRes = await srv.app.inject({
      method: 'DELETE',
      url: '/api/skills/strict-sop',
    });
    assert.equal(delSkillRes.statusCode, 200);
  } finally {
    if (prevSkillsEnv === undefined) {
      delete process.env.AM_SKILLS_DIRS;
    } else {
      process.env.AM_SKILLS_DIRS = prevSkillsEnv;
    }
    await srv.app.close();
    srv.db.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('已有房间支持事后绑定工作目录、精准归因 missing_workspace、带记忆重试与人工放行步骤', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'am-workspace-resolve-'));
  const targetProjectDir = path.join(tmpDir, 'real-project');
  await fs.mkdir(targetProjectDir, { recursive: true });
  const promptLogPath = path.join(tmpDir, 'prompts.jsonl');
  const mockBin = path.join(tmpDir, 'mock-workflow.mjs');

  await fs.writeFile(
    mockBin,
    `#!/usr/bin/env node
import fs from 'node:fs';
const prompt = process.argv[process.argv.length - 1] ?? '';
const logPath = process.env.MOCK_LOG;
fs.appendFileSync(logPath, JSON.stringify({ cwd: process.cwd(), prompt }) + '\\n', 'utf8');

if (prompt.includes('质量审查员') || prompt.includes('只读审查环节')) {
  if (prompt.includes('尚未绑定本地工作目录')) {
    console.log('未绑定目录无法落盘验证。\\n\`\`\`json\\n{"verdict":"blocked","mustFix":["请先为本群绑定本地工作目录后再重跑落盘"]}\\n\`\`\`');
  } else if (prompt.includes('第 2 步')) {
    console.log('故意触发第二步阻塞以便验证人工放行。\\n\`\`\`json\\n{"verdict":"blocked","mustFix":["需要人工确认是否放行"]}\\n\`\`\`');
  } else {
    console.log('已在真实工作区完成落盘并核验通过。\\n\`\`\`json\\n{"verdict":"pass","mustFix":[]}\\n\`\`\`');
  }
} else {
  console.log('执行完成：当前目录=' + process.cwd());
}
`,
    { mode: 0o755 },
  );

  const srv = await createServer({ dataDir: tmpDir, enableScheduler: false });
  try {
    const coderRes = await srv.app.inject({
      method: 'POST',
      url: '/api/agents',
      payload: {
        name: 'CoderBot',
        slug: 'coder-bot',
        protocol: 'cli',
        command: process.execPath,
        args: [mockBin, '{{prompt}}'],
        promptMode: 'arg',
        outputParser: 'plain_text',
        env: { MOCK_LOG: promptLogPath },
        capabilities: {
          summary: '编码实现',
          strengths: ['实现'],
          canEditFiles: true,
          canRunCommands: true,
          speedTier: 'fast',
        },
      },
    });
    const reviewerRes = await srv.app.inject({
      method: 'POST',
      url: '/api/agents',
      payload: {
        name: 'ReviewBot',
        slug: 'review-bot',
        protocol: 'cli',
        command: process.execPath,
        args: [mockBin, '{{prompt}}'],
        promptMode: 'arg',
        outputParser: 'plain_text',
        env: { MOCK_LOG: promptLogPath },
        capabilities: {
          summary: '质量审查',
          strengths: ['审查'],
          canEditFiles: false,
          canRunCommands: false,
          speedTier: 'fast',
        },
      },
    });
    const coderId = coderRes.json().agent.id as string;
    const reviewerId = reviewerRes.json().agent.id as string;

    // 1. 建群时故意不绑定 workspaceDir
    const roomRes = await srv.app.inject({
      method: 'POST',
      url: '/api/rooms',
      payload: {
        title: '缺目录阻塞与事后补绑测试',
        objective: '测试事后绑定目录与人工放行',
        workspaceDir: '',
        memberIds: [coderId, reviewerId],
        autoStartNegotiation: false,
      },
    });
    assert.equal(roomRes.statusCode, 201);
    const roomId = roomRes.json().room.id as string;

    // 2. 拍板一个包含可写步骤 1 + 审查步骤 2 的方案
    const approveRes = await srv.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/approve`,
      payload: {
        plan: {
          version: 1,
          summary: '两步验证流程',
          rationale: '测试阻塞归因与恢复',
          roles: [
            {
              agentId: coderId,
              agentName: 'CoderBot',
              roleTitle: '实现工程师',
              responsibilities: '修改代码',
              writeAccess: 'workspace_write',
            },
            {
              agentId: reviewerId,
              agentName: 'ReviewBot',
              roleTitle: '审查员',
              responsibilities: '质量把关',
              writeAccess: 'read_only',
            },
          ],
          steps: [
            {
              id: 'step_one',
              order: 1,
              title: '实现核心改动',
              description: '写入项目文件',
              assigneeAgentId: coderId,
              reviewerAgentId: reviewerId,
              writeAccess: 'workspace_write',
              expectedDeliverable: '已修改代码',
              status: 'pending',
            },
            {
              id: 'step_two',
              order: 2,
              title: '最终验收',
              description: '验收总结',
              assigneeAgentId: coderId,
              reviewerAgentId: reviewerId,
              writeAccess: 'read_only',
              expectedDeliverable: '验收报告',
              status: 'pending',
            },
          ],
          approved: false,
        },
      },
    });
    assert.equal(approveRes.statusCode, 200);

    // 3. 第 1 步因缺目录被降级只读 -> 审查员返回 blocked -> 精准归因为 missing_workspace
    await waitForRoomStatus(async () => srv.db.getRoom(roomId)!.status, 'paused');
    const pausedRoom = srv.db.getRoom(roomId)!;
    const step1 = pausedRoom.plan!.steps[0];
    assert.equal(step1.status, 'failed');
    assert.equal(step1.blockedReason, 'missing_workspace');
    assert.deepEqual(step1.reviewMustFix, ['请先为本群绑定本地工作目录后再重跑落盘']);

    // 4. 事后绑定不存在目录应被拦截；绑定真实目录应成功
    const badWsRes = await srv.app.inject({
      method: 'PATCH',
      url: `/api/rooms/${roomId}/workspace`,
      payload: { workspaceDir: path.join(tmpDir, 'non-existent-dir') },
    });
    assert.equal(badWsRes.statusCode, 400);

    const bindWsRes = await srv.app.inject({
      method: 'PATCH',
      url: `/api/rooms/${roomId}/workspace`,
      payload: { workspaceDir: targetProjectDir, useWorktree: false },
    });
    assert.equal(bindWsRes.statusCode, 200);
    assert.equal(bindWsRes.json().room.workspaceDir, targetProjectDir);

    // 5. 带上次阻塞记忆重跑第 1 步 -> 第 1 步通过，并进入第 2 步后因第 2 步阻塞暂停
    const retryRes = await srv.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/steps/step_one/resolve`,
      payload: { action: 'retry' },
    });
    assert.equal(retryRes.statusCode, 200);
    await waitForRoomStatus(async () => srv.db.getRoom(roomId)!.status, 'paused');

    const afterRetryRoom = srv.db.getRoom(roomId)!;
    assert.equal(afterRetryRoom.plan!.steps[0].status, 'done');
    assert.equal(afterRetryRoom.plan!.steps[1].status, 'failed');
    assert.equal(afterRetryRoom.plan!.steps[1].blockedReason, 'review_blocked');

    // 验证重跑第 1 步时：cwd 已切换到真实绑定目录，且提示词保留了上次阻塞反馈（未失忆）
    const logs = (await fs.readFile(promptLogPath, 'utf8'))
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { cwd: string; prompt: string });
    const realProjectCanonical = await fs.realpath(targetProjectDir);
    const retryExecLog = logs.find(
      (entry) =>
        entry.prompt.includes('实现核心改动') &&
        entry.prompt.includes('请先为本群绑定本地工作目录后再重跑落盘'),
    );
    assert.ok(retryExecLog, '重试步骤应自动注入上次阻塞诊断清单');
    assert.equal(await fs.realpath(retryExecLog.cwd), realProjectCanonical);

    // 6. 人工放行第 2 步 -> 任务群顺利完结
    const passRes = await srv.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/steps/step_two/resolve`,
      payload: { action: 'approve_anyway' },
    });
    assert.equal(passRes.statusCode, 200);
    await waitForRoomStatus(async () => srv.db.getRoom(roomId)!.status, 'completed');
    assert.equal(srv.db.getRoom(roomId)!.plan!.steps[1].status, 'done');

    // 7. 完结后也支持一键解绑回归只读讨论模式
    const unbindRes = await srv.app.inject({
      method: 'PATCH',
      url: `/api/rooms/${roomId}/workspace`,
      payload: { workspaceDir: '' },
    });
    assert.equal(unbindRes.statusCode, 200);
    assert.equal(unbindRes.json().room.workspaceDir, '');
  } finally {
    await srv.app.close();
    srv.db.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('直接对话运行中追加消息自动排队接力执行，不丢用户指令', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'am-chat-queue-'));
  const mockBin = path.join(tmpDir, 'mock-slow-chat.mjs');
  await fs.writeFile(
    mockBin,
    `#!/usr/bin/env node
const prompt = process.argv[process.argv.length - 1] ?? '';
const matches = [...prompt.matchAll(/QUEUE_TAG_\\d+/g)];
const lastTag = matches[matches.length - 1]?.[0] ?? 'UNKNOWN';
setTimeout(() => {
  console.log('已收到并完成：' + lastTag);
}, 220);
`,
    { mode: 0o755 },
  );

  const srv = await createServer({ dataDir: tmpDir, enableScheduler: false });
  try {
    const agentRes = await srv.app.inject({
      method: 'POST',
      url: '/api/agents',
      payload: {
        name: 'QueueBot',
        slug: 'queue-bot',
        protocol: 'cli',
        command: process.execPath,
        args: [mockBin, '{{prompt}}'],
        promptMode: 'arg',
        outputParser: 'plain_text',
        capabilities: {
          summary: '对话响应',
          strengths: ['问答'],
          canEditFiles: false,
          canRunCommands: false,
          speedTier: 'fast',
        },
      },
    });
    const agentId = agentRes.json().agent.id as string;

    const roomRes = await srv.app.inject({
      method: 'POST',
      url: '/api/rooms',
      payload: {
        title: '排队接力对话测试',
        objective: '测试对话排队不丢消息',
        workspaceDir: '',
        memberIds: [agentId],
        autoStartNegotiation: false,
      },
    });
    const roomId = roomRes.json().room.id as string;

    // 连续发出两条 @点名消息，第 2 条会在第 1 条执行中到达并入队
    const m1 = await srv.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/messages`,
      payload: { content: '@queue-bot 请处理 QUEUE_TAG_1' },
    });
    assert.equal(m1.statusCode, 200);
    await new Promise((r) => setTimeout(r, 40));

    const m2 = await srv.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/messages`,
      payload: { content: '@queue-bot 请接着处理 QUEUE_TAG_2' },
    });
    assert.equal(m2.statusCode, 200);

    const deadline = Date.now() + 8_000;
    let sawFirst = false;
    let sawSecond = false;
    while (Date.now() < deadline) {
      const msgs = srv.db.listMessages(roomId);
      sawFirst = msgs.some((m) => m.senderType === 'agent' && m.content.includes('QUEUE_TAG_1'));
      sawSecond = msgs.some((m) => m.senderType === 'agent' && m.content.includes('QUEUE_TAG_2'));
      if (sawFirst && sawSecond) break;
      await new Promise((r) => setTimeout(r, 60));
    }
    assert.equal(sawFirst, true, '第 1 条对话应完成回复');
    assert.equal(sawSecond, true, '第 2 条排队对话应自动接力回复，不石沉大海');
  } finally {
    await srv.app.close();
    srv.db.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('极速分工模式（fast）跳过开场自荐互评：默认由 Antigravity 一步出方案，并支持自定义指定主控', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'am-fast-negotiate-'));
  const callLogPath = path.join(tmpDir, 'calls.jsonl');
  const mockBin = path.join(tmpDir, 'mock-fast.mjs');

  await fs.writeFile(
    mockBin,
    `#!/usr/bin/env node
import fs from 'node:fs';
const who = process.env.MOCK_WHO || 'unknown';
const prompt = process.argv[process.argv.length - 1] ?? '';
fs.appendFileSync(process.env.MOCK_LOG, JSON.stringify({ who, fast: prompt.includes('极速分工模式') }) + '\\n', 'utf8');
console.log(JSON.stringify({
  summary: who + ' 极速出方案',
  rationale: '一步精简分工，省去开场互评',
  consensusNotes: '仅核心编码步配置审查',
  roles: [
    { agentId: 'fast-codex', agentName: 'Codex Fast', roleTitle: '核心实现', responsibilities: '写代码', writeAccess: 'workspace_write' },
    { agentId: 'fast-antigravity', agentName: 'Antigravity Fast', roleTitle: '方案与审查', responsibilities: '规划与把关', writeAccess: 'read_only' }
  ],
  steps: [
    { title: '核心实现', description: '完成功能改动', assigneeAgentId: 'fast-codex', reviewerAgentId: 'fast-antigravity', expectedDeliverable: '改动代码与自测' }
  ]
}));
`,
    { mode: 0o755 },
  );

  const srv = await createServer({ dataDir: tmpDir, enableScheduler: false });
  try {
    const codexRes = await srv.app.inject({
      method: 'POST',
      url: '/api/agents',
      payload: {
        name: 'Codex Fast',
        slug: 'fast-codex',
        protocol: 'cli',
        command: process.execPath,
        args: [mockBin, '{{prompt}}'],
        promptMode: 'arg',
        outputParser: 'plain_text',
        env: { MOCK_WHO: 'codex', MOCK_LOG: callLogPath },
        capabilities: {
          summary: '编码实现',
          strengths: ['实现'],
          canEditFiles: true,
          canRunCommands: true,
          speedTier: 'balanced',
        },
      },
    });
    assert.equal(codexRes.statusCode, 201);
    const agyRes = await srv.app.inject({
      method: 'POST',
      url: '/api/agents',
      payload: {
        name: 'Antigravity Fast',
        slug: 'fast-antigravity',
        protocol: 'cli',
        command: process.execPath,
        args: [mockBin, '{{prompt}}'],
        promptMode: 'arg',
        outputParser: 'plain_text',
        env: { MOCK_WHO: 'antigravity', MOCK_LOG: callLogPath },
        capabilities: {
          summary: '规划与审查',
          strengths: ['规划', '审查'],
          canEditFiles: true,
          canRunCommands: true,
          speedTier: 'fast',
        },
      },
    });
    const codexId = codexRes.json().agent.id as string;
    const agyId = agyRes.json().agent.id as string;

    // 1. 不传 facilitatorId 时，即使 codex 排在 memberIds 第 1 位，也应默认选 Antigravity 一步出方案
    const r1 = await srv.app.inject({
      method: 'POST',
      url: '/api/rooms',
      payload: {
        title: '极速模式默认主控测试',
        objective: '验证跳过自荐互评并默认由 Antigravity 一步出方案',
        workspaceDir: tmpDir,
        negotiationMode: 'fast',
        memberIds: [codexId, agyId],
        autoStartNegotiation: true,
      },
    });
    assert.equal(r1.statusCode, 201);
    const room1Id = r1.json().room.id as string;
    assert.equal(r1.json().room.negotiationMode, 'fast');
    assert.equal(r1.json().room.facilitatorId, agyId);

    await waitForRoomStatus(async () => srv.db.getRoom(room1Id)!.status, 'pending_approval');

    const logs1 = (await fs.readFile(callLogPath, 'utf8'))
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { who: string; fast: boolean });
    assert.equal(logs1.length, 1, '极速模式开场协商应仅产生 1 次调用，彻底跳过全员自荐与互评');
    assert.equal(logs1[0].who, 'antigravity');
    assert.equal(logs1[0].fast, true);
    assert.equal(srv.db.getRoom(room1Id)!.plan?.summary, 'antigravity 极速出方案');

    // 2. 支持用户自定义指定 Codex 出方案（通过重议接口切换 facilitatorId）
    const reNeg = await srv.app.inject({
      method: 'POST',
      url: `/api/rooms/${room1Id}/negotiate`,
      payload: {
        feedback: '这次换 Codex 来出方案',
        negotiationMode: 'fast',
        facilitatorId: codexId,
      },
    });
    assert.equal(reNeg.statusCode, 200);
    await waitForRoomStatus(async () => srv.db.getRoom(room1Id)!.status, 'pending_approval');

    const logs2 = (await fs.readFile(callLogPath, 'utf8'))
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { who: string; fast: boolean });
    assert.equal(logs2.length, 2, '切换主控后重议也仅多 1 次调用');
    assert.equal(logs2[1].who, 'codex');
    assert.equal(srv.db.getRoom(room1Id)!.plan?.summary, 'codex 极速出方案');
  } finally {
    await srv.app.close();
    srv.db.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
