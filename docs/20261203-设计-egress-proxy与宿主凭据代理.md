# 设计：egress-proxy 与宿主凭据代理

> 日期：2026-12-03 ｜ 状态：第一阶段已实现，待真实 provider 联调
> 目标：允许 sandbox 保留普通 egress 能力，同时把 API Key 保存在 sandbox 外部。

## 1. 为什么需要 egress-proxy

现有模式：

| 模式 | 直接公网 | 宿主凭据注入 | 适用场景 |
|---|---:|---:|---|
| `none` | 否 | 否 | 完全离线 |
| `egress` | 是 | 否 | 安装依赖、普通出站任务 |
| `model-proxy` | 否 | 是 | 模型 API、internal network |
| `egress-proxy` | 是 | 是 | 需要普通出站，同时安全调用外部 API |

`egress-proxy` 的目标不是替代 model-proxy，而是：

```text
sandbox 保留 bridge 出站能力
  + API 请求通过 sidecar 注入宿主 credential
  + sandbox 不接触真实 API key
```

## 2. 网络结构

```text
sandbox main container
  │
  ├─ 普通出站：Docker bridge 网络
  │    └─ npm/pip/git 等依赖准备
  │
  └─ API 请求：http://she-<sandbox>-model-proxy:8080/...
       → credential sidecar
       → host model/egress proxy UDS
       → allowlisted upstream API
```

主容器和 sidecar 加入同一个非 internal 的 Docker network：

```text
she-<sandbox>
```

因此：

- sandbox 仍可访问公网；
- sidecar 可实时转发 API 请求；
- sidecar 不接触真实 provider key；
- 真实 key 只在宿主 credential store，由 host proxy 注入；
- capability token 只存在于 sandbox 或 sidecar 可读的受控文件中。

## 3. 凭据注入方式

当前实现复用现有 credential proxy：

```text
sandbox 使用 placeholder API key
  → sidecar 将 Authorization 替换成 capability token
  → host proxy 校验 capability
  → host proxy 从 credential store 读取真实 key
  → host proxy 注入 Authorization: Bearer <real key>
  → 请求发送到配置的 upstream
```

当前支持：

```text
Authorization: Bearer <credential>
```

限制：

- 如果目标 API 需要 `x-api-key`、`X-Auth-Token` 或其他认证方式，需要后续增加 `credentialHeader` 配置；
- HTTPS 直连不会做 MITM，代理只对配置的 upstream Base URL 做反向代理；
- 不承诺任意 SDK 在不需要配置 Base URL 的情况下自动工作。

## 4. Sandbox 配置

新增 network mode：

```ts
type SandboxNetworkMode =
  | 'none'
  | 'egress'
  | 'egress-proxy'
  | 'model-proxy'
```

`egress-proxy` 继续使用 `SandboxSpec.modelProxy` 作为凭据代理配置，但语义是通用 credential proxy：

```ts
interface SandboxModelProxySpec {
  provider: string
  credentialId: string
  upstreamBaseUrl: string
  allowedPathPrefixes?: string[]
  allowedModels?: string[]
  upstreamHeaders?: Record<string, string>
  autoConfigureAgent?: boolean
}
```

新增：

```text
allowedPathPrefixes
```

用于限制 sandbox 可以调用的 API 路径，例如：

```json
["/v1/", "/api/"]
```

## 5. PWA 配置界面

Sandbox 创建页增加：

```text
网络：egress-proxy（普通出站 + 宿主凭据代理）
  ├─ 宿主 credential
  ├─ upstream base URL
  ├─ allowed API path prefixes
  ├─ 非 secret upstream headers
  ├─ allowed models（可选）
  ├─ 请求/费用预算
  └─ 是否自动给 OpenCode/Qwen 写入 provider 配置
```

注意：

- agent 在 egress-proxy 下仍可在容器内安装依赖；
- 如果要使用 model-proxy 的 internal network，再选择 `model-proxy`；
- egress-proxy 的 API Key 不会进入 sandbox。

## 6. 与 model-proxy 的差异

| 项目 | egress-proxy | model-proxy |
|---|---|---|
| 主容器网络 | bridge，可普通出站 | internal，仅 sidecar |
| npm/pip 安装 | 可容器内执行 | 必须预装或先 egress |
| API key 注入 | 支持 | 支持 |
| 网络暴露面 | 较大 | 最小 |
| 典型用途 | 开发/协作类 API + 依赖安装 | 生产模型调用 |

## 7. 安全边界

- 主容器只拿到 capability token，不拿真实 key；
- capability 按 sandbox 签发，可撤销；
- 只允许配置的 upstream host；
- `allowedPathPrefixes` 限制可调用路径；
- upstream 不允许 userinfo/query/fragment；
- 禁止 sandbox 自行覆盖 Authorization；
- 禁止 sidecar 转发到未授权 host；
- 日志、状态、audit 不包含真实 secret；
- egress-proxy 的网络暴露面比 model-proxy 大，因此不应用于不信任的 agent/prompt。

## 8. 已实现代码

```text
packages/protocol/src/sandbox.ts
  - networkMode 新增 egress-proxy
  - modelProxy.allowedPathPrefixes

apps/broker/src/sandbox-model-proxy.ts
  - isCredentialProxyMode()
  - 允许 model-proxy / egress-proxy 共用 sidecar 和 capability
  - allowedPathPrefixes 校验

apps/broker/src/service.ts
  - egress-proxy 使用 bridge network
  - sidecar 与主容器加入同一网络
  - capability、token、health、repair、stop/start/restart 复用

apps/pwa/src/pages/SandboxesPage.vue
  - networkMode 新增 egress-proxy
  - credential/upstream/path 配置
  - egress-proxy 下仍允许容器内安装依赖
```

## 9. 测试

已覆盖：

```text
- egress-proxy 创建在非 internal network
- sidecar 与主容器共享 she-<sandbox> 网络
- capability token 不进入主容器 env
- allowedPathPrefixes 校验
- sidecar 生命周期与 destroy
```

验证命令：

```sh
pnpm build
pnpm test
```

## 10. 后续工作

1. 支持自定义认证 Header（`x-api-key` 等）；
2. 增加通用 egress 域名 allowlist；
3. 支持普通 HTTPS CONNECT 代理或按域名反向代理；
4. 为 egress-proxy 增加独立 UI 状态和审计视图；
5. 增加真实 provider 联调：GitHub API、OpenAI-compatible API、企业微信 API；
6. 明确 capability revoke 后正在运行请求的行为。
