# ADR-0008: Model Proxy Sidecar and Internal Sandbox Network

> 状态：Accepted / implemented for Linux Docker local runtime
> 日期：2026-11-30
> 关联：`docs/ADR-0006-model-credential-boundary.md`、`docs/MODEL-CREDENTIAL-PROXY.md`、`docs/SANDBOX-BROKER.md`

## 0. Agent HTTP tunnel（2026-12-01 补充）

model-proxy sandbox 的 main container 只连接 internal network。Docker 不会为
internal-only network 发布 `NetworkSettings.Ports`，rootless host 也不能直接访问
容器 internal IP。因此 OpenCode HTTP runtime 不能依赖 host-published TCP port。

sidecar `0.2.0` 增加一条只在 internal network 内可达的 Agent HTTP 隧道：

```text
host UDS: <sandbox-root>/agent-runtime/agent.sock
sidecar:  /run/she-agent/agent.sock
upstream: she-<sandbox>:<agent-port>
```

host 目录以可写 bind mount 挂给 sidecar，其他 sidecar 权限仍保持只读 rootfs、
cap-drop ALL、internal-only network。control-plane 使用 UDS HTTP transport
访问 Agent，不向 host 发布 Agent TCP 端口，也不扩大 main container 的 egress。

## 1. 决策

SHE 增加 `model-proxy` sandbox network mode：

```text
sandbox container
  │ internal Docker network only
  ▼
she-<sandbox>-model-proxy sidecar
  │ read-only bind mount of host Unix socket
  ▼
control-plane HostModelProxy (Unix socket 0600)
  │ host credential store + capability validation
  ▼
provider API
```

- sandbox 不加入 Docker bridge/default network；
- 每个 `model-proxy` sandbox 有一个独立 `--internal` Docker network；
- sidecar 只加入该 internal network，不发布端口，不拥有 provider key；
- sidecar 只额外挂载 control-plane 的 model-proxy Unix socket，并只读；
- proxy 或 sidecar 不可用时 fail closed：任务不能回退到直连公网；
- control-plane 默认在 `$SHE_RUNTIME_DIR/model-proxy.sock` 启动代理；
- 自动 provisioning 时，capability token 只写入 broker 数据根下的 0600 文件，并只读挂载进 sidecar；
- sidecar 在转发前注入 `Authorization: Bearer <capability>`，sandbox 本身不持有 token；
- broker 只持久化 capability id，不持久化 token；
- sandbox destroy 时由 broker 调用 control-plane revoke capability。

## 2. 为什么使用 sidecar

Host 进程无法直接加入每个 Docker internal network。直接把 sandbox 接到 Docker bridge 再访问
宿主 loopback 既不跨平台，也无法保证 sandbox 不能直连公网。sidecar 方案把“唯一可达路径”
固定为：

```text
internal network → sidecar HTTP listener → host proxy Unix socket
```

sidecar 不需要理解 capability，也不读取真实 secret；它只转发 HTTP 请求。真实 key 的读取和
Authorization 替换都发生在宿主 control-plane 进程内。

## 3. 安全属性

- internal Docker network 没有默认网关；
- sidecar 不发布宿主端口；
- sidecar `--read-only`、`--cap-drop ALL`、`no-new-privileges`；
- sidecar 不挂载 sandbox workspace/home/cache；
- sidecar 不包含 credential store；
- Unix socket 只读挂载，权限 0600；
- rootful Docker 下 sidecar 以宿主运行用户 UID/GID 启动（POSIX）；
- rootless Docker 下 sidecar 使用 container root（映射到宿主用户），避免 subordinate UID 无法读取 0600 socket/token；
- sidecar 或 host proxy 停止时返回 502；不会回退直连；
- capability 校验、路径/模型 allowlist、请求配额和审计仍由 HostModelProxy 执行；
- sidecar 的 capability token 目录不属于 sandbox 的 workspace/home/cache 挂载；
- token 文件通过目录挂载进入 sidecar，轮换时使用 atomic rename，sidecar 每次请求重新读取，
  因此无需重启 sidecar。

## 4. 镜像

sidecar 需要 Node.js 运行时和 bridge 脚本：

```text
apps/broker/sidecar/model-proxy-bridge.mjs
apps/broker/sidecar/Dockerfile
```

构建：

```sh
pnpm model-proxy:sidecar-image
# 或
SHE_MODEL_PROXY_BASE_IMAGE=she-sandbox-node:24.04 \
SHE_MODEL_PROXY_SIDECAR_IMAGE=she-model-proxy-sidecar:0.3.0 \
pnpm model-proxy:sidecar-image
```

基础镜像必须已经在本机；受限网络环境可先运行 `pnpm sandbox:fallback-image`。

## 5. 运维变量

```text
SHE_MODEL_PROXY_ENABLED=0|1             # control-plane host proxy，默认 1
SHE_MODEL_PROXY_SOCKET=<path>           # 默认 $SHE_RUNTIME_DIR/model-proxy.sock
SHE_MODEL_PROXY_CAPABILITIES=<path>     # 默认 $SHE_STATE_HOME/model-proxy/capabilities.json
SHE_MODEL_PROXY_AUDIT=<path>            # 默认 $SHE_STATE_HOME/model-proxy/audit.jsonl
SHE_MODEL_PROXY_SIDECAR_IMAGE=<image>   # default she-model-proxy-sidecar:0.3.0
SHE_MODEL_PROXY_SIDECAR_PORT=<port>     # default 8080
```

control-plane 与 broker 必须使用相同的 `SHE_MODEL_PROXY_SOCKET`。

## 5.1 非 secret 发现信息

自动 provisioned sandbox 会收到：

```text
SHE_MODEL_PROXY_BASE_URL=http://she-<name>-model-proxy:8080/__she/routes/<route-id><upstream-path>
SHE_MODEL_PROXY_API_KEY=she-sidecar-managed
SHE_MODEL_PROXY_PROVIDER=<provider>
SHE_MODEL_PROXY_CREDENTIAL_ID=<credential-id>
```

以及持久文件：

```text
/home/agent/.config/she/model-proxy.json
```

这些只用于发现 endpoint；真实 capability token 仍只存在于 sidecar 文件。
HostModelProxy 的审计、path/model allowlist、配额与错误处理见 `docs/CODE-AUDIT-2026-12-01.md`。

## 5.2 Real Docker E2E

Linux rootless Docker 基线已通过：

```sh
pnpm build
pnpm model-proxy:sidecar-image
pnpm e2e:model-proxy
```

覆盖：

- per-sandbox internal network；
- sandbox → sidecar DNS；
- host proxy UDS bind mount；
- capability 文件只读目录挂载；
- sidecar Authorization 注入；
- token 轮换后无重启生效；
- JSON usage 记账；
- sidecar + host proxy 端到端 health。

## 6. 当前边界

已完成：

- host proxy UDS/TCP listener；
- capability 持久化与额度；
- audit JSONL；
- broker internal network + sidecar 生命周期；
- sidecar fail-closed 网络路径；
- sandbox view 暴露 container-only proxy endpoint；
- `SandboxSpec.modelProxy` 自动签发 capability；
- destroy 时自动 revoke；
- 将 opaque token 只挂载进 sidecar，由 sidecar 注入 Authorization。

已补齐（2026-12-01 之后实现，2026-12-25 复核）：

- OpenCode/Qwen/dsh/Kimi/MCode/Claude Code/Codex 的受管 provider 配置写入 sidecar endpoint（保留用户其他 provider 配置）；
- 上游 host allowlist 与私有/loopback/metadata 地址策略在签发/重绑和每次连接时双重校验；
- 连接级 DNS 解析结果校验与地址 pinning（保留 TLS SNI/Host），拒绝重定向，关闭 DNS rebinding TOCTOU；
- token usage 与估算费用预算、请求数/请求体额度及 sidecar view/health/rotate/audit；
- 非 secret upstream headers 注入与危险 header 过滤；
- real-Docker E2E 覆盖 internal network、sidecar UDS、Agent config、health、rotate 与 usage/cost。

仍未完成：

- Windows Docker Desktop Unix socket bind mount 与 mac/Linux rootless Docker 真机验收；
- OS keychain backend 与凭据操作独立审计；
- 多 provider OAuth 刷新/短期凭据轮换的自动化生命周期。

## 7. 拒绝的方案

- 把 provider key 注入 sandbox 环境变量或临时文件；
- 让 sandbox 使用 host bridge 访问宿主 loopback；
- 用 Docker bridge 后仅靠 iptables 约束；
- 在 sandbox 内运行持有真实 key 的 proxy；
- proxy 不可用时自动降级为公网直连。
