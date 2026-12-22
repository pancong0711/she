# SHE dev release 0.8.60-dev.1 / core 0.4.57-dev.1

> Channel: `dev`
> Companion: `0.8.60-dev.1`
> Core: `0.4.57-dev.1`
> 主题：Kimi Code Bash 审批归一化、ACP ToolCallUpdate 合并与 Codex/Qwen 权限识别修正
> 状态：构建与发布进行中

## 发布内容

### 1. Kimi Code Bash 审批修复

- ACP `session/request_permission` 的 `toolCall` 按规范作为 `ToolCallUpdate`，与此前 `session/update` 中的 tool call 状态合并；DSH、Kimi 及 Codex 关联 MCP 审批等只发送部分字段的 runtime 不再丢失 kind/rawInput/command。
- Kimi Code 仅在展示 `content` 中提供命令时恢复实际 shell command；普通未知命令归一化为 `ask` medium，危险命令继续 `deny` high/critical，无法恢复命令时仍 fail-closed 为 `permission.ask.shell-command-unavailable` high。
- 共享 ACP backend 按 `toolCallId` 缓存并合并 tool call 状态，缓存上限 256 条。

### 2. Codex 过度归一化修正

- MCP 识别改为显式 MCP 身份优先、command 存在判 shell、最后才做文本 MCP 匹配，避免命令标题包含 `mcp` 时误判为 `mcp-tool` 并绕过 shell 策略。
- 读取 Codex 请求级 `_meta.is_mcp_tool_approval`，并支持关联 MCP 审批从历史 tool call 的 `rawInput.server/tool` 恢复可信身份。
- `DENIED_TOOLS` 仅对非 shell action 生效，避免 Codex shell 的 `toolName` 为命令文本时被误判为禁止工具。

### 3. Qwen 与通用权限归一化

- Qwen 权限归一化不再信任模型可控的 `rawInput.name` 作为工具身份；同步修正 MCP/shell 判定顺序、请求级 `_meta` 与 `content` 命令回退。
- 保持 `ApprovalGrant.maxRisk` 仅支持 `low | medium`；high/critical 与危险命令继续 fail-closed。

## 验证

```text
pnpm typecheck                          待执行
pnpm test                               待执行
pnpm notices:check                      待执行
pnpm security:check                     待执行
pnpm release:check-versions             待执行
bash scripts/build-dev-release.sh artifacts/dev
core bundle smoke
verify-companion-bundle
release hygiene
```

## 产物校验值

```text
待构建后写入
```

## 发布状态

- 待发布并在线复核。
