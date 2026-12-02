# SHE 全局代码、功能与结构审核（2026-12-02）

> 审核基线：`261fb06`，并对工作区中的审计修复进行复核
> 范围：protocol/core/control/store-sqlite/client、broker、control-plane、companion、PWA、
> model proxy、credential store、sandbox Docker runtime、发布脚本与 CI
> 结论：未发现新的 provider key/capability token 越界泄漏；发现并修复 2 类真实
> 可靠性/边界问题。剩余风险主要集中在大文件可维护性、凭据静态加密、运行时 E2E
> 未进入 CI、跨平台与浏览器验收。

## 1. 审核方法

- 阅读跨模块依赖、协议边界、sandbox/model-proxy 生命周期和发布流水线；
- 静态检索 secret/token、命令执行、路径拼接、文件权限、CORS/本地 action、body limit；
- 核对 `TASKS`、`ARCHITECTURE`、安全文档与实现是否一致；
- 运行 TypeScript、Vue typecheck、完整 Vitest、core/companion bundle 构建；
- 运行真实 rootless Docker model-proxy E2E、dsh headless E2E 和长路径 socket E2E；
- 对发现的问题补负例或边界测试，而不是只写审计结论。

## 2. 结构与依赖

| 模块 | 结构判断 | 评价 |
|---|---|---|
| `packages/protocol` | 纯契约，无 workspace 实现依赖 | 合理 |
| `packages/core` / `packages/control` | 领域和用例，不依赖 SQLite/Docker | 合理 |
| `packages/store-sqlite` | repository + UoW + migration | 边界清晰 |
| `packages/model-proxy` | capability manager、host proxy、price/usage/audit | 安全边界清晰；单文件偏大 |
| `apps/broker` | Docker 生命周期、policy、registry/audit | 关键边界集中，rollback 较完整 |
| `apps/control-plane` | HTTP 路由 + application services + workers | 路由已部分模块化 |
| `apps/companion` | stable shell、jobs、local APIs | 功能稳定但 `server.mjs` 123KB，继续拆分压力高 |
| `apps/pwa` | Vue PWA、API domains、pages/components | 功能面广，多个超大页面和组件 |
| CI/发布 | build/test/bundle/checksum/Pages | 构建门禁完整，真实 Docker E2E 尚未持续执行 |

### 2.1 架构测试

`apps/pwa/tests/architecture.spec.ts` 已覆盖：

- protocol 不依赖实现包；
- core/control/store-sqlite 依赖方向；
- companion 不 import workspace control 实现；
- PWA page 不反向引用 App shell；
- API domain 不引用 facade；
- runtime driver、HTTP route、SQLite repository 不反向引用 composition root。

这些测试有效，但仍主要检查 import 文本，不检查运行时契约或循环依赖图。

## 3. 本轮发现并修复

### HIGH：Unix socket 路径长度会导致长 dataRoot 下 sandbox 无法启动

**问题**

多个关键 socket 直接使用 `SHE_HOME`/runtime/dataRoot 派生路径：

```text
<dataRoot>/<sandbox>/agent-runtime/agent.sock
<SHE_HOME>/run/control.sock
<SHE_HOME>/run/broker.sock
<SHE_HOME>/run/model-proxy.sock
```

Linux `sockaddr_un.sun_path` 上限约 108 bytes。长 `SHE_HOME` 或自定义
`SHE_SANDBOX_ROOT` 会让 `listen()`/bind mount 失败，且旧实现只会在启动后才暴露
`EINVAL`，用户难以定位。真实长路径 E2E 首先复现了 model-proxy host socket 的
`EINVAL`，随后也暴露 Agent tunnel 回退路径后 basename 不一致的问题。

**修复**

- 新增统一 100-byte socket path 安全预算；
- Agent tunnel 仍优先使用 sandbox-local 路径；
- 超限时使用确定性短路径：

```text
<shortRoot>/<sha256(sandboxRoot)[:20]>/agent.sock
```

- 唯一目录保证 sidecar 固定容器路径 `/run/she-agent/agent.sock` 与 host basename
  完全一致；
- `SHE_AGENT_SOCKET_DIR` 可显式指定短目录；
- companion/control-plane/broker 在默认 runtimeDir 过长时回退到
  `XDG_RUNTIME_DIR`、`/run/user/<uid>/she` 或可用的短 runtime 目录；
- sandbox destroy 清理外部 socket 和唯一 fallback 目录；
- 即使回退后仍超长时，在创建容器前 fail closed 并提示
  `SHE_AGENT_SOCKET_DIR`。

**验证**

- 单元/集成测试覆盖路径选择、确定性、长度、清理和 sidecar 参数；
- 真实 rootless Docker 使用 >100-byte dataRoot，Agent tunnel host socket 为
  90 bytes，`/api/info` 经 fallback UDS 返回 200；
- 同一 E2E 仍通过 token 轮换、credential 切换、recreate、convert。

### MEDIUM：model-proxy 自定义 path prefix 可匹配同前缀兄弟路径

**问题**

旧检查使用 `pathname.startsWith(prefix)`。默认 prefix 以 `/` 结尾时安全，但管理员
显式配置 `allowedPathPrefixes: ['/v1']` 会让 `/v1evil` 也通过。

**修复**

- 改为路径边界匹配：`pathname === prefix` 或
  `pathname.startsWith(prefix + '/')`；
- 保留默认 `/v1/` 行为；
- 增加真实 HTTP 负例：`/v1evil` 返回 403，`/v1/chat/completions` 正常。

## 4. 未发现越界的安全属性

本轮复核未发现以下边界被破坏：

| 属性 | 状态 |
|---|---|
| provider raw key 不进入 sandbox | ✓ |
| capability token 不进入 registry/descriptor/PWA/audit | ✓ |
| sidecar token 文件 0600，目录 0700/只读挂载 | ✓ |
| sandbox model-proxy 仅 internal network | ✓ |
| model-proxy 失败时 fail closed，不回退直连 provider | ✓ |
| broker 是唯一 Docker 控制入口 | ✓ |
| host mount 经过 realpath、root/home 禁止和只读约束 | ✓ |
| companion 变更 API 需要 `x-she-local-action` + CORS origin | ✓ |
| control/broker UDS 0600 + 私有目录 | ✓ |
| request body 有大小上限 | ✓ |
| proxy path/model/header allowlist | ✓（本轮加固 path 边界） |
| secret 不写入 model-proxy audit | ✓ |

## 5. 仍存在的问题与建议

### MEDIUM：真实 Docker E2E 未进入 CI

当前 CI 运行单测、类型检查、bundle 安装与 PWA 构建，但以下关键路径只在人工环境执行：

- internal network + sidecar + Agent UDS；
- token 轮换/删除/重配；
- container recreate；
- long dataRoot socket fallback；
- dsh headless real runtime smoke。

**建议**：增加独立 GitHub Actions `runtime-e2e` job，构建
`she-sandbox-node`/sidecar 并运行 `pnpm e2e:model-proxy`、
`SHE_E2E_LONG_SOCKET_PATH=1` 和最小 dsh smoke。Docker E2E 可限制在 main push 或
nightly，避免所有 PR 时长过高。

### MEDIUM：credential store 有两套实现，存在漂移风险

`packages/credential-store/src/index.ts` 和 `apps/companion/credentials.mjs` 分别实现
文件格式、校验、原子写和权限修复。虽然当前逻辑接近，但未来 schema、symlink 检查
或 root 行为变更容易只改一侧。

**建议**：抽出无 workspace 依赖的共享 ESM/CJS runtime 文件，或让 companion bundle
包含并 import 一个稳定的 `@she/credential-store` 运行时产物。不要仅靠文档同步。

### MEDIUM：OS keychain / secret service 尚未实现

当前凭据为 0600 文件。目录/文件权限正确，但静态数据未加密；同 UID 进程或备份泄漏
仍可读取。

**建议**：按 T8.5 增加 Linux Secret Service、macOS Keychain、Windows Credential
Manager backend，并保留 file backend 作为无桌面环境的显式 fallback。

### MEDIUM：大文件与页面复杂度

当前热点：

```text
apps/companion/server.mjs               ~123 KB
apps/broker/src/service.ts              ~100 KB
apps/pwa/src/pages/SandboxesPage.vue     ~95 KB
apps/pwa/src/pages/SetupPage.vue         ~41 KB
apps/pwa/src/pages/SettingsPage.vue      ~39 KB
packages/cli/src/index.ts                ~39 KB
```

`service.ts` 已比早期改善，但仍同时负责 create/convert/recreate/repair/model-proxy/
exec/message；`SandboxesPage.vue` 同时包含创建、镜像、诊断、修复、转换、运行工具等
流程。

**建议**：

- 拆 `sandbox-lifecycle-service`、`sandbox-model-proxy-lifecycle`、
  `sandbox-diagnostics-service`；
- 拆 Sandboxes 表单、卡片、诊断、recreate/convert dialog；
- 拆 companion API handler modules（jobs/core/credentials/workspaces/gateway）。

### LOW：token 预算/费用是 best-effort

usage 解析只捕获响应前 1 MiB；超长 SSE 尾部 usage 可能漏记。被设计为 soft budget，
不会绕过 provider 鉴权，但费用统计可能偏低。

**建议**：对大 SSE 明确标记 `usageIncomplete`，或在响应结束后提供审计告警。

### LOW：认证 token 比较为普通字符串相等

control-plane/broker 使用 `===` 比较 Bearer token。UDS 权限已限制本地用户；若未来
暴露 TCP/TLS，应改为 timing-safe 比较并加入 peer credential。

### LOW：service worker 对 manifest 是 cache-first

`manifest.webmanifest` 不在 network-first 列表。哈希资产安全，但安装元数据可能短暂
陈旧。建议把 `manifest.webmanifest` 加入 network-first。

### LOW：文档进度存在漂移

`README.md` 的“当前进度”仍停留在较早阶段；`ARCHITECTURE.md` 日期与质量基线也未随
最近 release 更新。发布流程应把“文档状态更新”作为固定检查项。

## 6. 验证结果

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓
build:core                                  ✓
build:companion + bundle verify             ✓
real Docker model-proxy / recreate E2E      ✓
real Docker long dataRoot UDS fallback E2E  ✓
real Docker dsh headless model-proxy E2E    ✓
```

## 7. 建议优先级

1. runtime E2E 进 CI / nightly；
2. 统一 credential store 运行时实现；
3. OS keychain backend；
4. 拆分 companion/broker/PWA 超大模块；
5. PWA browser E2E + 可访问性；
6. Windows/macOS Docker Desktop 验收；
7. timing-safe token、usage incomplete 标记、manifest cache 修正等低风险收口。
