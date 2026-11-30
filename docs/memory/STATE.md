---
last_updated_at: 2026-11-30T20:38:00+08:00
last_updated_by: antigravity
last_synced_commit: 32217db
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
  - `apps/desktop/src/main.mjs`：内置 macOS 原生中文化菜单（保证 `Cmd+C/V/A/Z` 可用）、沉浸式无框标题栏拖拽、自动探测空闲端口（默认 4318 起）、补全 GUI 启动时的 `PATH`、以及原生文件夹选择与拖放零拷贝绝对路径 IPC。
- **核心协作与 AI 能力**：Codex + Antigravity ACP 满血原生精确用量（含缓存拆分）、4 阶段并行动态协商与拍板卡片、任务群成员随时动态拉入/移出（`PATCH /api/rooms/:id/members`）、四态真实连通性自检徽标与 Grok PTY 登录态识别、全窗口拖放文件/照片/表格/文件夹 + 零拷贝路径引用、Git Worktree 隔离合并、跨任务长期记忆、定时例行任务。

## 最近变更摘要
- `9daf1c0`：定制女儿小宇航员高清 Logo 全端装配
- `d97236d`：完成零臃肿 macOS ARM64 独立打包链路与 MIT `LICENSE`
- `3e4e098`：按 Apple HIG 规范生成圆角超椭圆 + 细腻投影图标并安装启动 `/Applications/Agent Manager.app`
- `32217db`：修复 `api.ts` 空体 `DELETE/POST` 误带 `Content-Type: application/json` Bug，移除侧边栏副标题
- 本次提交：新增任务群成员动态进退（左下角/聊天栏/右栏一键拉入或退出）、四态 CLI 真实可用性徽标与「一键全员实测」、Grok PTY 授权状态识别及 Muse/Grok 友好登录指引，并更新 `/Applications/Agent Manager.app`。
