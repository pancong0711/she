# 实施：统一 Agent Runtime WebService — Phase 4（dsh ACP）

> 日期：2026-12-08
> 状态：dsh ACP backend / sidecar / Team MCP tools / sandbox recipe 已实现
> 关联：`docs/20261206-设计-统一AgentRuntimeWebService.md`、`docs/20261202-调研-dsh-web服务与OpenCode-HTTP兼容性.md`、`docs/DSH-MODEL-PROXY-PATCH.md`

## 1. 路线结论

Phase 4 选择 dsh 原生 **ACP v1 over stdio**，而不是把 dsh-web-service 的社区 HTTP 面再包装成 SHE runtime：

```text
sandbox
  she-dsh-start
    -> she-agent-runtime.v1 HTTP/NDJSON sidecar
       -> long-lived `dsh --profile acp` child
          -> JSON-RPC/NDJSON over stdio
          -> ACP session/new, session/prompt, session/update, session/cancel, session/close
```

理由：

- ACP 是 dsh 官方自动化 profile，具备多 session、resume/close、流式 update、cancel、permission request/reply；
- 不依赖第三方 dsh-web-service 插件；
- sidecar 隔离 dsh 进程与协议差异，control-plane 只看到 `she-agent-runtime.v1`；
- MCP HTTP server 由 sidecar 在 sandbox loopback 启动，ACP `session/new` 原生挂载。

## 2. 新增实现

### 2.1 DshAcpBackend

`packages/adapters/agent-dsh/src/backend.ts`

实现：

- 单个长生命周期 `dsh --profile acp` 子进程；
- JSON-RPC 2.0 / NDJSON stdio codec；
- initialize / session new / resume / close；
- prompt stream；
- cancel（`session/cancel` notification）；
- one-shot permission request/reply；
- ACP config option model discovery 与 `session/set_config_option` model override；
- ACP process exit、timeout、request error 映射。

事件映射：

| ACP session/update | SHE AgentEvent |
|---|---|
| `agent_message_chunk` | `text-delta` |
| `agent_thought_chunk` | `reasoning-delta` |
| `tool_call` / `tool_call_update` | `tool-call` |
| `usage_update` | `usage` |
| `session/request_permission` | `interaction-request` |
| prompt response `stopReason` | `turn-end` |

### 2.2 DshRuntimeSidecar

`packages/adapters/agent-dsh/src/runtime-sidecar.ts`

```text
DshAcpBackend
  + RuntimeSidecarServer
  + local DshTeamMcpServer
  -> she-agent-runtime.v1
```

新增入口：

```text
she-dsh-sidecar
she-dsh-start
```

默认环境：

```text
SHE_DSH_SIDECAR_HOST=0.0.0.0
SHE_DSH_SIDECAR_PORT=4103
SHE_DSH_WORKSPACE=/workspace
SHE_DSH_BINARY_PATH=dsh
```

### 2.3 Team MCP

本地 `DshTeamMcpServer` 暴露与 Qoder/OpenCode/Qwen Code 0 相同的工具：

```text
team_context
team_list_members
team_send_message
team_list_messages
team_delegate_task
team_get_task
team_read_result
team_cancel_child_task
```

ACP 创建 session 时传入：

```json
{
  "name": "she_team",
  "type": "http",
  "url": "http://127.0.0.1:<local-port>/mcp",
  "headers": []
}
```

调用链：

```text
dsh MCP client
  -> local DshTeamMcpServer
  -> DshAcpBackend.callTeamTool
  -> active prompt context.requestTool
  -> she-agent-runtime tool-request
  -> RuntimeHttpAdapter hostTools
  -> TeamToolService
```

### 2.4 Control-plane driver

`apps/control-plane/src/agent-runtime/dsh-driver.ts` 已从 legacy headless command runtime 切换为 sidecar driver：

- `kind = dsh`；
- sidecar health / protocol version 校验；
- `RuntimeHttpAdapter` + `RuntimeHttpClient`；
- UDS/TCP agent tunnel；
- model discovery；
- host-mediated Team MCP tools；
- diagnostics 展示 ACP profile patch 与 runtime sidecar 信息。

### 2.5 Sandbox recipe / image

Recipe：

```text
id: dsh
runtime.kind: dsh
mode: http
containerPort: 4103
healthPath: /v1/health
command: she-dsh-start
image: she-dsh-worker:0.1.0
```

构建：

```sh
pnpm dsh:worker-image
```

脚本：

```text
scripts/build-dsh-worker-image.sh
```

镜像内包含：

- `@deepseek-ai/dsh@0.2.2-rc.5`；
- SHE dsh sidecar bundle；
- `she-dsh-start`；
- `SHE_DSH_VERSION`。

## 3. Model proxy

dsh model-proxy 自动配置现在同时合并：

```text
/home/agent/.dsh/profiles/acp/cordis.patch.yml
/home/agent/.dsh/profiles/headless/cordis.patch.yml
```

两个 profile 都会得到：

- `llm-pi-ai.providers.she-proxy`；
- 缺失时创建 `agent-default-model`。

写入前先验证两个 profile 的 merge 结果；任一 profile 的 YAML 异常时不会半写入。原有 provider、未知字段和 YAML 注释继续保留。

## 4. 测试与验收

新增/更新：

```text
packages/adapters/agent-dsh/tests/acp-backend.spec.ts
packages/adapters/agent-dsh/tests/runtime-sidecar.spec.ts
apps/control-plane/tests/dsh-driver.spec.ts
apps/broker/tests/agent-model-proxy-config.spec.ts
apps/companion/tests/sandbox-agent-recipes.spec.ts
```

覆盖：

- ACP initialize/session/new/session/resume/session/close；
- prompt 流式 text/reasoning/tool/usage；
- permission request/reply；
- cancel；
- model discovery 与 override；
- Team MCP HTTP 注入；
- MCP tools/call -> host tool request -> host reply -> ACP prompt 闭环；
- control-plane health/model diagnostics；
- ACP + headless 双 profile model-proxy merge；
- sandbox recipe。

镜像 smoke：

```sh
docker run --rm -p 127.0.0.1::4103 <image> she-dsh-start
curl -fsS http://127.0.0.1:<mapped>/v1/health
```

期望返回：

```json
{
  "ok": true,
  "value": {
    "ok": true,
    "adapterId": "dsh",
    "protocolVersion": "she-agent-runtime.v1"
  }
}
```

## 5. 下一阶段

Phase 5 已完成 OpenCode runtime sidecar 的生产 image/recipe/driver 切换，详见
`docs/20261209-实施-统一AgentRuntimeWebService-Phase5.md`。

## 6. 当前限制

- ACP 子进程是 sidecar 内单实例；sidecar 重启后旧 ACP session 需要显式 `session/resume`，且调用方必须提供可匹配 cwd；
- Team message 已支持 recipient wake task；busy recipient 的 wake 会排队并在 queued/dispatching 阶段合并；
- child task result 会自动为 active lead 排 result wake task；lead 仍需调用 `team_read_result` 获取详细内容；
- team model allow-list/default 已执行；`maxCreditsPerTask` 为 streamed usage 的 soft token-credit guard，不等同 provider USD 真扣费；
- 未实现 ACP image prompt / terminal / fs client capabilities（SHE 当前只发送 text prompt）；
- dsh 是 developer preview，升级版本时必须重新跑 ACP conformance。
