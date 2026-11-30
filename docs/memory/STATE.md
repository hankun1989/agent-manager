---
last_updated_at: 2026-11-30T18:42:20+08:00
last_updated_by: antigravity
last_synced_commit: 0e9077a
branch: main
---

# Agent Manager (AM) — 项目共享记忆

## 当前目标
打造 100% 纯本机 CLI / ACP 驱动（零 API 成本）、拥有**明亮温暖家庭客厅氛围**与**各 CLI 专属品牌 Logo** 的本地多 Agent 动态协商工作群，面向 GitHub 开源。

## 关键设计决策与最新进展
- **项目目录**：`/Users/hankun/.gemini/antigravity/scratch/agent-manager`
- **视觉升级（已完成）**：
  - 重构全站为「阳光暖木客厅」明亮家庭风（`#FAF6F0` 奶白底、`#F4EDE2` 暖亚麻侧栏、陶土橙主按钮、鼠尾草绿拍板按钮、柔和暖杏用户气泡）。
  - 新增 `apps/web/src/components/AgentAvatar.tsx`，为 Codex、Antigravity、Muse、Grok、Claude、Gemini 定制高辨识度矢量品牌 SVG Logo。
- **速度与稳定性优化（已完成并真机实测）**：
  - 协商第 1 轮由串行升级为 **并行并发（`Promise.all`）**，并自动为 Codex / Muse 只读协商注入 `low` 推理档位，实测「儿童识字小游戏」从建群到产出《分工拍板卡片》全程仅 **18.2 秒**。
  - 修复 `stdin` 误触发管道等待、`defaultWorkspaceDir` 为 `/` 的隐患、失败空转气泡问题及第 2 轮整理员跳过无效空回复逻辑。
  - 实测发现用户本机环境 3 个具体状态（均已在回复中清晰反馈）：
    1. `Codex`：16s 内稳定回复，中文协商质量极佳；
    2. `Antigravity (ACP)`：7.6s 极速握手，但用户本机 Antigravity 全局 MCP 配置中残留已卸载的 `Dimo-superagent-mcp`（`/Applications/Dimo.app/...`）导致 ACP 会话中止，移除该失效 MCP 后即可秒回；
    3. `Muse` 尚未运行 `muse login` 登录。

## 最近变更摘要
- `5cbd6ae`：Phase 1 MVP
- `479732a`：Git Worktree 隔离合并 + 长期记忆 + 定时例行任务 + CLI 用量统计 + Electron 桌面壳
- `0e9077a`：温暖明亮家庭客厅风 UI + 各 CLI 品牌 Logo + 极速并行协商优化 + ACP/CLI 异常处理加固（7/7 测试通过 + 18.2s 实测通过）。
- 本次提交：复测核对 Codex 原生 `turn.completed.usage` 后修复多轮 `turn` 用量累加逻辑、ACP `session/update` 用量监听，以及前端精准拆分「新增输入 + 缓存命中」展示。
