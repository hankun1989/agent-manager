---
last_updated_at: 2026-11-30T22:33:00+08:00
last_updated_by: T3 Code (Antigravity)
last_synced_commit: e515329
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
- **三阶段取长补短架构成果（P0 + P1 + P2 已全部落地）**：
  - **P0 执行与安全底座**：独立进程组清理（修复 `child.killed` 与 `timer` TDZ Bug）与严格失败判定；不可变拍板合同；`stopping` 屏障与启动 `reconcileStaleRooms` 僵尸态对账；`AM_AUTH_TOKEN` 本机鉴权 + 仅限 localhost CORS + 路径穿越防线；Git Worktree 失败显式阻塞与合并前脏检查；例行任务 `00:xx` 修复与防重入；`Enter` 换行、`⌘+Enter` 发送 + 中文 IME 防误触。
  - **P1 深度协作与性能瘦身**：零开销工作区结构速览注入 + 第 1.5 轮「交叉互评」收敛 + 无冲突只读步骤自动 `Promise.all` 并行；真实 `git diff` 交叉审查 + `request_changes` 自动返工复审闭环；模型与推理强度调度（`low/medium/high/xhigh`）+ Codex 无感 `stdin` 防 `ARG_MAX`；`_seq` / `afterSeq` 增量事件游标回放；`ChatMessageItem` 隔离渲染 + 懒加载弹窗 + Vite 拆包使首屏主包从 `539KB` 降至 `88.5KB`（gzip `24.7KB`）。
  - **P2 长会话池、交互式权限卡与步骤级 Checkpoint 回滚**：
    - **房间级热会话复用**：`acp-driver.ts` 实现 `AcpSessionPool`（20m 空闲回收、Promise 互斥串行、删群/关服自动销毁），同房间跨轮次直接复用热 ACP 进程与 `sessionId`；Codex 同工作区同权限自动记录 `thread_id` 并通过 `codex exec resume` 续聊（过期无感降级新会话）。
    - **高危操作交互式审批卡**：识别破坏性命令与工作区外路径访问，挂起 ACP `session/request_permission` 并在群聊弹出《请求敏感操作授权》卡片，由人类一键允许或拒绝后继续执行。
    - **步骤级 Git Checkpoints（`checkpoints.ts`）**：基于临时 `GIT_INDEX_FILE` + `git write-tree` + `refs/am/checkpoints/*` 零污染捕获开工基线与每步快照，右侧 Git 面板支持查看精确单步 Diff 与带自动备份的一键双向无损回滚。

## 最近变更摘要
- `4003be4`：实现左/中/右三窗口自由隐藏弹出与拖拽调宽，新增 `room:activity` 全链路实时工作进度反馈
- `6accde2`：统一锁定三栏顶栏高度为 `h-14`（`56px`）并校准红黄绿按钮垂直居中，默认超时上调至 15 分钟
- `2099583`：落地 P0 底座加固（进程组清理/严格失败判定、不可变拍板合同、重启对账、本机 Token 鉴权、Worktree 门禁、`⌘+Enter` 发送与 IME 防误触）
- `e515329`：落地 P1 升级（交叉互评与只读并行、真实 `git diff` 审查与自动返工闭环、模型/推理档位选择与 Codex `stdin`、`afterSeq` 回放、拆包瘦身至 82.6KB）
- 本次提交：落地 P2 升级（房间级 ACP 热会话池与 Codex `exec resume` 续聊、高危/跨区操作交互式权限审批卡、零污染步骤级 Git Checkpoints 单步 Diff 与一键无损时光回滚，全量 16 项测试通过）。
