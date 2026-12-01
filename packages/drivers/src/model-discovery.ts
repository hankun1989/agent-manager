import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AgentConfig,
  AgentModelCatalog,
  ModelOptionItem,
  ReasoningEffort,
} from '@am/shared';
import { buildAugmentedEnv, terminateProcessTree } from './cli-driver.js';
import { expandHomePath } from './presets.js';

const execFileAsync = promisify(execFile);

const VALID_EFFORTS = new Set<string>(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const CATALOG_TTL_MS = 10 * 60 * 1000;

interface CachedCatalogEntry {
  expiresAt: number;
  catalog: AgentModelCatalog;
}

const catalogCache = new Map<string, CachedCatalogEntry>();
const inflightDiscovery = new Map<string, Promise<AgentModelCatalog>>();

function toReasoningEffort(raw?: unknown): ReasoningEffort | undefined {
  if (typeof raw !== 'string') return undefined;
  const clean = raw.trim().toLowerCase();
  return VALID_EFFORTS.has(clean) ? (clean as ReasoningEffort) : undefined;
}

function normalizeEffortList(list?: unknown[]): ReasoningEffort[] | undefined {
  if (!Array.isArray(list)) return undefined;
  const out: ReasoningEffort[] = [];
  for (const item of list) {
    const val =
      typeof item === 'object' && item !== null
        ? toReasoningEffort((item as Record<string, unknown>).effort ?? (item as Record<string, unknown>).value ?? (item as Record<string, unknown>).id)
        : toReasoningEffort(item);
    if (val && !out.includes(val)) out.push(val);
  }
  return out.length > 0 ? out : undefined;
}

/** 解析 ACP session/new 返回的模型与思考档位元数据（供热会话与探测进程共用） */
export interface ParsedAcpSessionMeta {
  currentModelId?: string;
  modelConfigId?: string;
  thoughtConfigId: string;
  currentEffort?: ReasoningEffort;
  models: ModelOptionItem[];
}

export function parseAcpSessionMeta(sessionRes: Record<string, unknown>): ParsedAcpSessionMeta {
  let currentModelId: string | undefined;
  let modelConfigId: string | undefined;
  let thoughtConfigId = 'thought_level';
  let currentEffort: ReasoningEffort | undefined;
  let sharedEfforts: ReasoningEffort[] | undefined;
  const modelMap = new Map<string, ModelOptionItem>();

  // 1. 优先解析标准 configOptions（ACP v1 config options）
  const configOptions = Array.isArray(sessionRes.configOptions)
    ? (sessionRes.configOptions as Array<Record<string, unknown>>)
    : [];
  for (const opt of configOptions) {
    const cat = String(opt.category ?? '').toLowerCase();
    const id = String(opt.id ?? '');
    if (cat === 'thought_level' || id === 'thought_level' || id === 'reasoning_effort') {
      if (id) thoughtConfigId = id;
      currentEffort = toReasoningEffort(opt.currentValue ?? opt.value);
      const rawOpts = Array.isArray(opt.options) ? opt.options : [];
      sharedEfforts = normalizeEffortList(rawOpts);
    }
  }

  for (const opt of configOptions) {
    const cat = String(opt.category ?? '').toLowerCase();
    const id = String(opt.id ?? '');
    if (cat === 'model' || id === 'model') {
      if (id) modelConfigId = id;
      if (typeof opt.currentValue === 'string' && opt.currentValue.trim()) {
        currentModelId = opt.currentValue.trim();
      }
      const rawOpts = Array.isArray(opt.options)
        ? (opt.options as Array<Record<string, unknown>>)
        : [];
      for (const item of rawOpts) {
        const val = String(item.value ?? item.id ?? '').trim();
        if (!val) continue;
        const label = String(item.name ?? item.label ?? val).trim();
        modelMap.set(val, {
          id: val,
          label,
          source: 'acp',
          description: typeof item.description === 'string' ? item.description : undefined,
          efforts: sharedEfforts,
          defaultEffort: currentEffort,
        });
      }
    }
  }

  // 2. 兼容解析 models.availableModels / models.currentModelId
  const modelsObj = sessionRes.models as Record<string, unknown> | undefined;
  if (modelsObj && typeof modelsObj === 'object') {
    if (!currentModelId && typeof modelsObj.currentModelId === 'string') {
      currentModelId = modelsObj.currentModelId.trim() || undefined;
    }
    const avail = Array.isArray(modelsObj.availableModels)
      ? (modelsObj.availableModels as Array<Record<string, unknown>>)
      : [];
    for (const m of avail) {
      const id = String(m.modelId ?? m.id ?? '').trim();
      if (!id || modelMap.has(id)) continue;
      modelMap.set(id, {
        id,
        label: String(m.name ?? m.label ?? id).trim(),
        source: 'acp',
        description: typeof m.description === 'string' ? m.description : undefined,
        efforts: sharedEfforts,
        defaultEffort: currentEffort,
      });
    }
  }

  return {
    currentModelId,
    modelConfigId,
    thoughtConfigId,
    currentEffort,
    models: Array.from(modelMap.values()),
  };
}

/** 由活跃 ACP 会话直接回写最新模型目录缓存，免去重复探测子进程 */
export function recordAcpSessionCatalog(agentId: string, meta: ParsedAcpSessionMeta): void {
  if (meta.models.length === 0 && !meta.currentModelId) return;
  const catalog: AgentModelCatalog = {
    agentId,
    nativeDefaultModel: meta.currentModelId,
    nativeDefaultEffort: meta.currentEffort,
    sourceLabel: 'ACP 会话实时返回',
    supportsModelOverride: true,
    models: meta.models.length > 0 ? meta.models : buildAntigravityFallbackModels(),
    fetchedAt: new Date().toISOString(),
  };
  catalogCache.set(agentId, {
    expiresAt: Date.now() + CATALOG_TTL_MS,
    catalog,
  });
}

function buildAntigravityFallbackModels(): ModelOptionItem[] {
  return [
    {
      id: 'gemini-4-neon',
      label: 'Gemini 4 Neon',
      source: 'preset',
      efforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'high',
    },
    {
      id: 'gemini-4-carbon',
      label: 'Gemini 4 Carbon',
      source: 'preset',
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'high',
    },
    {
      id: 'gemini-4-hydrogen',
      label: 'Gemini 4 Hydrogen',
      source: 'preset',
      efforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'high',
    },
    {
      id: 'gemini-4-argon',
      label: 'Gemini 4 Argon',
      source: 'preset',
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'high',
    },
    {
      id: 'gemini-pro-orchestrator-neon',
      label: 'Orchestrator (Neon)',
      source: 'preset',
      efforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'high',
    },
    {
      id: 'gemini-3.8-flash',
      label: 'Gemini 3.8 Flash',
      source: 'preset',
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'medium',
    },
  ];
}

/** 只读提取 Codex config.toml 顶层默认 model 与 model_reasoning_effort（不触碰任何凭据文件） */
async function readCodexConfigDefaults(
  codexHome: string,
): Promise<{ model?: string; effort?: ReasoningEffort }> {
  try {
    const raw = await fs.readFile(path.join(codexHome, 'config.toml'), 'utf8');
    let inSection = false;
    let model: string | undefined;
    let effort: ReasoningEffort | undefined;
    for (const rawLine of raw.split('\n')) {
      const line = rawLine.replace(/#.*$/, '').trim();
      if (!line) continue;
      if (line.startsWith('[')) {
        inSection = true;
        continue;
      }
      if (inSection) continue;
      const mModel = line.match(/^model\s*=\s*["']([^"']+)["']/);
      if (mModel?.[1]) model = mModel[1].trim();
      const mEffort = line.match(/^model_reasoning_effort\s*=\s*["']([^"']+)["']/);
      if (mEffort?.[1]) effort = toReasoningEffort(mEffort[1]);
    }
    return { model, effort };
  } catch {
    return {};
  }
}

async function discoverCodexCatalog(agent: AgentConfig): Promise<AgentModelCatalog> {
  const codexHome = expandHomePath(
    agent.env?.CODEX_HOME || process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
  );
  const defaults = await readCodexConfigDefaults(codexHome);
  const models: ModelOptionItem[] = [];

  try {
    const raw = await fs.readFile(path.join(codexHome, 'models_cache.json'), 'utf8');
    const parsed = JSON.parse(raw) as { models?: Array<Record<string, unknown>> };
    for (const item of parsed.models ?? []) {
      const slug = String(item.slug ?? '').trim();
      if (!slug) continue;
      const vis = String(item.visibility ?? 'list');
      if (vis !== 'list' && slug !== defaults.model) continue;
      const efforts = normalizeEffortList(
        Array.isArray(item.supported_reasoning_levels) ? item.supported_reasoning_levels : undefined,
      );
      models.push({
        id: slug,
        label: String(item.display_name ?? slug).trim(),
        source: 'cache',
        description: typeof item.description === 'string' ? item.description : undefined,
        efforts,
        defaultEffort: toReasoningEffort(item.default_reasoning_level) ?? defaults.effort,
      });
    }
  } catch {
    // 若本机尚未生成 models_cache.json，使用常见推荐列表兜底
  }

  if (defaults.model && !models.some((m) => m.id === defaults.model)) {
    models.unshift({
      id: defaults.model,
      label: defaults.model,
      source: 'config',
      efforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: defaults.effort,
    });
  }

  return {
    agentId: agent.id,
    nativeDefaultModel: defaults.model,
    nativeDefaultEffort: defaults.effort,
    sourceLabel: models.some((m) => m.source === 'cache') ? '本机 Codex 缓存目录' : '本机配置与推荐',
    supportsModelOverride: true,
    models,
    fetchedAt: new Date().toISOString(),
  };
}

/** 轻量单次 ACP 握手探测（仅执行 initialize -> session/new，不发 prompt，完事立即回收进程树） */
async function probeAcpCatalogOnce(agent: AgentConfig): Promise<ParsedAcpSessionMeta | null> {
  const cmd = expandHomePath(agent.command);
  return new Promise((resolve) => {
    let finished = false;
    let exited = false;
    const child = spawn(cmd, agent.args, {
      cwd: os.tmpdir(),
      env: buildAugmentedEnv(agent.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd),
      windowsHide: true,
    });

    const done = (val: ParsedAcpSessionMeta | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try {
        child.stdin?.end();
      } catch {
        // ignore
      }
      terminateProcessTree(child, () => exited, 600);
      resolve(val);
    };

    const timer = setTimeout(() => done(null), 5500);
    timer.unref();

    child.on('exit', () => {
      exited = true;
      done(null);
    });
    child.on('error', () => {
      exited = true;
      done(null);
    });

    let buf = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      buf += chunk;
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        try {
          const msg = JSON.parse(trimmed) as {
            id?: number;
            result?: Record<string, unknown>;
            error?: unknown;
          };
          if (msg.id === 1 && msg.result) {
            child.stdin?.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: 2,
                method: 'session/new',
                params: { cwd: os.tmpdir(), mcpServers: [] },
              })}\n`,
            );
          } else if (msg.id === 2) {
            done(msg.result ? parseAcpSessionMeta(msg.result) : null);
          }
        } catch {
          // ignore
        }
      }
    });

    try {
      child.stdin?.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: 1,
            clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
            clientInfo: { name: 'agent-manager-discovery', version: '0.2.0' },
          },
        })}\n`,
      );
    } catch {
      done(null);
    }
  });
}

async function probeCliListModels(
  cmd: string,
  args: string[],
  env?: Record<string, string>,
): Promise<ModelOptionItem[]> {
  try {
    const { stdout } = await execFileAsync(cmd, args, {
      env: buildAugmentedEnv(env),
      timeout: 3000,
      maxBuffer: 512 * 1024,
    });
    const out: ModelOptionItem[] = [];
    const seen = new Set<string>();
    for (const rawLine of stdout.split('\n')) {
      const line = rawLine.trim();
      if (!line || /^(?:available|models|id|name|---)/i.test(line)) continue;
      const token = line.split(/\s+/)[0]?.replace(/[,:;]+$/, '');
      if (token && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{1,64}$/.test(token) && !seen.has(token)) {
        seen.add(token);
        out.push({ id: token, label: token, source: 'cli' });
      }
    }
    return out;
  } catch {
    return [];
  }
}

async function readJsonModelSetting(filePath: string): Promise<string | undefined> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.model === 'string' && parsed.model.trim()) return parsed.model.trim();
    if (parsed.model && typeof parsed.model === 'object') {
      const name = (parsed.model as Record<string, unknown>).name;
      if (typeof name === 'string' && name.trim()) return name.trim();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * 按需发现指定本机 CLI / ACP 成员的可用模型列表与原生默认模型（内置缓存与并发合并）
 */
export async function discoverAgentModelCatalog(
  agent: AgentConfig,
  forceRefresh = false,
): Promise<AgentModelCatalog> {
  if (!forceRefresh) {
    const hit = catalogCache.get(agent.id);
    if (hit && hit.expiresAt > Date.now()) {
      return hit.catalog;
    }
  }

  const inflight = inflightDiscovery.get(agent.id);
  if (inflight) return inflight;

  const task = (async (): Promise<AgentModelCatalog> => {
    const cmd = expandHomePath(agent.command);
    const cmdName = path.basename(cmd).toLowerCase();

    if (agent.protocol === 'acp') {
      const probed = await probeAcpCatalogOnce(agent);
      const isAgy = cmdName.includes('agy') || agent.slug.includes('antigravity');
      const models =
        probed && probed.models.length > 0
          ? probed.models
          : isAgy
            ? buildAntigravityFallbackModels()
            : [];
      return {
        agentId: agent.id,
        nativeDefaultModel: probed?.currentModelId,
        nativeDefaultEffort: probed?.currentEffort,
        sourceLabel:
          probed && probed.models.length > 0 ? 'ACP 握手实时发现' : '内置推荐（支持手输任意模型）',
        supportsModelOverride: true,
        models,
        fetchedAt: new Date().toISOString(),
      };
    }

    if (cmdName.includes('codex')) {
      return discoverCodexCatalog(agent);
    }

    if (cmdName.includes('grok')) {
      const cliList = await probeCliListModels(cmd, ['models'], agent.env);
      const presets: ModelOptionItem[] = [
        {
          id: 'grok-4.7',
          label: 'Grok 4.7',
          source: 'preset',
          efforts: ['low', 'medium', 'high', 'xhigh'],
          defaultEffort: 'high',
        },
        {
          id: 'grok-build',
          label: 'Grok Build',
          source: 'preset',
          efforts: ['low', 'medium', 'high', 'xhigh'],
        },
      ];
      const merged = [...cliList];
      for (const p of presets) {
        if (!merged.some((m) => m.id === p.id)) merged.push(p);
      }
      return {
        agentId: agent.id,
        sourceLabel: cliList.length > 0 ? '本机 Grok CLI 列表' : '精选推荐与自定义',
        supportsModelOverride: true,
        models: merged,
        fetchedAt: new Date().toISOString(),
      };
    }

    if (cmdName.includes('muse')) {
      const cliList = await probeCliListModels(cmd, ['exec', '--list-models'], agent.env);
      return {
        agentId: agent.id,
        sourceLabel: cliList.length > 0 ? '本机 Muse 模型列表' : '支持手动输入模型 ID',
        supportsModelOverride: true,
        models: cliList,
        fetchedAt: new Date().toISOString(),
      };
    }

    if (cmdName.includes('claude')) {
      const nativeModel = await readJsonModelSetting(
        path.join(os.homedir(), '.claude', 'settings.json'),
      );
      return {
        agentId: agent.id,
        nativeDefaultModel: nativeModel,
        sourceLabel: '本机 Claude 配置与官方别名',
        supportsModelOverride: true,
        models: [
          { id: 'sonnet', label: 'Claude Sonnet (官方推荐别名)', source: 'preset' },
          { id: 'opus', label: 'Claude Opus (深度旗舰别名)', source: 'preset' },
          { id: 'haiku', label: 'Claude Haiku (轻量高速别名)', source: 'preset' },
        ],
        fetchedAt: new Date().toISOString(),
      };
    }

    if (cmdName.includes('gemini')) {
      const nativeModel = await readJsonModelSetting(
        path.join(os.homedir(), '.gemini', 'settings.json'),
      );
      return {
        agentId: agent.id,
        nativeDefaultModel: nativeModel,
        sourceLabel: '本机 Gemini CLI 配置与推荐',
        supportsModelOverride: true,
        models: [
          { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', source: 'preset' },
          { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', source: 'preset' },
        ],
        fetchedAt: new Date().toISOString(),
      };
    }

    const hasCustomSlot =
      Boolean(agent.modelArgs?.length) || agent.args.some((a) => a.includes('{{model}}'));
    return {
      agentId: agent.id,
      sourceLabel: hasCustomSlot ? '自定义模型参数模板' : '可输入 --model 模型名',
      supportsModelOverride: true,
      models: [],
      fetchedAt: new Date().toISOString(),
    };
  })();

  inflightDiscovery.set(agent.id, task);
  try {
    const res = await task;
    catalogCache.set(agent.id, {
      expiresAt: Date.now() + CATALOG_TTL_MS,
      catalog: res,
    });
    return res;
  } finally {
    inflightDiscovery.delete(agent.id);
  }
}
