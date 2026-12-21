# Model Credential Proxy 原理与实现

> 日期：2026-11-30
> 状态：HostModelProxy、capability 持久化/额度/审计、sandbox sidecar 网络、agent 自动配置与 PWA API key 分配已实现
> 关联：`docs/ADR-0006-model-credential-boundary.md`、`docs/CREDENTIAL-STORE.md`

## 1. 一句话原理

**真实 API key 只存在于宿主侧；sandbox 里的 agent 拿到的是一个假的、短期的、可撤销的 capability token。**

sandbox agent 以为自己在调用模型 provider，实际调用的是 SHE 宿主侧 model credential proxy。
proxy 在请求离开宿主前，把 capability token 替换成真实 provider key。

```text
sandbox agent
  Authorization: Bearer she-cap-xxxxx
        │
        ▼
SHE host model proxy
  ├─ 校验 capability token
  ├─ 校验 provider / path / model / TTL
  ├─ 从 host credential store 读取真实 key
  └─ 替换 Authorization
        │
        ▼
provider API
  Authorization: Bearer [REDACTED_PROVIDER_KEY]
```

provider 只看到真实 key；sandbox 永远看不到真实 key。

## 2. 为什么不是直接把 key 传给 sandbox

如果通过环境变量、argv、stdin 或临时文件把 raw key 放进 sandbox：

- agent 的 shell/tool 可以读取；
- prompt injection 可以诱导 agent 执行 `env`、读 `/proc`、读临时文件；
- 临时文件仍可能被日志、崩溃报告、tool output 捕获；
- 短期注入只缩小时间窗口，不改变“agent 能持有 key”这个事实。

proxy 方案改变的是权限模型：

```text
以前：agent 持有长期 provider key
现在：agent 持有短期、受限、可撤销的 capability
```

即使 capability 被泄露，攻击者也只能在额度、模型、路径和有效期内滥用它，不能拿到长期 provider key，也不能跨 sandbox 使用。

## 3. 实际调用流程

### 第一步：宿主保存真实 key

```sh
printf '%s' "$OPENAI_API_KEY" | \
  she credential set openai-main --provider openai --label "OpenAI main"
```

真实 key 存储在宿主机：

```text
$SHE_CONFIG_HOME/credentials/openai-main.json
权限 0600
```

### 第二步：为 sandbox 签发 capability

控制面/broker 为该 sandbox 创建：

```ts
{
  capabilityId: 'cap-...',
  sandboxName: 'sbx-main',
  provider: 'openai',
  credentialId: 'openai-main',
  upstreamBaseUrl: 'https://api.openai.com',
  allowedPathPrefixes: ['/v1/'],
  allowedModels: ['gpt-5.1', 'gpt-5.1-mini'],
  expiresAt: now + 30d  // 默认 30 天；交互式 sandbox 不应因 1 小时 TTL 中断
}
```

并生成 opaque token：

```text
she-cap-<random>
```

真实 key 不进入 capability，也不进入 token。

### 第三步：sandbox agent 使用假 token

在 OpenCode/Qwen/dsh 的 provider 配置中填写：

```text
Base URL: http://<she-model-proxy>/v1
API key:  she-cap-<random>
```

agent 发出的请求：

```http
POST /v1/chat/completions
Authorization: Bearer she-cap-<random>

{"model":"gpt-5.1",...}
```

### 第四步：proxy 注入真实 key

proxy 处理：

1. 从 `Authorization` 提取 opaque token；
2. 用 SHA-256 hash 查 capability；
3. 检查 token 是否过期；
4. 检查 path 是否在 allowlist；
5. 检查 JSON body 的 `model` 是否在 allowlist；
6. 从 host credential store 读取真实 provider secret；
7. 删除 sandbox 的 authorization header；
8. 注入真实 `Authorization: Bearer <provider-key>`；
9. 转发到 capability 固定的 upstream；
10. 响应流式回传；
11. 记录不含 secret 的审计 metadata。

## 4. Control-plane 管理 API

新增：

```text
GET    /v1/admin/model-credentials
GET    /v1/admin/model-proxy/capabilities
POST   /v1/admin/model-proxy/capabilities
PATCH  /v1/admin/model-proxy/capabilities/:id
DELETE /v1/admin/model-proxy/capabilities/:id
```

`PATCH` 用于把已有 capability 重新绑定到另一条宿主 credential/provider target：
capability id、opaque token、TTL、usage 计数和 request/token 预算都保持不变。
因此运行中的 sandbox 不需要重启 sidecar，secret 也从未进入 sandbox。

- `model-credentials` 只返回 metadata；
- capability list 不含 token；
- issue 响应只返回一次 opaque token；
- revoke 按 capability id。

### 4.0 Capability 过期与自动续期

默认 capability TTL 为 **30 天**。Broker 在以下时机检查 capability：

- sandbox start / restart；
- model-proxy 健康检查；
- 诊断修复；
- Agent task/chat resolve（control-plane 先触发一次 model-proxy health）。

当 capability 缺失、已过期或进入续期窗口（TTL 的 10%，限制在 5 分钟到 1 小时）：

1. 通过 control-plane admin API 签发新 capability；
2. 原子替换 sidecar-only token 文件；
3. 撤销旧 capability；
4. 更新 broker registry 中的 capability id/expiresAt；
5. 写入 metadata-only audit；
6. sidecar 下一请求自动读取新 token，无需重启。

手动“轮换 Proxy Token”也是续期：保留 capability id/usage，同时从当前时间重新计算完整 TTL。

CLI：

```sh
she proxy credentials
she proxy list

she proxy issue \
  --sandbox sbx-main \
  --provider openai \
  --credential-id openai-main \
  --upstream https://api.openai.com \
  --ttl 30d \
  --models gpt-5.1,gpt-5.1-mini

she proxy revoke <capability-id>
```

issuing 的 token 是给 sandbox agent 的假 key，不是 provider key。

## 4.1 PWA API Key 管理与分配

PWA 侧边栏提供独立的 **Model Access** 页面：

- 新增/更新/删除宿主 API key；
- secret 输入后只写入宿主 credential store，列表不回显；
- 每个 model-proxy sandbox 行以 checkbox 显示当前 binding；
- 一条 key 可以勾选分配给多个 sandbox；
- 把 sandbox 勾选到另一条 key 时，通过 broker
  `POST /v1/sandboxes/:name/model-proxy/assign` 原子 rebind capability；
- 切换 key 不改变 sandbox 的 capability id/token/sidecar endpoint，也不重启 agent；
- 已分配的 key 不允许直接删除，避免运行中的 agent 突然失去 credential；
- API key 不会被写入 PWA localStorage、task/event/artifact、sandbox 文件或 proxy audit。

分配关系不是把 key 复制给 agent，而是多个 per-sandbox capability 指向同一条宿主 credential。
这允许“多个 worker 共用一条 key 并行运行”，同时每个 worker 仍拥有独立、可撤销的 capability 和 usage 预算。

## 5. 当前实现

新增：

```text
packages/model-proxy
```

包含：

- `ModelProxyCapabilityManager`：
  - 签发 capability；
  - token 只保存 hash；
  - TTL 过期；
  - 按 token 或 capability id 撤销。
- `HostModelProxy`：
  - OpenAI-compatible HTTP 代理；
  - Bearer capability 校验；
  - path/model allowlist；
  - per-capability 请求数/请求体额度；
  - host credential store 注入；
  - 不向客户端暴露 upstream `set-cookie`；
  - 审计事件不含 key/body；
  - 支持 loopback TCP 与 0600 Unix socket。
- `FileModelProxyCapabilityStore`：
  - capability metadata 持久化到 0600 JSON；
  - token 只保存 SHA-256 hash；
  - control-plane 重启后已有 opaque token 仍可校验；
  - symlink/非普通文件拒绝。
- `JsonlModelProxyAuditLog`：
  - metadata-only JSONL；
  - 记录 capability/sandbox/provider/path/status/requestCount；
  - 不记录 Authorization、provider key、完整 body 或 token。

测试覆盖：

- opaque token 替换为真实 key；
- 无效/过期 token 返回 401；
- model allowlist 返回 403；
- revoke 后失效；
- 响应不包含真实 key。

## 6. 当前还未完成

### 6.1 Sandbox 网络接入（已实现基础路径）

新增 `model-proxy` sandbox network mode：

```text
sandbox
  → per-sandbox --internal Docker network
  → she-<sandbox>-model-proxy sidecar
  → control-plane HostModelProxy Unix socket
  → 固定 upstream provider
```

要求与实现：

- sandbox 只加入 internal network，不加入 bridge；
- sidecar 不发布端口、不接触 credential store；
- sidecar 只读挂载 host proxy Unix socket；
- proxy/sidecar 停止时请求返回 502，失败关闭；
- 默认只在宿主 `$SHE_RUNTIME_DIR/model-proxy.sock` 暴露 0600 UDS；
- sidecar 镜像构建：`pnpm model-proxy:sidecar-image`；
- 如果 sidecar 镜像不存在，broker 会优先使用本地 `SHE_MODEL_PROXY_SIDECAR_BASE_IMAGE`（默认 `she-sandbox-node:24.04`），
  否则使用当前 sandbox 已拉取的镜像作为 base，在本地无网络构建 sidecar 镜像后启动；
- 本地构建失败会 fail closed 并返回可操作错误，不会尝试把 local-only sidecar tag 拉取到 Docker Hub；
- 详见 `docs/ADR-0008-model-proxy-sidecar-network.md`。

### 6.2 配额与审计（基础实现）

已实现：

- per-capability `maxRequests`；
- per-capability `maxRequestBytes`；
- path/model allowlist；
- capability metadata 持久化；
- audit JSONL；
- PWA 只读 proxy 状态与 usage。

已支持：

- per-capability total token 软预算：
  - `maxTotalTokens`；
  - 从 OpenAI-compatible JSON 与 SSE 响应中提取 `usage`；
  - 兼容 `prompt_tokens`/`completion_tokens` 与 `input_tokens`/`output_tokens`；
  - 达到预算后后续请求返回 429；
  - usage 持久化到 capability metadata；
- capability token 轮换；
  - 保留 capability id、额度和 usage；
  - 旧 token 立即失效；
  - broker 原子更新 sidecar 只读目录中的 token 文件；
  - sidecar 每个请求重新读取 token，无需重启。

当前限制 / 待开发（T8.16）：

- capability 的 `maxRequests` / `maxRequestBytes` / `maxTotalTokens` / `maxEstimatedCostUsd`
  目前只在创建/转换 sandbox 或低层 capability 签发/rebind 时设置；PWA Settings 只读展示，
  运行中的 sandbox/Team Agent 没有配额编辑入口。额度耗尽后只能重建 sandbox 或手动调用低层接口处理；
- 目标是在运行中调整上述配额并同步 broker sandbox spec，保留 capability id/token 与已有 usage，
  不重启 sidecar/Agent，同时写入审计；`0` 统一表示不限制；
- 详见 `docs/20261221-需求-model-proxy配额运行中调整.md`；
- 关联提醒：Codex 使用 OpenAI Responses SSE 时 usage 位于 `response.completed.response.usage`，
  当前提取器尚未覆盖该嵌套位置；在运行中调整 `maxTotalTokens` / `maxEstimatedCostUsd` 前需一并核对
  Responses API 的 token usage 统计。

真实 Docker smoke：

```sh
pnpm build
pnpm model-proxy:sidecar-image
pnpm e2e:model-proxy
```

健康检查：

```text
GET /v1/sandboxes/:name/model-proxy/health
```

broker 会在 sidecar 内执行固定 Node probe，检查：

- capability token 文件可读；
- sidecar HTTP listener 正常；
- host model proxy Unix socket `/health` 可达。

PWA Sandboxes 页面会在可见时每 30 秒自动刷新所有 model-proxy sandbox 的端到端 health，
手动检查仍可用于即时刷新。健康请求不读取 provider secret。

### 6.2.1 生命周期审计历史

`broker` 提供 metadata-only 生命周期记录：

```text
GET /v1/sandboxes/:name/model-proxy/audit?limit=50
GET /v1/model-proxy/audit?limit=100
```

单 sandbox 端点返回该 sandbox 最近的安全事件；集中端点只汇总当前 registry 中 model-proxy sandbox 的事件。
PWA Model Access 页面展示集中活动表，Sandbox 卡片展示单 sandbox 历史。事件类型：

```text
sandbox.created
sandbox.model_proxy_rotated
sandbox.model_proxy_rotate_failed
sandbox.model_proxy_credential_assigned
```

每条记录只包含时间、事件类型、capability id、provider、credential id 和错误/config 状态，
不包含 capability token、provider key、完整请求 body 或 prompt。PWA Sandbox 卡片可展开查看并刷新记录。

还需要：

- 费用预算与 provider price table；
- 硬并发限制；
- 更多 provider adapter 的 endpoint 语义。

### 6.3 各 Agent 配置映射

OpenCode/Qwen/dsh 的 provider 配置方式不同，后续统一为：

```text
proxy base URL + opaque capability
```

真实 provider auth 永远不写进 sandbox。

当前 sandbox endpoint 形如：

```text
http://she-<sandbox-name>-model-proxy:8080/v1
```

使用 `SandboxSpec.modelProxy` 时：

```json
{
  "networkMode": "model-proxy",
  "modelProxy": {
    "provider": "openai",
    "credentialId": "openai-main",
    "upstreamBaseUrl": "https://api.openai.com",
    "allowedModels": ["gpt-5.1"],
    "maxRequests": 100,
    "maxTotalTokens": 100000
  }
}
```

broker 会：

1. 通过 control-plane admin API 签发 capability；
2. 将 token 写到 sandbox 数据根下的 0600 文件；
3. 只把该文件只读挂载进 sidecar；
4. sidecar 收到请求时注入 `Authorization: Bearer <capability>`；
5. 在 destroy 时调用 control-plane revoke。

### Agent provider 自动配置

设置 `autoConfigureAgent: true`（PWA 默认开启）且存在 `allowedModels` 时，broker 会写非 secret
provider 配置：

```text
OpenCode:
/home/agent/.config/opencode/opencode.jsonc
  providers.she-proxy
  package=@opencode/ai/providers/openai-compatible
  settings.baseURL=<sidecar endpoint>
  env=[SHE_MODEL_PROXY_API_KEY]

Qwen Code:
/home/agent/.qwen/settings.json
  modelProviders.openai[] routes
  envKey=SHE_MODEL_PROXY_API_KEY
  baseUrl=<sidecar endpoint>
  security.auth.selectedType=openai
```

规则：

- 不写真实 provider key 或 capability token；
- OpenCode 使用 JSONC 局部编辑只合并 `providers.she-proxy`，支持 `//`/`/* */` 注释与尾随逗号，保留未知字段、用户默认模型和用户注释；
- 只有重复关键属性、结构非法或无法安全插入时才保留原文件，状态标记为 `preserved`；
- Qwen 只替换 `envKey=SHE_MODEL_PROXY_API_KEY` 的旧 SHE 路由；
- dsh 的 profile/provider 配置是部署特定格式，当前标记为 `unsupported`，使用通用 binding/env；
- 配置结果通过 `SandboxView.modelProxy.agentConfig` 暴露，不包含 secret。

sidecar endpoint 还通过 sandbox 内的非 secret binding 暴露：

```text
/home/agent/.config/she/model-proxy.json
```

并注入 `SHE_MODEL_PROXY_BASE_URL` / `SHE_MODEL_PROXY_API_KEY=she-sidecar-managed`
等非 secret 环境变量。OpenCode/Qwen provider 配置可自动生成；dsh 仍需 deployment-specific profile 配置。

安全审计与修复记录见 `docs/CODE-AUDIT-2026-12-01.md`。

### 6.3.0 Provider Base URL 与路径

`upstreamBaseUrl` 可以包含 provider API 路径前缀，例如：

```text
https://api.deepseek.com/v1
https://dashscope.aliyuncs.com/compatible-mode/v1
https://open.bigmodel.cn/api/paas/v4
https://api.moonshot.cn/v1
```

broker 会把该 pathname 同步到 sandbox sidecar endpoint：

```text
http://she-<sandbox>-model-proxy:8080<provider-path>
```

因此 OpenCode/Qwen 调用 `/chat/completions` 时会形成正确的 provider URL。PWA 提供
OpenCode Zen / DeepSeek / 阿里云 / 智谱 / Kimi / OpenAI 预设，也允许手动输入自定义 Base URL。

### 6.3.0.1 上游请求头

capability 支持非 secret 的上游请求头：

```json
{
  "upstreamHeaders": {
    "x-opencode-session": "stable-session-id"
  }
}
```

broker 在转发 provider 请求时会注入这些头，并覆盖 sandbox 发来的同名值。
禁止覆盖 `authorization`、`host`、cookie、Content-Length 和 hop-by-hop headers。

OpenCode Go 的预设：

```text
Base URL: https://opencode.ai/inference/go/openai/v1
Header:   x-opencode-session: <stable session id>
```

PWA 选择 OpenCode Go 预设时会自动生成一个稳定 UUID，用户可以修改。该 header 只用于
provider 路由/缓存会话，不是 provider API key。

### 6.3.1 费用估算与 USD 软预算

通过 `$SHE_MODEL_PROXY_PRICES`（默认 `$SHE_STATE_HOME/model-proxy/prices.json`）加载 provider/model 价格表：

```json
{
  "schema": 1,
  "prices": [
    { "provider": "openai", "model": "gpt-5.1", "inputUsdPerMillionTokens": 1.25, "outputUsdPerMillionTokens": 10 }
  ]
}
```

capability 可设置 `maxEstimatedCostUsd`。proxy 根据返回 usage 估算累计费用，达到软预算后拒绝后续请求；capability view 暴露 `estimatedCostUsd`/`lastCostUsd`，PWA Model Access 展示估算费用。价格缺失时只记录 token，不伪造费用。详见 `docs/MODEL-PROXY-PRICING.md`。

## 6.4 转发延迟与 agent 连续工具调用

proxy 不介入 agent 的 tool-use loop。bash、写文件、编译、测试、调用 sandbox 工具都在 sandbox 内直接执行；
只有 agent 每次向模型发起的推理请求会经过：

```text
sandbox agent
  → per-sandbox sidecar（本地容器网络）
  → host Unix domain socket
  → HostModelProxy
  → provider
```

真实成本：

- 额外路径是进程内/本机 UDS + 一次容器内 HTTP 桥接，通常为亚毫秒到几毫秒级；
- 主要延迟仍是 provider 排队、推理和 token 生成，通常为数秒到数分钟；
- sidecar 和 HostModelProxy 都使用 chunk/SSE 流式转发，不会等完整响应再返回；
- 不同 sandbox 的请求可并行，proxy 不会把多个 worker 串行化；
- 工具执行不经过 proxy，因此不会增加 tool call 的执行延迟。

如果 agent 一次任务包含几十次模型 turn，总开销理论上是“每 turn 少量本地转发延迟”，不是每次 bash/tool
调用都多一跳。对大多数 provider 推理耗时来说可以忽略；真正影响速度的是 provider 延迟、token 输出长度、
并发数和 agent 是否串行等待工具结果。

## 7. 安全边界总结

这个方案能防：

- sandbox 直接读取长期 provider key；
- prompt injection 把 raw key 带出 sandbox；
- 一个 sandbox 使用另一个 sandbox 的 provider 权限；
- 无限期滥用；
- proxy 被绕过时仍直连 provider（前提是 egress 被正确封锁）。

这个方案不能自动防：

- capability token 被泄露后在有效期内滥用；
- agent 通过 proxy 发起恶意但合法的模型请求；
- provider 侧数据泄露；
- sandbox 的 workspace/文件系统被破坏。

因此仍需要：

- 合理 TTL + 自动续期（默认 30 天，进入续期窗口自动 reissue）；
- 最小模型/路径权限；
- 配额；
- 撤销；
- 审计；
- 沙箱 workspace 和工具权限隔离。
