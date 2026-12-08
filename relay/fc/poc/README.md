# F0 PoC —— 阿里云 FC 中转 + GitHub Pages 联调验证

本目录用于验证 [设计_手机应答FC中转方案.md](../../../设计_手机应答FC中转方案.md) 第 8 节的 **P-1 ～ P-4**。

## 1. 生成密钥与打包 FC 函数

```powershell
# 1) 生成随机密钥（保存好，下面两处都要用）
node relay/fc/poc/sim-agent.mjs --gen-secret

# 2) 构建零依赖产物 dist/index.js 与 cwb-relay-poc.zip
node relay/fc/poc/build.mjs
```

## 2. 部署到阿里云 FC 3.0

**方式 A（控制台上传 zip，最简单）：**
1. 进入阿里云函数计算 FC 3.0 控制台（推荐地域：华东 1 杭州）→ 创建函数 → **Web 函数**；
2. 运行环境选 **Node.js 20（内置或自定义运行时）**，监听端口 **`9000`**，启动命令 `node index.js`；
3. 上传代码包 `relay/fc/poc/cwb-relay-poc.zip`；
4. 资源与并发配置（锁定免费上限）：
   - 规格：`0.05 vCPU / 128 MB`（最低档）
   - 超时时间：`86400` 秒
   - 最大实例数：`1`
   - 单实例并发度：`20`
   - 日志服务（SLS）：关闭（不产生日志费用）
5. 环境变量：
   - `CWB_RELAY_SECRET` = 第 1 步生成的密钥
   - `CWB_PAGE_ORIGIN` = `https://liuhaitao720.github.io`
6. 触发器：创建 HTTP 触发器，认证方式选 **无需认证**，请求方式勾选 `GET, POST, OPTIONS`，记下公网默认域名（形如 `https://cwb-relay-xxxx.cn-hangzhou.fcapp.run`）。

**方式 B（Serverless Devs CLI）：**
```powershell
$env:CWB_RELAY_SECRET="<第1步生成的密钥>"
cd relay/fc/poc
s deploy -y
```

## 3. 发布静态验证页到 GitHub Pages

将 `relay/fc/poc/page/index.html` 上传/提交到公开仓库 `https://github.com/liuhaitao720/cwb-answer` 的 `main` 分支根目录，并在仓库 `Settings → Pages` 选择 `Deploy from a branch` (`main` / `/ (root)`)。

## 4. 启动本地模拟端并推送手机测试

```powershell
node relay/fc/poc/sim-agent.mjs --connect "https://<你的FC默认域名>" --secret "<第1步生成的密钥>" --push
```

记录并核对 P-1 ～ P-4：
- **P-1**：企业微信内点开推送链接，页面显示正常；下拉刷新后 `#r` 与 `#t` 仍在且继续轮询。
- **P-2**：页面显示 `状态: 200`、首包耗时及实例 ID；点「允许（PoC）」后模拟端日志打印 `[phone->vm]`，手机页提示已处理。
- **P-3**：模拟端保持运行 ≥ 1 小时，观察 `pong rtt` 与 `healthz.hasXff`；如有公司代理，也请在 VM 上跑一次 `sim-agent.mjs`。
- **P-4**：多次打开/关闭页面，核对页面显示的 `实例` ID 与 `healthz` 返回的 `instanceId` 一致，首包耗时 ≤ 5 s。
