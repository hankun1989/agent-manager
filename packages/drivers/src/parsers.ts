import type { OutputParser } from '@am/shared';
import type { DriverUsageInfo } from './types.js';

/** 移除终端 ANSI 颜色和控制序列，保证群聊正文干净可读 */
export function stripAnsi(input: string): string {
  // eslint-disable-next-line no-control-regex
  return input.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r\n/g, '\n');
}

export interface ParsedLineDelta {
  contentDelta?: string;
  thinkingDelta?: string;
  /** 若该事件包含完整替换文本而非增量（如最终汇总事件），则标记为 snapshot */
  finalSnapshot?: string;
  /** 若该事件包含 CLI 原生返回的精确 Token 用量，则提取出来 */
  usage?: DriverUsageInfo;
  /** 若该事件携带会话/线程 ID（如 Codex thread.started），提取供同房间同权限续聊复用 */
  sessionId?: string;
  /** 若该事件明确表示本轮协议/执行失败（如 turn.failed / error），用于阻断误判为完成 */
  fatalError?: string;
  recognized: boolean;
}

/** 从各类 CLI/ACP 的 usage 对象中标准化提取精确 Token 数 */
export function extractUsageObject(raw: unknown): DriverUsageInfo | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const input = Number(obj.input_tokens ?? obj.inputTokens ?? obj.prompt_tokens ?? obj.promptTokens ?? NaN);
  const output = Number(
    obj.output_tokens ?? obj.outputTokens ?? obj.completion_tokens ?? obj.completionTokens ?? NaN,
  );
  const cached = Number(
    obj.cached_input_tokens ??
      obj.cachedInputTokens ??
      obj.cachedReadTokens ??
      obj.cached_read_tokens ??
      obj.cache_read_input_tokens ??
      0,
  );
  if (Number.isFinite(input) || Number.isFinite(output)) {
    const rawInput = Number.isFinite(input) ? Math.max(0, Math.round(input)) : 0;
    const rawOutput = Number.isFinite(output) ? Math.max(0, Math.round(output)) : 0;
    const rawCached = Number.isFinite(cached) ? Math.max(0, Math.round(cached)) : 0;
    const total = Number(obj.total_tokens ?? obj.totalTokens ?? NaN);
    const thought = Number(obj.thoughtTokens ?? obj.thought_tokens ?? obj.reasoning_tokens ?? 0);
    const safeThought = Number.isFinite(thought) ? Math.max(0, Math.round(thought)) : 0;

    // 自动识别“未缓存输入 + 缓存读分桶上报”（如 Antigravity ACP）：
    // 若 cached > input，或 provider 提供的 totalTokens 明显更贴近 input + cached + output，则规范为总输入含缓存的统一口径
    let isExclusiveBuckets = rawCached > rawInput;
    if (!isExclusiveBuckets && rawCached > 0 && Number.isFinite(total) && total > 0) {
      const distInclusive = Math.min(
        Math.abs(rawInput + rawOutput - total),
        Math.abs(rawInput + rawOutput + safeThought - total),
      );
      const distExclusive = Math.min(
        Math.abs(rawInput + rawCached + rawOutput - total),
        Math.abs(rawInput + rawCached + rawOutput + safeThought - total),
      );
      if (distExclusive < distInclusive) {
        isExclusiveBuckets = true;
      }
    }

    return {
      inputTokens: isExclusiveBuckets ? rawInput + rawCached : rawInput,
      outputTokens: rawOutput,
      cachedInputTokens: rawCached,
      exact: true,
    };
  }
  return undefined;
}

/** 安全地从嵌套对象中提取文本内容 */
function extractTextField(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          const obj = item as Record<string, unknown>;
          if (typeof obj.text === 'string') return obj.text;
          if (typeof obj.content === 'string') return obj.content;
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.text === 'string') return obj.text;
    if (typeof obj.content === 'string') return extractTextField(obj.content);
  }
  return '';
}

/**
 * 解析 Codex CLI (`codex exec --json`) 的 JSONL 单行事件
 */
export function parseCodexJsonlLine(line: string): ParsedLineDelta {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) {
    return { recognized: false };
  }
  let evt: Record<string, unknown>;
  try {
    evt = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return { recognized: false };
  }

  const type = String(evt.type ?? '');

  if (type === 'thread.started' || type === 'session.started') {
    const sid = typeof evt.thread_id === 'string'
      ? evt.thread_id
      : typeof evt.session_id === 'string'
        ? evt.session_id
        : undefined;
    return { sessionId: sid, recognized: true };
  }

  if (type === 'turn.started') {
    return { thinkingDelta: '[思考中] 正在分析上下文并规划执行步骤…\n', recognized: true };
  }

  // Codex v0.x item.completed / item.updated / item.started 事件
  if (type === 'item.completed' || type === 'item.updated' || type === 'item.started') {
    const item = evt.item as Record<string, unknown> | undefined;
    if (!item) return { recognized: true };
    const itemType = String(item.type ?? '');

    if (itemType === 'agent_message' || itemType === 'message') {
      const text = extractTextField(item.text ?? item.content);
      if (text && type === 'item.completed') {
        return { finalSnapshot: text, recognized: true };
      }
      return { recognized: true };
    }

    if (itemType === 'reasoning') {
      if (type === 'item.started') {
        return { thinkingDelta: '[深度思考] 正在推演方案细节…\n', recognized: true };
      }
      const text = extractTextField(item.text ?? item.summary ?? item.content);
      if (text && type === 'item.completed') {
        return { thinkingDelta: `${text}\n`, recognized: true };
      }
      return { recognized: true };
    }

    if (itemType === 'command_execution') {
      const cmd = typeof item.command === 'string' ? item.command : '';
      if (type === 'item.started' && cmd) {
        return { thinkingDelta: `[执行命令] ${cmd}\n`, recognized: true };
      }
      if (type === 'item.completed') {
        const code = item.exit_code ?? 0;
        return { thinkingDelta: `[命令完成] 退出码 ${String(code)}\n`, recognized: true };
      }
      return { recognized: true };
    }

    if (itemType === 'file_change' && (type === 'item.started' || type === 'item.completed')) {
      return {
        thinkingDelta:
          type === 'item.started' ? '[修改文件] 正在写入工作区文件变更…\n' : '[修改完成] 工作区文件已更新\n',
        recognized: true,
      };
    }

    if ((itemType === 'mcp_tool_call' || itemType === 'tool_call') && type === 'item.started') {
      const toolName = String(item.tool ?? item.name ?? '外部工具');
      return { thinkingDelta: `[调用工具] ${toolName}\n`, recognized: true };
    }

    return { recognized: true };
  }

  // 流式 delta 事件
  if (type.includes('delta')) {
    const delta = typeof evt.delta === 'string' ? evt.delta : extractTextField(evt.delta);
    if (!delta) return { recognized: true };
    if (type.includes('reasoning') || type.includes('thought')) {
      return { thinkingDelta: delta, recognized: true };
    }
    return { contentDelta: delta, recognized: true };
  }

  // Codex turn.completed / response.completed 携带精确 Token 用量
  if (evt.usage) {
    const usage = extractUsageObject(evt.usage);
    if (usage) return { usage, recognized: true };
  }

  // 错误事件：既写入思考/日志轨迹，也标记 fatalError 避免上层误判为正常完成
  if (type === 'error' || type === 'turn.failed') {
    const msg =
      typeof evt.message === 'string'
        ? evt.message
        : typeof (evt.error as Record<string, unknown> | undefined)?.message === 'string'
          ? String((evt.error as Record<string, unknown>).message)
          : '';
    const errText = msg || `Codex 回合异常终止 (${type})`;
    return {
      thinkingDelta: `[事件提示] ${errText}\n`,
      fatalError: errText,
      recognized: true,
    };
  }

  return { recognized: true };
}

/**
 * 解析 Muse CLI (`muse exec --json`) 或其他通用 JSONL 事件流
 */
export function parseMuseJsonlLine(line: string): ParsedLineDelta {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) {
    return { recognized: false };
  }
  let evt: Record<string, unknown>;
  try {
    evt = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return { recognized: false };
  }

  const type = String(evt.type ?? evt.event ?? '').toLowerCase();
  const inlineUsage = extractUsageObject(evt.usage ?? (evt.metrics as Record<string, unknown> | undefined)?.usage);

  // 明确错误事件
  if (type === 'error' || type === 'failed' || type === 'turn.failed') {
    const errObj = evt.error as Record<string, unknown> | undefined;
    const msg =
      extractTextField(evt.message ?? evt.data ?? errObj?.message ?? evt.error) ||
      `CLI 事件流报错 (${type})`;
    return {
      thinkingDelta: `[事件提示] ${msg}\n`,
      fatalError: msg,
      recognized: true,
    };
  }

  // 思考/工具调用类事件
  if (type.includes('thought') || type.includes('reasoning') || type.includes('thinking')) {
    const text = extractTextField(evt.data ?? evt.delta ?? evt.text ?? evt.content);
    return { thinkingDelta: text ? text : undefined, recognized: true };
  }

  if (type.includes('tool')) {
    const toolName = String(evt.name ?? evt.tool ?? (evt.tool_call as Record<string, unknown>)?.name ?? '');
    if (toolName) {
      return { thinkingDelta: `[调用工具] ${toolName}\n`, recognized: true };
    }
    return { recognized: true };
  }

  // 正文增量（支持通用 chunk/delta 及 Grok streaming-json 的 text 事件）
  if (type.includes('delta') || type.includes('chunk') || type.includes('token') || type === 'text') {
    const text = extractTextField(evt.data ?? evt.delta ?? evt.text ?? evt.content);
    return { contentDelta: text || undefined, recognized: true };
  }

  // 完整消息/结束快照
  if (
    type.includes('final') ||
    type.includes('result') ||
    type.includes('complete') ||
    type === 'message' ||
    type === 'assistant'
  ) {
    const text = extractTextField(evt.output ?? evt.result ?? evt.text ?? evt.content ?? evt.message);
    if (text) {
      return { finalSnapshot: text, usage: inlineUsage, recognized: true };
    }
  }

  if (inlineUsage) {
    return { usage: inlineUsage, recognized: true };
  }

  // 通用兜底：若对象直接带有 text/content 且非系统日志
  if (typeof evt.text === 'string' && !type) {
    return { contentDelta: evt.text, recognized: true };
  }

  return { recognized: true };
}

/** 根据配置选择对应的行解析器 */
export function parseStreamLine(parser: OutputParser, line: string): ParsedLineDelta {
  if (parser === 'codex_jsonl') {
    return parseCodexJsonlLine(line);
  }
  if (parser === 'muse_jsonl') {
    return parseMuseJsonlLine(line);
  }
  const clean = stripAnsi(line);
  return { contentDelta: clean ? `${clean}\n` : '\n', recognized: true };
}
