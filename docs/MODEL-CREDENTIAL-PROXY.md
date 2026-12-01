# Model Credential Proxy 原理与实现

> 日期：2026-11-30
> 状态：HostModelProxy、capability 持久化/额度/审计与 sandbox sidecar 网络已实现；agent 自动配置仍待完成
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
  Authorization: Bearer sk-real-provider-key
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
  expiresAt: now + 1h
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
DELETE /v1/admin/model-proxy/capabilities/:id
```

- `model-credentials` 只返回 metadata；
- capability list 不含 token；
- issue 响应只返回一次 opaque token；
- revoke 按 capability id。

CLI：

```sh
she proxy credentials
she proxy list

she proxy issue \
  --sandbox sbx-main \
  --provider openai \
  --credential-id openai-main \
  --upstream https://api.openai.com \
  --ttl 1h \
  --models gpt-5.1,gpt-5.1-mini

she proxy revoke <capability-id>
```

issuing 的 token 是给 sandbox agent 的假 key，不是 provider key。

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
- OpenCode 已有合法 JSON 配置时只合并 `providers.she-proxy`，保留未知字段和用户默认模型；
- 已有 JSONC 注释/无法安全解析时保留原文件，状态标记为 `preserved`；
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

- 短期 TTL；
- 最小模型/路径权限；
- 配额；
- 撤销；
- 审计；
- 沙箱 workspace 和工具权限隔离。
