---
last_updated_at: 2026-12-01T22:44:00+08:00
last_updated_by: T3 Code (Antigravity)
last_synced_commit: 5c50923
branch: main
---

# Agent Manager (AM) — 项目共享记忆

## 当前目标
打造 100% 纯本机 CLI / ACP 驱动（零 API 成本）、纯净日光白 + 跟随系统自适应深色的 **macOS 原生桌面应用**（`Agent Manager.app` + `.dmg`），用户自用打磨后开源发布到 GitHub（MIT）。

## 关键能力与架构现状
- **项目目录**：`/Users/hankun/.gemini/antigravity/scratch/agent-manager`
- **macOS 桌面端打包与原生窗口常驻链路**：
  - `apps/desktop/scripts/stage-bundle.mjs` & `package-mac.mjs`：`esbuild` 单文件 `bundle/server.cjs` + Apple HIG `.icns` + `codesign` 签名 + `hdiutil` `.dmg`，直装 `/Applications/Agent Manager.app`。
  - `apps/desktop/src/main.mjs` & `preload.cjs`：中文化原生菜单、`trafficLightPosition: { x: 15, y: 20 }` 对齐三栏统一 `56px`（`h-14`）顶栏、`nativeTheme` 深浅色窗口底色联动、启动随机 `AM_AUTH_TOKEN`、**点击红叉/`⌘W` 原生常驻隐藏免销毁**（Dock 秒开 0ms 免刷新）及 `window-state.json` 坐标尺寸记忆。
- **纯净白 + 跟随系统深色双态 UI 体系（`index.css` + `App.tsx`）**：
  - 预绘制防闪脚本（`am.theme` 默认 `system` 跟随 `prefers-color-scheme`，支持顶栏一键切换 `跟随系统 / 浅色 / 深色`）。
  - 浅色采用 `#FFFFFF` 纯白阅读画布 + `#F7F7F8` 浅瓷灰侧栏；深色采用 `#131417` 石墨画布 + `#0E0F12` 侧栏；去盒化对话流、文档契约级 `PlanApprovalCard`、右栏置顶串联步骤轴、原点锚定缩放浮层（`ModelPicker` / `SkillPickerPopover`）及零依赖 Sonner 风格堆叠轻提示与原生 Sheet 确认弹窗（`Toaster.tsx`）。
- **核心工程底座（P0 + P1 + P2）**：
  - **P0/P1**：独立进程组清理、不可变拍板合同、启动 `reconcileStaleRooms`、本机鉴权与路径防线、Git Worktree 隔离、第 1.5 轮交叉互评、无冲突只读步骤并行、真实 `git diff` 审查与自动返工闭环、`_seq` 游标回放。
  - **P2**：房间级 `AcpSessionPool` 与 Codex `exec resume` 续聊；高危操作交互式授权卡；零污染单步 Diff 与双向无损时光回滚。
- **本机模型自动发现、三层模型选择与“一次分工、后续直接干活”**：
  - 自动发现 Codex / Antigravity ACP / Grok / Muse / Claude / Gemini 本地可用模型；支持花名册默认 → 房间成员覆盖 → 拍板单步覆盖 + `@成员` 单条切模；拍板后直接说话或 `@成员` 直接执行。
- **跨 CLI 零拷贝共享技能库（`skills.ts` + `SkillsModal` + `$skill`）**：
  - 自动扫描并按真实路径去重项目 `.agents/skills`、`~/.agents/skills`、`~/.codex/skills`、`~/.claude/skills` 与 `~/.am/skills`（零重复拷贝），支持软链导入本地技能目录或新建 `SKILL.md`（可选同步软链至 `~/.agents/skills`）。
  - 支持建群/房间常驻挂载 `skillIds` 及消息内 `$skill-slug` 动态点名，按阶段（协商拆解 / 执行交付 / 审查验收）将技能 SOP 统一注入给全体 CLI 成员。
- **四端共享记忆互通与无痕开关（`shared-memory.ts` + `syncMemory`）**：
  - 默认与 T3 Code / Codex / Antigravity 互通唯一 `<gitRoot>/docs/memory/STATE.md`；关闭 `syncMemory: false` 时注入禁写指令并由 `withStateMdGuardWhenDisabled` 字节级无损保护 `STATE.md`。

## 最近变更摘要（滚动保留最新 5 条）
- `ee563ce`：原生打通 `<项目>/docs/memory/STATE.md` 跨工具共享记忆与可切换的「不同步记忆（无痕）」双保险开关
- `7f18090`：升级纯净白（`#FFFFFF`）+ 跟随系统石墨深色（`#131417`）原生 macOS UI，并新增跨 CLI 零拷贝技能库（房间挂载与 `$skill` 动态 SOP 注入）
- `bd637e8`：落地 Sonner 风格堆叠 `<Toaster>` 与原生 Sheet 确认框，修复技能浮层首帧跳闪并实现触发角锚点缩放、分层 `Esc` 关闭、居中路径缩略与无障碍减动效适配
- `5c50923`：`buildAugmentedEnv` 合并 loopback 至 `NO_PROXY`/`no_proxy` 根治系统 SOCKS 代理下 ACP `Internal error`，透出 `error.data.details` 并修复握手失败子进程泄漏
- 本次提交（2026-12-01 · T3 Code Antigravity）：引入全三栏容器查询（`@container/left`、`@container/center`、`@container/right`、`@container/usage`）重构 `UsageSummaryCard` 与左右中三栏窄宽布局，实现「原生精确」圆点胶囊 `0fr↔1fr` 连续折叠形变与阶段条/Tab 图标平滑收展，修正 ACP 缓存读分桶口径归一化与百分比保底误抬，补齐单测（`24/24` 通过）并更新 `/Applications/Agent Manager.app`。
