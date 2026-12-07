# 迁移：统一 Agent Runtime Sidecar 与 Legacy Runtime 路径

> 日期：2026-12-10
> 状态：新 sandbox 使用统一 sidecar；旧 sandbox legacy 路径保留兼容
> 关联：`docs/AGENT-RUNTIME-RECIPES.md`、`docs/AGENT-RUNTIME-IMAGE-MANIFEST.md`、`docs/20261209-实施-统一AgentRuntimeWebService-Phase5.md`

## 1. 总原则

新 sandbox 应使用：

```text
she-agent-runtime.v1
  -> RuntimeHttpAdapter
  -> she-<runtime>-sidecar
```

旧 sandbox 不强制原地转换。迁移步骤必须保留：

- `/home/agent` 中的 provider/auth/profile；
- `/workspace` 或挂载的工作区；
- 旧 image/tag/digest 直至新 sandbox 验证通过；
- AgentSession 与原 sandbox 的绑定关系，不能静默指向新 runtime。

## 2. OpenCode

### 旧路径

```text
OpenCodeSandboxDriver
  -> OpenCodeAgentAdapter
  -> opencode serve /api
  -> client-MCP
```

识别：

```text
agentRuntime.healthPath = /api/info
agentRuntime.containerPort = 4096
```

### 新路径

```text
she-opencode-worker:0.1.0
  -> she-opencode-start
  -> opencode serve --service :4096
  -> she-opencode-sidecar :4101
```

识别：

```text
agentRuntime.healthPath = /v1/health
agentRuntime.containerPort = 4101
```

### 迁移建议

1. 创建新的 OpenCode sidecar sandbox；
2. 复用或复制旧 sandbox 的可写 home 配置；
3. 运行 health / diagnostics / models 检查；
4. 新建 AgentSession 验证 prompt、Team MCP、cancel；
5. 确认后删除旧 sandbox 或保留只读归档。

不要复用旧 direct adapter 的外部 OpenCode session id 作为新 sidecar session id。

## 3. dsh

### 旧路径

```text
dsh --profile headless "<job>"
```

特性：

- one-shot；
- 无原生长会话续接；
- 只返回最终 stdout。

### 新路径

```text
she-dsh-worker:0.1.0
  -> she-dsh-start
  -> dsh --profile acp
  -> she-dsh-sidecar :4103
```

迁移注意：

- 保留 `/home/agent/.dsh`；
- 让 broker 同时合并 ACP 与 headless model-proxy profile；
- 旧 headless AgentSession 不能转换为 ACP session；
- 新任务以 `sessionMode=new` 开始，验证后再将 topic/session 绑定迁移到新 sandbox。

## 4. Qwen Code 0

### 旧路径

```text
qwen --output-format stream-json
```

### 新路径

```text
she-qwen-code0-worker:0.1.0
  -> qwen serve :4170
  -> she-qwen-code0-sidecar :4102
```

迁移注意：

- 保留 `/home/agent/.qwen` auth/config；
- 新 sidecar 首次创建 session 前需要 provider auth 或 model-proxy；
- Team MCP 注册是 best-effort；若 daemon 不支持 MCP runtime mutation，session 仍可运行但没有 Team tools；
- Qwen Code 1.0 Preview 不参与本迁移，继续使用独立 `qwen-code-1` identity。

## 5. Qoder CN

当前新路径：

```text
she-qoder-worker:0.1.0
  -> she-qoder-bridge :4100
  -> QoderRuntimeSidecar
```

legacy `QoderBridgeServer` / `QoderAgentAdapter` / `QoderBridgeClient` 仅保留兼容已有 sandbox。

迁移注意：

- Qoder 的自有账号、插件和 remote-control 能力不能视为无害普通 worker；
- 保留 sandbox-native auth 边界；
- egress 模式下的 remote-control host allowlist 仍需单独配置；
- 若 Qoder 镜像尚未构建，不应把 sandbox 标记为 ready。

## 6. 回滚

回滚到旧路径时：

- 恢复旧 sandbox descriptor / image tag；
- 不要删除新 sandbox 的 home 目录；
- 确认旧 driver 仍能识别：

```text
OpenCode: /api/info + service credential
Qoder: legacy bridge endpoint
dsh: command runtime
```

- 旧 image 至少保留一个发布周期；
- 回滚后重新执行 health、diagnostics、session create 和一次真实 task smoke。
