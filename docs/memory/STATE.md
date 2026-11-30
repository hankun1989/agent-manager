---
last_updated_at: 2026-11-30T21:11:00+08:00
last_updated_by: antigravity
last_synced_commit: 4003be4
branch: main
---

# Agent Manager (AM) — 项目共享记忆

## 当前目标
打造 100% 纯本机 CLI / ACP 驱动（零 API 成本）、温暖明亮家庭客厅风的 **macOS 原生桌面应用**（`Agent Manager.app` + `.dmg`），用户自用打磨后开源发布到 GitHub（MIT）。

## 关键能力与架构现状
- **项目目录**：`/Users/hankun/.gemini/antigravity/scratch/agent-manager`
- **已验证通过的 macOS 桌面端打包链路**：
  - `apps/desktop/scripts/stage-bundle.mjs`：用 `esbuild` 将 `@am/server` + `@am/drivers` + `@am/shared` + Fastify 打成零依赖单文件 `bundle/server.cjs`（2.5MB），复制 `apps/web/dist` 到 `bundle/web/`。
  - `apps/desktop/scripts/package-mac.mjs`：零臃肿第三方构建器依赖，纯 Node 生成标准苹果 `.icns` 图标（内置女儿定制小宇航员 Logo）→ `ditto` 封装 `Agent Manager.app` → `PlistBuddy` 注入品牌信息 → `codesign --deep --sign -` 完成 Apple Silicon 签名 → `hdiutil` 生成 `Agent-Manager-0.2.0-arm64.dmg`。
  - `apps/desktop/src/main.mjs`：内置 macOS 原生中文化菜单（保证 `Cmd+C/V/A/Z` 可用）、`trafficLightPosition: { x: 15, y: 20 }` 垂直居中对齐 `56px` 统一顶栏、自动探测空闲端口（默认 4318 起）、补全 GUI 启动时的 `PATH`、以及原生文件夹选择与拖放零拷贝绝对路径 IPC。
- **核心协作与界面能力**：
  - **三栏像素级齐平顶栏 + 自由显隐与拖拽调宽**：左/中/右三栏顶栏统一锁定 `h-14` (`56px`) 与同色边框 `#E6DBCD`，横线一气呵成不断裂；支持 `⌘B` / `⌘M` / `⌘J` 独立显隐与鼠标拖拽调宽。
  - **全链路实时工作状态反馈（`room:activity`）**：支持消息气泡脉冲、实时计时、思考/命令单行动态预览、多轮工具续写尾条、底部全局实况进度条与右侧成员/步骤流动进度条；单步默认超时提升至 15 分钟以适配深度任务。
  - **AI 协作闭环**：Codex + Antigravity ACP 原生精确用量、4 阶段并行动态协商、群成员随时动态进退、四态真实连通性自检与 Grok PTY 登录态识别、全窗口拖放与零拷贝路径引用、Git Worktree 隔离合并、长期记忆与例行任务。

## 最近变更摘要
- `3e4e098`：按 Apple HIG 规范生成圆角超椭圆 + 细腻投影图标并安装启动 `/Applications/Agent Manager.app`
- `32217db`：修复 `api.ts` 空体 `DELETE/POST` 误带 `Content-Type: application/json` Bug，移除侧边栏副标题
- `a913a4e`：新增任务群成员动态进退、四态 CLI 真实可用性徽标与「一键全员实测」、Grok PTY 授权状态识别
- `4003be4`：实现左/中/右三窗口自由隐藏弹出（含快捷键）与鼠标拖拽调宽，新增 `room:activity` 全链路实时工作进度反馈
- 本次提交：统一锁定左/中/右三栏顶栏高度为 `h-14`（`56px`）并校准 macOS 红黄绿窗口按钮垂直居中坐标，消除三栏顶部横线错位断裂；将深度执行默认超时由 5 分钟上调至 15 分钟。
