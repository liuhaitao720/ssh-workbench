# A2A开发-1 token 分析与改造交接（2026-12-08）

给接手实现「agy 用量接入 + 自动压缩」的人（或代理）看的。本文件只记录**已核实的结论、数据与取证路径**，不改动代码。接手人先读第 1、3、4 节，第 6 节给出复现命令。

约定：不含真实邮箱、主机地址；`<项目根>` 指本仓库工作目录，`~` 指当前用户目录。会话 UUID 与任务 ID 为取证所需，予以保留。

## 1. 一句话结论

工作台看不到 agy 任务的 token 统计，是因为 agy 适配器把用量解析做成空实现；而 agy 自身会话里其实有完整的逐步骤 token 数据。把这些数据接进 token 治理器后，上下文占用达到阈值就能自动 `/compact`，从而压掉当前 84% 的缓存读取。

## 2. 任务与会话的对应关系（已核实）

| 项 | 值 |
|---|---|
| 任务名 | `A2A开发-1` |
| 工作台任务 ID / sessionId | `e8a61588-d41d-4f5c-975b-edb779e11284` |
| agentId | `agy`（Antigravity CLI） |
| projectId | `3b36c44d-e53c-41ae-963e-754813461c0a` |
| cwd | `<项目根>` |
| 创建时间 | 2026-12-08T02:04:53.680Z |
| 工作台状态 | `running`（实际已因配额耗尽中断，状态未回写） |

工作台侧任务记录来自 `~/AppData/Roaming/SSH Workbench/tasks.json`。

**agy 会话映射**：该任务启动的 agy conversation 为 `a1d38617-50c1-48b5-8085-b050c1b91d00`，其首步 `created_at = 2026-12-08T02:14:26Z`、workspace 为 `<项目根>`、首条用户输入即「多 Agent 协作版本升级 / 参考 a2a-coder skill 做任务编排」的需求，与任务创建时间（晚 9 分 33 秒）和主题吻合。agy 的 `history.jsonl` 中同一 prompt 的时间戳 `1796696066759` 换算正好是 `02:14:26Z`，紧随其后的 `/model` 记录携带 conversationId `a1d38617`。

该主会话派生出 3 个子 Agent：`59d939a8`、`798296e3`、`e3a40c6b`（主会话 step 122 的系统消息点名了 `59d939a8` 为「视角1-范围契约数据提取员」）。

## 3. token 花费（已核实）

数据来自各会话的 `~/.gemini/antigravity-cli/brain/<conversationId>/.system_generated/logs/transcript.jsonl`，逐行取 `input_tokens`、`cache_read_tokens`、`output_tokens` 求和。

| 会话 | 模型 | 带 token 步数 | input | cache read | output | 合计 |
|---|---|---:|---:|---:|---:|---:|
| `a1d38617`（主控） | hydrogen-high 21 步 / carbon-medium 16 步 | 37 | 875,921 | 6,166,235 | 124,377 | 7,166,533 |
| `59d939a8`（子） | carbon-medium | 6 | 146,008 | 315,080 | 2,021 | 463,109 |
| `798296e3`（子） | carbon-medium | 8 | 129,327 | 654,562 | 1,766 | 785,655 |
| `e3a40c6b`（子） | carbon-medium | 7 | 129,613 | 318,584 | 1,644 | 449,841 |
| **合计** | | **58** | **1,280,869** | **7,454,461** | **129,808** | **8,865,138** |

缓存读取占总量的 **84.1%**。

**缓存为什么涨**：cache_read 随步骤单调累积——每一步都把此前全部上下文重新读一遍。主控会话从 step 1 的 0 涨到 step 75 的 206,159；step 77 切模型后归零、但换成了 211,569 的全新 `input_tokens`；随后又涨到 step 115 的 328,518；step 125 切回原模型再次归零并产生 316,638 全新输入。即：**缓存读取 ≈ 上下文大小 × 步数**，且切模型会把缓存读变成按全价计费的全新输入。

**灌入上下文的工具调用**：`read_file` 47 次、`run_command` 17 次、`write_file` 8 次、`invoke_subagent` 3 次、`edit_file` 2 次、`update_steps` 2 次；多个工具输出约 4KB 且永久留在上下文中，被后续每步反复读取。

**任务未完成**：step 122（04:14:09Z）系统消息显示三个子 Agent 全部 `RESOURCE_EXHAUSTED (code 429): Individual quota reached, Resets in 3h0m17s`。用户在 05:36:20Z 与 05:36:35Z 两次要求「分析本任务的 token 花费情况」，主控在 step 125 仅做了一次 316,638 输入 / 742 输出的响应后即中断，未给出完整答复。

## 4. 根因：工作台自动压缩为何没有触发

- `token-governor.ts` 的默认规则：上下文占用 ≥ 75% 窗口、距上次压缩 ≥ 5 分钟、任务空闲且输入框为空 → 注入 `/compact`（保留指令见 `token-governor.ts:125-126`：`保留：任务目标、已完成/未完成、关键决策、改动文件、下一步。请压缩上下文。`）。
- 但治理器只能从用量采样里拿到 token：`ipc.ts:2570-2573`（本机 `TaskUsageGet`）与 `ipc.ts:2603-2609`（远程）都用 `agent.sessionFile()` + `agent.parseUsageLine()` 构造快照，再交给 `tokenGovernor.observe()`。
- agy 适配器这两项都是空实现：`src/main/agents/agy.ts:83-95` 的 `sessionFileForAgy()` 返回固定不存在的路径，`agy.ts:138-140` 的 `parseUsageLine()` 恒返回 `null`。因此治理器永远看不到 token，自动压缩从来没触发过。
- agy 的 `autoCompact()` 虽返回 `true`、`compactCommand()` 也给出 `/compact`，但「CLI 自带压缩」这一声明反而让治理器更不应绕开它——实际恰恰因为没数据而两者都没发生。
- transcript 中 30 处 `compact` 字样全部来自它读取的本项目源码，不是真正执行的压缩命令。

## 5. 改造建议（供实现）

### 5.1 字段映射

agy transcript 每行结构（示例）：

```json
{"step_index":79,"type":"PLANNER_RESPONSE","model":"gemini-4-carbon-medium",
 "input_tokens":20980,"cache_read_tokens":211267,"output_tokens":3256}
```

建议映射到 `AgentUsageSnapshot`（定义见 `src/shared/types.ts:386-398`）：

| 快照字段 | agy 取值 |
|---|---|
| `tokens` | `input_tokens + cache_read_tokens`（上下文占用；output 不计入） |
| `requestTokens` | `input_tokens` |
| `cacheReadTokens` | `cache_read_tokens` |
| `outputTokens` | `output_tokens` |
| `model` | `model` |
| `sampleKey` | 用 `step_index` 派生，如 `msg_<step_index>`，供 2 秒轮询去重 |

`readUsageSnapshot()`（`src/main/claude-usage.ts:63-84`）已是「尾读 512KB、从末行往前找第一个非 null 快照」的通用实现，可复用；注意它按行解析，agy 的 transcript 同为 jsonl，兼容。

### 5.2 改动点

1. `src/main/agents/agy.ts`：实现 `parseUsageLine()`；`sessionFile()` 不再返回固定不存在路径（见 5.3）。补测试到 `src/main/agents/agy.test.ts`（现有 5 个用例，均为参数/环境类，尚无用量用例）。
2. `token-stats.json`（由治理器自动写入）：实现后应能看到 agy 任务的 `samples` / `lastTokens` 等字段；当前该文件只有 `goon`（claude）与 `A2A开发2`（claude）两条。
3. 远程路径 `ipc.ts:2593-2612` 目前按 `.claude/projects` 拼路径，对 agy 不成立；若远程 agy 也在范围内需另行处理。

### 5.3 关键未知点：任务 ID → agy 会话文件的映射

这是实现时最可能卡住的地方，必须先验证：

- 工作台把 sessionId 作为 `--project <taskId>` 传给 agy（`agy.ts:105-116`），但 agy 的 `brain/` 目录名是它自己的 conversation UUID（`a1d38617` 之类），**没有以工作台任务 ID 命名的目录**；`conversation_summaries.db` 的 `project_id` 列也一律是 `default-cli-project`，未体现传入值。
- 因此在 `~/.gemini/antigravity-cli/` 全目录搜索 `e8a61588` 无任何命中，现有 `sessionFileForAgy()` 的路径必然落空。
- 本次交接用「创建时间 + workspace + 首条用户输入」三者匹配才锁定 conversation（见第 2 节），此法脆弱，不适合作为运行时实现。

可选方向（择一，先验证可行性）：

- **A（推荐先验证）**：查 `agy conversations` 子命令是否支持按项目/时间过滤并输出 conversation ID；若能，由工作台在任务启动时记录返回的 ID，后续直接用它定位 transcript。
- **B**：任务启动时把工作台 sessionId 写进首条 prompt 或子进程环境，使 transcript 中带可检索标记，之后按内容检索 `brain/*/.system_generated/logs/transcript.jsonl`。
- **C（兜底）**：按 cwd + 启动时间窗口扫描 `brain/` 下最近修改的 transcript；需明确多任务并发时的串扰风险，不建议作为最终方案。

### 5.4 窗口口径要先定

治理器默认上下文窗口为 200k（`MODEL_WINDOW_TOKENS`，`src/main/claude-usage.ts:87`）。本次会话的上下文已涨到 330k，若直接以 200k 判定，会在约 150k 处就触发压缩，可能过于频繁；而 Gemini 4 的实际窗口更大。建议：

- 给 agy 任务设置合适的 `contextWindowTokens`（任务级优先，见 `ipc.ts:2573`），或
- 在适配器里据 `model` 返回 `window` 覆盖值，再评估 75% 阈值是否合适。

## 6. 复现命令与取证路径

```bash
# 任务记录（工作台侧）
cat ~/AppData/Roaming/SSH Workbench/tasks.json
cat ~/AppData/Roaming/SSH Workbench/token-stats.json

# agy 会话列表与元信息
sqlite3 ~/.gemini/antigravity-cli/conversation_summaries.db \
  "SELECT conversation_id, title, step_count, project_id, workspace_uris \
   FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT 20;"

# 主会话逐步骤 token
python -c "
import json
f='~/.gemini/antigravity-cli/brain/a1d38617-50c1-48b5-8085-b050c1b91d00/.system_generated/logs/transcript.jsonl'
for l in open(f,encoding='utf-8'):
    s=json.loads(l)
    if 'input_tokens' in s:
        print(s['step_index'],s.get('model'),s.get('input_tokens'),
              s.get('cache_read_tokens'),s.get('output_tokens'))
"

# 历史输入与 conversationId 关联
grep -a "A2A\|多Agent\|token" ~/.gemini/antigravity-cli/history.jsonl | tail -10
```

## 7. 验收清单

- [ ] 明确 5.3 的会话映射方案，并写明为何不会串到别的任务。
- [ ] `parseUsageLine()` 有单测：正常行、缺字段行、非 jsonl 行三种输入。
- [ ] 运行中的 agy 任务在 `token-stats.json` 里出现 `samples` / `lastTokens`。
- [ ] 上下文达到阈值且任务空闲时，确实观察到 `/compact` 被注入，且随后 token 回落（治理器 `compacted` 判定为 `tokens < lastTokens * 0.6`）。
- [ ] 压缩保留指令包含任务目标、已完成/未完成、关键决策、改动文件、下一步。
- [ ] `npm run typecheck` 与相关 vitest 用例通过；确认没有改动本次交接之外的工作区变更。
