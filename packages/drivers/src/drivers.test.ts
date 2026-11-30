import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentConfig } from '@am/shared';
import {
  buildCliArgs,
  closeAcpSessionsByPrefix,
  extractUsageObject,
  parseCodexJsonlLine,
  parseMuseJsonlLine,
  runAcpDriver,
  runCliDriver,
  stripAnsi,
} from './index.js';

test('stripAnsi removes terminal color codes cleanly', () => {
  assert.equal(stripAnsi('\u001b[32mHello\u001b[0m World\r\n'), 'Hello World\n');
});

test('buildCliArgs replaces placeholders and injects modeArgs after subcommand', () => {
  const args = buildCliArgs(
    ['exec', '--json', '-C', '{{cwd}}', '{{prompt}}'],
    { cwd: '/tmp/demo', prompt: 'hello' },
    ['-s', 'read-only'],
  );
  assert.deepEqual(args, ['exec', '-s', 'read-only', '--json', '-C', '/tmp/demo', 'hello']);
});

test('parseCodexJsonlLine extracts agent_message completed snapshot and reasoning', () => {
  const msg = parseCodexJsonlLine(
    JSON.stringify({
      type: 'item.completed',
      item: { type: 'agent_message', text: '我建议由我负责后端代码实现。' },
    }),
  );
  assert.equal(msg.recognized, true);
  assert.equal(msg.finalSnapshot, '我建议由我负责后端代码实现。');

  const reason = parseCodexJsonlLine(
    JSON.stringify({
      type: 'item.completed',
      item: { type: 'reasoning', text: '正在评估代码目录结构' },
    }),
  );
  assert.equal(reason.thinkingDelta, '正在评估代码目录结构\n');
});

test('parseMuseJsonlLine extracts delta and tool calls', () => {
  const delta = parseMuseJsonlLine(JSON.stringify({ type: 'content_delta', delta: 'OK' }));
  assert.equal(delta.contentDelta, 'OK');

  const tool = parseMuseJsonlLine(JSON.stringify({ type: 'tool_call', name: 'read_file' }));
  assert.equal(tool.thinkingDelta, '[调用工具] read_file\n');
});

test('parseCodexJsonlLine extracts exact token usage from turn.completed', () => {
  const res = parseCodexJsonlLine(
    JSON.stringify({
      type: 'turn.completed',
      usage: { input_tokens: 1200, cached_input_tokens: 400, output_tokens: 350 },
    }),
  );
  assert.equal(res.recognized, true);
  assert.deepEqual(res.usage, {
    inputTokens: 1200,
    cachedInputTokens: 400,
    outputTokens: 350,
    exact: true,
  });
});

test('extractUsageObject extracts Antigravity ACP exact usage with cachedReadTokens', () => {
  const usage = extractUsageObject({
    totalTokens: 14284,
    inputTokens: 14139,
    outputTokens: 145,
    thoughtTokens: 133,
    cachedReadTokens: 8200,
    cachedWriteTokens: 0,
  });
  assert.deepEqual(usage, {
    inputTokens: 14139,
    outputTokens: 145,
    cachedInputTokens: 8200,
    exact: true,
  });
});

test('parseMuseJsonlLine extracts Grok streaming-json thought, text and usage', () => {
  const thoughtEvt = parseMuseJsonlLine(JSON.stringify({ type: 'thought', data: '正在分析问题…' }));
  assert.equal(thoughtEvt.thinkingDelta, '正在分析问题…');

  const textEvt = parseMuseJsonlLine(JSON.stringify({ type: 'text', data: 'OK' }));
  assert.equal(textEvt.contentDelta, 'OK');

  const usageEvt = parseMuseJsonlLine(
    JSON.stringify({
      type: 'usage',
      usage: { input_tokens: 9800, output_tokens: 50, cache_read_input_tokens: 8500, reasoning_tokens: 40 },
    }),
  );
  assert.deepEqual(usageEvt.usage, {
    inputTokens: 9800,
    outputTokens: 50,
    cachedInputTokens: 8500,
    exact: true,
  });
});

test('parseCodexJsonlLine flags turn.failed with fatalError', () => {
  const errEvt = parseCodexJsonlLine(
    JSON.stringify({ type: 'turn.failed', error: { message: 'quota exceeded' } }),
  );
  assert.equal(errEvt.recognized, true);
  assert.equal(errEvt.fatalError, 'quota exceeded');

  const startedEvt = parseCodexJsonlLine(
    JSON.stringify({ type: 'thread.started', thread_id: 'thread_uuid_001' }),
  );
  assert.equal(startedEvt.sessionId, 'thread_uuid_001');
});

test('runAcpDriver reuses warm pooled ACP session across turns and routes high-risk permission requests to callback', async () => {
  const mockAcpServer = `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    let turn = 0;
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\\n');
      } else if (msg.method === 'session/new') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp_sess_warm_1' } }) + '\\n');
      } else if (msg.method === 'session/prompt') {
        turn += 1;
        if (turn === 2) {
          // 第二轮模拟发起高危命令授权请求，等待客户端交互确认后再完成回合
          const permId = 9001;
          const pendingPromptId = msg.id;
          process.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: permId,
            method: 'session/request_permission',
            params: {
              toolCall: { title: 'Run rm -rf dist/legacy', rawInput: 'rm -rf dist/legacy' },
              options: [
                { optionId: 'allow_once', name: 'Allow', kind: 'allow_once' },
                { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' }
              ]
            }
          }) + '\\n');
          rl.once('line', (permReplyLine) => {
            const permReply = JSON.parse(permReplyLine);
            const chosen = permReply.result?.outcome?.optionId || 'none';
            process.stdout.write(JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'turn=' + turn + ',perm=' + chosen } } }
            }) + '\\n');
            process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: pendingPromptId, result: { stopReason: 'end_turn' } }) + '\\n');
          });
        } else {
          process.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            method: 'session/update',
            params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'turn=' + turn } } }
          }) + '\\n');
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\\n');
        }
      } else if (msg.id !== undefined) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');
      }
    });
  `;

  const acpAgent: AgentConfig = {
    id: 'agent_acp_mock',
    name: 'MockACP',
    slug: 'mock-acp',
    protocol: 'acp',
    command: process.execPath,
    args: ['-e', mockAcpServer],
    promptMode: 'acp',
    outputParser: 'acp_rpc',
    avatarColor: '#8b5cf6',
    icon: 'MA',
    capabilities: {
      summary: 'mock acp',
      strengths: [],
      canEditFiles: true,
      canRunCommands: true,
      speedTier: 'fast',
    },
    enabled: true,
    isBuiltin: false,
    detected: true,
    healthStatus: 'ok',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const scopeKey = 'room_p2_test:agent_acp_mock:/tmp';
  try {
    const r1 = await runAcpDriver({
      agent: acpAgent,
      prompt: 'first turn',
      cwd: '/tmp',
      accessMode: 'workspace_write',
      sessionScopeKey: scopeKey,
    });
    assert.equal(r1.content, 'turn=1');
    assert.equal(r1.reusedSession, false);
    assert.equal(r1.sessionId, 'acp_sess_warm_1');

    let interceptedRisk = '';
    const r2 = await runAcpDriver({
      agent: acpAgent,
      prompt: 'second turn on same warm process',
      cwd: '/tmp',
      accessMode: 'workspace_write',
      sessionScopeKey: scopeKey,
      onPermissionRequest: async (req) => {
        interceptedRisk = req.riskLevel;
        return { outcome: 'selected', optionId: 'allow_once' };
      },
    });
    assert.equal(r2.reusedSession, true);
    assert.equal(interceptedRisk, 'high');
    assert.equal(r2.content, 'turn=2,perm=allow_once');
  } finally {
    const closed = closeAcpSessionsByPrefix('room_p2_test:');
    assert.equal(closed, 1);
  }
});

test('runCliDriver handles pre-aborted signal without TDZ error and rejects non-zero exit with partial stdout', async () => {
  const makeAgent = (script: string): AgentConfig => ({
    id: 'agent_test',
    name: 'TestCLI',
    slug: 'testcli',
    protocol: 'cli',
    command: process.execPath,
    args: ['-e', script],
    promptMode: 'arg',
    outputParser: 'plain_text',
    avatarColor: '#000',
    icon: 'TC',
    capabilities: {
      summary: 'test',
      strengths: [],
      canEditFiles: false,
      canRunCommands: false,
      speedTier: 'fast',
    },
    enabled: true,
    isBuiltin: false,
    detected: true,
    healthStatus: 'ok',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  // 1. 预先 aborted 的信号不应抛出 timer TDZ ReferenceError
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () =>
      runCliDriver({
        agent: makeAgent('console.log("hi")'),
        prompt: 'ping',
        cwd: process.cwd(),
        accessMode: 'read_only',
        signal: ac.signal,
      }),
    /任务已被用户中止/,
  );

  // 2. 输出部分正文后以非零退出码退出，绝不误判为成功
  await assert.rejects(
    () =>
      runCliDriver({
        agent: makeAgent('console.log("partial output"); console.error("boom"); process.exit(2);'),
        prompt: 'ping',
        cwd: process.cwd(),
        accessMode: 'read_only',
      }),
    /退出码 2/,
  );
});

