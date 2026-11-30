# Agent Manager (AM) 自定义 CLI 适配器规范

> 这份文档既面向人类开发者，也可以**直接发给你正在使用的任何 AI（如 Codex、Antigravity、Claude Code 等）**，让它帮你把电脑上新装的 CLI 工具一键接入 Agent Manager (AM)。

## 快速用法（让 AI 帮你配）

把本文件发给你的 AI，然后说：

> 「请按照这份规范，探测我电脑上的 `<工具命令名>`（先运行 `<工具命令名> --help`），生成一个合法的 YAML 配置文件放到 `~/.am/adapters/<slug>.yaml`。」

## 配置文件存放路径

* 默认自动加载目录：`~/.am/adapters/*.yaml`（或 `.yml`）
* 修改或新增后，在 AM 界面点击 **「重新扫描 / 同步本地适配器」** 即可热加载，并可一键执行连通性自检。

## 标准 YAML 字段说明

```yaml
name: "My CLI Agent"           # 显示名称
slug: "my-cli"                 # 唯一短标识，群内用 @my-cli 提及（小写字母/数字/连字符）
protocol: "cli"                # "cli"（无头命令行）或 "acp"（Agent Client Protocol stdio JSON-RPC）
command: "my-cli"              # 命令名或绝对路径，如 /Users/you/.local/bin/my-cli
args:                          # 参数模板，支持 {{prompt}}、{{cwd}}、{{promptFile}} 占位符
  - "exec"
  - "--cwd"
  - "{{cwd}}"
  - "{{prompt}}"
promptMode: "arg"              # "arg" | "stdin" | "file" | "acp"
outputParser: "plain_text"     # "plain_text" | "codex_jsonl" | "muse_jsonl" | "acp_rpc"
readOnlyArgs:                  # 可选：协商/审查阶段的只读附加参数（自动拼接在 args 前）
  - "--read-only"
writeArgs:                     # 可选：执行阶段允许改文件时的附加参数
  - "--workspace-write"
avatarColor: "#38bdf8"         # 头像主色
icon: "MC"                     # 2 字符缩写
enabled: true                  # false 表示默认隐藏
capabilities:
  summary: "一句话说明这个 CLI 擅长什么，供群内协商分工参考"
  strengths:
    - "代码生成"
    - "文档整理"
  canEditFiles: true
  canRunCommands: true
  speedTier: "balanced"        # "fast" | "balanced" | "deep"
```

## ACP 协议示例（支持 Antigravity、Muse、Grok、Claude ACP 等）

```yaml
name: "Antigravity"
slug: "antigravity"
protocol: "acp"
command: "/Users/yourname/.local/bin/agy_acp_server.par"
args: []
promptMode: "acp"
outputParser: "acp_rpc"
avatarColor: "#8b5cf6"
icon: "AG"
enabled: true
capabilities:
  summary: "全栈工程规划、深度推理与多工具协同执行"
  strengths:
    - "系统架构"
    - "全栈实现"
    - "浏览器与工具链协作"
  canEditFiles: true
  canRunCommands: true
  speedTier: "deep"
```
