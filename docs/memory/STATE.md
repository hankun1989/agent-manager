---
last_updated_at: 2026-11-30T20:15:30+08:00
last_updated_by: antigravity
last_synced_commit: 3e4e098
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
- **核心协作与 AI 能力**：Codex + Antigravity ACP 满血原生精确用量（含缓存拆分）、4 阶段并行动态协商与拍板卡片、全窗口拖放文件/照片/表格/文件夹 + 零拷贝路径引用、Git Worktree 隔离合并、跨任务长期记忆、定时例行任务。

## 最近变更摘要
- `f2a2986`：全窗口拖放 + 零拷贝路径引用 + Antigravity ACP `cachedReadTokens` 精确用量（9/9 测试通过）
- `9daf1c0`：定制女儿小宇航员高清 Logo 全端装配
- `d97236d`：完成零臃肿 macOS ARM64 独立打包链路与 MIT `LICENSE`。
- `3e4e098`：按 Apple HIG 规范生成圆角超椭圆 + 细腻投影图标并安装启动 `/Applications/Agent Manager.app`。
- 本次提交：修复 `api.ts` 对空体 `DELETE/POST` 误带 `Content-Type: application/json` 导致 Fastify v5 拒绝（删除任务群/成员/暂停/测试失效）的根因 Bug，移除左上角多余副标题，重打并更新 `/Applications/Agent Manager.app`。
