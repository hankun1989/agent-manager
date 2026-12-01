---
last_updated_at: 2026-12-02T07:23:00+08:00
last_updated_by: T3 Code (Antigravity)
last_synced_commit: 8ad8ca8
branch: main
---

# Agent Manager (AM) — 项目共享记忆

## 当前目标
打造 100% 纯本机 CLI / ACP 驱动（零 API 成本）、纯净日光白 + 跟随系统自适应深色的 **跨平台桌面应用**（macOS `.dmg` + Windows x64 `.zip`），已以 MIT 协议开源发布至 `https://github.com/hankun1989/agent-manager`。

## 关键能力与架构现状
- **项目目录**：当前 Git 仓库根目录（`agent-manager`）
- **macOS & Windows 双端打包与原生窗口链路**：
  - `apps/desktop/scripts/stage-bundle.mjs`、`package-mac.mjs`、`package-win.mjs`：`esbuild` 单文件 `bundle/server.cjs` + 多分辨率 `.icns`/`.ico` + macOS `codesign`/`.dmg` + Windows x64 免安装绿色版 `.zip`（内置 Electron Node 22 运行时，免装 Node.js）。
  - `apps/desktop/src/main.mjs` & `preload.cjs`：中文化原生菜单、`trafficLightPosition: { x: 15, y: 20 }` 对齐三栏统一 `56px`（`h-14`）顶栏、`nativeTheme` 深浅色窗口底色联动、启动随机 `AM_AUTH_TOKEN`、**点击红叉/`⌘W` 原生常驻隐藏免销毁**（Dock 秒开 0ms 免刷新）及 `window-state.json` 坐标尺寸记忆。
- **纯净白 + 跟随系统深色双态 UI 体系（`index.css` + `App.tsx`）**：
  - 预绘制防闪脚本（`am.theme` 默认 `system` 跟随 `prefers-color-scheme`，支持顶栏一键切换 `跟随系统 / 浅色 / 深色`）。
  - 浅色采用 `#FFFFFF` 纯白阅读画布 + `#F7F7F8` 浅瓷灰侧栏；深色采用 `#131417` 石墨画布 + `#0E0F12` 侧栏；去盒化对话流、文档契约级 `PlanApprovalCard`、右栏置顶串联步骤轴、原点锚定缩放浮层（`ModelPicker` / `SkillPickerPopover`）及零依赖 Sonner 风格堆叠轻提示与原生 Sheet 确认弹窗（`Toaster.tsx`）。
- **核心工程底座（P0 + P1 + P2 + 阻塞自愈闭环）**：
  - **P0/P1**：独立进程组清理、不可变拍板合同、启动 `reconcileStaleRooms`、本机鉴权与路径防线、Git Worktree 隔离、第 1.5 轮交叉互评、无冲突只读步骤并行、真实 `git diff` 审查与自动返工闭环、`_seq` 游标回放。
  - **P2**：房间级 `AcpSessionPool` 与 Codex `exec resume` 续聊；高危操作交互式授权卡；零污染单步 Diff 与双向无损时光回滚。
  - **工作区动态绑定与阻塞决策闭环**：支持对已有房间随时绑定/更换/解绑工作目录（`PATCH /api/rooms/:id/workspace`，自动保护未合并 Worktree 并重置旧 CLI 会话）；拍板卡片缺目录预警；审查 Prompt 注入真实 `executionAccessMode`；持久化 `blockedReason` / `reviewSummary` / `reviewMustFix` 实现带记忆重试，支持 `POST /api/rooms/:id/steps/:stepId/resolve`（`retry` / `approve_anyway` / `skip`）及前端内联阻塞决策条；对话运行中与完结收尾瞬间追问自动排队接力执行不丢消息。
- **本机模型自动发现、三层模型选择与“一次分工、后续直接干活”**：
  - 自动发现 Codex / Antigravity ACP / Grok / Muse / Claude / Gemini 本地可用模型；支持花名册默认 → 房间成员覆盖 → 拍板单步覆盖 + `@成员` 单条切模；拍板后直接说话或 `@成员` 直接执行。
- **跨 CLI 零拷贝共享技能库（`skills.ts` + `SkillsModal` + `$skill`）**：
  - 自动扫描并按真实路径去重项目 `.agents/skills`、`~/.agents/skills`、`~/.codex/skills`、`~/.claude/skills` 与 `~/.am/skills`（零重复拷贝），支持软链导入本地技能目录或新建 `SKILL.md`（可选同步软链至 `~/.agents/skills`）。
  - 支持建群/房间常驻挂载 `skillIds` 及消息内 `$skill-slug` 动态点名，按阶段（协商拆解 / 执行交付 / 审查验收）将技能 SOP 统一注入给全体 CLI 成员。
- **四端共享记忆互通与无痕开关（`shared-memory.ts` + `syncMemory`）**：
  - 默认与 T3 Code / Codex / Antigravity 互通唯一 `<gitRoot>/docs/memory/STATE.md`；关闭 `syncMemory: false` 时注入禁写指令并由 `withStateMdGuardWhenDisabled` 字节级无损保护 `STATE.md`。

## 最近变更摘要（滚动保留最新 5 条）
- `c19f399`：引入 `@container/composer` 重构输入舱为恒定单行底栏（发送按钮 `h-8` 永久锚定右下角不掉行），更新本地客户端与 GitHub Release `v0.2.0` 双端包
- `75119b0`：补齐 AM 协作核心短板——新增已有房间动态绑定/更换工作目录（含未合并 Worktree 保护与最近目录快捷芯片）、拍板卡缺目录前置预警、审查 Prompt 真实只读环境事实注入、步骤阻塞结构化归因 + 带记忆重试 + 一键人工决策条、以及对话运行中与完结收尾追问自动排队接力执行（26/26 测试通过）
- `785414c`：发布 `v0.2.1`（更新版本号与双端文档，重打并更新本地 `/Applications/Agent Manager.app` 与 GitHub Release `v0.2.1` macOS/Windows 双端包）
- `8ad8ca8`：新增「跳过开场互评（极速出方案 `negotiationMode: 'fast'`）」开关与方案主控指定功能——跳过全员自荐与 1.5 轮互评，默认优先由 Antigravity（支持自由切换任意在座成员）一步生成精简 2~3 步《角色与流程草案》，记忆用户上次开关偏好，全量 27/27 测试通过
- 本次提交（2026-12-02 · T3 Code Antigravity）：发布 `v0.2.2`（更新版本号与双端文档，重打并更新本地 `/Applications/Agent Manager.app` 与 GitHub Release `v0.2.2` macOS/Windows 双端包）。
