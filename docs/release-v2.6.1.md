# SSH Workbench v2.6.1 发布说明

2026-12-08 · 分支 `main`

## 主要变更

- **预置 Agent 档案与新建任务入口**：设置中心新增「预置 Agent」（档案编辑 + CLI 环境、账号与全局治理），本机与远程各自独立保存；Claude 档案支持「使用 cc-switch 配置」（只读跟随 `~/.claude/settings.json`）或「自定义网关」。新建任务可直接点选预置 Agent 卡片并选择模型与权限模式。
- **Antigravity CLI（`agy`）用量统计与离线压缩**：支持从 `history.jsonl` / `transcript.jsonl` 解析 `agy` 会话 Token 用量（本机与远程均纳入上下文占用统计与 Token 治理，默认 1M 窗口），任务离线时支持触发 `agy conversations compact -y` 原生压缩。
- **修复 Claude CLI 右键连续粘贴两次**：在捕获阶段拦截开启 SGR 鼠标上报 TUI 的右键按放序列（仅当 `mouseTrackingMode !== 'none'`），避免 Claude Code 自身右键处理与工作台 `onContextMenu` 重复粘贴，同时限定点击移位仅响应左键；覆盖任务终端、本机终端与 SSH 控制台。
- **Windows 文字错乱规避与浅色主题同步**：Windows 默认启用 `disable-gpu-compositing` 规避旧显卡驱动下的合成缓存损坏（支持 `CWB_GPU_FIX=full|0` 排查）；浅色模式实时同步原生标题栏与输入法候选框主题，并重调浅色终端 16 色 ANSI 调色板与对比度。
- **使用帮助同步**：更新 `docs/使用帮助.md`（预置 Agent、新设置路径、`agy` 用量治理、GPU 修复说明与终端复制/粘贴操作速查）。
