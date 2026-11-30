import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createServer } from './index.js';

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
