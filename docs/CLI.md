# SHE CLI（首版只读）

> 日期：2026-11-30
> 状态：只读基础命令已实现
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
she session list --topic <topic-id>
she task list [--topic <topic-id>]
she task get <task-id>
she agent list
she sandbox list
she sandbox exec <name> -- <command...>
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
she --json session list --topic topic-000001
she --json task list --topic topic-000001
she --json sandbox list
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

规划：

```sh
she topic create / bind / archive
she task submit / cancel / retry / watch
she session create / close / resume
she agent register / health / enable
she schedule create / run-now / pause / runs
she update check / apply
she mcp serve
```

写命令需要 `--yes`、`--idempotency-key` 和审计 scope。

## 5. 当前限制

- 还没有 `task submit` 写命令；
- 没有 schedule；
- 没有 MCP；
- `sandbox exec` 是首版非交互执行，不是 PTY；
- CLI 目前主要在源码构建环境使用；发布版路径和 npm package 仍需后续处理。
