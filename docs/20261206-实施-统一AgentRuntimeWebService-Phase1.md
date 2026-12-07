# 实施：统一 Agent Runtime WebService — Phase 1（Qoder 收敛）

> 日期：2026-12-06
> 状态：Phase 1 完成
> 关联：`docs/20261206-设计-统一AgentRuntimeWebService.md`、`docs/20261206-实施-统一AgentRuntimeWebService-Phase0.md`

## 1. 目标

把已有 Qoder bridge 从“Qoder 专用 HTTP/NDJSON 协议”收敛到 Phase 0 定义的统一协议：

```text
SHE Agent Runtime Protocol v1
```

并保持：

- Qoder session/prompt/cancel 能力；
- permission interaction；
- Flat Team host-mediated MCP tools；
- 现有 dev 分支功能不回退。

## 2. 新增实现

### 2.1 QoderSdkBackend

`packages/adapters/agent-qoder/src/backend.ts`

实现统一 `RuntimeBackend`：

- capabilities / health / models；
- session create/get/resume/dispose；
- prompt stream；
- cancel；
- permission interaction；
- host-mediated team MCP tool request。

SDK event 映射继续复用现有：

```text
Qoder SDK message -> AgentEvent
```

### 2.2 QoderRuntimeSidecar

`packages/adapters/agent-qoder/src/runtime-sidecar.ts`

组合：

```text
QoderSdkBackend
  + @she/agent-runtime/sidecar RuntimeSidecarServer
```

对外暴露统一协议：

```text
GET  /v1/health
GET  /v1/capabilities
GET  /v1/models
POST /v1/sessions
GET  /v1/sessions/:id
POST /v1/sessions/:id/resume
DELETE /v1/sessions/:id
POST /v1/sessions/:id/prompt
POST /v1/sessions/:id/cancel
POST /v1/sessions/:id/interactions/:id
POST /v1/sessions/:id/tool-requests/:requestId
```

### 2.3 Sandbox 入口切换

`packages/adapters/agent-qoder/src/bin.ts` 已从：

```text
QoderBridgeServer
```

切换为：

```text
QoderRuntimeSidecar
```

### 2.4 Control-plane 切换

`apps/control-plane/src/agent-runtime/qoder-driver.ts`：

- health 改为 `RuntimeHttpClient.health()`；
- adapter 改为共享 `RuntimeHttpAdapter`；
- 模型发现改为 `RuntimeHttpClient.listModels()`；
- 继续注入 `agentId` 和 host tool handler。

## 3. 兼容策略

旧的 `QoderBridgeServer`、`QoderAgentAdapter`、`QoderBridgeClient` 暂保留在导出中，用于：

- 历史测试；
- 旧 bundle 对照；
- 渐进迁移回滚。

生产入口已使用新 sidecar。后续稳定后可删除 legacy bridge。

## 4. 验证

新增 `packages/adapters/agent-qoder/tests/runtime-sidecar.spec.ts`，覆盖：

- health/capabilities/session/prompt stream；
- host-mediated team MCP tool round-trip；
- permission interaction；
- shared cancel route；
- Phase 0 conformance runner。

全量验证：

- `tsc -b` 通过；
- 全量 Vitest 通过。

## 5. 仍未完成

- OpenCode 尚未接入统一 protocol；
- Qwen daemon backend 尚未实现；
- dsh-web-service/ACP backend 尚未实现；
- legacy Qoder bridge 尚未删除；
- runtime sidecar bundle 尚未进入正式镜像签名/回滚流程。

## 6. 下一阶段

Phase 2：

```text
OpenCodeHttpBackend
  + OpenCode runtime sidecar
  + host-mediated MCP tool bridge
  + conformance tests
```

目标：让 OpenCode 同时具备：

- 长会话；
- cancel/resume/event；
- Team MCP tools；
- 可作为 Flat Team leader 或可通信 member。
