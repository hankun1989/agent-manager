# Agent Manager (AM)

**本地多 CLI Agent 动态协商工作群** —— 100% 纯本机 CLI / ACP 驱动，零 API 计费依赖，温暖明亮家庭客厅风 macOS 桌面应用。

## 核心特点

- **纯本机 CLI / ACP 驱动**：直接复用电脑里已登录订阅的 **Codex、Antigravity (`agy_acp_server.par`)、Muse、Grok、Claude Code** 等 CLI 工具，零 API 账单。
- **动态 CLI 成员管理**：自动扫描本机 CLI、随时新增自定义 CLI 入口、一键隐藏或彻底删除；内置「AI 帮配 AI」向导与 [docs/ADAPTER_SPEC.md](docs/ADAPTER_SPEC.md)。
- **动态角色协商 + 人类拍板门禁**：按不同任务随时拉人进群 → 成员并行自荐协商角色与流程 → 你在可视化卡片上直接改角/拍板 → 持麦分步交付与自动交叉审查。
- **全窗口拖放 + 零拷贝本机路径引用**：支持直接拖入文件、照片、表格（CSV/XLSX）、文件夹，`Cmd+V` 粘贴截图，以及零拷贝引用本机绝对路径（Electron 桌面端拖入自动走原生零拷贝路径引用）。
- **Git Worktree 隔离与一键合并**：按任务群切出独立分支，右侧彩色 Diff 预览，一键提交并合并回主分支。
- **跨任务长期记忆 & 定时例行任务**：自动注入工作区记忆、完结自动沉淀复盘；支持每日定点或间隔拉群巡检。
- **原生精确 CLI 用量统计**：自动提取 Codex JSONL 与 Antigravity ACP 原生 Token 及缓存命中，任务结束自动播报《CLI 用量统计报告》。

## 本地开发与 macOS 打包

```bash
# 1. 安装依赖（国内网络建议附带 Electron 镜像环境变量）
ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" ELECTRON_CUSTOM_DIR="{{ version }}" npm install

# 2. 本地 Web 开发模式（后端 4310 + 前端 5173）
npm run dev

# 3. 打包独立 macOS Apple Silicon 桌面应用（输出 Agent Manager.app 与 .dmg）
npm run package:mac

# 4. 运行全量单元测试与端到端测试
npm test
```

打包产物位于：`apps/desktop/release/Agent Manager.app` 与 `apps/desktop/release/Agent-Manager-0.2.0-arm64.dmg`。

## 开源协议

[MIT License](LICENSE)
