# 实施：统一 Agent Runtime WebService — Phase 5（OpenCode 生产 sidecar 化）

> 日期：2026-12-09
> 状态：OpenCode runtime sidecar 已进入 sandbox recipe / image / control-plane driver
> 关联：`docs/20261206-实施-统一AgentRuntimeWebService-Phase2.md`、`docs/20261208-实施-统一AgentRuntimeWebService-Phase4.md`、`docs/AGENT-RUNTIME-RECIPES.md`

## 1. 目标

Phase 2 已实现 OpenCode `OpenCodeHttpBackend` / `OpenCodeRuntimeSidecar`，但生产
sandbox 仍使用 direct `OpenCodeAgentAdapter` + client-MCP。Phase 5 完成生产切换，
让 OpenCode 与 Qoder、Qwen Code 0、dsh 一样走统一 `she-agent-runtime.v1`：

```text
control plane
  -> RuntimeHttpAdapter
  -> she-agent-runtime.v1
  -> she-opencode-sidecar
  -> OpenCodeHttpBackend
  -> opencode serve --service
```

## 2. 新增实现

### 2.1 Sandbox image

新增：

```text
scripts/build-opencode-worker-image.sh
pnpm opencode:worker-image
```

镜像：

```text
she-opencode-worker:0.1.0
```

包含：

- `@opencode/cli@2.4.2`；
- OpenCode runtime sidecar bundle；
- `she-opencode-start` 启动脚本。

启动链：

```text
she-opencode-start
  -> opencode serve --service --hostname 127.0.0.1 --port 4096
  -> 等待 /home/agent/.local/state/opencode/service.json
  -> she-opencode-sidecar :4101
```

OpenCode 服务凭据仍只存在于 sandbox home，sidecar 读取后用于内部 API 调用；
control-plane 不需要读取 OpenCode Basic Auth 密码。

### 2.2 Recipe

OpenCode recipe 更新为：

```text
id: opencode
image: she-opencode-worker:0.1.0
runtime.kind: opencode
mode: http
containerPort: 4101
healthPath: /v1/health
command: she-opencode-start
```

Team MCP 仍由 `OpenCodeHttpBackend` 的 OpenCode client-MCP bridge 提供，工具调用
通过统一 `tool-request` 回传 SHE host。

### 2.3 Control-plane driver

`OpenCodeSandboxDriver` 同时保留两类 sandbox：

- legacy direct runtime：`healthPath=/api/info`，driver 读取 sandbox service credential 并创建 `OpenCodeAgentAdapter`；
- runtime sidecar：`healthPath=/v1/health` 或 `containerPort=4101`，driver 使用 `RuntimeHttpClient` / `RuntimeHttpAdapter`，支持 TCP 与 UDS agent tunnel。

这保证旧 sandbox 不需要强制重建，同时新 recipe 默认走统一协议。

## 3. 测试

新增/更新：

```text
apps/control-plane/tests/agent-runtime-manager.spec.ts
apps/companion/tests/sandbox-agent-recipes.spec.ts
```

覆盖：

- sidecar 模式 OpenCode sandbox discovery、health、models、diagnostics；
- resolved adapter 使用 `she-runtime`；
- recipe 指向 sidecar 端口和 health path；
- legacy direct OpenCode driver 测试继续通过；
- 既有 OpenCode backend / client-MCP / conformance 测试继续通过。

镜像 smoke：

```text
GET /v1/health
{
  "ok": true,
  "value": {
    "ok": true,
    "adapterId": "opencode",
    "protocolVersion": "she-agent-runtime.v1",
    "version": "2.4.2"
  }
}

POST /v1/sessions -> ok
DELETE /v1/sessions/:id -> ok
```

## 4. 当前运行时覆盖

| Runtime | Backend | Sidecar | Sandbox image/recipe | Team MCP |
|---|---|---|---|---|
| Qoder CN | QoderSdkBackend | 是 | 是 | 是 |
| OpenCode | OpenCodeHttpBackend | 是 | 是 | 是 |
| Qwen Code 0 | QwenCode0DaemonBackend | 是 | 是 | 是 |
| dsh | DshAcpBackend | 是 | 是 | 是 |
| Qwen Code 1 Preview | 未接 | 否 | PoC | 否 |

## 5. 后续 Phase

统一 Agent Runtime WebService 的协议与四个生产 runtime 已完成。剩余收口工作拆为：

### Phase 6：异步协作与预算可靠性

Phase 6.1 已完成：

- Team message 唤醒空闲 agent；
- child task result 自动注入 active lead；
- team model policy 与 `maxCreditsPerTask` soft token-credit guard。

Phase 6.2 仍待完成：

- 跨 team federation 的授权与路由边界。

详见 `docs/20261210-实施-统一AgentRuntimeWebService-Phase6.md`。

### Phase 7：发布、迁移与 legacy 清理

- 发布新的 Companion/Core dev bundle；
- 预构建镜像版本/摘要清单；
- 旧 direct OpenCode / legacy Qoder bridge / dsh headless 路径迁移说明；
- 多 runtime Docker E2E 与回滚验证。
