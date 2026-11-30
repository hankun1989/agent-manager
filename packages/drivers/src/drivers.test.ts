import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCliArgs, extractUsageObject, parseCodexJsonlLine, parseMuseJsonlLine, stripAnsi } from './index.js';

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
