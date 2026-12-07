# Agent Runtime Recipes：让 sandbox 自带 agent

> 状态：设计稿 v0.1
> 关联：`docs/SANDBOXES.md`、`docs/SANDBOX-IMAGES.md`、`docs/AGENT-MIGRATION.md`

## 1. 结论

Sandbox 默认是空容器，这是刻意设计，不是遗漏。

SHE 创建 sandbox 时只决定：

```text
镜像 + 命令 + 网络策略 + cgroup 资源 + 受约束挂载
```

它不会在容器启动时向 rootfs 执行 `apt install` / `npm install`，原因：

- broker 以 `--read-only` 启动容器，运行期安装会失败或污染镜像层；
- 每次启动联网安装不可复现，且受 registry/网络/版本漂移影响；
- 自动猜测 agent 包名、版本和启动参数会形成不可审计的供应链边界；
- 模型/飞书凭据不应被写进镜像。

正确方向是 **Agent Runtime Recipe**：预先构建一个版本锁定、可校验的 agent 镜像，sandbox 只消费该镜像。

```text
Recipe 定义
  → 构建/校验镜像（固定 digest）
  → Sandboxes 选择镜像
  → broker 用受限参数创建容器
  → agent 通过 workspace / inbox / outbox 与 SHE 交互
```

## 2. 基础镜像怎么选

| 基础镜像 | 有 bash | 有 Node/npm | 有 git/curl | 适用性 |
|---|---:|---:|---:|---|
| `node:24-bookworm` | 是 | 是 | 是（full 镜像） | 推荐作为 Node agent 的预构建基底 |
| `node:24-bookworm-slim` | 是 | 是 | 通常没有 | 可做小镜像，但 Dockerfile 要补工具 |
| `ubuntu:24.04` | 是 | 否 | 需安装 | 通用 Linux / 非 Node agent；Node 需自行安装 |
| `debian:bookworm-slim` | 是 | 否 | 通常没有 | 轻量通用基底 |
| `alpine:3.20` | 默认只有 `sh`/busybox | 否 | 否 | 只有明确适配 musl 的 recipe 才用 |
| `python:3.12-slim` | 是 | 否 | 需安装 | Python agent 基底 |

所以：

- 不是“必须 Ubuntu”才能跑 agent；
- Node agent 用 **Node full** 通常比 Ubuntu 更省事；
- slim 镜像不是“没有 bash”，但可能缺 git/curl/编译工具；
- Alpine 的主要风险不是“没有 npm”，而是默认无 bash、musl/glibc 不兼容以及包管理差异。

## 3. Recipe schema（建议）

```ts
interface AgentRuntimeRecipe {
  schema: 1
  id: string                    // e.g. opencode
  version: string               // semver，不放 latest
  displayName: string
  baseImage: string             // 必须能解析到 digest
  imageDigest?: string          // sha256:...
  build: {
    dockerfile: string          // 仅构建期执行
    contextFiles?: Record<string, string>
  }
  runtime: {
    command: string[]           // 容器启动命令
    user?: string               // 非 root
    env?: Record<string, string>
    healthcheck?: string[]      // 可选
  }
  mounts: {
    workspace: 'rw'
    credentials: 'ro' | 'none'
    legacy?: 'ro'
  }
  network: {
    mode: 'none' | 'egress'
    allowedHosts?: string[]     // 将来由 egress proxy 强制
  }
  resources: {
    cpus: number
    memoryMb: number
    pids: number
  }
  credentialPolicy: {
    storage: 'user-file' | 'sandbox-home-ro' | 'none'
    secretInImage: false
  }
}
```

首版可以先只实现“静态 recipe 目录 + 生成 Dockerfile + 复制/构建说明”，不要声称已经一键安装任意 agent。

## 4. 当前已实现：创建时 bootstrap 到 writable home

当前版本采用“预构建镜像优先，创建时 bootstrap 作为可用折中”的方式。

Sandbox 表单可选择以下固定版本 recipe：

| Agent | npm 包 | 固定版本 | binary | SHE 能力 |
|---|---|---|---|---|
| OpenCode | `@opencode/cli` | `2.4.2` | `opencode` | Chat/Task routable；runtime sidecar（long session + Team MCP）；`pnpm opencode:worker-image` |
| dsh | `@deepseek-ai/dsh` | `0.2.2-rc.5` | `dsh` | Chat/Task routable；ACP sidecar（long session + Team MCP）；`pnpm dsh:worker-image` |
| Hermes Agent | `hermes-agent` | `0.23.4` | `hermes` | install-only |
| Pi coding agent | `@mariozechner/pi-coding-agent` | `0.73.1` | `pi` | install-only |
| Kimi Code | `@moonshot-ai/kimi-code` | `2.8.1` | `kimi` | install-only |
| Qwen Code 0 | `@qwen-code/qwen-code` | `0.29.5` | `qwen` | Chat/Task routable；daemon sidecar（`qwen serve` HTTP+SSE）+ Team MCP tools；`pnpm qwen0:worker-image` |
| Qwen Code 1 | native preview binary | `1.0.0-preview.2` | `qwen` | PoC only；独立 runtime identity `qwen-code-1` |
| ZCode ACP bridge | `zcode-acp-server` | `0.98.0` | `zcode-acp` | bridge-only；需要官方 ZCode runtime |

> `install-only` 表示只完成 npm 安装与二进制验证，**不等于**进入 SHE Agent Registry。
> OpenCode、Qwen Code 0、dsh 与 Qoder 的新 sandbox 均使用 `she-agent-runtime` sidecar；OpenCode driver 保留 legacy direct adapter 兼容旧 sandbox。Qwen Code 1.0 preview 使用独立 runtime identity 和本地 PoC，不替换 0.29.x 生产线。

安装命令只在容器内执行，并写入可写 bind mount：

```text
/home/agent/.local
```

不会写入只读 rootfs。容器命令：

```sh
npm install -g --prefix /home/agent/.local <pkg>@<version>
command -v <binary>
exec sleep infinity
```

这解决了“创建完 sandbox 里面没有 agent”的即时需求，同时保持：

- 版本固定；
- 不使用 `latest`；
- 不在宿主执行；
- 不接触宿主凭据；
- 安装和验证结果可通过 broker exec 审计；
- 镜像仍是最终可替换的 recipe 载体。

生产级方案仍应把同样的安装步骤固化到 Docker image，并锁定 image digest。

当前预构建镜像构建器已在实际 PWA/companion 中实现。以下细节是本轮审计后修正的：

- 验证容器必须显式设置 PATH，否则 Debian / Node 官方镜像的登录 shell `/etc/profile` 会重置 PATH，产生“binary 不存在”的假阴性；
- 预构建镜像不能把 Agent 只装到 `/home/agent`：sandbox 会用持久 home 挂载覆盖该路径，必须安装到 `/opt/she/agents/<id>/<version>` 并在 `/usr/local/bin/<binary>` 暴露命令；
- 验证容器会用空 tmpfs 覆盖 `/home/agent` 模拟真实 sandbox；只存在于镜像 home 层的 binary 会被正确判为不可用；
- 验证不仅执行 `command -v`，还会用可写 `HOME=/tmp` 执行 `<binary> --version`；
- npm 11+ 默认可能跳过包生命周期脚本，安装脚本会特性检测并只对受审 recipe 包启用 `--allow-scripts`；
- 不可只依赖 `command -v`；Hermes 与 ZCode 有额外运行时/网络限制，见 `docs/AGENT-IMAGE-BUILD.md`。

## 5. 预构建镜像示例

```dockerfile
FROM node:24-bookworm

RUN apt-get update \
 && apt-get install -y --no-install-recommends git curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# 必须锁定 agent 版本；此包名和版本需由 recipe 维护者审核
RUN npm install -g your-agent-package@1.2.3

RUN useradd --create-home --uid 1000 agent
USER agent
WORKDIR /workspace

CMD ["sleep", "infinity"]
```

构建：

```sh
docker build -t she-agent-example:1.2.3 .
docker image inspect she-agent-example:1.2.3 --format '{{index .RepoDigests 0}}'
```

首次使用时用户在 Sandboxes 选择 `she-agent-example:1.2.3`，或填 `名称@sha256:<digest>`。
`docker digest` 比 tag 更适合作为生产默认值。

## 6. 可选：受审计的一键构建

如果后续要让 PWA 生成镜像，应由 broker 而不是 companion 执行 Docker：

1. 用户选择 recipe 并确认构建；
2. companion 把 recipe 和 Dockerfile 交给受信 broker job；
3. broker 创建临时 build context，仅允许 recipe 白名单内指令；
4. 构建结束后返回本地 image ID/digest；
5. 用户确认后才把新镜像用于 sandbox；
6. 构建日志、退出码、镜像名和 digest 进入审计记录；
7. 失败不覆盖现有镜像，不自动删除用户已有镜像。

这一阶段仍需：

- 锁定基础镜像 digest；
- 锁定 npm/PyPI 包版本；
- 可选 registry mirror；
- 网络代理/白名单；
- SBOM/漏洞扫描；
- 失败回滚；
- 不在 build args 中放 secret。

## 7. 与 worker 的关系

当前第一版闭环：

```text
Chat 选择 agent instance
  → Task(agentId, agentSessionId, sandboxName)
  → worker 按 agentId 解析 host/sandbox adapter
  → sandbox OpenCode loopback endpoint
  → /workspace 内执行 prompt
  → AgentSession 保存 externalSessionId
```

规则：

- OpenCode 预构建镜像执行 `she-opencode-start`：内部启动 `opencode serve --service`（loopback 4096），再运行 `she-agent-runtime` sidecar（4101）；
- broker 只发布 `127.0.0.1:<随机端口>`，不发布公网端口；
- 推荐一个 sandbox 只运行一个主要 agent；
- host OpenCode 与 sandbox OpenCode 使用不同实例 id；
- 多 agent 默认通过多个 sandbox 实现隔离，再由 SHE 统一编排；
- 未知 agent/镜像不会自动注册为 worker；
- OpenCode/Qwen/dsh 等受支持 runtime 在 model-proxy 模式下由 broker 写入非 secret provider 配置；其他 agent 或 egress 模式仍需在 sandbox 内配置，SHE 不复制宿主 secret；
- 旧 sandbox 若没有 agentRuntime 端口元数据，需要重建或后续显式升级。

路线：

```text
Agent Runtime Recipe
  → sandbox 中自动运行 agent server
  → broker 发布 loopback endpoint
  → runtime agent registry + health
  → Chat/Task target
  → worker 按 target 路由
  → AgentSession 复用/恢复
  → 多 sandbox agent 协同
```

## 7.1 Driver 模块边界

```text
apps/control-plane/src/agent-runtime-manager.ts
  Agent Registry / registration persistence / host runtime / routing

apps/control-plane/src/agent-runtime/driver.ts
  SandboxAgentRuntimeDriver contract

apps/control-plane/src/agent-runtime/opencode-driver.ts
  OpenCode HTTP runtime or she-agent-runtime sidecar + model diagnostics

apps/control-plane/src/agent-runtime/qwen-code-driver.ts
  Qwen Code command runtime + broker exec diagnostics

apps/control-plane/src/agent-runtime/dsh-driver.ts
  dsh ACP sidecar HTTP/NDJSON runtime
```

新增 agent 时应新增 driver 与 recipe，而不是继续在 manager 中增加大段 `if (kind === ...)`。

## 8. 验收

- [x] Node full / Ubuntu / slim / Alpine 的 shell/工具差异有文档；
- [x] 七种 agent/bridge 的固定版本 recipe 与 sandbox exec；
- [x] recipe capability 标签：chat-routable / install-only / bridge-only；
- [x] 安装到 `/home/agent/.local`，不写只读 rootfs；
- [x] PWA 创建时选择 recipe、卡片内安装/验证/执行命令；
- [x] runtime sidecar image manifest / content-addressed image ID 可追溯；
- [ ] registry digest 发布与签名；
- [x] Qwen Code command-mode AgentRuntimeDriver（headless stream-json / --session-id / --resume）；
- [ ] Qwen Code model discovery 和 auth 配置向导；
- [x] dsh legacy command-mode AgentRuntimeDriver（headless one-shot）；
- [x] dsh ACP long-lived session transport + sidecar + Team MCP；
- [ ] Hermes ACP process transport；
- [ ] Kimi Code / ZCode AgentRuntimeDriver；
- [ ] 新增 recipe 不需要修改 broker 核心逻辑；
- [ ] 镜像必须可追溯到固定 digest；
- [ ] secret 不进入 Dockerfile、build args、镜像层或日志；
- [x] OpenCode sandbox agent 自动启动并通过 loopback endpoint 注册；
- [x] OpenCode runtime sidecar image/recipe/driver 生产切换（legacy direct adapter 兼容保留）；
- [x] Chat 可选择 host/sandbox agent 与 AgentSession；
- [ ] 真实 sandbox OpenCode provider 凭据配置向导；
- [x] 多 runtime Docker sidecar E2E（health/capabilities/session）；
- [x] 多 agent lane 与并发调度；
- [ ] sandbox 仍使用 broker 的固定路径和受限挂载；
- [ ] 创建失败不留下半成品容器或目录；
- [ ] 不自动猜测未知 agent 的安装包/版本/启动命令。

## 9. Qoder CN：custom sandbox-native runtime

Qoder CN 不属于普通 host-side model-proxy agent。它使用 Qoder 自有账号/PAT/Service Account 认证，CLI 也不是 OpenAI-compatible HTTP server。

SHE 中的分类：

```text
kind: qoder
runtime: sandbox
runtimeClass: custom
authMode: sandbox-native-account
credentialBoundary: long-lived-secret-in-sandbox
requiresUserLogin: true
```

代码位置：

```text
packages/adapters/agent-qoder
  src/adapter.ts    # SHE AgentAdapter
  src/server.ts     # in-sandbox HTTP/NDJSON bridge over Qoder Agent SDK
  src/client.ts     # bridge HTTP client
  src/sdk.ts        # dynamic Agent SDK loader + auth modes
```

运行时结构：

```text
SHE control plane
  -> broker agent HTTP tunnel (TCP loopback or Unix socket)
  -> sandbox: she-qoder-bridge
       -> @qodercn-ai/qodercn-agent-sdk
       -> qoderclicn
       -> /workspace
```

`qodercn` 本身不提供 HTTP bridge，因此 bridge 是 SHE 维护的薄适配层，不修改 Qoder CLI。

安全要求：

- 使用专用 Service Account，不使用共享个人 PAT；
- 优先使用 `QODER_BRIDGE_AUTH=host-service-account`：宿主 SA Key 换短期 SAT，SA Key 不进入 sandbox；
- 即使使用短期 SAT，sandbox 内仍可能读取该 token，不能等同于 host-side model proxy；
- 一任务一 sandbox，任务结束销毁；
- egress 只放行 `*.qoder.com.cn` 必要域名；
- Qoder 输出按不可信输入处理，secretary 不应自动执行 worker artifact；
- 磁盘配额、pids/CPU/memory 和进程树清理必须设置。

构建 worker 镜像：

```sh
pnpm qoder:worker-image
```

默认镜像名：`she-qoder-worker:0.1.0`。可用 `SHE_QODER_WORKER_IMAGE`、`QODERCLI_VERSION`、`QODER_SDK_VERSION` 覆盖。
