---
last_updated_at: 2026-11-30T19:39:25+08:00
last_updated_by: antigravity
last_synced_commit: f2a2986
branch: main
---

# Agent Manager (AM) — 项目共享记忆

## 当前目标
打造 100% 纯本机 CLI / ACP 驱动（零 API 成本）、温暖明亮家庭客厅风的本地多 Agent 动态协商工作群，面向 GitHub 开源。

## 关键能力现状（全量构建 + 9/9 测试通过）
- **纯本机 CLI / ACP 驱动**：原生支持 Codex (`exec --json`)、Antigravity (`agy_acp_server.par` ACP)、Muse、Grok 及任意自定义 CLI（含「AI 帮配 AI」向导与 `~/.am/adapters/*.yaml` 热加载）。
- **Antigravity ACP 满血连通 + 原生精确用量**：已清理用户本机 `/Users/hankun/.gemini/config/mcp_config.json` 中失效的 `Dimo-superagent-mcp`（已留 `.bak` 备份），实测 Antigravity ACP 11.2s 完整回复并原生返回 `usage { inputTokens, outputTokens, cachedReadTokens, thoughtTokens }`，已适配进 `extractUsageObject`。
- **全窗口拖放 + 粘贴截图 + 零拷贝本机路径引用**：
  - 聊天主窗口与建群弹窗均支持拖放**文件、照片、表格（CSV/XLSX）、递归文件夹**，`Cmd+V` 粘贴截图，以及点击「🔗 引用路径」直接零拷贝引用任意本机绝对路径；
  - 多模态透传：Codex 自动附加 `-i`、Muse 自动附加 `--image`、Antigravity ACP 自动发送 `type: 'image'` base64 内容块；Electron 桌面端拖放自动走 `webUtils.getPathForFile` 零拷贝路径引用。
- **核心协作闭环与 OpenBot 借鉴能力**：4 阶段并行动态协商与可视化拍板卡片、Git Worktree 隔离与一键合并、跨任务长期记忆库（自动注入 + 完结复盘）、定时例行任务（Routines）、任务完结自动播报《CLI 用量统计报告》、Electron 桌面端外壳（`apps/desktop`）。

## 最近变更摘要
- `0e9077a`：温暖明亮家庭客厅风 UI + 各 CLI 专属品牌 Logo + 极速并行协商优化
- `0c57540`：多轮 `turn` 精确用量累加 + 新增输入/缓存命中拆分展示
- `f2a2986`：适配 Antigravity ACP 原生 `cachedReadTokens` 精确用量 + 全窗口拖放文件/照片/表格/文件夹 + 粘贴截图 + 零拷贝本机路径引用与多模态 CLI/ACP 传图（9/9 测试通过）。
- 本次提交：装配专属定制的高像真极简科技小宇航员 Logo（Web 侧栏、欢迎页、浏览器 Favicon/Apple Touch Icon 及 Electron 1024px 桌面端 Dock 图标）。
