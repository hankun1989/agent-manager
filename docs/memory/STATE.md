---
last_updated_at: 2026-11-30T17:24:40+08:00
last_updated_by: antigravity
last_synced_commit: 5cbd6ae
branch: main
---

# Agent Manager (AM) — 项目共享记忆

## 当前目标
打造 100% 纯本机 CLI / ACP 驱动（零 API 成本）的多 Agent 动态协商工作群，兼具动态角色拍板、Git Worktree 隔离合并、跨任务长期记忆、定时例行任务、CLI 用量透明统计与 Electron 桌面端，面向 GitHub 开源。

## 关键设计决策
- **项目命名与路径**：`Agent Manager (AM)`，目录 `/Users/hankun/.gemini/antigravity/scratch/agent-manager`。
- **纯 CLI-First 路线**：复用本机已登录订阅的 `codex`、`agy_acp_server.par`（ACP）、`muse`、`grok` 等 CLI，零 API 计费依赖；不做重型嵌入式浏览器。
- **动态 CLI 成员管理**：支持自由新增（含「AI 帮配 AI」向导与 `~/.am/adapters/*.yaml` 热加载）、一键隐藏（禁用）、彻底删除、自动扫描与一键连通自检。
- **核心 4 阶段状态机**：`briefing → negotiating（只读 1~2 轮） → pending_approval（可视化改角色/步骤拍板卡片） → executing（持麦分步交付 + 自动交叉审查） → completed`。
- **借鉴 OpenBot 的四大增强**：
  1. **Git Worktree 隔离与一键合并**（`apps/server/src/worktree.ts`）：按群自动切出 `am/<roomId>` 隔离分支，右侧彩色 Diff 预览，冲突自动回滚保护主分支。
  2. **跨任务长期记忆库**（SQLite `memories` 表）：支持手动置顶与任务完结自动沉淀复盘，新任务群协商/执行自动注入 Top 8 记忆。
  3. **定时例行任务**（`apps/server/src/scheduler.ts`）：支持每日定点/分钟间隔，提供 `wait_approval` 与 `auto_execute` 策略及一键试跑。
  4. **Electron 桌面端外壳**（`apps/desktop`）：100% 复用 `@am/server` + `@am/web`，含 macOS 原生标题栏与原生目录选择 IPC。
- **CLI 用量透明统计**（SQLite `usage_records` 表）：原生提取 Codex/Muse JSONL 与 ACP 精确 Token，不支持的纯文本 CLI 明确标注“字符估算”；单任务完结自动在群聊播报《CLI 用量统计报告》，右栏实时展示单任务与全局累计用量。

## 最近变更摘要
- `5cbd6ae`：完成 Phase 1 MVP（共享契约、纯 CLI/ACP 驱动、4 阶段群聊状态机、三栏 Web UI）
- 本次提交：完成 Phase 2/3 核心升级——Git Worktree 隔离合并、跨任务长期记忆、定时例行任务、CLI 用量统计卡与 Electron 桌面端外壳（7/7 自动化测试全部通过）。

## 下一步待办
- [ ] 真机运行 `npm run dev` 实测 `Codex + Antigravity ACP + Muse + Grok` 群聊协商并微调真实输出细节
- [ ] 如需以 Electron 桌面端启动，在根目录执行一次 `npm install` 下载 Electron 运行时后运行 `npm run desktop`
- [ ] 补齐开源 LICENSE（MIT）、Demo 截图/录屏与 GitHub 发布配置
