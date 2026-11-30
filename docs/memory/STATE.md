---
last_updated_at: 2026-11-30T22:05:30+08:00
last_updated_by: antigravity
last_synced_commit: 2099583
branch: main
---

# Agent Manager (AM) — 项目共享记忆

## 当前目标
打造 100% 纯本机 CLI / ACP 驱动（零 API 成本）、温暖明亮家庭客厅风的 **macOS 原生桌面应用**（`Agent Manager.app` + `.dmg`），用户自用打磨后开源发布到 GitHub（MIT）。

## 关键能力与架构现状
- **项目目录**：`/Users/hankun/.gemini/antigravity/scratch/agent-manager`
- **已验证通过的 macOS 桌面端打包链路**：
  - `apps/desktop/scripts/stage-bundle.mjs`：用 `esbuild` 将 `@am/server` + `@am/drivers` + `@am/shared` + Fastify 打成零依赖单文件 `bundle/server.cjs`（2.5MB），复制 `apps/web/dist` 到 `bundle/web/`。
  - `apps/desktop/scripts/package-mac.mjs`：纯 Node 生成标准苹果 `.icns` 图标（内置女儿定制小宇航员 Logo）→ `ditto` 封装 `Agent Manager.app` → `PlistBuddy` 注入品牌信息 → `codesign --deep --sign -` 完成 Apple Silicon 签名 → `hdiutil` 生成 `Agent-Manager-0.2.0-arm64.dmg`。
  - `apps/desktop/src/main.mjs`：内置 macOS 原生中文化菜单、`trafficLightPosition: { x: 15, y: 20 }` 垂直居中对齐 `56px` 统一顶栏、自动探测空闲端口（默认 4318 起）、Node >= 22 版本校验、启动随机 `AM_AUTH_TOKEN` 会话令牌与退出 `SIGTERM/SIGKILL` 清理，默认工作目录不落成 `~`。
- **核心协作、安全与界面能力**：
  - **P0 执行与安全底座（已落地）**：独立进程组清理（修复 `child.killed` 与 `timer` TDZ Bug）与严格失败判定；不可变拍板合同；`stopping` 停止屏障与启动 `reconcileStaleRooms` 僵尸态自动对账；`AM_AUTH_TOKEN` 本机鉴权 + 仅限 localhost CORS + 路径穿越防线；Git Worktree 失败显式阻塞与合并前主区脏检查；例行任务 `00:xx` 修复与防重入。
  - **P1 深度协作与性能跃升（已落地）**：
    - **真互评协商与只读并行**：协商自动注入零开销工作区顶层结构速览，新增第 1.5 轮「交叉互评」校准职责边界并展示 `consensusNotes`；支持步骤级 `writeAccess` 与 `dependsOnOrders`，无冲突的连续只读步骤自动 `Promise.all` 并行推进。
    - **真实 Diff 审查与自动返工闭环**：审查自动注入工作区真实 `git diff` 摘要，解析结构化裁决（`pass / request_changes / blocked`），`request_changes` 自动触发最多 1 次针对性返工修复与复审，超限或 `blocked` 安全暂停交由人类拍板。
    - **模型与推理强度调度 + Codex `stdin`**：成员与任务群支持指定模型 ID 及推理强度（`low/medium/high/xhigh`，协商自动低延迟、执行/审查拉升推理）；Codex 自动无感走 `stdin` 彻底消除长上下文 `ARG_MAX` 报错。
    - **事件游标回放与前端瘦身**：`EventHub` 新增单调 `_seq` 与 `/api/events?afterSeq` 环形缓冲增量回放；抽离 `React.memo` 化的 `ChatMessageItem` 隔离流式重渲染，懒加载弹窗 + Vite 拆包使首屏主包从 `539KB` 降至 `82.6KB`（gzip `23.1KB`）。
  - **输入与视觉规范**：`Enter` 换行、`⌘+Enter` 发送 + 中文 IME 防误触；三栏顶栏锁定 `h-14` (`56px`) 与同色边框 `#E6DBCD`，支持 `⌘B`/`⌘M`/`⌘J` 显隐与拖拽调宽。

## 待推进路线
- **P2（后续演进）**：ACP / Codex `app-server` 房间内持久会话池复用、高危操作交互式权限审批卡、步骤级 Git Checkpoint 快照与单步回滚。

## 最近变更摘要
- `a913a4e`：新增任务群成员动态进退、四态 CLI 真实可用性徽标与「一键全员实测」
- `4003be4`：实现左/中/右三窗口自由隐藏弹出（含快捷键）与拖拽调宽，新增 `room:activity` 全链路实时工作进度反馈
- `6accde2`：统一锁定左/中/右三栏顶栏高度为 `h-14`（`56px`）并校准红黄绿按钮垂直居中，默认超时上调至 15 分钟
- `2099583`：落地 P0 底座加固（进程组清理/严格失败判定、不可变拍板合同、重启对账、本机 Token 鉴权、Worktree 门禁、`⌘+Enter` 发送与 IME 防误触）
- 本次提交：落地 P1 升级（工作区结构注入 + 第 1.5 轮交叉互评 + 只读步骤并行、真实 `git diff` 审查与 `request_changes` 自动返工闭环、模型/推理档位选择与 Codex 无感 `stdin`、`afterSeq` 增量事件回放、`ChatMessageItem` 隔离渲染与 Vite 拆包瘦身至 82.6KB），并更新 `/Applications/Agent Manager.app`。
