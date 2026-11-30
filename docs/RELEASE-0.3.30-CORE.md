# SHE core 0.3.30 发布说明

> Release：`v0.3.30-core.1`
> 日期：2026-11-30

## Agent Runtime Driver 模块化

新增：

```text
apps/control-plane/src/agent-runtime/
  driver.ts
  opencode-driver.ts
  qwen-code-driver.ts
  index.ts
```

`SandboxAgentRuntimeDriver` 负责：

- agent kind；
- display name；
- 静态 capabilities；
- credentialRef；
- health；
- adapter 构造；
- driver-specific diagnostics。

`AgentRuntimeManager` 现在负责：

- host OpenCode runtime；
- Agent Registry discovery；
- AgentRegistration 持久化与用户覆盖；
- sandbox driver 选择；
- 通用 enabled / configured-model 诊断；
- Topic/Task 路由。

## OpenCode driver

`OpenCodeSandboxDriver` 封装：

- sandbox OpenCode service credential；
- `/api/info` health；
- `/api/model` catalog；
- endpoint/credential/model diagnostics；
- OpenCodeAgentAdapter 构造。

## Qwen Code driver

`QwenCodeSandboxDriver` 封装：

- broker exec health；
- command-runtime adapter 构造；
- Qwen auth 目录存在性检查；
- model discovery unavailable 诊断。

## 架构边界

新增测试：

```text
agent-runtime/*.ts 不得 import agent-runtime-manager.ts
```

避免 driver 反向依赖 composition root。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 56 files / 239 tests
core bundle build              ✓
```
