# 调研：Qoder CN coding agent 的认证模型与 SHE 适配

> 日期：2026-12-06
> 状态：调研结论，未改生产代码
> 范围：Qoder CN CLI / Qoder Agent SDK / Qoder Cloud Agents API
> 关联：`docs/CREDENTIAL-STORE.md`、`docs/MODEL-CREDENTIAL-PROXY.md`、`docs/AGENT-RUNTIME-RECIPES.md`

## 1. 结论摘要

1. **Qoder CN 的 coding agent 不是“买一个模型 API key，然后像 OpenAI/DeepSeek 一样填 base URL + key”的形态。**
   - Qoder CN CLI（`qodercn` / `qoderclicn`）是完整的 agent runtime，认证是 **Qoder 账号/组织身份**，不是模型 provider API key。
   - Qoder Agent SDK 本质上是本地启动 `qoderclicn` 子进程，通过 JSONL 控制协议驱动它；模型调用、工具执行和会话状态都在这个 runtime 内完成。
   - Qoder Cloud Agents 是托管执行平台，提供 `/api/v1/cloud/*` 任务/会话 API，认证是 PAT / SA Key / SAT，但 Agent 运行在 **Qoder 云端沙箱**，不是 SHE sandbox。
2. **认证方式至少包括：浏览器 OAuth 登录、Personal Access Token（PAT）、Service Account（SA）Key、短期 SAT、以及组织 OpenAPI API Key。它们用途不同，不能都当成普通 API key。**
   - CLI 的 PAT 流程并不是把 PAT 直接当 Bearer 调模型；它会先调用 Qoder 网关的 token exchange（本地探测到 `POST /api/v1/jobToken/exchange`，body 含 `personal_token`、`machine_id`），拿到短期 job token 后再继续。
   - SA Key 也会换取短期 SAT（`POST https://openapi.qoder.com.cn/api/v1/serviceToken/exchange`，scope 例如 `models.read chat.completions`）。
   - 浏览器登录会保存/刷新 OAuth 类凭据，存在 `~/.qoder-cn/.auth` 等本地状态。
3. **现有 SHE `HostModelProxy` 不能直接复用。**
   - 它是“静态 bearer secret 注入 + OpenAI-compatible path/model allowlist”的模型代理，不处理 Qoder 的 jobToken/SAT exchange、刷新、machine identity 和 COSY 等专有请求头。
   - Qoder gateway 不是公开的 OpenAI-compatible 模型 API；把 Qoder CLI 指向现有 model proxy 不会自动工作。
4. **如果 SHE 的硬约束是“长期凭证绝不进入 sandbox”，目前有两条可行路线：**
   - **路线 A（隔离最干净，推荐先评估）：** 使用 Qoder Cloud Agents API。PAT / SA Key 只留在 SHE 宿主侧，SHE 只调用 `/api/v1/cloud/*` 和 SSE；Agent 工具在 Qoder 云沙箱执行，不进入 SHE sandbox。
   - **路线 B（保留 SHE sandbox，需要适配）：** 在 SHE sandbox 内运行 `qodercn`，但新增 **Qoder 专用 auth sidecar / credential broker + 受控 egress proxy**。长期 PAT / SA Key 只在宿主或 sidecar 中；sandbox 只拿到短期的 job token / SAT，或先拿到占位 token，由 sidecar 在 exchange 请求中替换真实凭据。这个方案需要版本锁定和 POC，不能直接套用现有 model proxy。
5. **不建议把 `QODERCN_PERSONAL_ACCESS_TOKEN` 或 `QODERCN_SERVICE_ACCOUNT_KEY` 直接注入 sandbox 环境变量。**
   - Agent 有 shell / 读文件 / 读环境变量能力，等同于把长期账号凭据交给不可信代码。
   - 如果必须过渡，只能使用**短 TTL、可吊销、带用量上限的 SA/SAT**，并明确接受“sandbox 内仍可读取该短期令牌”的残余风险。

## 2. Qoder CN 的产品与计费形态

公开文档中可确认的产品面：

| 产品面 | 用途 | 计费/身份 |
|---|---|---|
| Qoder CN IDE / CLI / JetBrains | 人工使用 coding agent | 个人 Pro/Pro+/Ultra 订阅，按 Credits |
| Qoder Agent SDK | 在自有应用内嵌 Qoder harness，SDK 启本地 CLI | PAT（用户额度）或 Service Account（组织后付费） |
| Qoder Cloud Agents | 云端 Agent Runtime / Session / SSE API | 个人预付费 Credits，或企业 SA 后付费 |
| Qoder OpenAPI | 组织成员/群组/计费组/模型可见性/用量管理 | Organization API Key，管理型 API，不是模型推理口 |
| 服务账号（SA） | 自动化、SDK、Cloud Agents 等非人工工作负载 | 不占席位；组织开通后按量后付费；可设 Credits 上限 |

要点：

- 公开计费页没有看到“按 token 单价购买 Qoder 模型裸 API”的产品；个人是 Credits 订阅，企业自动化是 SA 后付费。
- Qoder Cloud Agents 的 Credits 包含模型调用和云沙箱运行时长；Agent SDK 的 Credits 跟随 PAT 用户或 SA。
- 个人 PAT 适合 POC/调试；生产自动化文档明确建议使用 Service Account。
- 采购/价格最终以 Qoder/阿里云控制台下单页和销售确认为准；文档中的单价可能随时间变化。

## 3. 认证方式细节

### 3.1 交互式登录（CLI 推荐给个人）

- CLI 首次运行提示登录，支持浏览器 OAuth 或粘贴 token。
- 无图形环境中会打印登录 URL，仍需人工在浏览器完成；不适合无人工 sandbox。
- 登录完成后 CLI 自动刷新，本地 credential 存在 `~/.qoder-cn`（默认配置目录）下。
- 可选 `QODERCN_CONFIG_DIR` 改配置目录。
- 结论：**不能作为 SHE sandbox 的自动认证方式**，除非用户在宿主机完成登录并复制/托管登录态，而复制 OAuth 登录态又违反“凭据在 sandbox 外”。

### 3.2 Personal Access Token（PAT）

- 在 `https://qoder.cn/account/integrations` 创建。
- CLI/SDK 可直接通过环境变量 `QODERCN_PERSONAL_ACCESS_TOKEN` 使用。
- 代表个人用户身份，沿用该用户的权限和 Credits。
- CLI 会把 PAT exchange 成短期 job token；SDK 文档提示 PAT 不会自动刷新，失效后需新 PAT/新会话。
- 适合：本地脚本、CI、单人 POC。
- 不适合：多租户/生产服务、长期无人值守、需要组织级计费隔离的场景。

### 3.3 Service Account（SA）Key 与 SAT

- 组织管理员创建 Service Account 和长期 Key，可设置 Credits 上限。
- CLI/SDK 使用 SA Key 换取短期 SAT（默认 1 小时；接口允许 1 秒至 43,200 秒，即最长 12 小时）。
- Agent SDK 支持 `serviceAccount({ serviceAccountKey })`，也支持 `serviceAccount({ fetchServiceAccountToken })` 回调：
  - 前者会让 SDK/qoderclicn 持有并刷新 SA Key；
  - 后者由宿主应用保管 SA Key、执行 exchange，把 SAT 交给 qoderclicn。**这是宿主侧保管长期凭据的官方设计方向。**
- Cloud Agents Managed API 可直接用 SA Key 作 Bearer，也可先换 SAT；生产建议服务端保管，不发给终端用户。
- SAT scope 需按用途申请，文档示例：
  - CLI/Agent SDK：`models.read chat.completions`
  - Cloud Agents：`qca.access`；同时调 Forward 和 Managed 时 `qca.access forward.access`
- 结论：**生产自动化应使用 SA；长期 SA Key 必须放宿主/密钥管理系统。**

### 3.4 Cloud Agents API 的 Bearer

- 端点：`https://api.qoder.com.cn/api/v1/cloud/*`
- 认证：`Authorization: Bearer <PAT | SA Key | SAT>`
- 个人空间用 PAT；企业空间用绑定业务空间的 SA。
- 这是最接近“服务端 API 集成”的形态，但它是 **Agent/Session/Event API**，不是 OpenAI chat/completions 兼容接口。
- 当前文档标注 API 为 Beta。

### 3.5 组织 OpenAPI API Key

- 在组织设置中创建，最长约 1 年。
- 用于成员、群组、计费组、模型可见性、用量、服务账号管理等 `/v1/organizations/...` 管理接口。
- 模型 API 只查询/管理模型档位和可见范围，不是模型推理 API。
- 不能把它当成 Qoder coding agent 的运行时 key。

## 4. 本地流量探测确认（只做认证路径确认，无真实凭据）

在 2026-12-06 使用 npm 包 `@qodercn-ai/qoderclicn@1.1.106` 做了假 token 流量探测（不包含任何真实凭据）：

1. 设置假 `QODERCN_PERSONAL_ACCESS_TOKEN` 启动 `qodercn -p ...`。
2. CLI 先请求：
   ```text
   POST https://gateway.qoder.com.cn/api/v1/jobToken/exchange
   body: {"personal_token":"<redacted>","machine_id":"<uuid>"}
   ```
3. 伪造 exchange 成功响应后，CLI 后续用返回的 job token 发送：
   ```text
   Authorization: Bearer <job-token>
   GET /api/v1/userinfo
   GET /api/v1/organizations/<org>/tags
   GET /algo/api/v2/model/list
   GET /api/v3/user/status
   ...
   ```
   且部分请求还带有 `cosy-*` 系列请求头、machine identity 等专有字段。
4. 这证明：**Qoder CLI 不是“拿一个固定 API key 直接发模型请求”的客户端，而是有独立的身份交换、机器标识和专有 header 生成逻辑。**

说明：上述端点/字段来自客户端包行为探测，不应视为稳定的公开 API 契约；升级 CLI 版本必须回归。

## 5. 为什么现有 SHE model-proxy 不适用

现有 `HostModelProxy` 的能力边界：

```text
sandbox agent
  Authorization: Bearer she-cap-xxx
    -> host proxy 校验 capability
    -> 读 host credential store 取静态 secret
    -> Authorization: Bearer <static secret>
    -> 固定 upstream / path / model allowlist
```

和 Qoder 的差异：

| 差异 | 影响 |
|---|---|
| Qoder CLI 先 exchange PAT 为 job token | 只注入静态 Bearer PAT 不够，CLI 自己会发起 exchange |
| SA Key 需 exchange 为 SAT，且会刷新 | 静态 secret 注入不能维持长任务 |
| Qoder gateway 非 OpenAI-compatible | 现有 `/v1/`、`model` 白名单、usage collector 等假设不成立 |
| 专有 `cosy-*`、machine identity、加密/签名 header | 不能简单用一个反向代理替换 Authorization |
| SDK 的 auth payload / host token provider 是 SDK 控制协议 | 不是通用 HTTP API key 注入 |
| CLI 默认使用 HTTPS 且公开文档未提供 base URL override | 做 sidecar 需要 TLS 终止/egress 代理或等待官方 endpoint 配置能力 |
| 交互式登录态存在本地配置目录 | 在 sandbox 内要么重新登录，要么复制登录态，均不理想 |

因此应新增 **Qoder credential adapter / auth broker**，而不是把 Qoder 当作普通 OpenAI provider 接入 `model-proxy`。

## 6. 推荐方案

### 方案 A：Cloud Agents API（优先评估）

适用条件：可以接受 Agent 在 Qoder 云沙箱执行，而不是必须在 SHE sandbox 内执行。

架构：

```text
SHE control plane / worker
  -> https://api.qoder.com.cn/api/v1/cloud/*
  -> PAT / SA Key / SAT only on SHE host
  -> Agent 在 Qoder 云沙箱运行
  -> SSE 事件回传 SHE
```

优点：

- 长期凭据完全不进 SHE sandbox。
- 直接对上 Qoder 官方 API，不需要 MITM / 专有 header 适配。
- Qoder 负责 Agent 运行、工具执行、部分隔离和审计。

限制：

- SHE 无法控制 Qoder 云沙箱的内核、挂载、网络和资源。
- 工作区/文件需要通过 Files API、GitHub repo 或其他资源机制同步，不能直接复用 SHE 的 workspace 语义。
- API 仍为 Beta；计费包含云沙箱时长。
- 若有 self-hosted Environment 需求，目前公开的是 work poll/ack/heartbeat API，官方 worker runtime 和认证细节不足，需要向 Qoder 确认。

### 方案 B：SHE sandbox 内运行 qodercn + Qoder auth sidecar（保留 SHE sandbox）

目标边界：

```text
SHE sandbox (qodercn)
  -> 只访问 Qoder auth/egress sidecar
  -> sidecar 持有/换取 Qoder 短期 token
  -> Qoder gateway / openapi
```

长期 secret：

- PAT / SA Key 只存 SHE host credential store（0700 dir / 0600 file）。
- sidecar 通过宿主 UDS 或内部网络向 host broker 请求：
  - PAT -> job token exchange；
  - SA Key -> SAT exchange；
  - 到期前刷新；
  - revoke / Credits 上限 / per-sandbox 预算。
- sandbox 只拿到短 TTL token；或由 sidecar 拦截 exchange 请求，在 exchange 请求里替换成真实 PAT/SA Key 并返回真实短期 token。

最低实现范围：

1. `@she/credential-store` 新增 Qoder credential 类型：`qoder_pat`、`qoder_service_account`。
2. 新增 `QoderAuthCredentialBroker`：
   - PAT exchange / refresh；
   - SA Key -> SAT exchange；
   - 短期缓存、并发去重、过期刷新；
   - metadata-only audit；
   - 每个 sandbox 的预算/配额。
3. 新增 Qoder egress/auth sidecar：
   - sandbox 通过内部网络或 `HTTPS_PROXY` 访问；
   - 只允许 `*.qoder.com.cn` 白名单中的必要域名；
   - 最好 TLS 终止 + 本地 CA，sandbox 用 `NODE_EXTRA_CA_CERTS` 信任；
   - 拦截 `jobToken/exchange`、`serviceToken/exchange` 等认证路径；
   - 不允许 sandbox 直连公网；
   - sidecar 故障时 fail closed。
4. Qoder agent recipe：
   - 固定 `@qodercn-ai/qoderclicn@1.1.106`（或经审核版本），不要 latest；
   - 用 `-p --output-format stream-json` 或 ACP `--acp` 对接 SHE adapter；
   - session resume 用 `--session-id` / `--resume`；
   - 权限模式显式收窄，禁用 `--yolo`；
   - 持久 home 中不写 auth secret。
5. SHE driver / adapter：
   - 新增 `agent-qoder` driver；
   - 解析 Qoder CLI stream-json 事件；
   - 健康检查：`qodercn --version` + `--list-models`（无 secret 输出）；
   - 诊断只返回账号可用性/模型列表 metadata，不返回 token。

风险：

- Qoder CLI 的 auth/header 行为是封闭实现，升级可能变化。
- 若只能让 sandbox 内 CLI 获得真实短期 job token/SAT，则存在“sandbox 内可读取短期 token”的残余风险；这不是现有 model proxy 那种不可用的 opaque capability。
- TLS MITM sidecar 需要维护 CA、证书更新和域名 allowlist。
- 需要确认官方是否允许/支持自定义 endpoint 或代理；如果没有，TLS MITM 是外部适配，不是官方集成契约。

### 方案 C：直接把 PAT / SA Key 注入 sandbox（不推荐）

```text
QODERCN_PERSONAL_ACCESS_TOKEN=...
# 或
QODERCN_SERVICE_ACCOUNT_KEY=...
```

问题：

- Agent 可以 `env`、读 `/proc/self/environ`、读 shell 历史、读日志。
- 长期 PAT / SA Key 泄露后可以跨 sandbox、跨任务使用。
- 与 SHE 现有 `ADR-0006` 的 credential boundary 直接冲突。

仅可作为短期 POC 或一次性、低权限、短 TTL 的验证手段。

## 7. POC 验收清单

在决定采购/排期前建议做以下 POC：

- [ ] 用测试 SA 在宿主完成 SA Key -> SAT exchange，确认 scope 和 TTL。
- [ ] 用 qodercn 1.1.106 在无浏览器环境验证 `QODERCN_JOB_TOKEN` / SDK host token payload 是否稳定可用（如官方允许）。
- [ ] 启动最小 TLS/egress sidecar，验证 sandbox 内 `qodercn` 能完成登录、模型列表、一轮 headless task。
- [ ] 验证超过 token TTL 的长任务能否自动刷新且不中断。
- [ ] 验证 stream-json / ACP 的事件、session resume、取消、超时。
- [ ] 验证真工具执行和权限拒绝行为。
- [ ] 在 sandbox 内扫描：env、`/proc`、`~/.qoder-cn`、workspace、日志、artifact、tool output，确认无长期 secret。
- [ ] 验证 sidecar 停止/网关不可达时 fail closed，不回退直连。
- [ ] 验证 SA 额度上限、key revoke、capability revoke 生效。
- [ ] 验证 Qoder 域名白名单和出口代理兼容性。
- [ ] 与 Qoder 确认 Cloud Agents API Beta 的 SLA、数据留存和自托管 worker 支持范围。

## 8. 需要向 Qoder 确认的问题

1. Qoder CN CLI / Agent SDK 是否有官方的 base URL / gateway endpoint override 或 credential provider hook？
2. 是否存在官方支持的 headless 长期 token 注入/刷新机制，而不是在 sandbox 内放 SA Key？
3. 同一 Service Account Key 的 scope 能否同时覆盖 CLI/Agent SDK（例如 `models.read chat.completions`）和 Cloud Agents（`qca.access`）？
4. Cloud Agents 的 self-hosted Environment 是否提供官方 worker runtime？worker 如何认证、如何执行工具、凭证如何隔离？
5. Cloud Agents API Beta 的生产 SLA、限流、数据驻留、留存和删除策略。
6. 企业采购上，Agent SDK / CLI / Cloud Agents 是否都可走 SA 后付费，还是需要单独购买套餐；Credits 单价和结算口径。

## 9. 参考

- Qoder CN CLI 登录与认证：https://docs.qoder.cn/cli/authentication
- Qoder CN CLI 认证排障：https://docs.qoder.cn/cli/troubleshoot-auth
- Qoder CN CLI 脚本运行：https://docs.qoder.cn/cli/run-in-scripts
- Qoder CN CLI ACP：https://docs.qoder.cn/cli/acp
- Qoder Agent SDK 概览：https://docs.qoder.cn/cli/sdk/overview
- Qoder Agent SDK 认证：https://docs.qoder.cn/cli/sdk/authentication
- Qoder Agent SDK 工作原理：https://docs.qoder.cn/cli/sdk/how-it-works
- Qoder Cloud Agents 概览：https://docs.qoder.cn/cloud-agents/overview
- Qoder Cloud Agents API 概览：https://docs.qoder.cn/cloud-agents/api-overview
- Qoder Cloud Agents 认证：https://docs.qoder.cn/cloud-agents/api-authentication
- Qoder Cloud Agents 计费：https://docs.qoder.cn/cloud-agents/billing
- Qoder Cloud Agents 环境（含 self_hosted）：https://docs.qoder.cn/cloud-agents/environments
- Qoder Cloud Agents Work API：https://docs.qoder.cn/cloud-agents/pull-work-item-poll-new
- Qoder 企业服务账号：https://docs.qoder.cn/enterprise/service-account
- Qoder 服务账号 API：https://docs.qoder.cn/enterprise/service-account-api
- Qoder 组织 OpenAPI 概览：https://docs.qoder.cn/enterprise/teams-openapi
- Qoder 账号与订阅：https://docs.qoder.cn/product-overview/account-and-subscription
- Qoder 计费说明：https://docs.qoder.cn/product-overview/billing-description

## 10. 安装方式确认（2026-12-06）

### 10.1 官方推荐：安装脚本 / 原生独立二进制

官方文档明确推荐使用安装脚本：

```sh
# macOS / Linux
curl -fsSL https://static.qoder.com.cn/qoder-cli-cn/install.sh | bash
```

```powershell
# Windows PowerShell
irm https://static.qoder.com.cn/qoder-cli-cn/install.ps1 | iex
```

安装脚本会：

- 检测 OS / CPU（Linux 会区分 glibc/musl）；
- 从 `https://static.qoder.com.cn/qoder-cli-cn` 拉取 manifest 和压缩包；
- 校验 SHA-256；
- 解压 `qoderclicn` 并调用二进制自带的 `install` 子命令放置入口。

支持平台：macOS、Linux、Windows；arm64/amd64；Windows arm64 暂不支持。

### 10.2 npm 可以，但官方标注“不推荐新安装使用”

官方命令：

```sh
npm install -g @qodercn-ai/qoderclicn
```

要求 Node.js >= 20.18.1。

实测（临时 prefix，不使用真实账号）：

```sh
npm_config_cache=/tmp/npm-cache \
npm install -g --prefix /tmp/qoder-npm-test \
  @qodercn-ai/qoderclicn@1.1.106 --no-audit --no-fund
```

结果：

- npm 安装成功，生成两个入口：
  - `qodercn`
  - `qoderclicn`
- `qodercn --version` 输出 `1.1.106`。
- npm 11 默认会拦截 `postinstall` / `sharp` install script；本次安装虽被拦截，`--version` 仍可运行。生产镜像应显式审计并决定是否允许脚本，不能依赖“碰巧能跑”。
- 官方文档说明 npm 包通过 Node.js 跑 JavaScript bundle，不使用原生独立运行时，性能和 Windows 体验不如安装脚本。

结论：**sandbox 镜像可以用 npm 安装，但应固定版本并只在镜像构建期安装；运行期不要 `npm install`。**

### 10.3 sandbox 镜像建议

- 固定版本，例如 `@qodercn-ai/qoderclicn@1.1.106`，不要 `latest`。
- 若使用 npm，安装到镜像的 `/opt/she/agents/qoder/<version>`，入口链接到 `/usr/local/bin/qodercn`，不要安装到会被持久 home 覆盖的 `/home/agent/.local`。
- 若使用官方安装脚本，在 Dockerfile 构建期执行，并锁定版本/manifest；不要在容器启动时下载。
- 必须关闭自动升级：
  ```json
  {"general": {"enableAutoUpdate": false}}
  ```
  否则 sandbox 运行期可能尝试下载新版本，既破坏可复现性，也可能在只读 rootfs 上失败或引入供应链风险。
- `QODERCN_CONFIG_DIR` 指向每任务临时目录，任务结束随 sandbox 销毁；不要用持久共享 home 保存 `.qoder-cn/.auth`。
- 入口二进制需要能在空 `HOME`、只读 rootfs、非 root 用户、无浏览器环境下启动。
- 镜像构建后做 smoke test：`qodercn --version`、`qodercn --help`、`qodercn -p ...` 在断网/无凭据下应给出稳定认证错误而不是崩溃。

## 11. 把登录凭据/认证放进 sandbox 的风险评估

### 11.1 先区分三种“放进去”

| 做法 | 风险等级 | 说明 |
|---|---|---|
| 长期 OAuth 登录态 / PAT / SA Key 放进 sandbox | **高** | Agent 可直接读、复制、外传；等同于把账号交给不可信代码 |
| 只放短 TTL SAT / job token，且每任务重新签发 | **中** | 泄露窗口和影响面可控，但 agent 仍可在有效期内滥用 |
| sandbox 只有占位 token，真实认证在宿主/sidecar 注入 | **低到中** | 最接近现有 model proxy，但需要 Qoder 专用 auth/egress sidecar，不能简单复用 |

### 11.2 主要攻击路径

1. **环境变量读取**：`env`、`/proc/self/environ`、子进程继承。
2. **配置/凭据文件读取**：`~/.qoder-cn/.auth`、credential store、日志、shell history。
3. **同用户进程/文件检查**：agent 的 shell 与 CLI 同用户，能读 CLI 进程可读的文件；`/proc/<pid>/mem` 取决于 ptrace/Yama 配置。
4. **MCP / 插件 / Skill / 依赖供应链**：这些扩展在 sandbox 内运行，可执行任意代码。
5. **提示词注入 / 恶意仓库**：诱导 agent 执行 `cat ~/.qoder-cn/...`、`curl` 带 token 外传，或调用 Qoder API 做未授权操作。
6. **日志/诊断/崩溃报告**：debug 模式、工具输出、artifact、错误信息可能带出认证 header 或 token。
7. **持久 home 复用**：token 留在持久 home，后续任务或另一个 agent 可复用。
8. **共享 SA / PAT**：一个 sandbox 泄露会影响所有使用同一凭据的 sandbox/任务。

### 11.3 影响面比普通模型 key 更大

Qoder 登录凭据不是只用于“发一次模型请求”：

- PAT 代表个人用户身份，可能访问该用户的 Qoder 资源、会话、组织信息等；
- SA Key 代表组织自动化身份，可换取新的 SAT，影响组织额度和资源；
- job token / SAT 虽然短期，但通常仍可调用 Qoder 多个 API，不只是某个模型路径；
- 凭据可被用于跨 sandbox、跨任务滥用，且审计上难以区分是 agent 被注入还是用户本人操作；
- 成本风险是 Credits，而不是单次固定 token 费用，滥用可能快速消耗额度。

因此它和“把 OpenAI key 放进 sandbox”不同，更接近“把一个可刷新、多 API 能力的账号会话放进 sandbox”。

### 11.4 如果必须在 sandbox 内运行，最低风险控制

1. **只使用专用 Service Account，不用个人 PAT**；每个环境/租户独立 SA、独立 Key、独立 Credits 上限。
2. **sandbox 内不放长期 Key / refresh token**。宿主在任务开始时换出短 TTL SAT/job token，任务结束吊销或让其过期。
3. **一任务一 sandbox**，home 临时化，任务后销毁；不要复用带 `.qoder-cn/.auth` 的持久 home。
4. **网络白名单**：sandbox 只能访问 Qoder auth/egress sidecar；sidecar 只放行 `*.qoder.com.cn` 必要域名；禁止任意公网。
5. **权限收窄**：不用 `--yolo`；限制工具和目录；不加载不可信 MCP/插件/Skill；禁用自动更新。
6. **日志与诊断脱敏**：禁止 debug 输出认证 header；不把 token 写进 artifact、event、prompt、workspace。
7. **用量与吊销**：SA Credits 上限、per-sandbox 预算、异常用量告警、Key/Token 轮换和撤销。
8. **接受残余风险**：只要 agent 有 shell 且 CLI 使用真实 token，就无法保证 token 不被 agent 读取。要做到“不可读”，必须把认证放到 sandbox 外的 sidecar/broker，或使用 Cloud Agents。

### 11.5 建议的落地取舍

- **POC/内部低风险场景**：可以先把短 TTL SA token 注入 sandbox，验证功能；同时启用专用 SA、Credits 上限、网络白名单和一次性 sandbox。
- **生产/多租户/不可信代码场景**：不要把长期登录态或可刷新凭据放进 sandbox；走 Qoder auth sidecar 或 Cloud Agents。
- **如果安全评审要求“与现有 model proxy 同等隔离”**：sandbox 内放登录凭据的方案不达标，应直接否决。

## 12. 在 sandbox 内脚本安装 Qoder 对 SHE 架构的影响

### 12.1 安装脚本实际写了什么

实测在临时 HOME 中执行 `qoderclicn install --force`，观察到只写入用户可写目录：

```text
$HOME/.qoder-cn/bin/qoderclicn/qoderclicn-<version>
$HOME/.local/bin/qoderclicn -> ...
$HOME/.qoder-cn/entry/qodercn
$HOME/.qoder-cn/entry/qoder-cn
$HOME/.qoder-cn/.auth/...
$HOME/.qoder-cn/logs/...
$HOME/.bashrc
$HOME/.profile
```

因此：

- 安装脚本本身没有触碰宿主 home、Docker socket、broker socket 或其他 sandbox 的目录。
- 在 SHE broker 的 `--read-only` rootfs 下，默认安装目录应落在 `/home/agent`；该目录是 per-sandbox 可写 bind mount，不会跨 sandbox 共享。
- 但安装脚本会修改 `.bashrc` / `.profile`、写入日志和 auth 目录，并可能自己更新二进制；这些都属于 sandbox 内的持久状态。

### 12.2 直接隔离边界是否被打破

在现有 broker 设计下，**没有直接打破**：

```text
SHE control plane
  -> broker（唯一 Docker socket 持有者）
  -> sandbox container
       - 无 Docker socket
       - cap-drop ALL
       - no-new-privileges
       - read-only rootfs
       - 固定 per-sandbox workspace/inbox/outbox/home/cache
       - 不挂宿主 home
```

所以 Qoder 进程即使完全被 prompt injection 控制，正常情况下也只能：

- 读写自己的 `/workspace`、`/home/agent`、`/cache`、`/tmp`；
- 写自己 `/outbox`；
- 通过 `docker exec` 启动的进程执行容器内命令；
- 无法直接控制其他 worker 的容器，也无法直接拿到 broker/control-plane socket。

### 12.3 但会放大四类跨 sandbox 影响

#### A. 共享 Qoder 账号/SA 的凭据与额度

这是最大影响面。

如果多个 Qoder worker 共用同一 PAT / SA：

- 一个 sandbox 里的 token 泄露，会影响所有共用该身份的 worker；
- 攻击者可以用同一 token 发起新的 Qoder 会话、消耗 Credits；
- 审计上无法自然区分是哪个 sandbox 的操作；
- Qoder 侧的资源/会话访问范围可能超出单个 SHE worker。

结论：**Qoder worker 必须做到一 worker 一 SA 或至少一任务一短期 token；不能共用个人 PAT。**

#### B. 网络出口与内部横向移动

如果 Qoder sandbox 使用普通 `egress` bridge：

- 它可以访问宿主机可达的 LAN/内网地址；
- 可能探测同一 Docker bridge 上的其他容器或内部服务；
- 如果 Qoder 支持 remote/cloud 功能，还可能主动连接 Qoder 云端创建外部会话。

SHE 需要为 Qoder 增加受控 egress，而不是普通 bridge：

- 每 sandbox 独立 internal network；
- 唯一出站是 auth/egress sidecar；
- sidecar 只放行 `*.qoder.com.cn` 必要域名；
- 禁止 worker 之间互访；
- 禁止访问 broker/control-plane 所在网段。

#### C. 消息、artifact 和 secretary agent 的 prompt injection

Qoder worker 的输出会经过：

```text
qoder worker
  -> /outbox / artifact / message
  -> broker
  -> main actor / secretary agent
```

即使 broker 的 `allowedCallers` / `allowedTargets` 阻止了 Qoder 直接给其他 worker 发消息，secretary/main 仍会把 Qoder 的输出作为上下文或输入处理。

风险：

- Qoder 的“任务报告”可以包含对 secretary 的指令注入；
- artifact 中可能包含恶意脚本、提示词、链接或伪造的工具结果；
- 如果 secretary 自动执行/转交 artifact，影响会扩散到其他 worker；
- 如果 Qoder 能通过 `allowedTargets` 直接向其他 worker 发消息，影响更大，应默认禁止。

建议：

- Qoder worker 默认 `allowedCallers=['main']`、`allowedTargets=[]`；
- 所有 worker 输出一律视为不可信数据，不当作系统指令；
- artifact 入库和转交前做类型/大小/内容检查；
- secretary 不应自动执行 worker 产物；
- 记录 message/artifact 的来源 sandbox 和 agent id。

#### D. 资源与进程生命周期

Qoder 是长任务型 agent，可能：

- 启动多个子进程、subagent、MCP server；
- 写入大量 session/log/cache；
- 在 SHE 取消任务后继续运行。

现有 broker 已有 CPU/memory/pids 限制，但：

- `/home/agent` 和 `/cache` 是 host bind mount，当前没有 per-sandbox 磁盘配额；
- `docker exec` 超时只是 kill docker CLI 进程，不能保证容器内整个进程树被杀掉；
- Qoder 的 auto-update、session 历史、插件缓存可能持续占用宿主磁盘。

这会间接影响其他 worker：磁盘满、宿主 IO 抖动、pids/CPU 竞争。

建议：

- 为 Qoder sandbox 设置更严格的 memory/pids/CPU；
- 增加 per-sandbox 磁盘配额或至少容量监控/告警；
- 任务取消时使用容器级进程清理或临时容器销毁；
- 任务结束即销毁 sandbox；
- 禁止 auto-update，限制日志和 session 持久化。

### 12.4 对 SHE 既有设计契约的挑战

| SHE 契约 | 影响 | 结论 |
|---|---|---|
| broker 唯一 Docker 控制面 | 未被打破 | 继续保持 |
| per-sandbox 固定挂载/路径隔离 | 未被打破 | 但需磁盘配额和 egress 约束 |
| Agent Runtime Recipe：固定镜像 + 固定版本 | 被削弱 | 不要在运行期装 latest；应预构建镜像并锁 digest |
| 不可变 rootfs | 未被打破 | 安装必须写 per-sandbox home，不能写 rootfs |
| credential boundary（ADR-0006） | 被明显挑战 | 长期 Qoder 登录凭据不能进 sandbox；只能放短期 token 或外部 sidecar |
| model-proxy opaque capability | 不适用 | Qoder 需要专用 auth/egress proxy，不能冒充普通 model proxy |
| worker 消息 actor 权限 | 未被打破，但需正确配置 | Qoder 默认只允许 main 调用，不允许直连其他 worker |
| worker 输出可信度 | 被挑战 | 所有 Qoder 输出都按不可信输入处理 |
| 进程生命周期 | 当前实现不足 | 需要进程树清理/容器销毁策略 |

### 12.5 最终架构判断

- **Qoder 作为 worker 放在 SHE sandbox：架构上可行，不会自动突破 broker 的隔离边界。**
- **但它不是“无害的普通 worker”**：它自带账号认证、自动更新、插件/MCP、长任务和外部 API 能力，会显著放大凭据、网络、输出注入和资源风险。
- **SHE 不需要推翻整体架构，但需要补三类能力：**
  1. Qoder 专用 credential/auth sidecar；
  2. Qoder 专用 egress 和域名白名单；
  3. worker 输出不可信化、磁盘/进程生命周期治理。
- **如果只是把安装脚本和 PAT/SA Key 一起丢进 sandbox，而不同时补这些能力，不建议上生产。**

## 13. 做 Qoder 凭证接口的可行性、难度与合规风险

### 13.1 Qoder 是不是开源

需要分开看：

| 部分 | 公开状态 |
|---|---|
| Qoder CN 服务、模型、网关、账号体系 | 商业闭源服务 |
| Qoder CLI 分发包 | npm 包自带 Apache-2.0 LICENSE，NOTICE 说明基于 Qwen Code；但没有看到官方公开的 Qoder CLI 源码仓库，npm 里是构建后的 bundle |
| Qoder Agent SDK | npm 包 `@qodercn-ai/qodercn-agent-sdk` 的 LICENSE 是 “SEE LICENSE IN LICENSE”，内容指向 Qoder Product Service Terms，属于专有许可 |
| Cloud Agents 官方 SDK / 示例 | 有 MIT / Apache-2.0 仓库和 SDK，例如 `QoderAI/qoder-cloud-agents-sdk-ts` |
| Qoder 后端 API / gateway | 未公开为开放协议 |

所以准确的结论是：

- **Qoder 平台本身不是开源的。**
- **部分客户端/SDK 以开源或宽松许可证分发，但这不等于认证协议是公开、稳定、可依赖的。**
- **官方支持的集成面是 Cloud Agents API 和 Agent SDK，而不是让你自己拦截/复刻 CLI 内部认证。**

### 13.2 做“凭证接口”的三种难度层级

#### 层级 1：Cloud Agents API 客户端

难度：低。

你只需要：

```text
SHE host credential store
  -> Authorization: Bearer <PAT | SA Key | SAT>
  -> https://api.qoder.com.cn/api/v1/cloud/*
```

这是官方公开 API，凭证放宿主、不 reverse engineer、不需要实现 Qoder 内部 token exchange。对于“凭证放 sandbox 外”的目标，这是成本最低、风险最低的路线。

#### 层级 2：使用 Agent SDK 官方的 host token callback

难度：中。

Qoder Agent SDK 文档支持：

```ts
serviceAccount({
  fetchServiceAccountToken: async () => {
    // 宿主保管 SA Key，换取 SAT
    return { token: sat, expiresAt }
  }
})
```

这个能力的意义是：SA Key 可以留在宿主，SDK/qoderclicn 只拿到 SAT。它不是“自定义 Qoder 认证协议”，而是官方 SDK 提供的认证扩展点。

限制：SDK 仍然在本地启动 qoderclicn；如果 SHE 要求 CLI 在 sandbox 中执行工具，这个 callback 如何跨 sandbox 边界使用，需要看 SDK 是否支持远程 runtime，目前公开文档没有给出跨容器 host callback 方案。

#### 层级 3：拦截 Qoder CLI 内部认证流量，做 MITM/credential broker

难度：高，且不建议作为长期方案。

需要处理：

- `POST /api/v1/jobToken/exchange`、`jobToken/refresh` 等内部端点；
- PAT -> job token、SA Key -> SAT 的 token 生命周期；
- `machine_id` / machine token；
- `cosy-*`、`x-gw-*` 等专有请求头；
- 响应加密/签名、错误码和版本差异；
- CLI 自动升级后的协议变化；
- 每个版本的回归测试。

这些端点没有公开 API 契约，属于实现细节。技术上可以通过本地流量抓包复刻，但维护成本很高，且升级后随时可能失效。

### 13.3 法律和服务条款风险

Qoder CN 用户协议明确包含：

- 不得修改、改编、翻译本服务所使用的软件、技术、材料；
- 不得通过反向工程、反编译、反汇编或其他类似行为获得源代码；
- 未经书面同意，不得直接对外商业化，或基于本服务二次开发形成类似插件应用对外商业化。

同时，账号条款强调账号仅供本人使用，不得共享、出借、转让账号凭据。

这不等于“所有内部自动化都禁止”，但意味着：

- 用 MITM/抓包方式复刻 CLI 认证协议，存在被认定为反向工程/修改适配的风险；
- 多用户/多 worker 共享个人账号或 PAT，存在账号共享和合规风险；
- 如果之后对外提供类似 Qoder 的 Agent 能力，商业化条款风险更高；
- 官方可能随时变更协议或封禁异常调用，SHE 不应把核心能力建立在这种未公开接口上。

建议在任何非 POC 落地前，向 Qoder 企业销售/支持索取**书面确认**：是否允许在企业内部 worker 中通过 sidecar/代理注入短期 token，是否允许自建认证代理，是否允许多 sandbox 共用一个 SA。

### 13.4 Qoder “喜不喜欢”这种接口

不能替 Qoder 表达态度，但从公开信息看：

- **官方明确提供了 Cloud Agents API 和 Agent SDK host token callback**，说明他们并不反对服务端集成和自动化。
- **没有公开的“CLI 凭证 broker API”**，也没有看到官方文档支持第三方在 sandbox 内做认证代理/MITM。
- 用户协议禁止反向工程和未授权修改适配，因此**未公开的拦截式凭证接口大概率不是官方鼓励的路径**，出问题也很难获得支持。
- 最稳妥的做法不是“猜 Qoder 的态度”，而是让 Qoder 提供一个官方支持的方案：
  1. 官方 headless token provider / credential broker；
  2. 官方 gateway base URL 或 egress proxy 支持；
  3. Cloud Agents self-hosted worker 的官方 runtime 和认证规范；
  4. 企业 SA 在容器化 worker 中的推荐用法。

### 13.5 推荐决策

- **如果目标是“稳定、可维护、凭证在 sandbox 外”：优先 Cloud Agents API，或者使用 Agent SDK 官方 host token callback。**
- **不建议把核心能力建立在 CLI 内部 token exchange 的抓包/复刻上。**
- **如果必须在 SHE sandbox 内跑 qodercn：先向 Qoder 确认官方认证注入方式；在确认前只做 POC，不做生产承诺。**
- **如果 Qoder 不提供官方 sidecar/token provider：那就意味着“Qoder worker 放 sandbox 内 + 长期凭据完全在 sandbox 外”这个组合没有官方支持路径，SHE 只能选择 Cloud Agents 或接受短期 token 进入 sandbox 的残余风险。**
