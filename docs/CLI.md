# SHE CLI（只读 + Topic/Session 写命令）

> 日期：2026-11-30
> 状态：Topic/Binding/AgentSession/Task/Schedule 写命令已实现
> 入口：`@she/cli` → `she`

## 1. 当前位置

CLI 使用 `@she/client` 连接 control-plane Unix socket，不使用 companion 或内部数据库。

默认路径：

```text
socket:       $SHE_CONTROL_SOCKET
回退:         $XDG_RUNTIME_DIR/she/control.sock
回退:         $SHE_HOME/run/control.sock
回退:         ~/.local/run/she/control.sock

token file:   $SHE_TOKEN_FILE
回退:         $SHE_HOME/config/token
回退:         ~/.config/she/token
```

也支持显式参数：

```sh
she --socket /path/to/control.sock --token-file /path/to/token ...
```

## 2. 当前命令

```sh
she status
she topic list
she topic get <topic-id>
she topic create --title <title> --workspace <workspace-key> [--policy per-session] [--agent opencode]
she topic update <topic-id> [--title ...] [--description ...] [--workspace ...] [--agent ...] [--policy ...] [--tags a,b]
she topic pause <topic-id>
she topic resume <topic-id>
she topic archive <topic-id>
she topic bind <topic-id> --conversation <conversation-key> [--channel feishu]
she topic unbind <topic-id> --conversation <conversation-key>
she topic bindings <topic-id>
she session list --topic <topic-id>
she session list --agent <agent-instance-id>
she session create --topic <topic-id> --agent <agent-id> [--adapter ...] [--sandbox ...]
she session resume <session-id>
she session close <session-id>
she task submit --topic <topic-id> --agent <agent-instance-id> --prompt "..." [--session <session-id> --mode reuse]
she task list [--topic <topic-id>] [--limit 1-500] [--offset N]
she task get <task-id>
she task cancel <task-id> [--text "reason"]
she task retry <task-id> [--prompt "..."] [--mode new|reuse|resume]
she agent list
she agent status
she agent health <agent-instance-id>
she agent diagnostics <agent-instance-id>
she agent model <agent-instance-id> --provider <provider> --model <model> [--variant high] [--effort high]
she agent model <agent-instance-id> --clear
she agent enable <agent-instance-id>
she agent disable <agent-instance-id>
she schedule list [--topic <topic-id>]
she schedule get <schedule-id>
she schedule create --topic <topic-id> --prompt "..." (--cron "0 9 * * 1-5" --timezone Asia/Shanghai | --every 15m | --at <time>) [--agent ...] [--mode ...] [--missed-policy run_once|skip]
she schedule update <schedule-id> [--title ...] [--prompt ...] [--cron ...] [--every ...] [--at ...]
she schedule pause <schedule-id>
she schedule resume <schedule-id>
she schedule run-now <schedule-id>
she schedule runs <schedule-id>
she sandbox list
she sandbox exec <name> -- <command...>
she store integrity|stats|backup|topic-migration-dry-run
```

所有命令支持：

```sh
--json
```

示例：

```sh
she --json status
she --json topic list
she --json topic get topic-000001
she --json topic create --title "Paper" --workspace research
she --json session list --topic topic-000001
she --json session create --topic topic-000001 --agent sandbox:sbx-research:opencode
she --json task submit --topic topic-000001 --agent sandbox:sbx-research:opencode --prompt "inspect workspace"
she --json task list --topic topic-000001
she --json schedule create --topic topic-000001 --prompt "每日汇总" --cron "0 9 * * 1-5" --timezone Asia/Shanghai
she --json schedule runs schedule-000001
she --json sandbox list
she --json store topic-migration-dry-run
```

## 3. JSON 输出契约

```json
{
  "schema": "she.cli.v1",
  "ok": true,
  "command": "topic.list",
  "data": [],
  "meta": {}
}
```

错误输出到 stderr：

```json
{
  "schema": "she.cli.v1",
  "ok": false,
  "command": "topic.get",
  "error": {
    "code": "not_found",
    "message": "topic not found",
    "retryable": false
  }
}
```

Exit codes：

```text
0 success
1 internal
2 invalid_request / usage
3 not_found
4 conflict
5 unauthorized / forbidden
6 unavailable / transport_error
7 timeout
8 cancelled
```

## 4. 后续写命令

已实现：

```sh
she topic create / update / pause / resume / archive
she topic bind / unbind / bindings
she session create / resume / close
she task submit
she task cancel / retry
she agent list / health / diagnostics / enable / disable
she schedule create / update / list / get / pause / resume / run-now / runs
```

后续：

```sh
she task watch
she agent register
she update check / apply
she mcp serve
```

不需要确认的高频元数据写入直接执行；删除、归档、取消等破坏性动作由 PWA 弹窗或
CLI 显式命令表达。后续 task 写入会增加 `--yes`、`--idempotency-key` 与审计 scope。

## 5. 当前限制

- 没有 task watch；Task 状态通过事件流或轮询 `task get` 获取；
- 没有 MCP；
- `sandbox exec` 是首版非交互执行，不是 PTY；
- Schedule 使用内置五段 cron，不支持秒字段和 `@daily` 等宏；
- CLI 目前主要在源码构建环境使用；发布版路径和 npm package 仍需后续处理。


## Credential store

Host-only provider credentials are stored outside sandboxes:

```sh
printf '%s' "$OPENAI_API_KEY" | \
  she credential set openai-main --provider openai --label "OpenAI main"

she credential list --json
she credential remove openai-main
```

`list` never returns secret values. The same metadata/update/remove workflow is available in PWA `Settings → 宿主模型凭据`. See `docs/CREDENTIAL-STORE.md`.


## Model proxy capabilities

```sh
she proxy status
she proxy credentials
she proxy list
she proxy issue \
  --sandbox sbx-main \
  --provider openai \
  --credential-id openai-main \
  --upstream https://api.openai.com \
  --ttl 1h \
  --models gpt-5.1,gpt-5.1-mini \
  --max-requests 100 \
  --max-request-bytes 1048576 \
  --max-total-tokens 100000 \
  --max-estimated-cost-usd 0.25
she proxy rotate <capability-id>
she proxy revoke <capability-id>
```

`proxy issue` returns the opaque capability token once. It is not the provider API key. `proxy rotate` invalidates the old opaque token, returns the new token once, and preserves capability id/limits/usage. `proxy list` returns non-secret usage metadata including `requestCount`, `promptTokens`, `completionTokens`, `totalTokens`, `estimatedCostUsd`, and optional limits. Estimated cost requires a price table at `SHE_MODEL_PROXY_PRICES` (default `$SHE_STATE_HOME/model-proxy/prices.json`). `proxy status` reports host proxy endpoint, persistence/audit paths, and active capability count.
