# SHE 全局代码结构与 Model Proxy 安全审计

> 日期：2026-12-01
> 范围：PWA、Control Plane、Broker、Model Proxy、Credential Store、Sandbox 网络与发布产物
> 结论：核心边界方向正确；本轮修复 8 类安全/生命周期问题；仍有 6 项功能与工程债需要后续推进。

## 1. 审计方法

- 阅读最近新增的 model proxy、capability lifecycle、sandbox sidecar、PWA 创建流程与构建脚本；
- 检查跨模块依赖方向、secret/token 边界、fail-closed 行为、错误处理和持久化一致性；
- 运行 TypeScript、Vue typecheck、完整 Vitest、core/companion bundle 构建；
- 对 proxy 路径、模型 allowlist、凭据后端异常、sidecar token 注入增加负例测试。

## 2. 结构与边界评估

| 模块 | 当前结构 | 评价 | 结论 |
|---|---|---|---|
| `packages/protocol` | transport/domain contracts | modelProxy 只含非 secret 配置，capability view 不含 token | 合理 |
| `packages/credential-store` | 文件后端 + metadata | secret 不进入 PWA/API；0600/0700 | 合理 |
| `packages/model-proxy` | capability manager + host proxy + store/audit | 边界正确，但单文件约 700 行，包含 4 类职责 | 可接受，建议拆分 |
| `apps/broker` | service 编排 + docker runtime + provisioner + sidecar helper | 本轮抽出 model-proxy provisioning 与生命周期 helper | 改善 |
| `apps/control-plane` | composition root + routes + services | host proxy 生命周期在 main 中集中创建；路由有独立 admin module | 合理 |
| `apps/pwa` | pages + API domains | model proxy 创建状态已可视化；SandboxesPage 约 730 行 | 可接受，建议后续拆分 |
| core/companion bundle | esbuild + sidecar assets | core bundle 已包含 sidecar Dockerfile、bridge 和构建脚本 | 完整 |

### 2.1 依赖方向

- PWA 通过 API facade/domain 访问 companion/control-plane/broker；
- broker 不依赖 control-plane 实现，只通过私有 UDS admin API 管理 capability；
- model-proxy 不依赖 core/store；只依赖 credential-store 的 `get` 接口；
- sidecar 只依赖 Node 标准库，不依赖 workspace 包；
- 没有发现 sandbox 直接读取 host credential store 或 Docker socket 的路径。

## 3. 本轮发现并修复的问题

### HIGH：模型 allowlist 可被空 body / 非 JSON body 绕过

**问题**
`allowedModels` 只检查 JSON body 中存在的 `model` 字段；空 body、非 JSON 或缺少
`model` 的请求会被转发。

**修复**
- 对非 discovery 路径，配置 `allowedModels` 后必须提供 JSON object 且 `model` 为非空字符串；
- `/v1/models` 等 model discovery 路径允许无 body；
- 非法 body 返回 403，且不调用 upstream。

### HIGH：path allowlist 可被 dot-segment / 编码路径绕过

**问题**
`/v1/../admin` 可通过原始 `startsWith('/v1/')` 检查，随后 URL normalization 变成 `/admin`。

**修复**
- 先 canonicalize request path；
- 拒绝 `..`、反斜杠、控制字符、编码 dot/slash/backslash；
- prefix 检查针对 normalized pathname；
- capability 创建时同样拒绝不安全 prefix。

### HIGH：broker registry 持久化失败会遗留容器与 capability

**问题**
容器和 capability 创建成功，但 registry/audit 写入失败时，原代码不会回滚。

**修复**
- create 使用统一 rollback；
- registry 写入失败、audit 写入失败或 view 构造失败时：
  - revoke capability；
  - 删除 sidecar/sandbox container；
  - 删除 internal network；
  - 恢复旧 registry 并尽力写回。

### MEDIUM：credential backend 异常导致未处理 rejection

**问题**
`HostModelProxy` 中 credential store `get()` 抛错时不在 catch 内，可能产生未处理 rejection 并中断请求。

**修复**
- credential backend 异常统一返回 502；
- proxy handler 增加顶层 catch，响应 header 已发送时 destroy，未发送时 500；
- 错误 body 不包含 backend 异常内容。

### MEDIUM：hop-by-hop response headers 泄漏/透传

**问题**
上游 `connection`、`transfer-encoding`、`proxy-*`、`upgrade` 等 header 未过滤。

**修复**
- request/response 均过滤 hop-by-hop headers；
- 继续过滤 `set-cookie`、`content-encoding`、`content-length`。

### MEDIUM：proxy 元数据缺少严格校验

**修复**
- sandboxName/provider/credentialId 限制字符集与长度；
- upstream 只允许 http(s)，拒绝 userinfo、query、fragment；
- allowedModels 限制长度与控制字符；
- capability 持久化文件加载时收紧权限到 0600；
- 原子写临时文件在失败时清理。

### MEDIUM：PWA 无法观察 model-proxy sidecar/capability 状态

**修复**
- Sandboxes 卡片显示 sidecar state、proxy endpoint、capability id、provider；
- sidecar 非 running 时显示 fail-closed 警告。

### LOW：agent 缺少非 secret proxy 发现信息

**修复**
新增 sandbox 内非 secret binding：

```text
/home/agent/.config/she/model-proxy.json
```

并注入非 secret 环境变量：

```text
SHE_MODEL_PROXY_BASE_URL
SHE_MODEL_PROXY_API_KEY=she-sidecar-managed
SHE_MODEL_PROXY_PROVIDER
SHE_MODEL_PROXY_CREDENTIAL_ID
```

真实 token 仍只存在于 sidecar 专属 0600 文件。

## 4. 安全属性复核

| 属性 | 状态 |
|---|---|
| provider key 不进入 sandbox | ✓ |
| capability token 不进入 registry/descriptor | ✓ |
| capability token 不进入 sandbox 环境变量 | ✓ |
| sidecar 只读挂载 token 文件 | ✓ |
| sidecar 注入 Authorization | ✓ |
| sandbox internal network 无默认 egress | ✓ |
| proxy/sidecar 失败时 fail closed | ✓ |
| path/model allowlist | ✓（本轮加固） |
| 请求配额 | ✓ |
| audit 不含 secret/token/body | ✓ |
| destroy 自动 revoke | ✓ |
| persistent capability 只保存 token hash | ✓ |

## 5. 功能完整性评估

### 已完成

- host credential store 与 metadata API；
- capability issue/list/revoke、TTL、请求数/请求体额度；
- capability 持久化与启动恢复；
- audit JSONL；
- HostModelProxy TCP/UDS；
- broker model-proxy internal network + sidecar；
- sandbox 创建时自动 issue；
- sandbox 销毁时自动 revoke；
- sidecar token 注入与非 secret env/binding；
- PWA 创建、状态展示；
- core bundle sidecar assets。

### 仍需推进

1. **Agent provider 自动配置（OpenCode/Qwen 已实现）**
   - OpenCode 写入 `providers.she-proxy`；
   - Qwen Code 合并 `modelProviders.openai`；
   - 配置只引用 `SHE_MODEL_PROXY_API_KEY`，不写 token/key；
   - dsh 的 profile 是 deployment-specific，仍标记为 unsupported；
   - 非 JSON/不可安全合并的 OpenCode 配置会保留原文件并标记 `preserved`。

2. **Capability 轮换（已实现）**
   - control-plane admin API 支持 rotate；
   - broker 提供 `/model-proxy/rotate`；
   - token 文件使用 atomic rename，sidecar 每个请求重新读取；
   - PWA 提供“轮换 Proxy Token”操作。

3. **Token 预算（已实现基础软预算）**
   - capability 支持 `maxTotalTokens`；
   - 从 provider JSON/SSE usage 中提取 prompt/completion/total tokens；
   - usage 持久化并在达到预算后拒绝后续请求；
   - 费用预算仍需 provider price table。

4. **真实 Docker E2E（已完成 Linux rootless Docker 基线）**
   - 新增 `scripts/e2e-model-proxy.mjs` / `pnpm e2e:model-proxy`；
   - 实测 internal network DNS、Unix socket bind mount、sidecar capability 注入、
     token 轮换、usage 记账和健康检查；
   - 修复 rootless Docker 下 sidecar `--user` UID 映射导致 token/socket 不可读的问题；
   - Windows/macOS Docker Desktop 仍待真机验收。

5. **Sidecar/host proxy 健康探测（已实现基础端到端检查）**
   - sidecar `/__she/health` 检查 capability 文件与 host proxy `/health`；
   - broker `GET /v1/sandboxes/:name/model-proxy/health` 在 sidecar 内用 Node 发起检查；
   - PWA 提供“检查 Proxy 健康”按钮；
   - Docker inspect 仍作为 sidecar running 的快速状态，端到端健康由显式 probe 提供。

6. **工程拆分**
   - `packages/model-proxy/src/index.ts` 可拆为 types/store/manager/proxy；
   - `apps/pwa/src/pages/SandboxesPage.vue` 可拆出 model-proxy form/card；
   - `apps/control-plane/src/main.ts` 可抽出 model proxy runtime factory。

## 6. 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 62 files / 265 tests
build:core                     ✓
build:companion                ✓
```

## 7. 结论

当前实现的整体方向合理：

- provider secret 与 sandbox 执行环境隔离；
- capability 生命周期由 broker/control-plane 编排；
- sandbox 网络为 internal-only，sidecar 是唯一模型出口；
- 失败关闭，不自动回退直连；
- token 不进入 sandbox、registry、日志或 PWA。

本轮修复了 path allowlist、model allowlist、rollback、异常处理和可观测性方面的主要问题。
剩余工作主要是 agent 配置适配、真实 Docker 验收、轮换/费用控制和文件拆分，不构成当前安全边界的
结构性缺陷。
