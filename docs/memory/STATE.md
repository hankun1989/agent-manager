---
last_updated_at: 2026-11-30T23:00:00+08:00
last_updated_by: T3 Code (Antigravity)
last_synced_commit: 5b0b59a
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
  - **P1 深度协作与拆包性能**：零开销工作区结构速览注入 + 第 1.5 轮「交叉互评」收敛 + 无冲突只读步骤自动 `Promise.all` 并行；真实 `git diff` 交叉审查 + `request_changes` 自动返工复审闭环；模型与推理强度调度 + Codex 无感 `stdin`；`_seq` / `afterSeq` 增量事件游标回放；`ChatMessageItem` 隔离渲染 + 懒加载弹窗拆包。
  - **P2 长会话池、权限审批卡与步骤级 Checkpoint 回滚**：房间级 `AcpSessionPool`（20m 回收、互斥串行）与 Codex `exec resume` 续聊；高危/跨区操作交互式授权卡；基于临时 `GIT_INDEX_FILE` + `--really-refresh` + `checkout-index -a -f` 的零污染单步 Diff 与双向无损时光回滚。
- **温暖客厅风界面与用量洞察升级（Clean-room 借鉴 Prism 体验，严守协调性与零性能妥协）**：
  - **视觉协调统一**：100% 沿用温暖明亮客厅色盘（奶白 `#FAF6F0`、原木燕麦 `#F4EDE2`、陶土暖橙 `#E07A48`、鼠尾草绿 `#3F8E68`、温润琥珀 `#E5A952`）与 `rounded-xl`/`rounded-2xl` 几何语言，不混入任何冷黑霓虹色块，保持三栏 `56px` 顶栏纯净对齐。
  - **全屏用量洞察与活动看板（`UsageAnalyticsModal.tsx`，`⌘U` 按需懒加载）**：涵盖全局洞察（5h/7d 通道脉搏、5 格 KPI、堆叠柱/折线趋势、CLI 速度诊断）、单任务群轨迹、每日 24h / 7d 分布与 **53 周活跃热力图**、以及缓存清零/骤降/未命中自动诊断流水表。
  - **温润一体式输入舱与消息体验**：纯 GPU 合成层 `opacity` 暖光微呼吸边框（0 主线程重绘）、内嵌推理强度一键切换与四维用量速览条、长对话回到底部悬浮圆钮（`showScrollBottomRef` 阈值守卫 0 冗余重渲染）、紧凑思考轨迹条与代码块右上角一键复制、以及欢迎页 16 周微缩活跃轨迹卡；首屏仅拉 `<1KB` 聚合摘要（`limit=0`），主包保持 `101KB`（gzip `27.9KB`）。

## 最近变更摘要（滚动保留最新 5 条）
- `6accde2`：统一锁定三栏顶栏高度为 `h-14`（`56px`）并校准红黄绿按钮垂直居中，默认超时上调至 15 分钟
- `2099583`：落地 P0 底座加固（进程组清理/严格失败判定、不可变拍板合同、重启对账、本机 Token 鉴权、Worktree 门禁、`⌘+Enter` 发送与 IME 防误触）
- `e515329`：落地 P1 升级（交叉互评与只读并行、真实 `git diff` 审查与自动返工闭环、模型/推理档位选择与 Codex `stdin`、`afterSeq` 回放、拆包瘦身）
- `5b0b59a`：落地 P2 升级（房间级 ACP 热会话池与 Codex `exec resume` 续聊、高危操作交互式权限审批卡、零污染步骤级 Git Checkpoints）
- 本次提交：在严守温暖明亮客厅风协调性与零性能妥协的前提下融入 Prism 参考亮点（按需懒加载 5-Tab 用量洞察与 53 周热力图看板、缓存波动诊断、GPU 合成层温润输入舱与四维状态条、代码块一键复制、欢迎页活跃轨迹卡，同时修复 Checkpoint 同秒 racy-git 缓存边界）并重新打包更新 `/Applications/Agent Manager.app`。
