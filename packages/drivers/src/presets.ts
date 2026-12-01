import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import YAML from 'yaml';
import type { DiscoveredCliCandidate, UpsertAgentInput } from '@am/shared';
import { buildAugmentedEnv } from './cli-driver.js';

const execFileAsync = promisify(execFile);

export interface BuiltinPreset {
  presetId: string;
  /** 用于探测的命令名或相对 $HOME 路径列表 */
  probeCandidates: string[];
  versionArgs?: string[];
  config: UpsertAgentInput;
}

/** 内置主流本机 CLI / ACP 模板（仅作为自动发现与初始化模板，用户可自由隐藏、修改或彻底删除） */
export const BUILTIN_CLI_PRESETS: BuiltinPreset[] = [
  {
    presetId: 'codex',
    probeCandidates: ['codex', '~/.local/bin/codex'],
    versionArgs: ['--version'],
    config: {
      name: 'Codex',
      slug: 'codex',
      protocol: 'cli',
      command: 'codex',
      args: ['exec', '--json', '--skip-git-repo-check', '-C', '{{cwd}}', '-'],
      promptMode: 'stdin',
      outputParser: 'codex_jsonl',
      readOnlyArgs: ['-s', 'read-only'],
      writeArgs: ['-s', 'workspace-write'],
      avatarColor: '#10b981',
      icon: 'CX',
      enabled: true,
      capabilities: {
        summary: '擅长代码编写、工程重构、自动化测试与严谨的 Code Review',
        strengths: ['代码实现', '后端工程', '代码审查', '自动化测试'],
        canEditFiles: true,
        canRunCommands: true,
        speedTier: 'balanced',
      },
    },
  },
  {
    presetId: 'antigravity',
    probeCandidates: ['~/.local/bin/agy_acp_server.par', 'agy_acp_server.par'],
    config: {
      name: 'Antigravity',
      slug: 'antigravity',
      protocol: 'acp',
      command: '~/.local/bin/agy_acp_server.par',
      args: [],
      promptMode: 'acp',
      outputParser: 'acp_rpc',
      avatarColor: '#8b5cf6',
      icon: 'AG',
      enabled: true,
      capabilities: {
        summary: '擅长全局架构规划、复杂需求拆解、全栈实现与多工具协同',
        strengths: ['系统架构', '方案规划', '全栈开发', '复杂推理'],
        canEditFiles: true,
        canRunCommands: true,
        speedTier: 'deep',
      },
    },
  },
  {
    presetId: 'muse',
    probeCandidates: ['muse', '~/.local/bin/muse'],
    config: {
      name: 'Muse',
      slug: 'muse',
      protocol: 'cli',
      command: 'muse',
      args: ['exec', '--json', '--workspace', '{{cwd}}', '{{prompt}}'],
      promptMode: 'arg',
      outputParser: 'muse_jsonl',
      readOnlyArgs: ['--reasoning-effort', 'low'],
      avatarColor: '#f59e0b',
      icon: 'MS',
      enabled: true,
      capabilities: {
        summary: '擅长快速原型、长上下文分析、方案对照与多角度补充',
        strengths: ['方案分析', '创意发散', '前端原型', '长文总结'],
        canEditFiles: true,
        canRunCommands: true,
        speedTier: 'balanced',
      },
    },
  },
  {
    presetId: 'grok',
    probeCandidates: ['grok', '~/.local/bin/grok'],
    versionArgs: ['--version'],
    config: {
      name: 'Grok',
      slug: 'grok',
      protocol: 'cli',
      command: 'grok',
      args: ['--cwd', '{{cwd}}', '--output-format', 'streaming-json', '-p', '{{prompt}}'],
      promptMode: 'arg',
      outputParser: 'muse_jsonl',
      avatarColor: '#38bdf8',
      icon: 'GK',
      enabled: true,
      capabilities: {
        summary: '擅长快速观点碰撞、挑刺质疑、信息提炼与方案初筛',
        strengths: ['快速调研', '需求挑刺', '信息提炼', '安全审视'],
        canEditFiles: true,
        canRunCommands: true,
        speedTier: 'fast',
      },
    },
  },
  {
    presetId: 'claude',
    probeCandidates: ['claude', '~/.local/bin/claude'],
    versionArgs: ['--version'],
    config: {
      name: 'Claude Code',
      slug: 'claude',
      protocol: 'cli',
      command: 'claude',
      args: ['-p', '{{prompt}}'],
      promptMode: 'arg',
      outputParser: 'plain_text',
      avatarColor: '#f97316',
      icon: 'CC',
      enabled: true,
      capabilities: {
        summary: '擅长深度代码理解、精致 UI 与高质量文档编写',
        strengths: ['代码重构', 'UI 设计', '架构审查', '技术写作'],
        canEditFiles: true,
        canRunCommands: true,
        speedTier: 'deep',
      },
    },
  },
  {
    presetId: 'gemini',
    probeCandidates: ['gemini', '~/.local/bin/gemini'],
    versionArgs: ['--version'],
    config: {
      name: 'Gemini CLI',
      slug: 'gemini',
      protocol: 'cli',
      command: 'gemini',
      args: ['-p', '{{prompt}}'],
      promptMode: 'arg',
      outputParser: 'plain_text',
      avatarColor: '#3b82f6',
      icon: 'GM',
      enabled: true,
      capabilities: {
        summary: '擅长超大代码库通读、多模态理解与全局综合分析',
        strengths: ['大仓通读', '多模态分析', '文档总结'],
        canEditFiles: true,
        canRunCommands: true,
        speedTier: 'balanced',
      },
    },
  },
];

/** 将 ~/ 开头的路径展开为当前用户主目录 */
export function expandHomePath(p: string): string {
  if (p.startsWith('~/')) {
    return path.join(os.homedir(), p.slice(2));
  }
  return p;
}

/** 检测单个命令或绝对路径在本机是否存在且可执行（自动兼容 Unix which 与 Windows where.exe） */
export async function probeExecutable(
  candidate: string,
): Promise<{ found: boolean; resolvedPath?: string }> {
  const expanded = expandHomePath(candidate);
  const isWin = process.platform === 'win32';
  if (expanded.includes(path.sep) || (isWin && expanded.includes('/'))) {
    try {
      await fs.access(expanded, isWin ? fs.constants.F_OK : fs.constants.X_OK);
      return { found: true, resolvedPath: expanded };
    } catch {
      return { found: false };
    }
  }

  try {
    const probeBin = isWin ? 'where' : 'which';
    const { stdout } = await execFileAsync(probeBin, [expanded], {
      env: buildAugmentedEnv(),
      timeout: 3000,
      windowsHide: true,
    });
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const resolved = isWin
      ? lines.find((l) => /\.(exe|cmd|bat|com)$/i.test(l)) ?? lines[0]
      : lines[0];
    if (resolved) {
      return { found: true, resolvedPath: resolved };
    }
  } catch {
    // 未命中 PATH
  }
  return { found: false };
}

/** 安全探测命令版本号（超时 3 秒，不阻塞，兼容 Windows .cmd 包装脚本） */
export async function probeVersion(resolvedPath: string, versionArgs?: string[]): Promise<string | undefined> {
  if (!versionArgs || versionArgs.length === 0) return undefined;
  try {
    const { stdout } = await execFileAsync(resolvedPath, versionArgs, {
      env: buildAugmentedEnv(),
      timeout: 3000,
      shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolvedPath),
      windowsHide: true,
    });
    const firstLine = stdout.trim().split(/\r?\n/)[0]?.trim();
    return firstLine ? firstLine.slice(0, 80) : undefined;
  } catch {
    return undefined;
  }
}

/** 扫描本机已安装的内置 CLI 候选项 */
export async function discoverLocalClis(
  existingSlugs: Set<string>,
): Promise<DiscoveredCliCandidate[]> {
  const results: DiscoveredCliCandidate[] = [];

  for (const preset of BUILTIN_CLI_PRESETS) {
    let resolvedPath: string | undefined;
    for (const candidate of preset.probeCandidates) {
      const probe = await probeExecutable(candidate);
      if (probe.found && probe.resolvedPath) {
        resolvedPath = probe.resolvedPath;
        break;
      }
    }
    if (!resolvedPath) continue;

    const detectedVersion = await probeVersion(resolvedPath, preset.versionArgs);
    results.push({
      presetId: preset.presetId,
      name: preset.config.name,
      slug: preset.config.slug,
      protocol: preset.config.protocol,
      command: resolvedPath,
      detectedPath: resolvedPath,
      detectedVersion,
      alreadyRegistered: existingSlugs.has(preset.config.slug),
      preset: {
        ...preset.config,
        command: resolvedPath,
      },
    });
  }

  return results;
}

/** 从 ~/.am/adapters/*.yaml 读取用户（或由外部 AI 帮助生成）的声明式自定义适配器 */
export async function loadCustomYamlAdapters(adaptersDir?: string): Promise<UpsertAgentInput[]> {
  const dir = adaptersDir ?? path.join(os.homedir(), '.am', 'adapters');
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return [];
  }

  const loaded: UpsertAgentInput[] = [];
  for (const file of entries) {
    if (!file.endsWith('.yaml') && !file.endsWith('.yml')) continue;
    try {
      const raw = await fs.readFile(path.join(dir, file), 'utf8');
      const parsed = YAML.parse(raw) as Partial<UpsertAgentInput> | null;
      if (!parsed || !parsed.name || !parsed.slug || !parsed.command) continue;

      loaded.push({
        name: String(parsed.name),
        slug: String(parsed.slug).toLowerCase().replace(/[^a-z0-9-_]/g, '-'),
        protocol: parsed.protocol === 'acp' ? 'acp' : 'cli',
        command: expandHomePath(String(parsed.command)),
        args: Array.isArray(parsed.args) ? parsed.args.map(String) : [],
        promptMode: parsed.promptMode ?? (parsed.protocol === 'acp' ? 'acp' : 'arg'),
        outputParser: parsed.outputParser ?? (parsed.protocol === 'acp' ? 'acp_rpc' : 'plain_text'),
        readOnlyArgs: Array.isArray(parsed.readOnlyArgs) ? parsed.readOnlyArgs.map(String) : undefined,
        writeArgs: Array.isArray(parsed.writeArgs) ? parsed.writeArgs.map(String) : undefined,
        modelArgs: Array.isArray(parsed.modelArgs) ? parsed.modelArgs.map(String) : undefined,
        defaultModel: parsed.defaultModel ? String(parsed.defaultModel) : undefined,
        preferredEffort: parsed.preferredEffort,
        env: parsed.env,
        avatarColor: parsed.avatarColor ?? '#6366f1',
        icon: parsed.icon ?? String(parsed.name).slice(0, 2).toUpperCase(),
        enabled: parsed.enabled ?? true,
        capabilities: {
          summary: parsed.capabilities?.summary ?? '本地自定义 CLI 智能体',
          strengths: Array.isArray(parsed.capabilities?.strengths)
            ? parsed.capabilities.strengths.map(String)
            : ['通用助手'],
          canEditFiles: parsed.capabilities?.canEditFiles ?? true,
          canRunCommands: parsed.capabilities?.canRunCommands ?? true,
          speedTier: parsed.capabilities?.speedTier ?? 'balanced',
        },
      });
    } catch {
      // 单个 YAML 格式有误时跳过，不阻塞其他适配器加载
    }
  }
  return loaded;
}
