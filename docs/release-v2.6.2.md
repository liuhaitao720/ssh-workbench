# SSH Workbench v2.6.2 发布说明

2026-12-08 · 分支 `main`

## 主要变更

- **技能 × Agent 安装矩阵按软件预置 CLI 动态适配**：设置中心「Skills」根据当前作用域在软件内配置的预置 Agent 档案（`listPresets`）动态决定涉及的 CLI 引擎（`claude` / `codebuddy` / `agy`）；仅配置 1 个 CLI 时隐藏同步矩阵与目标选择器、仅保留技能列表；配置 ≥ 2 个 CLI 时展示对应矩阵与「一键同步」。
- **接入 Antigravity CLI（`agy`）默认 Skills**：支持读写 `agy` 默认 Skills 目录（本机用户级 `~/.agents/skills`、项目级 `.agents/skills`、远程 `~/.agents/skills`），并统一本机与远程的导入、复制及回收站归属校验路由。
