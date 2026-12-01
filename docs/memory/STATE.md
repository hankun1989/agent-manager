---
last_updated_at: 2026-12-01T08:17:00+08:00
last_updated_by: T3 Code (Antigravity)
last_synced_commit: f63fed6
branch: main
---

# Agent Manager (AM) — 项目共享记忆

## 当前目标
打造 100% 纯本机 CLI / ACP 驱动（零 API 成本）、温暖明亮家庭客厅风的 **macOS 原生桌面应用**（`Agent Manager.app` + `.dmg`），用户自用打磨后开源发布到 GitHub（MIT）。

## 关键能力与架构现状
- **项目目录**：`/Users/hankun/.gemini/antigravity/scratch/agent-manager`
- **macOS 桌面端打包与原生窗口常驻链路**：
  - `apps/desktop/scripts/stage-bundle.mjs` & `package-mac.mjs`：`esbuild` 单文件 `bundle/server.cjs` + Apple HIG `.icns` + `codesign` 签名 + `hdiutil` `.dmg`。
  - `apps/desktop/src/main.mjs` & `preload.cjs`：中文化原生菜单、`trafficLightPosition: { x: 15, y: 20 }` 对齐 `56px` 顶栏、启动随机 `AM_AUTH_TOKEN`、**macOS 点击红叉/`⌘W` 原生常驻隐藏免销毁**（Dock 再次点开 0ms 秒回原位免刷新，含全屏退出保护与 `am:window-shown` 贴底同步）及 `window-state.json` 窗口坐标尺寸记忆。
- **核心工程底座（P0 + P1 + P2）**：
  - **P0 执行与安全底座**：独立进程组清理与严格失败判定；不可变拍板合同；`stopping` 屏障与启动 `reconcileStaleRooms` 僵尸态对账；`AM_AUTH_TOKEN` 本机鉴权 + 仅限 localhost CORS + 路径穿越防线；Git Worktree 失败显式阻塞与合并前脏检查；`Enter` 换行、`⌘+Enter` 发送 + 中文 IME 防误触。
  - **P1 深度协作与拆包性能**：零开销工作区结构速览注入 + 第 1.5 轮「交叉互评」收敛 + 无冲突只读步骤自动 `Promise.all` 并行；真实 `git diff` 交叉审查 + `request_changes` 自动返工复审闭环；`_seq` / `afterSeq` 增量事件游标回放；`ChatMessageItem` 隔离渲染 + 懒加载弹窗拆包。
  - **P2 长会话池、权限审批卡与步骤级 Checkpoint 回滚**：房间级 `AcpSessionPool`（20m 回收、互斥串行）与 Codex `exec resume` 续聊；高危/跨区操作交互式授权卡；基于临时 `GIT_INDEX_FILE` + `--really-refresh` + `checkout-index -a -f` 的零污染单步 Diff 与双向无损时光回滚。
- **本机模型自动发现、三层模型选择器与“首次商量分工、后续发言直接派单执行”**：
  - **零 API 本机模型发现（`model-discovery.ts`）**：自动读取 Codex `models_cache.json` + `config.toml`、Antigravity ACP `session/new` `configOptions`、Grok/Muse/Claude/Gemini 与自定义 YAML `modelArgs`。
  - **三层 + 单条临时覆盖（`<ModelPicker>`）**：CLI 花名册全局默认 → 任务群成员专属覆盖 → 拍板卡单步覆盖 + 输入框 `@成员` 单条临时切模；消息头与用量看板完整归因模型。
  - **一次分工、后续直接干活**：同一任务群仅首次商量分工；拍板后 `@成员`（兼容中文无空格）或直接发言均直接读写执行并自动生成 Git Checkpoint。
- **四端共享记忆互通与可选无痕开关（`shared-memory.ts` + `syncMemory`）**：
  - 默认开启（`syncMemory: true`）：绑定 Git 项目时自动读取并原地滚动更新 `<gitRoot>/docs/memory/STATE.md`（与 T3 Code / Codex / Antigravity 四端互通，严格 `<= 150` 行、最近 5 条摘要，且不再向 SQLite 重复堆叠 `auto_room` 记忆）。
  - 支持随时关闭（`syncMemory: false`，建群弹窗 / 例行任务 / 群聊输入舱底栏一键切换）：不读写长期记忆，注入最高优先级禁止改动 `STATE.md` 指令，并通过 `withStateMdGuardWhenDisabled` 在字节级无损保护 `STATE.md` 不被子 CLI 误改。
- **首屏合并注水、预绘制瞬时贴底与温暖客厅风界面**：
  - 首屏合并拉取上次停留任务群（`am.activeRoomId`）同帧提交 + `useLayoutEffect` 绘制前瞬时贴底，主包 `113KB`。

## 最近变更摘要（滚动保留最新 5 条）
- `5b0b59a`：落地 P2 升级（房间级 ACP 热会话池与 Codex `exec resume` 续聊、高危操作交互式权限审批卡、零污染步骤级 Git Checkpoints）
- `f1ba4c2`：落地温暖客厅风 5-Tab 用量洞察与 53 周热力图看板、温润一体式输入舱、代码块复制与 Checkpoint 同秒 racy-git 修复
- `760ca96`：落地多 CLI/ACP 本机模型自动发现、温暖客厅风三层 `<ModelPicker>` 与“首次商量分工、后续发言直接派单执行”工作流
- `f63fed6`：实现 macOS 关闭窗口（红叉/`⌘W`）原生常驻隐藏免重载、窗口坐标尺寸记忆、首屏单趟合并注水与 `useLayoutEffect` 绘制前瞬时贴底滚动
- 本次提交：原生打通 `<项目>/docs/memory/STATE.md` 跨工具共享记忆（与 Codex / Antigravity / T3 零重复互通），并在建群、例行任务与群聊底栏提供可随时切换的「不同步记忆（无痕）」双保险开关，更新 `/Applications/Agent Manager.app`。
