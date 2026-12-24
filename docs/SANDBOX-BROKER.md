# Sandbox Broker 与 Docker provider

> 日期：2026-11-30
> 状态：M3 完成；新增 model-proxy internal network + sidecar
> 代码：
> - `packages/sandbox-sdk/src/index.ts`
> - `packages/client/src/broker-client.ts`
> - `apps/broker/src/server.ts`
> - `apps/broker/src/service.ts`
> - `apps/broker/src/docker-runtime.ts`
> - `apps/broker/src/registry.ts`
> - `apps/broker/tests/broker.spec.ts`

## 1. 信任边界

broker 是唯一允许持有 Docker 控制能力的 SHE 组件：

```text
SHE control plane / CLI / PWA
        │ sandbox provider protocol
        ▼
she-broker daemon
        │ Docker socket（仅 broker）
        ▼
Docker/rootless daemon
        │
        ▼
sandbox containers
```

agent 容器：

- 不挂 Docker socket；
- 不挂 broker socket；
- 不挂宿主 home/父目录；
- 只拿到固定 workspace、inbox、outbox、home、cache 叶子挂载。

## 2. 固定目录模板

```text
$XDG_DATA_HOME/she/sandboxes/<sandbox-name>/
  workspace/     # agent 唯一业务数据目录
  inbox/         # broker 写，容器内只读
  outbox/        # agent 写，broker/控制面读取
  home/          # agent 用户态配置
  cache/         # 可丢弃缓存
  logs/
  sandbox.json   # descriptor，0600
```

默认模板下，调用方不能指定任意宿主路径或 Docker 参数。

### 2.1 显式 host mount（v1 扩展）

迁移工作台需要把用户明确选择的宿主机目录交给 sandbox，因此 `SandboxSpec` 增加受约束的
`hostMounts` 和 `command`：

```ts
interface SandboxHostMount {
  source: string
  target:
    | { kind: 'workspace' }
    | { kind: 'legacy' }
    | { kind: 'home'; path: string }
  readOnly?: boolean
}
```

broker 会先 `realpath` 再校验：

- 拒绝文件系统根目录、用户 home 本身和受保护系统路径；
- source 必须是已存在的目录；
- `/workspace` 和 `/legacy` 各最多一个；
- `/legacy` 强制只读；
- home target 只能位于真实 home 内，且首版强制只读；
- target 不允许冲突或逃逸；
- 参数数量/长度有上限；
- 不会把 source 文件内容写入 registry、audit 或日志。

这不是“任意 host mount”接口：只能替换 workspace、增加一个 `/legacy` 只读目录，或把 home
内配置目录只读镜像到 `/home/agent` 下。全部仍由 broker 唯一调用 Docker。

## 3. Docker Runtime

`DockerRuntime` 是 broker 内部的可注入接口：

```ts
interface DockerRuntime {
  health(): Promise<{ ok: boolean; version?: string; detail?: string }>
  createNetwork(networkName: string, options: { internal: boolean }): Promise<void>
  createContainer(spec: DockerContainerSpec): Promise<void>
  createProxySidecar(spec: DockerProxySidecarSpec): Promise<void>
  start(containerName: string): Promise<void>
  stop(containerName: string): Promise<void>
  restart(containerName: string): Promise<void>
  removeContainer(containerName: string): Promise<void>
  removeNetwork(networkName: string): Promise<void>
  inspect(containerName: string): Promise<DockerInspectResult>
  stats(containerName: string): Promise<SandboxStats | undefined>
}
```

`DockerCliRuntime` 固定 command-line 模板：

- `--read-only`
- `--cap-drop ALL`
- `--security-opt no-new-privileges`
- `--network none|bridge`
- workspace `rw`（host mount 时可按显式只读设置）
- 可选受约束 host mounts 与容器 command
- inbox `ro`
- outbox `rw`
- home/cache 固定叶子挂载
- `--tmpfs /tmp`
- CPU/memory/pids 限额
- label `she.sandbox` / legacy `she.role`（仅为兼容已有容器元数据，不参与路由）

`SandboxNetworkMode` 为：

```text
none         # --network none
egress       # Docker bridge
model-proxy  # per-sandbox --internal network + model-proxy sidecar
```

`model-proxy` 模式要求宿主机存在 control-plane model proxy Unix socket。broker 会：

1. 创建 `she-<name>` internal network；
2. 创建 sandbox 容器并只加入该 network；
3. 创建 `she-<name>-model-proxy` sidecar；
4. sidecar 只读挂载 model proxy socket，不发布端口；
5. start 时先启动 sidecar 再启动 sandbox，stop/destroy 时一并清理。

sidecar 镜像必须包含 `apps/broker/sidecar/model-proxy-bridge.mjs`，构建命令：

```sh
pnpm model-proxy:sidecar-image
```

### 3.1 自动 model-proxy provisioning

`SandboxSpec.modelProxy` 存在时，broker 会通过 control-plane 的私有 socket 调用：

```text
POST   /v1/admin/model-proxy/capabilities
DELETE /v1/admin/model-proxy/capabilities/:id
```

- broker 只把 capability id 写入 registry；
- token 写入 `<sandbox-root>/model-proxy/token`（0600）；
- token 文件只读挂载进 sidecar，不挂进 sandbox；
- sidecar 在转发前注入 Authorization；
- sandbox destroy 时 revoke；
- model-proxy rotate 通过 broker 更新 capability token 与 sidecar token 文件；
- model-proxy health 在 sidecar 内检查 capability 文件、sidecar listener 和 host proxy `/health`；
- control-plane 不可用或 sidecar 启动失败时 create fail closed；
- sandbox 内写入非 secret binding：`/home/agent/.config/she/model-proxy.json`；
- sandbox env 注入 `SHE_MODEL_PROXY_BASE_URL` / `SHE_MODEL_PROXY_API_KEY=she-sidecar-managed`；
- 真实 capability token 不进入这些 env 或 binding。

测试使用 `FakeDocker`，不要求真实 Docker。

## 4. Broker HTTP API

Unix socket + HTTP/JSON：

```text
GET    /v1/health
GET    /v1/sandboxes
POST   /v1/sandboxes
GET    /v1/sandboxes/:name
GET    /v1/sandboxes/:name/stats
POST   /v1/sandboxes/:name/start
POST   /v1/sandboxes/:name/stop
POST   /v1/sandboxes/:name/restart
POST   /v1/sandboxes/:name/model-proxy/rotate
POST   /v1/sandboxes/:name/model-proxy/assign
GET    /v1/sandboxes/:name/model-proxy/health
GET    /v1/sandboxes/:name/model-proxy/audit?limit=50
GET    /v1/model-proxy/audit?limit=100
POST   /v1/sandboxes/:name/messages
POST   /v1/sandboxes/:name/inbox-files   # 控制面将入站附件写入只读 /inbox/attachments/<taskId>/
POST   /v1/sandboxes/:name/outbox-transfers  # 控制面把另一 sandbox /outbox 文件复制到本 sandbox /inbox
DELETE /v1/sandboxes/:name?preserveData=true|false
```

- 默认不监听 TCP/LAN；
- socket 0600；
- `POST /v1/sandboxes/:name/inbox-files` 通过 JSON + base64 传输附件；broker 从 `SHE_ATTACHMENT_MAX_BYTES` 读取单文件上限（默认 10 MiB，最大 64 MiB），并为该路由单独计算足以容纳 base64 膨胀的请求体预算，不抬高其他 JSON 路由的默认上限；
- `POST /v1/sandboxes/:name/outbox-transfers` 由可信控制面调用：请求只携带源 sandbox、源 outbox 相对路径和目标 inbox 相对路径，broker 在宿主侧直接拷贝字节、校验 realpath 包含关系与大小并记录 SHA-256/audit；二进制文件不经过消息文本或 base64；
- 目录 0700；
- 可选 Bearer token；
- 所有业务响应使用 `Result<T>`；
- broker error 会映射为 `SheError`，并保留 `details.brokerCode`。

## 5. 生命周期

- `create()` 创建固定目录、写 descriptor、调用 Docker create；
- `model-proxy` 模式额外创建 internal network 与 sidecar；
- `start/stop/restart` 只操作已注册 sandbox；model-proxy 模式同时管理 sidecar；
- `destroy({preserveData:true})` 删除容器但保留数据；
- `destroy({preserveData:false})` 删除容器并删除 sandbox 根目录；
- registry 原子写入 `registry.json`；
- 所有写操作追加 `audit.jsonl`；
- 服务重启后从 registry 恢复 sandbox 列表。

## 6. inbox/outbox 路由

`sendMessage()`：

1. 校验 `rootTaskId`、messageId、sandbox 存在；
2. 校验 actor 权限：
   - main actor 默认可向 `allowedCallers` 包含 `main` 的 sandbox 发消息；
   - worker 必须同时满足 target.allowedCallers 和 sender.allowedTargets；
3. 目标 `inbox/<messageId>/input/` 必须尚不存在；
4. artifact 源只能来自发送方 outbox；
5. `as`/`fromOutbox` 必须是安全相对路径；
6. `realpath` 后必须仍在发送方 outbox 内，拒绝 symlink 逃逸；
7. 写入文件 0600，记录 sha256、bytes；
8. 写 `manifest.json`（0600）；
9. 记录 audit。

拒绝：

- `../x`；
- 绝对路径；
- symlink 逃逸；
- 跨 sandbox outbox 引用；
- 未授权 sender；
- message id 重复。

### 6.1 Team 文件交付（Shared Folder 优先，2026-12-23）

Team MCP 已移除 `team_send_file`。Team 内文件交接改为：

1. 每个 Team Agent 有一个稳定的 personal shared folder，挂载为 `/shared/<agentSharedId>`（owner rw）；星型绑定下 Coordinator 对每个 Worker folder ro，每个 Worker 对 Coordinator folder ro，Worker 之间默认不互挂；
2. Agent 将 `brief.md`、输入、笔记与结果写到自己的 shared folder，例如
   `/shared/<agentSharedId>/projects/<workspaceId>/tasks/<taskId>/result.md`（无 Workspace 时回退 `/shared/<agentSharedId>/tasks/<taskId>/result.md`）；
3. 其他成员通过只读挂载直接读取，不产生 outbox→inbox 拷贝；
4. `team_send_message` 只传 `taskId`、状态与路径指针，不传文件内容或 base64；
5. 跨主机/federation/非挂载场景才由控制面内部调用 broker 的
   `transferOutboxFile` / `publishOutboxFileToSharedResource` 作为 fallback；这些能力不再作为 Team MCP 工具暴露给模型；
6. 同 broker 跨 Team 由控制面 owner/admin 通过 `POST /v1/shared-workspaces/:id/share` 显式绑定 ro；批量重建可用 `POST /v1/sandboxes/batch-lifecycle` 并开启 `refreshSharedMounts=true` 一次应用新挂载。

### 6.2 用户出站文件导出

sandbox Agent 要给当前任务的人类用户回传文件时，不直接接触平台或宿主路径：

1. Agent 写 `/outbox/<relative-path>`；
2. 控制面调用 `POST /v1/sandboxes/:name/outbox-exports`，只传源 sandbox 与相对路径；
3. broker 复用同一套 realpath / symlink / regular-file / 大小 / SHA-256 校验后返回 base64 bytes；
4. 控制面登记 task artifact 并写入 `$SHE_HOME/state/artifacts/outbox/...`；
5. connector 通过按 task/topic 授权的 `/v1/artifacts/:id/download` 读取并发送平台文件。

broker 不接受宿主目标路径，也不把文件内容塞进 Team 文本消息。

DSH 的 `workspace-write` 沙箱默认只允许写 session workspace，因此 dsh worker
镜像额外加载 `acp-outbox.cordis.patch.yml`（ACP），把 `/outbox` 与 `/shared`
加入 `@deepseek-ai/dsh-sandbox-policy` 的 `additionalWritableRoots`；
headless command runtime 则通过 `--add-dir` 追加 `/outbox` 及该 sandbox 实际
rw 挂载的 `/shared/<id>` 路径。`/shared` 的 DSH 放行不绕过 Docker 挂载权限：
ro 共享目录在容器层仍不可写，只有本人 rw 共享目录可写。

### 6.3 Sandbox-Agent 内部权限约定

容器仍是最终安全边界：rootfs 只读、无 capabilities、`no-new-privileges`，
可写范围由 Docker 挂载决定（`/workspace`、`/outbox`、`/home/agent`、`/cache`、
`/tmp` 及 broker binding 为 `rw` 的 `/shared/<id>`）。Agent harness 自身的
工具权限/文件沙箱必须与该挂载约定对齐，但不得放宽 Docker ro 挂载：

- **DSH**：内部 Landlock/bwrap `workspace-write` 策略通过 ACP overlay 放行
  `/outbox` 与 `/shared`；headless command 通过 `--add-dir` 仅放行实际 rw 挂载路径。
- **OpenCode**：`external_directory` 默认 deny，但显式允许 `/shared`、`/outbox`、
  `/inbox` 下的文件工具访问；其他容器外路径继续拒绝。
- **Claude Code / Codex / Kimi / Qwen / MCode（ACP）**：创建/恢复 Session 时，
  把 sandbox 内实际存在的 `/shared`、`/outbox`、`/inbox` 作为 ACP
  `additionalDirectories` 下发，避免被 harness 视为外部目录；编辑/命令仍需
  经过各自 permission mode 与 SHE 审批路由。
- **Codex**：额外使用内置 Auto review（Guardian）与 `review_model = 首个 allowedModel`；
  其他 harness 的等价 LLM reviewer 能力不同，不能假设同样默认启用。

任何 Agent 型 runtime 都不应要求控制面通过关闭 Docker 只读挂载或把宿主目录
直接暴露给模型来“解决权限问题”。

## 7. Client

`@she/client` 新增：

```ts
const broker = new SandboxBrokerClient({ socketPath, token })
await broker.health()
await broker.list()
await broker.create(spec)
await broker.start(name)
await broker.stop(name)
await broker.restart(name)
await broker.stats(name)
await broker.sendMessage(message)
await broker.destroy(name, { preserveData: true })
```

client 只依赖 `@she/protocol` + Node 标准库。

## 8. 测试覆盖

- 固定路径创建与 descriptor；
- list/inspect/stats；
- start/stop/restart/destroy；
- registry 重启恢复；
- audit 文件写入；
- main→worker 和 worker→worker 消息；
- inbox manifest / sha256 / input 文件；
- 路径逃逸、symlink 逃逸、未授权 sender 负例；
- Unix socket server + client 完整调用。

当前测试：`pnpm test` **61/61**（包含 host mount 正例/根目录与可写凭据负例）。

## 9. 已知限制

- `DockerCliRuntime` 尚未在全平台真机验收；
- SHE 不请求 root，也不自行初始化 rootless Docker；
- 使用当前用户可访问的 Docker context；若依赖 docker 组，preflight 会提示 root-equivalent 风险；
- 已由用户/管理员配置好的 rootless Docker 可直接使用；
- 事件订阅 `subscribe()` 目前为空实现，后续补 broker event stream；
- 资源限额/挂载模板需要真机安全验收；
- host mount 首版只支持目录，不支持单文件凭据或隐藏路径；
- 每个 sandbox 最多 16 个 shared mount；Team 内文件交接走 `/shared/<resourceId>` 直读，`team_send_file` 已从模型工具面移除；broker `outbox-transfers` 仅保留为跨主机/federation fallback；
- 多 broker 实例共享同一 registry/数据根不支持；
- model-proxy sidecar 的 Unix socket bind mount 已在 Linux rootless Docker 验证，仍需 Windows/macOS 真机验收；
- staging agent provider 配置只保证 OpenCode/Qwen 文件格式，真实 agent runtime smoke test 仍需继续；
- 费用预算、provider price table 与 OS keychain 尚未实现。

## 10. 运维命令草案

```text
she broker doctor
she broker sandboxes
she broker inspect <name>
she broker stats <name>
she broker start|stop|restart <name>
she broker destroy <name> [--purge --yes]
she broker audit [--tail <n>]
```

`destroy --purge` 必须显式确认；默认保留 workspace/inbox/outbox/home/cache。


## Exec stdin

`SandboxExecRequest.stdin` supports a bounded (1 MiB) UTF-8 string written to `docker exec -i` stdin. It is never included in audit metadata. This is used by command-mode agent runtimes such as Qwen Code to stage prompts without putting them in host argv.
