---
last_updated_at: 2026-12-01T00:09:30+08:00
last_updated_by: T3 Code (Antigravity)
last_synced_commit: f1ba4c2
branch: main
---

# Agent Manager (AM) — 项目共享记忆

## 当前目标
打造 100% 纯本机 CLI / ACP 驱动（零 API 成本）、温暖明亮家庭客厅风的 **macOS 原生桌面应用**（`Agent Manager.app` + `.dmg`），用户自用打磨后开源发布到 GitHub（MIT）。

## 关键能力与架构现状
- **项目目录**：`/Users/hankun/.gemini/antigravity/scratch/agent-manager`
- **已验证通过的 macOS 桌面端打包链路**：
  - `apps/desktop/scripts/stage-bundle.mjs`：用 `esbuild` 将 `@am/server` + `@am/drivers` + `@am/shared` + Fastify 打成零依赖单文件 `bundle/server.cjs`，复制 `apps/web/dist` 到 `bundle/web/`。
  - `apps/desktop/scripts/package-mac.mjs`：纯 Node 生成标准苹果 `.icns` 图标（内置女儿定制小宇航员 Logo，Apple HIG 超椭圆阴影）→ `ditto` 封装 `Agent Manager.app` → `codesign --deep --sign -` 签名 → `hdiutil` 生成 `Agent-Manager-0.2.0-arm64.dmg`。
  - `apps/desktop/src/main.mjs`：中文化原生菜单、`trafficLightPosition: { x: 15, y: 20 }` 对齐 `56px` 统一顶栏、Node >= 22 版本校验、启动随机 `AM_AUTH_TOKEN` 会话令牌与退出 `SIGTERM/SIGKILL` 清理，默认工作目录不落成 `~`。
- **核心工程底座（P0 + P1 + P2）**：
  - **P0 执行与安全底座**：独立进程组清理与严格失败判定；不可变拍板合同；`stopping` 屏障与启动 `reconcileStaleRooms` 僵尸态对账；`AM_AUTH_TOKEN` 本机鉴权 + 仅限 localhost CORS + 路径穿越防线；Git Worktree 失败显式阻塞与合并前脏检查；`Enter` 换行、`⌘+Enter` 发送 + 中文 IME 防误触。
  - **P1 深度协作与拆包性能**：零开销工作区结构速览注入 + 第 1.5 轮「交叉互评」收敛 + 无冲突只读步骤自动 `Promise.all` 并行；真实 `git diff` 交叉审查 + `request_changes` 自动返工复审闭环；`_seq` / `afterSeq` 增量事件游标回放；`ChatMessageItem` 隔离渲染 + 懒加载弹窗拆包。
  - **P2 长会话池、权限审批卡与步骤级 Checkpoint 回滚**：房间级 `AcpSessionPool`（20m 回收、互斥串行）与 Codex `exec resume` 续聊；高危/跨区操作交互式授权卡；基于临时 `GIT_INDEX_FILE` + `--really-refresh` + `checkout-index -a -f` 的零污染单步 Diff 与双向无损时光回滚。
- **本机模型自动发现、三层模型选择器与“首次商量分工、后续发言直接派单执行”（Antigravity + Codex 联合设计落地）**：
  - **零 API 成本本机模型目录发现（`model-discovery.ts`）**：自动解析 Codex `~/.codex/models_cache.json` + `config.toml`、Antigravity ACP `session/new` `configOptions` / `models.availableModels`（含热会话缓存回写与宿主变量剥离）、Grok `grok models`、Muse `--list-models`、Claude/Gemini 本机 `settings.json` 与自定义 YAML `modelArgs`（对未知脚本不盲注陌生 flag）。
  - **三层 + 单条临时覆盖（统一 `<ModelPicker>`）**：① CLI 花名册全局默认模型与推理档位 → ② 任务群成员专属模型覆盖（新建群弹窗 + 右侧在座成员卡即点即换）→ ③ 拍板卡单步负责人/审查员模型覆盖 + 底部输入框 `@成员` 单条消息临时切模；`AcpSessionPool` 支持热切模与取消覆盖自动复位初始模型，群聊消息头与用量看板完整归因具体模型。
  - **一次分工、后续直接干活**：同一任务群仅在首次建群时商量一次分工（除非手动点「重排分工」）；拍板后无论状态为进行中、已暂停或已完成，用户在群里直接补充指令或 `@成员`（兼容中文无空格如 `@codex帮我改`）均直接唤醒主力可写成员或被点名成员读写工作区执行并自动记 Git Checkpoint，绝不再重复跑协商流程。
- **温暖客厅风界面与用量洞察看板**：
  - 严守奶白 `#FAF6F0`、原木燕麦 `#F4EDE2`、陶土暖橙 `#E07A48`、鼠尾草绿 `#3F8E68` 与 `56px` 三栏顶栏协调性；按需懒加载 5-Tab `UsageAnalyticsModal`（含 53 周热力图、缓存波动诊断与模型分布），主包仅 `110.8KB`（gzip `30.5KB`）。

## 最近变更摘要（滚动保留最新 5 条）
- `2099583`：落地 P0 底座加固（进程组清理/严格失败判定、不可变拍板合同、重启对账、本机 Token 鉴权、Worktree 门禁、`⌘+Enter` 发送与 IME 防误触）
- `e515329`：落地 P1 升级（交叉互评与只读并行、真实 `git diff` 审查与自动返工闭环、模型/推理档位选择与 Codex `stdin`、`afterSeq` 回放、拆包瘦身）
- `5b0b59a`：落地 P2 升级（房间级 ACP 热会话池与 Codex `exec resume` 续聊、高危操作交互式权限审批卡、零污染步骤级 Git Checkpoints）
- `f1ba4c2`：落地温暖客厅风 5-Tab 用量洞察与 53 周热力图看板、温润一体式输入舱、代码块复制与 Checkpoint 同秒 racy-git 修复
- 本次提交：落地多 CLI/ACP 本机模型自动发现、温暖客厅风三层 `<ModelPicker>`（含 `@成员` 单句切模与模型归因徽章）以及“首次商量分工、后续发言直接派单执行”工作流，全量 20/20 测试通过并重新打包更新 `/Applications/Agent Manager.app`。
