# Agent Manager (AM)

**本地多 CLI Agent 动态协商工作群** —— 100% 纯本机 CLI / ACP 驱动、零付费 API 账单，纯净日光白 + 跟随系统自适应石墨深色的跨平台桌面应用（支持 **macOS Apple Silicon** 与 **Windows 10/11 x64**）。

> **核心理念**：不是把多个 AI 各自关在孤立终端里盲跑，而是把你电脑里已登录订阅的 **Codex、Antigravity、Grok、Claude Code、Muse** 等 CLI 成员请进同一个协作群——先面对面讨论方案、交叉互评收敛，由你点头拍板后再按角色持麦接力交付与互相 Review。

---

## 核心特性

### 1. 100% 本机 CLI / ACP 驱动，零额外 API 费用
- 直接复用本机已登录订阅的命令行与 ACP 智能体（Codex CLI、Antigravity `agy_acp_server.par`、Grok、Claude Code、Gemini、Muse 等），绝不中转、不额外收 API 费用。
- **动态花名册与「AI 帮配 AI」**：自动扫描本机可用 CLI、支持随时隐藏/删除或通过 YAML 与 AI 向导接入任意新 CLI 工具（详见 [docs/ADAPTER_SPEC.md](docs/ADAPTER_SPEC.md)）。
- **三层本机模型发现与覆盖**：零 API 自动探测各 CLI/ACP 本地模型目录，支持「花名册默认 → 房间成员覆盖 → 拍板单步覆盖 + `@成员` 单条临时切模」。

### 2. 动态角色协商 × 人类拍板门禁 × 后续直聊交付
- **第 1 轮自荐 + 第 1.5 轮交叉互评**：建群发布目标后，成员在只读安全模式下各自评估代码库、认领角色并互评校准，由主持人收敛成一份结构化《立项拍板书页》。
- **可视化拍板合同**：你可在拍板卡片上直接调整成员角色、增删步骤、切换写权限与单步模型，或输入意见要求重议；拍板后只读步骤自动并行，修改类步骤按序串行并自动触发真实 `git diff` 交叉审查与返工闭环。
- **一次分工，后续直聊**：方案拍板后，直接发话或 `@成员` 即可继续干活，无需每次重复协商。

### 3. 工程安全底座：Git Worktree、单步 Checkpoints 与敏感授权卡
- **Git Worktree 隔离与一键合并**：支持为任务群切出独立分支与工作树，右栏实时查看彩色 Diff 并一键合并回主分支。
- **零污染单步 Checkpoints 与无损时光回滚**：每步执行自动捕获独立快照，支持单步 Diff 审阅与双向无损回滚（回滚前自动保留备份快照）。
- **交互式敏感操作授权卡**：ACP 会话触发高危命令或工作区外路径访问时暂停并弹出审批卡片，由你决定允许或拒绝。

### 4. 跨 CLI 零拷贝技能库（Skills）与跨工具共享记忆
- **零拷贝共享 Skills**：自动聚合项目 `.agents/skills`、`~/.agents/skills`、`~/.codex/skills`、`~/.claude/skills` 与 `~/.am/skills`，支持建群常驻挂载与输入 `$skill-slug` 单条点名，按阶段将 SOP 统一注入全员。
- **跨工具记忆互通 + 无痕开关**：默认自动读写 Git 仓库唯一的 `docs/memory/STATE.md`，与 T3 Code / Codex / Antigravity 保持上下文互通；同时支持在建群或群底栏一键切换「不同步记忆（无痕模式）」，字节级保护 `STATE.md` 不被改动。

### 5. 原生 macOS 质感与全屏光学用量洞察
- **双态自适应视觉**：默认跟随 macOS 系统外观在纯净日光白（`#FFFFFF`）与原生石墨深色（`#131417`）间无缝切换，支持三栏自由收折拖拽（全容器查询自适应）与关闭窗口常驻隐藏秒开。
- **全屏用量洞察看板（`⌘U`）**：自动提取 Codex / Antigravity / Grok 原生精确 Token 与缓存读数据，提供 53 周活跃热力图、吞吐速率与缓存骤降/未命中诊断。
- **全窗口拖放 & 零拷贝路径引用**：支持拖放文件/截图/表格/文件夹、`⌘V` 粘贴图片，以及直接零拷贝引用本机路径。

---

## 与 T3 Code / Orca 的定位与搭配建议

三款工具均围绕「复用本机订阅驱动多 Agent 编程」展开，但各自强项非常互补，非常适合组合使用：

| 工具 | 核心强项 | 最适合的场景 |
|---|---|---|
| **[T3 Code](https://github.com/pingdotgg/t3code)** | 轻量极速的单主控编排线程、多供应商随时切换与子代理委派、内置浏览器/模拟器预览、PR 监控与定时/Webhook 自动化 | 日常高频主线开发、Web/移动端可视化联调、PR 自动化盯梢与单主控调度多个专才 |
| **[Orca](https://github.com/stablyai/orca)** | 工业级 Worktree 并发舰队、一题多发对比择优（Fan-Out & Compare）、WebGL 持久化分屏终端、Design Mode 页面点选与移动伴侣端 | 同时并行推进多条独立需求/Issue、对比不同模型完整实现、重终端或跨设备远程巡检 |
| **Agent Manager (AM)** | **同一工作群内多款本地 CLI 面对面协商分工 + 交叉互评 + 拍板后接力交付与互审**，配合跨 CLI 统一 Skills SOP 与单步 Checkpoints 时光回滚 | 需要“架构师 + 工程师 + 挑刺审查员”多模型群策群力、先定方案再开工的复杂拆解与严谨交付任务 |

---

## 下载安装（macOS & Windows）

前往本仓库右侧 **[Releases](https://github.com/hankun1989/agent-manager/releases)** 页面直接下载开箱即用安装包（均内置 Node 22 运行时，无需额外安装 Node.js）：

- **macOS (Apple Silicon arm64)**：下载 `Agent-Manager-0.2.2-arm64.dmg`，双击挂载后将 `Agent Manager.app` 拖入「应用程序」即可（如首次打开提示未知开发者，右键 → 打开即可放行）。
- **Windows 10/11 (x64 免安装绿色版)**：下载 `Agent-Manager-0.2.2-win-x64.zip`，完整解压到任意目录后双击 `Agent Manager.exe` 启动（如 SmartScreen 提醒，点「更多信息」→「仍要运行」）。

---

## 本地开发与双端打包

要求 **Node.js >= 22.5.0**（使用内置 `node:sqlite`，零原生 C++ 编译依赖）。

```bash
# 1. 安装依赖（国内网络建议配置 Electron 镜像）
ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" npm install

# 2. 启动本地 Web 开发模式（后端 4310 + 前端 5173）
npm run dev

# 3. 打包 macOS Apple Silicon 桌面应用（输出 Agent Manager.app 与 .dmg）
npm run package:mac

# 4. 打包 Windows x64 免安装绿色版（输出 Agent-Manager-0.2.2-win-x64.zip，支持在 macOS / Windows 上直接构建）
npm run package:win

# 5. 运行全量类型检查与自动化回归测试
npm run typecheck && npm test
```

打包产物输出至：`apps/desktop/release/Agent-Manager-0.2.2-arm64.dmg` 与 `apps/desktop/release/Agent-Manager-0.2.2-win-x64.zip`。

---

## 开源协议

[MIT License](LICENSE)
