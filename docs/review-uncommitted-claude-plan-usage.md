# 未提交代码评审报告（已复核并修复）

- 评审时间：2026-12-09；复核与修复：2026-12-09
- 评审对象：工作区未提交改动（`git diff` + 未跟踪文件），共 20 个文件
- 评审方式：静态阅读 + `typecheck` + 协议同步校验 + 测试
- 状态：4 项发现中 3 项已修复、1 项经复核维持现状；全部修复已通过测试验证（见「验证情况」）

## 1. 改动概述

本次改动把 CLI 用量胶囊从右上角 TabBar 移入任务终端条（`TaskTermStrip`），并为 Claude 新增「订阅/套餐余量」探测：

- 新增 `src/main/claude-plan-usage.ts`：探测 Claude 套餐 5h/周剩余用量与重置时间。
  - 本机：按 `~/.claude/settings.json` 的 `env` 分流——智谱 BigModel 网关（`open.bigmodel.cn`）查配额接口；官方订阅用 OAuth token 查 `api.anthropic.com/api/oauth/usage`；其他中转/无凭据返回 `unavailable`/`need-login`。
  - 远程：经 `execRemote` 在 VM 内执行 Node 脚本（`REMOTE_NODE_SCRIPT`），脚本内读凭据，输出仅脱敏窗口字段。
  - 60 秒缓存 + in-flight 去重，凭据不落盘、不进日志、不进 IPC 返回值。
- 类型/通道：`ClaudePlanUsageResult = AgyUsageResult & { plan?: string }`，新增 `IpcChannels.ClaudePlanUsageGet`、`CWBApi.claudePlanUsageGet`，并同步到 `server/src/shared/types.ts`。
- 渲染：删除 `TopUsageBadge.tsx` / `top-usage-badge.test.tsx` 及 `tabbar-shell.css` 中旧胶囊样式；新增 `TaskUsageBadge.tsx` 挂在 `TaskTermStrip.tsx` 的「文件」按钮之后。Claude 探测到套餐余量时展示双窗口仪表条，探测不到静默回退原有 token 展示。
- 测试：新增 `claude-plan-usage.test.ts`、`task-usage-badge.test.tsx`；更新 a11y 对比度用例、task-term-strip DOM 顺序断言、test-helpers mock、使用帮助文档。

## 2. 发现的问题与处置

### [高] 远程智谱网关配额探测必然失败 —— ✅ 已修复

- 位置：`src/main/claude-plan-usage.ts` `REMOTE_SCRIPT` 智谱分支
- 问题（复核确认，比原报告更重——非「几乎必然」而是 100% 必现）：原实现为 `fetch(...).then(...).catch(...); process.exit(0)`，`process.exit(0)` 在 fetch 发起后的同一同步批次执行，进程立即退出、异步回调永不运行、无任何 JSON 输出。上层取不到 `{` 抛 `bad remote output`，最终永远回退 token 展示。影响范围：远程 SSH 任务 + 智谱 BigModel 网关；本地探测不受影响。
- 为何原测试没发现：远程用例 mock 了 `execRemote` 直接返回 JSON，从不真实执行脚本。
- 修复：
  1. 删除该分支的 `process.exit(0)`，与官方分支一致，由事件循环在请求结束后自然退出；
  2. 将远程网关识别从 URL 子串匹配（`indexOf("open.bigmodel.cn")`）改为与本机 `parseClaudePlanSource` 一致的 hostname 精确匹配（`=== open.bigmodel.cn` 或 `endsWith(".open.bigmodel.cn")`）——子串匹配会把 URL 查询串/路径中含该域名的其他网关误判为智谱；
  3. 载荷抽出为导出的 `REMOTE_NODE_SCRIPT`（shell 包装 `REMOTE_SCRIPT` 由其组装），新增两类测试：结构回归断言（全脚本仅一处 `process.exit` 且必须紧跟 `needLogin` 同步输出之后、必须 hostname 匹配）与真实执行集成测试（隔离 HOME 下跑 `node -e REMOTE_NODE_SCRIPT`，覆盖 needLogin 短路与非智谱网关分流，不触网）。

### [中] OAuth 令牌读取顺序与注释相反 —— ✅ 已修复（对齐注释，保留实现）

- 位置：`src/main/claude-plan-usage.ts:120-125` 及模块头
- 问题：注释与模块头均写「`.credentials.json` 在前、macOS 钥匙串兜底」，实现却是 `(await readTokenFromMacKeychain()) ?? readTokenFromFile()`（钥匙串优先）。仅影响 macOS（非 darwin 钥匙串函数直接返回 null）。
- 处置：保留实现（claude CLI 在 macOS 本以钥匙串为准，钥匙串优先更符合实际），修正模块头与函数注释为「env 优先 → macOS 钥匙串 → `~/.claude/.credentials.json`」，并同步 `docs/使用帮助.md` 的令牌来源描述。

### [低] 文档旧位置表述未同步 —— ✅ 已修复

- 位置：`docs/使用帮助.md`
- 问题（复核修正：不止标题，共 4 处残留）：`:22` 标题「右上角用量胶囊」、`:24` 首句「右上角胶囊」、`:65`「查询右上角积分胶囊」、`:118`「右上角显示积分 —」，胶囊实际已移入任务终端条（`TaskTermStrip.tsx:620`）。
- 修复：标题改为「任务终端条用量胶囊」，其余 3 处改为「任务终端条上的用量胶囊」/「积分胶囊」/「用量胶囊」。

### [低] 英文错误串直接进入中文 tooltip —— ☑️ 复核修正归因，维持现状

- 位置：`src/renderer/src/components/TaskUsageBadge.tsx:370,425`
- 复核修正：这两处是**从已删除的 `TopUsageBadge` 迁移来的既有 agy/codebuddy 行为**；**新增的 claude 链路并不展示 error**（探测失败时静默回退 token 展示，`plan.data.error` 从未进入 UI 文案）。原报告「新增链路沿用」表述有误。
- 处置：对本 diff 属迁移的旧行为，不做 i18n 错误码映射（如需可作为后续独立优化）。

### [低]（复核新增）远程网关识别与本机口径不一致 —— ✅ 已随高危项一并修复

- 远程脚本原用 URL 子串匹配识别智谱网关，比本机 `parseClaudePlanSource` 的 hostname 精确匹配宽松，URL 查询串含 `open.bigmodel.cn` 时会误判。已统一为 hostname 匹配（见高危项修复 2）。

## 3. 不是问题的点（已复核核实）

- `server/src/shared/types.ts` 的新增是 `sync:protocol` 同步 `src/shared/types.ts` 的预期结果。`node tools/sync-protocol.mjs --check` 通过（3 文件 sha256 一致，无孤儿；修复后复跑仍通过）。
- 删除的 `TopUsageBadge` / 旧 CSS 类（`top-usage` 等）无残留引用（全仓 grep 确认，修复后复核仍为零残留）。
- 凭据处理符合红线：token 只用于一次请求，不进返回值/日志；测试断言 `JSON.stringify(res)` 不含 token。
- `parseExpiryMs` 同时处理秒/毫秒时间戳（`< 1e10` 判秒），官方 `resets_at`（秒）与智谱 `nextResetTime`（毫秒）都能正确解析。
- `claudePlanLevel` 与 `summarizeAgyGroup` 分级阈值一致（≤0 empty，≤20%/0.2 low）。
- `typecheck` 全量通过（修复后重跑通过）。

## 4. 验证情况（修复后实测）

| 项目 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过（修复前后各跑一次） |
| `node tools/sync-protocol.mjs --check` | 通过（修复前后各跑一次） |
| 目标测试（claude-plan-usage / task-usage-badge / task-term-strip / a11y） | 4 文件 72 用例全部通过（含新增 3 个：结构回归 1 + 真实执行 2） |
| `npm test` 全量 | 108 文件 = 97 通过 / 6 失败 / 5 跳过；1595 用例 = 1567 通过 / 15 失败 / 13 跳过，52s。6 个失败文件（server-installer、s5-remote、remote-assembly、cli-runner、codebuddy、deliverables）均为**与本次改动无关的环境依赖问题**（如 `server/node_modules/node-pty` 未安装），修复前基线与修复后结果一致，本次改动涉及的全部测试文件始终全绿 |

> 更正记录：原评审写「108 个测试文件全部失败、属 Vitest 5.0.5 环境问题、未能验证」，复核实测不成立——当前环境测试可正常运行且本次改动相关测试全部通过；该结论已按实测更正。

## 5. 本次修复清单

| 文件 | 改动 |
| --- | --- |
| `src/main/claude-plan-usage.ts` | 删除智谱分支同步 `process.exit(0)`；网关识别统一 hostname 匹配；载荷抽出为 `REMOTE_NODE_SCRIPT`；模块头与 `readClaudeOAuthToken` 注释对齐实现（钥匙串优先） |
| `src/main/claude-plan-usage.test.ts` | 新增 `REMOTE_NODE_SCRIPT` 结构回归断言 + 隔离 HOME 真实执行测试 ×2 |
| `docs/使用帮助.md` | 标题及 3 处正文旧位置表述改为「任务终端条」；令牌读取顺序描述对齐实现 |
