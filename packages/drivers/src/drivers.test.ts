import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCliArgs, parseCodexJsonlLine, parseMuseJsonlLine, stripAnsi } from './index.js';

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
