# 实施说明：dsh ACP 优先与 dsh-web 定位

> **已废弃/历史文档（2026-12-15）**：`dsh-web` / `dsh-web-service` recipe 已从 SHE 下线，相关 adapter、HTTP runtime 分支和文档入口已移除。后续 dsh runtime 统一以 `dsh-acp` sidecar 为主，`dsh` headless 仅保留为 legacy command runtime。本文仅保留历史记录。


> 日期：2026-12-11
> 关联：
> - `docs/AGENT-RUNTIME-RECIPES.md`
> - `docs/20261211-需求-dsh-web-Team-MCP桥接.md`
> - `docs/20261211-说明-AgentGroup命令与聊天会话语义.md`

## 1. 决策

SHE 的 Agent runtime 推荐顺序调整为：

```text
OpenCode
  -> dsh ACP sidecar
  -> Qwen Code 0 sidecar
  -> 旧 dsh headless command / dsh + Web Service（兼容）
```

原因：

- OpenCode 已有成熟的 HTTP session/prompt/cancel/resume/model/Team MCP 能力；
- dsh ACP sidecar 提供长驻 ACP session、流式 prompt、cancel/resume、模型发现、permission interaction 和 host-mediated Team MCP；
- dsh ACP 已支持 session 级 MCP token 和跨 session prompt 并发（默认 2，可配置）；
- Qwen Code 0 sidecar 已有 Team MCP、session resume 和 model-proxy；
- dsh-web-service 的 REST/SSE 面没有 host-mediated tool 通道，无法让 Agent 自主调用 `team_*` 工具；
- dsh ACP 通过 sidecar 封装后，UDS/HTTP runtime 协议对 control-plane 与 connector 完全透明。

## 2. 已完成的补充

### 2.1 PWA recipe

新增 `dsh-acp` recipe：

```text
id: dsh-acp
runtime.kind: dsh
runtime.mode: http
containerPort: 4103
healthPath: /v1/health
command: she-dsh-acp-start
imageBuildMode: runtime-worker
```

并调整 catalog 排序：

```text
opencode -> dsh-acp -> qwen-code-0 -> 其它
```

PWA/Sandboxes 的 Agent recipe 下拉直接使用该 catalog，因此三项推荐 runtime 会出现在最前面。

### 2.2 runtime-worker 镜像与 sidecar 资产

- 新增 `scripts/build-dsh-acp-runtime-asset.sh`；
- `pnpm runtime:assets` 同时构建 Qwen Code 0 与 dsh ACP sidecar 资产；
- Companion 的 runtime-worker image builder 增加 dsh ACP 分支：
  - sidecar：`/opt/she/dsh-acp/dsh-acp-sidecar.mjs`；
  - launcher：`/usr/local/bin/she-dsh-acp-start`；
  - 端口：`4103`；
  - health：`/v1/health`；
  - 环境：`SHE_DSH_SIDECAR_HOST=0.0.0.0`、`SHE_DSH_SIDECAR_PORT=4103`、`SHE_DSH_WORKSPACE=/workspace`；
  - 并发：`SHE_DSH_MAX_CONCURRENT_PROMPTS=2`，设为 1 可回退串行。

### 2.3 model-proxy provider 配置

broker 的 dsh managed config 从：

```text
headless + web
```

扩展为：

```text
headless + web + acp
```

因此 dsh ACP 在 `networkMode=model-proxy` 下也可以使用宿主侧 provider key：

- sandbox 内只写占位 env `SHE_MODEL_PROXY_API_KEY`；
- 真实 key 留在 host model-proxy sidecar；
- sidecar 注入真实 Authorization；
- sandbox 和 dsh ACP 进程都不持有 provider key。

注意：

- `model-proxy` 是窄口模型 API 代理，不是通用 egress；
- 如需普通出站，使用 `egress-proxy`；
- dsh ACP 的 API key 外置依赖 `model-proxy` / `egress-proxy` 沙箱模式。

### 2.4 dsh-web 定位调整

dsh-web-service 保留，但降级为：

```text
外部 dsh Web API / REST / OpenAI-compatible 兼容面
```

不再作为 SHE Secretary/Worker 的首选 runtime。

它的主要缺口：

- 没有 host-mediated Team MCP；
- Agent 不能自主调用 `team_context` / `team_list_members` / `team_send_message` / `team_delegate_task`；
- PWA Chat 中对 dsh-web Agent 提问组成员时，只能依赖 prompt context；
- 若要保留 dsh-web 作为 Agent runtime，需要另做 Team MCP bridge。

## 3. PWA 网页操作与 dsh-web Agent 的区别

需要区分两个层面：

### 3.1 人类在 PWA 页面操作

PWA 本身直接调用 control-plane API，不经过 dsh-web-service runtime：

- Teams 页面可以查看 TeamGroup 成员；
- 可以发送 coordination 消息、查看消息时间线；
- 可以查看 TeamGroup child Task；
- 这些不等于 Agent 自己能调用 Team MCP。

### 3.2 在 PWA Chat 中让 dsh-web Agent 操作 TeamGroup

PWA Chat 最终仍会走：

```text
Task -> Agent runtime -> dsh-web-service
```

因此：

- `查看成员`：当前有只读 prompt context 兜底；
- `发消息/分发任务`：当前不能，因为 dsh-web runtime 无 `team_*` 工具；
- 需要在 dsh-web 内新增 MCP 工具 + sidecar/bridge；
- 或者直接把该 Agent 的 runtime 换成 dsh ACP sidecar / OpenCode / Qwen Code 0。

## 4. 推荐结论

- 若目标是 SHE Chat/Task/Team Agent：优先使用 dsh ACP sidecar，替换 dsh-web 作为 runtime。
- 若目标是给第三方提供 dsh REST/OpenAI-compatible API：保留 dsh-web-service。
- 若必须继续使用 dsh-web 作为 Agent runtime：再实施 `docs/20261211-需求-dsh-web-Team-MCP桥接.md`。

## 5. 后续验收

- [ ] 构建并启动 `dsh-acp` runtime-worker 镜像；
- [ ] sandbox 内 `/v1/health`、session create/resume、prompt stream、cancel 真实 Docker E2E；
- [ ] model-proxy 下 provider key 不进入 sandbox；
- [ ] dsh ACP Agent 调用 `team_context` / `team_list_members` / `team_delegate_task`；
- [ ] connector → Secretary → Worker 委派链路；
- [ ] TeamGroup Topic 与 Gateway conversation Topic 的对齐方案；
- [ ] PWA recipe 顺序与帮助文案回归。
