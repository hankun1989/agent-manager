# Agent Manager (AM)

**本地多 CLI Agent 动态协商工作群** —— 100% 纯本机 CLI / ACP 驱动，零 API 计费依赖。

## 核心特点

- **纯本机 CLI / ACP 驱动**：直接复用你电脑里已登录订阅的 Codex、Antigravity、Muse、Grok、Claude Code 等 CLI 工具，拒绝昂贵 API 账单。
- **动态 CLI 成员管理**：自动扫描本机 CLI、随时新增自定义 CLI 入口，不用的工具一键隐藏或彻底删除；内置「AI 帮配 AI」规范（见 `docs/ADAPTER_SPEC.md`）。
- **工作群动态协商分工**：按不同任务随时拉人进群 → 成员基于各自能力画像自主协商角色与流程 → 人类拍板批准/拖拽微调 → 按角色持麦分阶段交付。
- **Web 先行 → 无缝桌面化**：Monorepo 前后端分离，Phase 1 本地 Web 跑通闭环，后续零改造套 Electron 桌面壳。

## 本地开发与启动

```bash
npm install
npm run dev
```

启动后访问前端工作台：`http://localhost:5173`（后端守护服务默认运行在 `http://127.0.0.1:4310`）。
