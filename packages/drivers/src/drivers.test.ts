import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AgentConfig } from '@am/shared';
import {
  buildAugmentedEnv,
  buildCliArgs,
  closeAcpSessionsByPrefix,
  discoverAgentModelCatalog,
  extractUsageObject,
  parseAcpSessionMeta,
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

test('extractUsageObject normalizes exclusive cachedReadTokens buckets into inclusive inputTokens', () => {
  // 1) cachedReadTokens > inputTokens 时必然是分桶上报（如 Antigravity 续聊高命中回合）
  const highCache = extractUsageObject({
    inputTokens: 3242,
    cachedReadTokens: 18796,
    outputTokens: 1672,
  });
  assert.deepEqual(highCache, {
    inputTokens: 22038,
    outputTokens: 1672,
    cachedInputTokens: 18796,
    exact: true,
  });

  // 2) cachedReadTokens < inputTokens 但 totalTokens 明显等于 input + cached + output 时同样归并
  const withTotal = extractUsageObject({
    totalTokens: 21419,
    inputTokens: 12007,
    cachedReadTokens: 8192,
    outputTokens: 1220,
  });
  assert.deepEqual(withTotal, {
    inputTokens: 20199,
    outputTokens: 1220,
    cachedInputTokens: 8192,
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

test('discoverAgentModelCatalog parses Codex models_cache.json + config.toml and ACP configOptions', async () => {
  const tmpCodexHome = await fs.mkdtemp(path.join(os.tmpdir(), 'am-codex-home-'));
  try {
    await fs.writeFile(
      path.join(tmpCodexHome, 'config.toml'),
      'model = "gpt-6.2-astra"\nmodel_reasoning_effort = "high"\n[projects."/tmp"]\ntrust_level = "trusted"\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(tmpCodexHome, 'models_cache.json'),
      JSON.stringify({
        models: [
          {
            slug: 'gpt-6.2-sol',
            display_name: 'GPT-6.2 Sol',
            visibility: 'list',
            default_reasoning_level: 'xhigh',
            supported_reasoning_levels: [{ effort: 'medium' }, { effort: 'high' }, { effort: 'xhigh' }],
          },
          {
            slug: 'gpt-6.2-astra',
            display_name: 'GPT-6.2 Astra',
            visibility: 'list',
            default_reasoning_level: 'high',
            supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'max' }],
          },
          {
            slug: 'internal-hidden-model',
            display_name: 'Hidden',
            visibility: 'hide',
          },
        ],
      }),
      'utf8',
    );

    const codexAgent: AgentConfig = {
      id: 'agent_codex_catalog_test',
      name: 'Codex',
      slug: 'codex',
      protocol: 'cli',
      command: '/usr/local/bin/codex',
      args: ['exec', '{{prompt}}'],
      env: { CODEX_HOME: tmpCodexHome },
      promptMode: 'arg',
      outputParser: 'codex_jsonl',
      avatarColor: '#10b981',
      icon: 'CX',
      capabilities: { summary: 'codex', strengths: [], canEditFiles: true, canRunCommands: true, speedTier: 'balanced' },
      enabled: true,
      isBuiltin: true,
      detected: true,
      healthStatus: 'ok',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const catalog = await discoverAgentModelCatalog(codexAgent, true);
    assert.equal(catalog.nativeDefaultModel, 'gpt-6.2-astra');
    assert.equal(catalog.nativeDefaultEffort, 'high');
    assert.deepEqual(
      catalog.models.map((m) => m.id),
      ['gpt-6.2-sol', 'gpt-6.2-astra'],
    );
    assert.deepEqual(catalog.models[1]?.efforts, ['low', 'medium', 'high', 'max']);
  } finally {
    await fs.rm(tmpCodexHome, { recursive: true, force: true });
  }

  const acpMeta = parseAcpSessionMeta({
    sessionId: 'sess_1',
    configOptions: [
      {
        id: 'model',
        category: 'model',
        currentValue: 'gemini-4-carbon',
        options: [
          { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
        ],
      },
      {
        id: 'thought_level',
        category: 'thought_level',
        currentValue: 'high',
        options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }],
      },
    ],
  });
  assert.equal(acpMeta.currentModelId, 'gemini-4-carbon');
  assert.equal(acpMeta.currentEffort, 'high');
  assert.equal(acpMeta.models.length, 2);
});

test('runAcpDriver switches modelOverride on warm pooled session and restores initialModelId when cleared', async () => {
  const mockModelAcpServer = `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    let activeModel = 'gemini-4-carbon';
    let setModelCalls = 0;
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\\n');
      } else if (msg.method === 'session/new') {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            sessionId: 'acp_model_sess',
            configOptions: [
              {
                id: 'model',
                category: 'model',
                currentValue: activeModel,
                options: [
                  { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
                  { value: 'gemini-4-neon', name: 'Gemini 4 Neon' }
                ]
              }
            ]
          }
        }) + '\\n');
      } else if (msg.method === 'session/set_model') {
        activeModel = msg.params.modelId;
        setModelCalls += 1;
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');
      } else if (msg.method === 'session/prompt') {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: activeModel + '#' + setModelCalls } } }
        }) + '\\n');
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\\n');
      } else if (msg.id !== undefined) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');
      }
    });
  `;

  const acpAgent: AgentConfig = {
    id: 'agent_acp_model_switch',
    name: 'MockACPModel',
    slug: 'mock-acp-model',
    protocol: 'acp',
    command: process.execPath,
    args: ['-e', mockModelAcpServer],
    promptMode: 'acp',
    outputParser: 'acp_rpc',
    avatarColor: '#8b5cf6',
    icon: 'MM',
    capabilities: { summary: 'mock', strengths: [], canEditFiles: true, canRunCommands: true, speedTier: 'fast' },
    enabled: true,
    isBuiltin: false,
    detected: true,
    healthStatus: 'ok',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const scopeKey = 'room_model_switch:agent_acp_model_switch:/tmp';
  try {
    // 第 1 轮：不传覆盖，使用会话原生默认模型，0 次 set_model
    const t1 = await runAcpDriver({
      agent: acpAgent,
      prompt: 't1',
      cwd: '/tmp',
      accessMode: 'read_only',
      sessionScopeKey: scopeKey,
    });
    assert.equal(t1.content, 'gemini-4-carbon#0');
    assert.equal(t1.effectiveModel, 'gemini-4-carbon');

    // 第 2 轮：临时覆盖为 gemini-4-neon，触发 1 次 set_model
    const t2 = await runAcpDriver({
      agent: acpAgent,
      prompt: 't2',
      cwd: '/tmp',
      accessMode: 'read_only',
      sessionScopeKey: scopeKey,
      modelOverride: 'gemini-4-neon',
    });
    assert.equal(t2.content, 'gemini-4-neon#1');
    assert.equal(t2.effectiveModel, 'gemini-4-neon');

    // 第 3 轮：取消覆盖（回到自动默认），热会话应自动切回初始模型 gemini-4-carbon
    const t3 = await runAcpDriver({
      agent: acpAgent,
      prompt: 't3',
      cwd: '/tmp',
      accessMode: 'read_only',
      sessionScopeKey: scopeKey,
    });
    assert.equal(t3.content, 'gemini-4-carbon#2');
    assert.equal(t3.effectiveModel, 'gemini-4-carbon');
  } finally {
    closeAcpSessionsByPrefix('room_model_switch:');
  }
});

test('buildAugmentedEnv always ensures loopback entries in NO_PROXY and no_proxy while preserving existing hosts', () => {
  const prevUpper = process.env.NO_PROXY;
  const prevLower = process.env.no_proxy;
  try {
    delete process.env.NO_PROXY;
    delete process.env.no_proxy;

    const envDefault = buildAugmentedEnv();
    assert.equal(envDefault.NO_PROXY, '127.0.0.1,localhost,::1');
    assert.equal(envDefault.no_proxy, '127.0.0.1,localhost,::1');

    process.env.NO_PROXY = '*.internal.example, localhost ';
    const envMerged = buildAugmentedEnv({ no_proxy: '10.0.0.0/8,127.0.0.1' });
    assert.equal(envMerged.NO_PROXY, '*.internal.example,localhost,10.0.0.0/8,127.0.0.1,::1');
    assert.equal(envMerged.no_proxy, envMerged.NO_PROXY);
  } finally {
    if (prevUpper === undefined) delete process.env.NO_PROXY;
    else process.env.NO_PROXY = prevUpper;
    if (prevLower === undefined) delete process.env.no_proxy;
    else process.env.no_proxy = prevLower;
  }
});

test('runAcpDriver surfaces JSON-RPC error.data.details instead of bare Internal error', async () => {
  const mockErrAcpServer = `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\\n');
      } else if (msg.method === 'session/new') {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          error: {
            code: -32603,
            message: 'Internal error',
            data: { details: 'connecting through a SOCKS proxy requires python-socks' }
          }
        }) + '\\n');
      }
    });
  `;

  const acpAgent: AgentConfig = {
    id: 'agent_acp_err_detail',
    name: 'MockACPErr',
    slug: 'mock-acp-err',
    protocol: 'acp',
    command: process.execPath,
    args: ['-e', mockErrAcpServer],
    promptMode: 'acp',
    outputParser: 'acp_rpc',
    avatarColor: '#8b5cf6',
    icon: 'ME',
    capabilities: { summary: 'mock', strengths: [], canEditFiles: false, canRunCommands: false, speedTier: 'fast' },
    enabled: true,
    isBuiltin: false,
    detected: true,
    healthStatus: 'ok',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await assert.rejects(
    () =>
      runAcpDriver({
        agent: acpAgent,
        prompt: 'ping',
        cwd: '/tmp',
        accessMode: 'read_only',
      }),
    /Internal error: connecting through a SOCKS proxy requires python-socks/,
  );
});


