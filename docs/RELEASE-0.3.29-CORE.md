# SHE core 0.3.29 发布说明

> Release：`v0.3.29-core.1`
> 日期：2026-11-30

## Qwen Code AgentAdapter

新增 workspace package：

```text
@she/agent-qwen-code
```

实现 `AgentAdapter`：

- health：在 sandbox 内执行 `qwen --version`；
- createSession：生成 SHE external session id；
- prompt：broker exec + stdin staging + `qwen --output-format stream-json`；
- 首次 `--session-id`，后续 `--resume`；
- 解析 assistant text/thinking、tool_use/tool_result、usage、result；
- diagnostics：CLI、auth 目录、model discovery 状态；
- 当前不声明 `agent.cancel`，因为 broker exec 还不能中途 kill 子进程。

## Sandbox runtime mode

`SandboxAgentRuntimeSpec/View` 支持：

```ts
mode?: 'http' | 'command'
containerPort?: number
```

- `http`：OpenCode，发布 loopback 端口；
- `command`：Qwen Code，不发布端口，通过 broker exec 调用；
- 兼容旧 sandbox：省略 mode 时按 `http`。

## Broker exec stdin

- `SandboxExecRequest.stdin?: string`；
- 最大 1 MiB；
- 只进入 `docker exec -i` stdin，不进入 audit metadata。

## Agent Registry

- `sandbox:<name>:qwen-code` 可被 Agent Registry 发现；
- Qwen diagnostics 不声称支持模型发现；
- Qwen auth 目录只做存在性检查，不读取 secret。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 56 files / 238 tests
core bundle build              ✓
```
