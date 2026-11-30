---
last_updated_at: 2026-11-30T21:33:00+08:00
last_updated_by: antigravity
last_synced_commit: 6accde2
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
  - `apps/desktop/src/main.mjs`：内置 macOS 原生中文化菜单、`trafficLightPosition: { x: 15, y: 20 }` 垂直居中对齐 `56px` 统一顶栏、自动探测空闲端口（默认 4318 起）、Node >= 22 版本校验、启动随机 `AM_AUTH_TOKEN` 会话令牌与退出 `SIGTERM/SIGKILL` 清理，以及默认工作目录不落成 `~`。
- **核心协作、安全与界面能力**：
  - **P0 执行与安全底座（已落地）**：驱动层独立进程组清理（修复 `child.killed` 与 `timer` TDZ Bug）与非零退出/协议错误严格失败判定；不可变拍板合同（封闭公开 `autoApprove`、校验方案版本与写权限、成员移除自动撤销失效拍板）；`stopping` 停止屏障与重启僵尸态自动对账；本机控制面 `AM_AUTH_TOKEN` + 仅限 localhost CORS + 路径穿越防线；Git Worktree 失败显式阻塞与合并前主区脏检查；例行任务 `00:xx` 修复与防重入。
  - **输入与状态一致性（已落地）**：聊天输入框改为 `Enter` 换行、`⌘+Enter / Ctrl+Enter` 发送并补齐中文 IME `isComposing` 防误触；发送失败保留草稿；WS 断线重连自动补拉快照；防快切房间串台；`PlanApprovalCard` 编辑草稿防覆盖；智能贴底滚动。
  - **视觉与三栏规范**：三栏顶栏锁定 `h-14` (`56px`) 与同色边框 `#E6DBCD`，支持 `⌘B` / `⌘M` / `⌘J` 显隐与拖拽调宽；全链路 `room:activity` 实时反馈；Grok 切为原生 `--output-format streaming-json` 流式解析。

## 待推进路线（已对齐）
- **P1**：协商增加快速互评与按需只读探查、审查自动注入 `git diff` 与 `通过/请求修改/阻塞` 返工闭环、步骤依赖与只读并行、Codex 切 `stdin` + 模型/推理档位选择、事件序号游标同步、`App.tsx` 拆分与 Vite 按需拆包瘦身。
- **P2**：ACP / Codex `app-server` 持久会话池、高危操作交互式审批卡、步骤级 Git Checkpoint 回滚。

## 最近变更摘要
- `32217db`：修复 `api.ts` 空体 `DELETE/POST` 误带 `Content-Type: application/json` Bug，移除侧边栏副标题
- `a913a4e`：新增任务群成员动态进退、四态 CLI 真实可用性徽标与「一键全员实测」
- `4003be4`：实现左/中/右三窗口自由隐藏弹出（含快捷键）与拖拽调宽，新增 `room:activity` 全链路实时工作进度反馈
- `6accde2`：统一锁定左/中/右三栏顶栏高度为 `h-14`（`56px`）并校准红黄绿按钮垂直居中，默认超时上调至 15 分钟
- 本次提交：落地 P0 底座加固（进程组清理/TDZ/严格失败判定、不可变拍板合同、重启僵尸态对账、`AM_AUTH_TOKEN` 本机鉴权与路径穿越防线、Worktree 门禁、午夜定时修复、Grok streaming-json 流式解析）与前端 `⌘+Enter` 发送 + IME 防误触及状态一致性修复；新增 P0 回归测试（全量 13 项测试通过）。
