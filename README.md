# Agent Manager (AM)

**本地多 CLI Agent 动态协商工作群** —— 100% 纯本机 CLI / ACP 驱动，零 API 计费依赖。

## 核心特点

- **纯本机 CLI / ACP 驱动**：直接复用你电脑里已登录订阅的 Codex、Antigravity (`agy_acp_server.par`)、Muse、Grok、Claude Code 等 CLI 工具，拒绝昂贵 API 账单。
- **动态 CLI 成员管理**：自动扫描本机 CLI、随时新增自定义 CLI 入口、一键隐藏或彻底删除；内置「AI 帮配 AI」向导与 `docs/ADAPTER_SPEC.md` 规范。
- **动态角色协商 + 人类拍板门禁**：按不同任务随时拉人进群 → 成员基于能力画像自主协商角色与流程 → 你在可视化卡片上直接改角/拍板 → 按角色持麦分步交付与自动交叉审查。
- **Git Worktree 隔离与一键合并**：支持为任务群自动切出独立 Git Worktree 分支，右侧实时预览 Diff，一键提交并合并回主分支。
- **跨任务长期记忆库**：支持手动维护置顶记忆，任务完结自动沉淀复盘结论，新任务群自动注入项目经验。
- **定时例行任务 (Routines)**：按每日定点或分钟间隔自动拉群，支持“待你拍板”或“自动执行（只读巡检）”两种策略。
- **CLI 用量透明统计**：每次调用自动提取 CLI 原生精确 Token（不支持时标注字符估算），记录调用轮数与耗时，任务结束自动播报《CLI 用量统计报告》。
- **本地 Web + Electron 桌面端**：一套前端代码 100% 复用，支持浏览器本地开发与 Electron 桌面壳运行。

## 启动方式

```bash
# 1. 本地 Web 开发模式（后端 4310 + 前端 5173）
npm run dev

# 2. 编译全量产物 + 运行全部测试
npm run build
npm test

# 3. 启动 Electron 桌面端（首次需在项目根目录运行 npm install 下载 Electron 运行时）
npm run desktop
```
