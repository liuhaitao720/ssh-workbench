# SSH Workbench v2.5.0 发布说明

2026-12-04 · 分支 `main`

本次版本正式接入第三个命令行 Agent（Antigravity CLI / `agy`），并完成设置中心的结构修复、无障碍增强与模块化拆分。

## 1. Antigravity CLI（`agy`）接入（三 Agent CLI 并列）

- **适配器与注册表**：新增 `agyAdapter`，与 `claudeAdapter`、`codebuddyAdapter` 并列注册；新建任务支持在 Claude Code / CodeBuddy / Antigravity 之间选择，左侧任务树、Tab 栏与设置中心提供对应标识与摘要。
- **会话与环境隔离**：`agy` 按 `--project <任务ID>` 隔离会话、恢复使用 `-c`，不写入 Claude hooks 或注入 `ANTHROPIC_*` 环境变量。
- **受控探测与设置页**：`CliRunner` 新增 `agy --version` / `agy usage` 只读探测缝（拒绝其余子命令与元字符）；设置中心「Agent CLI」页新增 Antigravity 标签与安装/登录状态探测，并修复未安装时非 0 退出误判已登录、左栏 Agent 摘要未覆盖 `agy` 的问题。

## 2. 设置中心审查修复与模块化拆分

- **模块化架构**：将 `SettingsDialog.tsx` 的通用、模型服务、CLI、代理、通知、关于与共用弹窗原语拆分为 `src/renderer/src/components/settings/*`，同时完整保留分组导航、三 Agent CLI 配置及内置使用帮助弹窗。
- **行为与竞态修复**：
  - 修复本地代理状态轮询条件错写为 `providers` 导致在「代理」页不轮询的缺陷；
  - `RemoteProxyPanel` 支持跟随顶部作用域 `cid` 切换，并加入 `alive` 竞态保护与纯 SSH 连接过滤；
  - 设置加载与通知配置加载补全 `alive` 清理，避免快速切换作用域时旧请求覆写当前状态；
  - 下载目录输入改为 300ms 防抖保存并在失焦时立即刷盘。
- **无障碍与交互增强**：
  - 模型服务、CLI 安装、应用升级、连接删除、Skill 移除及 CodeBuddy 退出登录全部改用 `SettingsConfirmModal`（`ConfirmDialog`），不再调用原生 `window.confirm`；
  - API Key 与 SSH 密码/口令支持显示/隐藏切换（`PasswordInput`）；
  - 终端字号新增步进按钮（减小/增大字号）；
  - Webhook 通知页新增未保存状态提示；
  - 连接表单校验失败自动聚焦出错字段并附加 `aria-invalid` / `role="alert"`；
  - 作用域条支持方向键 / `Home` / `End` 键盘导航，左栏导航补齐图标，修复 `.provider-fmt.openai` 类名拼写及浅色主题对比度；
  - 设置中心视觉精简与布局统一：对齐顶栏关闭按钮、读屏播报转视觉隐藏、收敛设置弹窗自适应高度与首屏卡片/导航间距以消除本机打开「通用」页的冗余滚动条、统一 `--bg-panel` 卡片层次与单栏阅读宽度、通知事件/桌面提醒双列网格排布、Antigravity 标签双卡分块；
  - 版本显示同步与帮助 Markdown 渲染：同步左上角侧栏与「关于」页版本号为 `2.5.0`（测试校验与 `package.json` 一致）；「关于 → 使用帮助」新增 `MarkdownView` 组件按结构化 Markdown 排版渲染标题、列表、代码块、引用块、表格与安全链接，取代原始文本预览；
  - 文件浮窗与文件传输浮窗重构：`.xfer-pop` 加宽至 `440px` 并采用四列等齐栅格（扩大文件名可用空间、消除非活动行列错位），展示精确字节进度与错误原因，统一主题令牌与 SVG 图标/完整 `aria-label`；`.term-files-pop` 补齐相对子目录标示、外部点击收起、显式关闭与「详情」入口，并通过 `pushEscape` 栈保障并排浮窗逐层退出；
  - 本机终端标签栏、尺寸自适应与交互补齐：修复 `TabBar` 选中/滚动计算遗漏 `activeTermLocalId` 的问题，打开本机终端时标签激活与连接状态胶囊同步切到目标项目与目录；修复 `.term-local-host` 宽高链路缺失导致本机终端显示偏小且不随窗口变化的布局缺陷；补全 `jumpToTab` 本机终端分支及互斥清理；为 `TermHost` 补齐右键快速粘贴 / 智能复制、Shift+右键完整菜单（复制/粘贴/全选/清屏）、粘贴/复制快捷键、`Ctrl+=`/`-` 与滚轮缩放、WebLinks 与全局字体同步。

## 验证

- `npm run typecheck` 通过（`tsconfig.node.json`、`tsconfig.web.json`、`server/tsconfig.json`）。
- 渲染层全量测试 `npx vitest run --project renderer` 43 个测试文件全部通过（788 项测试，含新增设置中心回归、键盘导航、3 Agent 摘要、`agy` 探测、Markdown 渲染、文件/传输浮窗及本机终端布局自适应/交互/标签联动回归用例）。
- 主进程 Agent 适配器单测（`claude.test.ts`、`agy.test.ts`）通过。
- cwb-server 保持 0.2.2。
