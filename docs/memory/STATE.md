---
last_updated_at: 2026-11-30T17:08:30+08:00
last_updated_by: antigravity
last_synced_commit: (pending-commit)
branch: main
---

# Agent Manager (AM) — 项目共享记忆

## 当前目标
打造 100% 纯本机 CLI / ACP 驱动（零 API 成本）的多 Agent 动态协商工作群，Phase 1 已完成本地 Web 闭环 MVP，后续演进 Git Worktree 隔离与 Electron 桌面端并开源到 GitHub。

## 关键设计决策
- **项目命名与路径**：`Agent Manager (AM)`，目录 `/Users/hankun/.gemini/antigravity/scratch/agent-manager`。
- **纯 CLI-First 路线**：复用本机已登录订阅的 `codex`、`agy_acp_server.par`（ACP）、`muse`、`grok` 等 CLI，零 API 计费依赖。
- **动态 CLI 成员管理**：支持自由新增（含「AI 帮配 AI」向导与 `~/.am/adapters/*.yaml` 热加载）、一键隐藏（禁用）、彻底删除、自动扫描和连通自检。
- **核心 4 阶段状态机**：`briefing → negotiating（只读 1~2 轮） → pending_approval（可视化改角色与步骤拍板卡片） → executing（持麦分步交付 + 自动交叉审查） → completed`。
- **零原生编译持久化**：Node 26 内置 `node:sqlite`，默认数据路径 `~/.am/am.db`。

## 已完成里程碑（Phase 1 MVP）
- [x] Monorepo 骨架 + `@am/shared` 共享领域模型
- [x] `@am/drivers`：Headless CLI JSONL/Plain 驱动、ACP stdio JSON-RPC 驱动、本机 CLI 自动探测与 YAML 适配器加载（4/4 单元测试通过）
- [x] `@am/server`：SQLite 持久化、WebSocket 流式广播、4 阶段编排引擎、AI 帮配 AI 向导接口（端到端生命周期集成测试通过）
- [x] `@am/web`：三栏现代深色工作群 UI、CLI 成员管理弹窗、新建任务群弹窗、可交互分工拍板卡片（Vite 生产构建通过）

## 待办与下一步（Phase 2 / 3）
- [ ] 真机实测 `Codex + Antigravity ACP + Muse + Grok` 群内端到端协商体验并微调解析细节
- [ ] Phase 2：独立 `git worktree` 分支隔离、群内 Diff 预览与一键合并、随时插话重规划
- [ ] Phase 3：封装 `apps/desktop`（Electron 桌面端）与 GitHub MIT 开源发布
