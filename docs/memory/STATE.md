---
last_updated_at: 2026-12-01T08:01:10+08:00
last_updated_by: T3 Code (Antigravity)
last_synced_commit: 760ca96
branch: main
---

# Agent Manager (AM) — 项目共享记忆

## 当前目标
打造 100% 纯本机 CLI / ACP 驱动（零 API 成本）、温暖明亮家庭客厅风的 **macOS 原生桌面应用**（`Agent Manager.app` + `.dmg`），用户自用打磨后开源发布到 GitHub（MIT）。

## 关键能力与架构现状
- **项目目录**：`/Users/hankun/.gemini/antigravity/scratch/agent-manager`
- **已验证通过的 macOS 桌面端打包与原生窗口常驻链路**：
  - `apps/desktop/scripts/stage-bundle.mjs` & `package-mac.mjs`：`esbuild` 单文件打包 `bundle/server.cjs` + 生成 Apple HIG `.icns` + `codesign` 签名 + `hdiutil` 封装 `.dmg`。
  - `apps/desktop/src/main.mjs` & `preload.cjs`：中文化原生菜单、`trafficLightPosition: { x: 15, y: 20 }` 对齐 `56px` 顶栏、启动随机 `AM_AUTH_TOKEN`、**macOS 点击红叉/`⌘W` 原生常驻隐藏免销毁**（Dock 再次点开 0ms 秒回原位免刷新，含全屏退出保护与 `am:window-shown` 贴底同步）以及 `window-state.json` 窗口尺寸/屏幕位置记忆。
- **核心工程底座（P0 + P1 + P2）**：
  - **P0 执行与安全底座**：独立进程组清理与严格失败判定；不可变拍板合同；`stopping` 屏障与启动 `reconcileStaleRooms` 僵尸态对账；`AM_AUTH_TOKEN` 本机鉴权 + 仅限 localhost CORS + 路径穿越防线；Git Worktree 失败显式阻塞与合并前脏检查；`Enter` 换行、`⌘+Enter` 发送 + 中文 IME 防误触。
  - **P1 深度协作与拆包性能**：零开销工作区结构速览注入 + 第 1.5 轮「交叉互评」收敛 + 无冲突只读步骤自动 `Promise.all` 并行；真实 `git diff` 交叉审查 + `request_changes` 自动返工复审闭环；`_seq` / `afterSeq` 增量事件游标回放；`ChatMessageItem` 隔离渲染 + 懒加载弹窗拆包。
  - **P2 长会话池、权限审批卡与步骤级 Checkpoint 回滚**：房间级 `AcpSessionPool`（20m 回收、互斥串行）与 Codex `exec resume` 续聊；高危/跨区操作交互式授权卡；基于临时 `GIT_INDEX_FILE` + `--really-refresh` + `checkout-index -a -f` 的零污染单步 Diff 与双向无损时光回滚。
- **本机模型自动发现、三层模型选择器与“首次商量分工、后续发言直接派单执行”**：
  - **零 API 成本本机模型发现（`model-discovery.ts`）**：自动读取 Codex `models_cache.json` + `config.toml`、Antigravity ACP `session/new` `configOptions` / `models.availableModels`、Grok `grok models`、Muse `--list-models`、Claude/Gemini `settings.json` 与自定义 YAML `modelArgs`。
  - **三层 + 单条临时覆盖（`<ModelPicker>`）**：① CLI 花名册全局默认 → ② 任务群成员专属覆盖（建群与右侧成员卡）→ ③ 拍板卡单步负责人/审查员覆盖 + 输入框 `@成员` 单条临时切模；消息头与用量看板完整归因具体模型。
  - **一次分工、后续直接干活**：同一任务群仅首次商量分工；拍板后无论状态为进行中/暂停/已完成，`@成员`（兼容中文无空格）或直接补充指令均直接读写工作区执行并自动生成 Git Checkpoint。
- **首屏合并注水、预绘制瞬时贴底与温暖客厅风界面**：
  - 首屏 `loadBootstrap` 合并预拉取上次停留任务群（`am.activeRoomId`）完整消息同帧提交，配合 `useLayoutEffect` 浏览器绘制前同步锚定 `scrollTop = scrollHeight` + `ResizeObserver` 异步撑高跟滚，彻底消除打开窗口/切换房间时“先闪顶部再往下瀑布滚动”；主包仅 `111.5KB`。

## 最近变更摘要（滚动保留最新 5 条）
- `e515329`：落地 P1 升级（交叉互评与只读并行、真实 `git diff` 审查与自动返工闭环、模型/推理档位选择与 Codex `stdin`、`afterSeq` 回放、拆包瘦身）
- `5b0b59a`：落地 P2 升级（房间级 ACP 热会话池与 Codex `exec resume` 续聊、高危操作交互式权限审批卡、零污染步骤级 Git Checkpoints）
- `f1ba4c2`：落地温暖客厅风 5-Tab 用量洞察与 53 周热力图看板、温润一体式输入舱、代码块复制与 Checkpoint 同秒 racy-git 修复
- `760ca96`：落地多 CLI/ACP 本机模型自动发现、温暖客厅风三层 `<ModelPicker>` 与“首次商量分工、后续发言直接派单执行”工作流
- 本次提交：实现 macOS 关闭窗口（红叉/`⌘W`）原生常驻隐藏免重载、窗口坐标尺寸记忆、上次停留房间记忆、首屏单趟合并注水与 `useLayoutEffect` 绘制前瞬时贴底滚动，重新打包更新 `/Applications/Agent Manager.app`。
