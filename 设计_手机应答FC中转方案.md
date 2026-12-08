# 手机应答 · 阿里云 FC 中转通道（免费方案）—— 方案设计

| 项目 | 内容 |
|---|---|
| 版本 | v0.4（已确认，进入 F0 PoC 阶段） |
| 日期 | 2026-12-04 |
| 基线 | ssh-workbench `main` @ v2.5.0；cwb-server 0.2.2（`server/src/tunnel.ts` 为 Cloudflare 快速隧道实现） |
| 依据 | 《需求确认单_手机应答零配置》v1.3：所有者已选定「自建中转」，R1–R8 待回填；2026-12-04 所有者选定「免费方案」（FC 每月 100 万次调用 + 40 万 CU-秒免费额度；R9=A 页面托管于新建公开仓库 `cwb-answer`；P-1 初步实测 `*.github.io` 在企业微信与手机浏览器均可打开） |
| 替代对象 | Cloudflare 快速隧道（本网络实测：开通 1/5、多次 429、开通后持续 530，不可用） |
| 状态 | **F0 PoC 进行中**（2026-12-04 门禁已解除，分支 `feature/phone-answer-fc-relay`） |

> 变更日志：
> v0.4（2026-12-04）：**工程细化**。核对现有源码（`answer-store.ts`、`answer-page.ts`、`cwb-server.ts`、`remote-protocol.ts`、`remote-notify.ts`、`NotifyAdvanced.tsx`），补齐链接生成解耦、刷新保活、`visibilitychange` 省调用、防双机互踢（`agentId`）、FC 报错/限流响应头与真实 IP 提取、企业代理 `CONNECT` 出站、脱敏与 `chmod 600`、`answer.probe` 协议帧、以及与确认单遗留项的边界划分。
> v0.3（2026-12-04）：按每月 100 万次调用 + 40 万 CU-秒免费额度重算 §7，常连（约 45% CU）与按需（约 2% CU）均免费；R4 推荐改为常连。
> v0.2（2026-12-04）：免费方案，FC 默认域名（API + WSS）+ GitHub Pages 静态页面壳分离。
> v0.1（2026-12-04）：初稿（FC + 自定义域名）。

---

## 1. 结论先行

- **FC 作无状态中转**：cwb-server 从 VM 主动建一条出站 WebSocket 到 FC；FC 把手机发来的 API 请求经这条连接转给 VM 上现有的应答服务（`server/src/answer-page.ts`，仍只听 `127.0.0.1`），再把结果送回。VM 零入站。
- **页面与接口分开**：FC 默认域名（`*.fcapp.run`）会对响应强制加 `Content-Disposition: attachment`，手机直接打开会变成「下载文件」；但该头**只影响浏览器直接导航，不影响页面脚本里的 `fetch`**。因此：
  - 页面：放在 GitHub Pages（免费、HTTPS，仓库 `liuhaitao720/cwb-answer`），只是一个不含业务数据的静态壳；
  - 接口：页面脚本跨域 `fetch` FC 默认域名的 `/api/*`。
- **链接形如** `https://liuhaitao720.github.io/cwb-answer/#r=<fc-host>&t=<token>`。`#` 之后的内容浏览器**不会发给 GitHub**，token 只到达 FC 和 VM；`<fc-host>` 只放裸域名（如 `cwb-relay-xxxx.cn-hangzhou.fcapp.run`），不含 `://` 与百分号编码，避免 IM 工具自动识别链接时截断。
- **费用**：域名 0 元、证书 0 元、GitHub Pages 0 元、推送用群机器人 0 元；FC 在每月免费额度（100 万次调用 + 40 万 CU-秒）内，**常连全天在线也只用约 45% 的 CU 额度**，即 0 元（见 §7）。

> [!IMPORTANT]
> 免费的前提是该 FC 账号没有其它函数大额分摊额度、规格保持最低档（0.05 vCPU / 128 MB）、最大实例数 = 1。§7 给出用量估算与预算预警兜底。

---

## 2. 总体架构与时序

```mermaid
flowchart LR
  subgraph VM["内网 VM（无入站）"]
    C[claude] -- HTTP hook --> S["cwb-server :17717 仅回环"]
    S --> P["answer-page 127.0.0.1 随机端口"]
    S --> R[FcRelayTunnel]
    R -- "本机 HTTP 转发（路径白名单）" --> P
  end
  subgraph ALI["阿里云 FC 默认域名（最大实例数 1）"]
    F["cwb-relay Node.js 20"]
  end
  subgraph GH["GitHub Pages（liuhaitao720/cwb-answer）"]
    G["静态页面壳 index.html"]
  end
  R == "出站 WSS + HMAC 鉴权" ==> F
  M[手机浏览器] -- "1 打开页面" --> G
  M -- "2 跨域 fetch /api/*" --> F
  S -. "webhook 推送（带链接）" .-> W[企业微信等群机器人] -.-> M
```

### 2.1 一次答复的时序

```mermaid
sequenceDiagram
  participant CL as claude
  participant S as cwb-server
  participant F as FC 中转
  participant W as 推送通道
  participant M as 手机
  participant G as GitHub Pages
  CL->>S: PermissionRequest / PreToolUse hook（满足门控后挂起）
  S->>F: 常连模式下 WSS 已在线（按需模式：此时建连，最多等 5s）
  F-->>S: hello ack（state=up）
  S->>W: 推送「待答复 + https://.../cwb-answer/#r=fc域名&t=token」
  M->>G: GET /cwb-answer/（片段不上送）
  G-->>M: 静态页面壳
  M->>F: OPTIONS /api/* 预检（FC 本地应答，不转发）
  M->>F: GET /api/state?token=…
  F->>S: {t:req} 经 WSS
  S->>S: 转发 127.0.0.1:pagePort（校验 token）
  S-->>F: {t:res} JSON
  F-->>M: JSON + CORS 头（页面可见时每 2s 轮询）
  M->>F: POST /api/answer
  F->>S: {t:req}
  S-->>CL: hook 响应 JSON（claude 继续）
  Note over S,F: 常连模式：20s 心跳、每 6 小时主动换连；按需模式：无挂起满 10 分钟断开
```

---

## 3. 云端组件

### 3.1 FC 函数 `cwb-relay`（新增目录 `relay/fc/`）

| 项 | 取值 | 理由 |
|---|---|---|
| 地域 | 华东 1（杭州）等内地地域 | 默认域名无需备案；手机与 VM 访问延迟低 |
| 函数类型 | Web 函数（自定义运行时 Node.js 20），监听 `0.0.0.0:9000` | 原生 HTTP + WebSocket Upgrade |
| 触发器 | HTTP 触发器，「无需认证」（鉴权由函数自行完成），使用**默认域名** | 免域名；手机浏览器无法带 FC 签名 |
| 最大实例数 | **1** | 手机请求与 VM 长连接必落同一实例；同时封顶费用 |
| 单实例并发度 | 20 | 1 条 WSS + 少量手机请求 |
| 执行超时 | 86400 s（上限） | WebSocket 存活受其约束；VM 侧每 6 小时主动换连 |
| 规格 | 0.05 vCPU / 128 MB（最低档） | 纯转发；直接决定 CU 费用 |
| 最小实例数 | 0（不预留） | 闲置不计费 |
| 环境变量 | `CWB_RELAY_SECRET`（32 字节 base64url）、`CWB_PAGE_ORIGIN=https://liuhaitao720.github.io` | 代理鉴权；CORS 精确放行页面来源 |
| 日志 | 不开 SLS（日志服务另计费） | 免费 + 不留痕 |

#### 路由表

| 路由 | 调用方 | 行为 |
|---|---|---|
| `GET /_cwb/agent`（Upgrade） | cwb-server | 校验 HMAC（见下）→ 接管为当前代理连接 |
| `GET /_cwb/healthz` | cwb-server「重新检测」 | 校验 HMAC → 返回 `{proto:1, relayVersion, agentOnline}` |
| `OPTIONS /api/*` | 手机浏览器预检 | FC 本地应答 `204` + CORS 头，**不转发** |
| `GET /api/state`、`POST /api/answer\|cancel\|stop` | 手机页面 | **路径/方法白名单**；经 WSS 转给 VM，10 s 无响应回 `504`；代理离线回 `503 {ok:false, error:'agent-offline'}` |
| 其它一切（含 `/a/*`） | — | `404`，不转发 |

#### CORS 与错误响应一致性

- **所有** `/api/*` 响应（包括 `400`、`410`、`429`、`503`、`504`）均由 FC 统一剥离上游 `access-control-*` 头，并在请求 `Origin` 精确等于 `CWB_PAGE_ORIGIN` 时注入：
  - `Access-Control-Allow-Origin: <CWB_PAGE_ORIGIN>`
  - `Vary: Origin`
  - `Access-Control-Allow-Methods: GET, POST, OPTIONS`
  - `Access-Control-Allow-Headers: content-type`
  - `Access-Control-Max-Age: 600`
- 若缺失 CORS 头，FC 在代理离线返回 `503` 时会被浏览器拦截成无语义的 `TypeError`，页面将无法区分「电脑短暂断线重连」与「网络彻底不通」。
- 若配置 `CWB_PAGE_ORIGIN` 含逗号分隔多个来源（便于本地联调与自定义域名扩展），按精确集合匹配回显单个 `Origin`。

#### 代理鉴权与防双机互踢

- 握手请求头：
  - `X-Cwb-Ts`：Unix 秒时间戳，与 FC 时钟偏差 `|now - ts| ≤ 300` s；
  - `X-Cwb-Nonce`：≥16 字节随机串，FC 内存去重保留 10 分钟（有界上限 2048 条）；
  - `X-Cwb-Agent-Id`：VM 侧持久化的实例/机器标识（`~/.cwb/relay-agent-id` UUID，仅作冲突识别）；
  - `X-Cwb-Sig`：`HMAC-SHA256(secret, "agent\n" + ts + "\n" + nonce + "\n" + agentId)`（hex/base64url，使用 `timingSafeEqual`）。
- 顶替语义（对应确认单 3.3 单服务器原则）：
  - 若已有在线代理且新连接 `agentId` **相同**（如 6 小时主动换连或半开连接恢复）：立即关闭旧连接（WS close code `4001`），旧连接对应的在途 HTTP 请求直接回 `503 agent-offline` 让手机下一次轮询重试；
  - 若已有在线代理且新连接 `agentId` **不同**（多台 VM 误填了同一连接串）：关闭旧连接时使用 WS close code **`4002`（`replaced-by-other-agent`）**。被踢端收到 `4002` 后**停止快速自动重连**，直接将状态置为 `down`（原因码 `relay-conflict`），防止两台 VM 死循环互相顶替、耗尽调用额度。

#### 限流与防护

- 请求体上限 64 KB、URL 上限 2 KB；只转发 `content-type`、`accept` 两个请求头，只回传 `content-type`、`cache-control` 响应头。
- 来源 IP 提取：优先取 `X-Forwarded-For` 中非内网首跳（实际注入格式在 F0 PoC 实测确认），缺失时回退 `req.socket.remoteAddress`。
- 内存令牌桶限流：按 IP 每分钟 120 次（覆盖 2s 轮询每分钟 30 次并留出裕量），超限回 `429`；单 IP 连续 `invalid-token`（`410`）或 `bad-body` 达 20 次封禁 10 分钟。

---

### 3.2 页面壳（GitHub Pages：`liuhaitao720/cwb-answer`）

#### 同源构建（避免 UI 双份漂移）

- 现有 `server/src/answer-page.ts` 内的 `PAGE_HTML` 承担本地/Cloudflare `/a/<token>` 页面。重构为从同一模板源生成两种产物：
  - 服务端运行时产物：`mode='local'`（从 `location.pathname` 提取 `/a/<token>`，接口走相对路径 `/api/*`，CSP `connect-src 'self'`）；
  - Pages 静态产物（新增脚本 `tools/build-answer-shell.mjs` 输出 `index.html`）：`mode='relay'`（从 `location.hash` 解析 `#r=<fc-host>&t=<token>`，接口走 `https://<fc-host>/api/*`）。
- 两份产物复用同一套 CSS、DOM `textContent` 安全渲染（防 XSS）、危险操作二次点按确认、状态 toast 与「回电脑处理 / 停止任务」按钮逻辑。

#### 安全约束与生命周期处理

- **HTML `<head>` 安全头**（GitHub Pages 不允许自定义响应头，改用 `<meta>`）：
  - `<meta name="referrer" content="no-referrer">`
  - `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src https://*.fcapp.run; form-action 'none'">`
  - （注：`<meta>` CSP 不支持 `frame-ancestors`，仅做最小权限网络外连约束：`connect-src` 只放行 `https://*.fcapp.run`。）
- **域名校验**：JS 侧读取 `#r` 后必须匹配 `^[a-z0-9][a-z0-9-]*\.[a-z0-9-]+\.fcapp\.run$`（长度 ≤ 128），否则拒绝发起任何 `fetch` 并提示「中转地址无效」。
- **刷新保活**：**不调用** `history.replaceState` 抹掉 `#r=...&t=...`——否则用户在手机浏览器或企业微信里下拉刷新时会丢失 token；依赖 `no-referrer` 与页面零外链确保片段不外泄。
- **后台暂停轮询（省调用）**：监听 `document.visibilitychange`。当 `document.hidden === true` 时暂停 2 s 定时器；切回前台时立即执行一次 `poll()` 并恢复定时。
- **离线/限流退避与版本兼容**：
  - 收到 `503`（`agent-offline`）或网络临时抖动：显示「电脑端重连中，稍后自动恢复」，按 3 s 间隔继续轮询（不停止）；
  - 收到 `429`：退避至 5 s 再轮询；
  - 收到 `410` 或 `ended: true`：停止轮询，显示终态文案；
  - 版本校验：页面内嵌常量 `SHELL_VERSION = 1`；`/api/state` 返回可选字段 `minShell?: number`，若 `SHELL_VERSION < minShell` 则在顶部提示「页面已更新，请点击刷新」（页面右上角提供刷新按钮，带上时间戳破除 GitHub Pages 10 分钟缓存）。

---

## 4. VM 侧与桌面端改动

### 4.1 现状接口适配（核对现有代码）

对照现有代码，以下 4 处已有耦合需显式解耦：

1. **链接构造解耦（`server/src/answer-store.ts` & `cwb-server.ts`）**：
   - 现状：`AnswerService` 的 `create()`（`answer-store.ts:248`）写死了 `` `${this.surfaceUrl}/a/${token}` ``，且 `cwb-server.ts:422` 直接将隧道 `url` 传入 `setSurface(url)`。
   - 改造：`setSurface(baseUrl: string | undefined, buildLink?: (token: string) => string)`。
     - `baseUrl` 用于 `answer.state.baseUrl`（设置页展示，如 `https://cwb-relay-xxxx.cn-hangzhou.fcapp.run`）；
     - `buildLink` 用于生成 `answer.pending.url` 与推送链接（FC 模式下返回 `${pageBase}#r=${fcHost}&t=${token}`；Cloudflare 模式下回落 `${baseUrl}/a/${token}`）。
2. **推送文案（`server/src/notify.ts`）**：
   - `awaitingText()` 保持 `> 手机答复：${url}`，因链接仅含 `[A-Za-z0-9._~=&-]`，不含特殊转义字符；后续若确认单 4.6=B（推送带问题首行）一并启用，在同处拼接首行即可。
   - 对齐确认单 **4.1**：「未配置推送地址（`!config.enabled || config.url === ''`）时不挂起」——在 `cwb-server.ts` 挂起判定前补上此检查，避免手机收不到链接时任务在挂起态空等。
3. **配置热重载差异检测（`server/src/cwb-server.ts:386`）**：
   - 现状：`applyAnswerConfig()` 仅在 `enabled` 开关或 `pagePort` 变化时重建页面/隧道。
   - 改造：当 `cfg.tunnel` 或 `cfg.relay`（`url`/`secret`/`pageBase`/`mode`）任意字段变更时，同样先释放挂起或重建隧道实例，使设置页修改连接串后无需重启 `cwb-server`。
4. **本地配置文件权限（`src/main/remote-notify.ts` & `src/main/notify.ts`）**：
   - 现状：`writeRemoteRaw()` 只做了 `chmod 700 "$HOME/.cwb"`，未对 `notify.json` 设 `chmod 600`。
   - 改造：写入远端 `~/.cwb/notify.json` 后执行 `chmod 600`；本地 `userData/notify.json` 在 POSIX 平台同样设 `0o600`。

### 4.2 `FcRelayTunnel`（新文件 `server/src/relay-tunnel.ts`）

- 实现与 `CloudflareTunnel` 同构的接口（`start()`、`stop()`、`url`、`tunnelState`、`ensureReady?(timeoutMs)`、`probe?()`）：
  - `missing`：未配置 `relay.url` 或 `relay.secret`；
  - `starting`：正在 DNS/TLS/WSS 握手，尚未收到 FC 的 `hello` 帧；
  - `up`：收到 `hello` 且发送 `hello.ack` 完成；
  - `down`：断线退避中（5 s → 60 s，沿用 `tunnel.ts` 退避常量）或发生 `4002` 冲突停止重连。
- **本机转发白名单**：收到 FC 的 `req` 帧后，再次校验 `method` ∈ `{GET, POST}`、`path` ∈ `{/api/state, /api/answer, /api/cancel, /api/stop}`，然后经 `http.request` 发向 `127.0.0.1:<pagePort>`（5 s 超时）。**永不转发到 17717**。
- **心跳与换连**：每 20 s 发 `{t:'ping'}`，45 s 未收到 `{t:'pong'}` 主动断开重连；每 `6 小时 ± 随机 5 分钟` 主动新建或重连一次，远早于 FC 86400 s 强制断开上限。
- **出站代理（`HTTPS_PROXY` / `NO_PROXY`）**：复用标准 `http.request({ method: 'CONNECT', ... })` 经代理建连 TLS+WS，不引入重型第三方库，保证企业内网 VM 出站可达。

### 4.3 连接策略（`answer.relay.mode`）

| 模式 | 行为 | 挂起延迟 | 状态显示 | 适用场景 |
|---|---|---|---|---|
| **`always`（缺省）** | `answer.enabled` 且连接串就绪即常驻 WSS | 0 ms | 「可用（中转地址）」 | **免费额度内首选**（占 CU 额度 ~45%） |
| **`on-demand`（备选）** | 启动握手验通即断开进入待命；需要挂起时异步 `ensureReady(5000)` 建连（并发挂起复用同一 Promise），超时即 fail-open 放行回 TUI；最后挂起结束 10 分钟后断开 | 冷启动 ~1–3 s | 「可用（待命）」 / 「可用」 | 同账号有其它函数共享免费额度时切换 |

> 注：`on-demand` 模式下，`handleHookPost`（本就为异步读 body）与 `answer.pending`（本地任务上行帧）均需 `await tunnel.ensureReady(5000)` 再决定是否挂起；若 5 s 未连上则立即返回 200（或向客户端发 `answer.resolved(..., 'system', 'cancelled')` 放行本地 hook）。

### 4.4 配置 Schema 与密钥脱敏（`notify.json`）

```json
{
  "answer": {
    "enabled": true,
    "ttlSec": 900,
    "presenceMin": 5,
    "pagePort": 0,
    "tunnel": "fc-relay",
    "relay": {
      "url": "https://cwb-relay-xxxx.cn-hangzhou.fcapp.run",
      "secret": "<32B base64url>",
      "pageBase": "https://liuhaitao720.github.io/cwb-answer/",
      "mode": "always"
    }
  }
}
```

- **连接串格式**：`cwbrelay://<fc-host>#<secret>`（也兼容 `https://<fc-host>#<secret>` 输入容错）。客户端在输入时校验 `<fc-host>` 为合法 HTTPS 主机（且禁止 `*.trycloudflare.com`、内网回环等），`<secret>` 长度 ≥ 22 字符。
- **密钥只写不回显（防界面/IPC 泄漏）**：
  - `getNotifySettings` 与 `answer.state` **绝不返回明文 `relay.secret`**，只返回 `hasSecret: boolean` 与脱敏展示（如 `已配置密钥`）；
  - 更新配置时若用户仅切换 `enabled` / `mode` / `ttlSec` 未重填连接串，`mergeAnswerConfig` 必须保留磁盘上原有的 `relay.secret`；点击「清除配置」时才显式置空。

### 4.5 「重新检测」诊断项与原因码（取代 cloudflared 探测）

当 `tunnel === 'fc-relay'` 时，点击设置页「重新检测」（触发 `answer.probe` 帧）或配置保存后自动执行以下诊断：

| # | 检测步骤 | 失败原因码 | 设置页中文提示与处置 |
|---|---|---|---|
| 1 | `relay.url` 与 `relay.secret` 存在且格式合法 | `relay-unconfigured` | 未配置中转连接串（请先部署 FC 并粘贴连接串） |
| 2 | DNS 解析 + TLS 握手（支持 `HTTPS_PROXY`） | `relay-unreachable` | 连不上 FC 域名（请检查网络/代理或函数地址） |
| 3 | `GET /_cwb/healthz`（带 HMAC）返回 200 | `relay-auth-failed` | 鉴权失败（请核对密钥是否一致，或检查 VM 系统时间偏差是否超过 5 分钟） |
| 4 | 检查 `healthz.proto === 1` | `relay-outdated` | 中转函数版本过旧，请重新部署 `cwb-relay` |
| 5 | WSS Upgrade 握手成功并收到 `hello` | `relay-ws-blocked` | WebSocket 握手被代理或防火墙拦截 |
| 6 | 运行时收到 WS close `4002` | `relay-conflict` | 检测到另一台服务器使用同一连接串，已停止重连以免互踢 |

### 4.6 协议与类型扩展（`remote-protocol.ts` & `src/shared/types.ts`）

- **`AnswerTunnelReason`**：`'relay-unconfigured' | 'relay-unreachable' | 'relay-auth-failed' | 'relay-outdated' | 'relay-ws-blocked' | 'relay-conflict' | 'cloudflared-missing' | 'tunnel-error'`。
- **`AnswerStateView` 扩展（全可选字段，兼容旧端）**：
  - `tunnel: 'off' | 'starting' | 'up' | 'down' | 'missing'`（不变；`standby` 作为布尔附加字段 `standby?: boolean`，免破坏旧客户端枚举判断）；
  - `mode?: 'always' | 'on-demand'`；
  - `reason?: AnswerTunnelReason`；
  - `detail?: string`（脱敏后的简短元数据，不含密钥与完整栈）。
- **`ClientFrame` 新增**：`{ type: 'answer.probe'; rid?: string }` —— 客户端在设置页点击「重新检测」或刚写入新 `notify.json` 后立即发送，要求服务端立刻同步配置并跑一次诊断 + 广播 `answer.state`（无需干等 10 s 配置轮询）。
- **`server.capabilities` 新增字段**：`answerRelay?: boolean` —— 新客户端据此在设置页解锁「FC 中转连接串」与「重新检测」UI；对未升级的 `0.2.x` 服务端仍按原只读提示处理。

### 4.7 设置页 UX（`src/renderer/src/components/settings/NotifySection.tsx` & `NotifyAdvanced.tsx`）

- **状态卡（对应确认单 5.6）**：显示四态——「检测中…」「可用（域名 + 当前挂起 N 个 / 待命）」「不可用（具体原因码文案 + 『重新检测』按钮）」「已关闭」。
- **连接串区**：单行密码掩码输入框 + 「保存并检测」按钮 + 「清除」按钮；已配置时显示已绑定的 FC 域名与「密钥已保存」徽标。
- **高级折叠项**：仅在展开时露出连接模式（常连 / 按需）、页面壳地址覆写、`ttlSec`、`presenceMin`、`pagePort`。
- **单服务器防误用提醒（对应确认单 3.3）**：手机应答只针对当前承担远程/本地挂起的那台服务器生效；连接其它服务器时不自动同步连接串。

---

## 5. 帧协议（VM ↔ FC，`proto: 1`，JSON 文本帧）

协议定义放 `server/src/shared/relay-protocol.ts`，`relay/fc/` 构建时直接引用同一文件，防止两端字段漂移。

| 方向 | `t` | 字段 | 说明 |
|---|---|---|---|
| FC→VM | `hello` | `proto: number; relayVersion: string` | 握手成功后 FC 首帧下发 |
| VM→FC | `hello.ack` | `proto: number; serverVersion: string` | VM 确认兼容，切为 `up` |
| FC→VM | `req` | `id: string; method: 'GET'\|'POST'; path: string; query: string; headers: Record<string,string>; body: string` | body utf8，≤ 64 KB；仅转发白名单路由与头 |
| VM→FC | `res` | `id: string; status: number; headers: Record<string,string>; body: string` | 对应 `req.id`；VM 侧本机回环响应 |
| 双向 | `ping` / `pong` | `ts: number` | 保活心跳（20 s 周期 / 45 s 超时） |

---

## 6. 安全边界

| 项 | 设计 |
|---|---|
| 入站 | VM 零入站；`17717` 控制面与 PTY 流永不经过中转 |
| 公网暴露面 | FC 上仅 4 个 `/api/*` 路由（FC 与 VM 两端各做一次白名单校验）；页面壳是不含业务数据的静态 HTML |
| 内容经手方 | 问题与答案经过所有者自己的 FC 账号（TLS 终止于 FC）；GitHub 只托管静态页面，**看不到 token 与内容**（片段不上送） |
| 页面供应链 | 公开仓库 `liuhaitao720/cwb-answer` 开启双因素认证（2FA），Pages 仅允许从受保护的 `main` 分支发布；`#r` 严格校验 `*.fcapp.run` |
| 跨域与响应头 | CORS 精确放行 `CWB_PAGE_ORIGIN`；错误码同步带 CORS 头；页面配置 `no-referrer` |
| 存储与日志 | FC 不落盘、不缓存、不开 SLS；VM 日志仅记元数据（原因码/耗时，不记 `secret`/token/问题原文）；`notify.json` 权限 `0600` |
| 端到端加密 | 本期不做（中转属于所有者自有账号资源）；预留扩展位：后续可将临时对称密钥放 `#k=` 由页面 WebCrypto 解密 |

---

## 7. 费用估算与封顶

**免费额度（所有者提供，每月）**：前 100 万次函数调用 + 前 40 万 CU-秒。

折算口径（FC 3.0）：活跃 vCPU `1 CU/(vCPU·秒)`，内存 `0.15 CU/(GB·秒)`；按最坏情况假设 WSS 存续期间实例全程按「活跃」计。规格 `0.05 vCPU / 128 MB`，一个月按 `2,592,000` 秒（30 天）。

| 用量项 | 常连（缺省） | 按需（每天 10 次挂起、每次约 15 分钟） | 每月免费额度 |
|---|---|---|---|
| vCPU | `0.05 × 2,592,000 = 129,600` | `0.05 × 135,000 = 6,750` | — |
| 内存 | `0.125 × 0.15 × 2,592,000 = 48,600` | `0.125 × 0.15 × 135,000 ≈ 2,530` | — |
| **CU-秒合计** | **≈ 178,200（约 45%）** | **≈ 9,300（约 2%）** | **400,000** |
| 调用次数（2 s 轮询，每次 15 分钟 ≈ 450 次 + 建连/换连 + 预检） | ≈ 14 万次/月（约 14%） | ≈ 14 万次/月（约 14%） | **1,000,000** |

封顶措施（均免费）：
1. 最大实例数锁定 `1`、规格锁定 `0.05 vCPU / 128 MB`——单实例全月满负荷也仅约 18 万 CU-秒，结构上不会超 CU 额度；
2. 阿里云费用中心配置月度预算预警（例如 5 元短信提醒）；
3. 页面 `visibilitychange` 后台停轮询 + 服务端 IP 限流防刷。

---

## 8. 需实测事项（F0 PoC，约半天）

| # | 事项 | 具体验证动作与通过标准 | 责任方 |
|---|---|---|---|
| P-1 | 手机（移动网络 + 企业微信内置浏览器）打开 `*.github.io` 静态页及 `#r=...&t=...` 链接 | ① `octocat.github.io` 已初步确认可打开；② PoC 中需再测企业微信内点按带 `#r=...&t=...` 的链接是否完整保留片段、页面刷新后片段是否仍在 | 用户 |
| P-2 | 页面跨域 `fetch` FC 默认域名 | 确认在 `Content-Disposition: attachment` 存在时 `GET/POST` JSON 读取正常；确认 `OPTIONS` 与 `503/429` 均带正确 CORS 头 | 开发代理 + 用户账号 |
| P-3 | VM 出站 WSS 到 FC 默认域名长连与代理穿透 | VM 连续保持 WSS ≥ 1 小时不异常中断；核实 FC 收到的真实客户端 IP 头字段（`x-forwarded-for` / `x-real-ip`） | 用户 |
| P-4 | 最大实例数 = 1 时单实例路由一致性与冷启动耗时 | 冷启动到 `hello.ack` + 首次 `GET /api/state` 耗时 ≤ 5 s；手机请求与 VM WSS 始终落在同实例 | 开发代理 + 用户账号 |
| P-5 | 一周实际 CU-秒与调用次数 | 核实空闲 WSS 是否计活跃 vCPU；确认落在免费额度内 | 用户 |

PoC 交付物：`relay/fc/poc/` 极简中转（~60 行）+ `cwb-answer` 最小 `index.html` + 一键部署说明；P-1～P-4 全部通过后再进入 F1–F6 正式编码。

---

## 9. 待回填决策（对应确认单 R1–R8 及新增项）

| 编号 | 决策 | 选项 | 推荐 / 状态 |
|---|---|---|---|
| R1 | 中转形态与域名 | A FC 默认域名承载 API + **GitHub Pages 托管页面壳**（全免费）；B 页面改放 Cloudflare Pages；C 自购自定义域名 | **已确认（A）** |
| R2 | 地址与密钥如何配置 | A 桌面设置页粘贴一段连接串 `cwbrelay://...`，客户端脱敏保存并下发到 VM；B 填阿里云 AccessKey 由客户端自动部署 | **已确认（A）** |
| R3 | 中转如何部署 | A 仓库提供 `relay/fc/` 源码 + 构建 zip + `s.yaml`（含一键生成密钥与连接串脚本）；B 只给源码与文档 | **已确认（A）** |
| R4 | 连接策略 | A 常连（缺省，占 CU 免费额度 ~45%，零等待）；B 按需连接（占 ~2%，挂起最多等 5 s，保留为高级选项） | **已确认（A）** |
| R5 | 探测项 | A 按 §4.5 改写，取消 cloudflared 相关探测；B 另定 | **已确认（A）** |
| R6 | 暴露面与防护 | A 按 §3.1 / §6（双端路由白名单、CORS 精确放行、HMAC+防互踢 `4002`、IP 限流与错误封禁、不开 SLS）；B 另加 IP 白名单 | **已确认（A）** |
| R7 | cloudflared 去留 | A **保留代码、不再打包**：作为手动备选，原确认单 2.1=B 作废；B 彻底移除；C 继续打包作回退 | **已确认（A）** |
| R8 | 中转版本线 | A 独立版本号 `cwb-relay 1.x`（以 `proto` 兼容），页面壳以 `SHELL_VERSION / minShell` 判定；B 与 cwb-server 同号 | **已确认（A）** |
| R9 | 页面壳托管仓库 | A 新建公开仓库 `liuhaitao720/cwb-answer`；B 本仓库 `gh-pages` 分支 | **已选 A**（所有者 2026-12-04） |

### 9.1 对原确认单（`需求确认单_手机应答零配置.md` v1.3）的连带影响

| 原条目 | 原取值 | 本方案下 |
|---|---|---|
| 1.2、1.4、A2 | cloudflared 平台 / 架构 / 执行权限探测 | 被 §4.5 取代；VM 平台限制解除（Node ≥ 18 即可） |
| 2.1–2.9、7.3、8.1 | cloudflared 打包、版本钉死、自检 | 随 R7=A 作废 |
| 4.4 | 接受 Cloudflare「访问站点」拦截页 | 不再适用（移除提示文案） |
| 4.5 | 推送维持 webhook | 不变（群机器人免费） |
| 4.1 | 未配置推送地址时不挂起 | 随 F4 一并补齐检查 |
| 5.1–5.5、5.7 | 收件箱「等手机」条目、重连恢复挂起列表、迟到回执处理 | 属于桌面端呈现与状态恢复，**与中转通道正交**，可在同阶段或独立批次实施 |
| 7.1 | 运行期只连 Cloudflare 隧道边缘 | 改为只连所有者配置的 FC 默认域名 |
| 3.1 | 自动打开开关的前提 | 改为「已配置连接串 + 诊断通过」（已配置过前保持默认关闭） |
| T-1、T-2 | Cloudflare 实测 | 由 P-1～P-4 取代 |

---

## 10. 任务拆解（R1–R8 确认且 F0 PoC 通过后执行）

| 批次 | 内容 | 主要文件 | 验收 |
|---|---|---|---|
| F0 PoC | 极简 echo relay + `cwb-answer` 验证页 + 部署指引 | `relay/fc/poc/` | 跑通 P-1～P-4；WSS 保持 1 小时；WeCom 刷新片段不丢 |
| F1 协议 | `relay-protocol.ts`；`remote-protocol.ts` 与 `types.ts` 扩展（`answer.probe`、`reason`、`standby`、`answerRelay`） | `server/src/shared/`、`src/shared/` | `sync:protocol` + 两侧 typecheck |
| F2 中转函数 | 路由、HMAC+`agentId` 防互踢（`4001/4002`）、CORS 全响应注入、IP 限流/封禁、打包 zip、`s.yaml`、密钥生成脚本 | `relay/fc/` | 本地 node 单测（鉴权/白名单/CORS/预检/503/504/429/顶替） |
| F3 页面壳 | 抽取共用模板、支持 `local`/`relay` 双模式、`#r/#t` 校验、刷新保活、`visibilitychange` 停轮询、`minShell` 校验 | `server/src/answer-page.ts`、`tools/build-answer-shell.mjs` | 单测（片段解析、非法域名拒绝、离线/限流退避） |
| F4 VM 适配 | `FcRelayTunnel`（常连/按需/代理 `CONNECT`/心跳换连）、`AnswerService` 链接构造解耦、4.1 推送门控、热配置 diff、诊断探测 | `relay-tunnel.ts`、`answer-store.ts`、`cwb-server.ts`、`notify.ts` | 单测（假 WS/假代理/4002 冲突停止/按需超时 fail-open）；与 F2 本地端到端 |
| F5 客户端 | `remote-notify.ts` `chmod 600` + 密钥脱敏保留、`answer.probe` 下发、设置页连接串/四态/原因码/高级折叠区、`i18n.ts` | `src/main/notify.ts`、`remote-notify.ts`、`ipc.ts`、`NotifyAdvanced.tsx`、`i18n.ts` | 主进程/组件单测 + typecheck |
| F6 联调与发版 | 部署 FC 与 `liuhaitao720/cwb-answer` Pages；VM + 手机端到端验收；`cwb-server 0.3.0`、`cwb-relay 1.0.0` | `CHANGELOG.md`、部署文档 | 手机答复后 claude 继续；断开中转后新挂起回落终端；一周账单核对 |

依赖：`F0 → F1 → F2 / F3 / F4 并行 → F5 → F6`。
