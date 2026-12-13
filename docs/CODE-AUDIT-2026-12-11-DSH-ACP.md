# 代码审核：dsh ACP 优先与 Gateway Team/Session 命令（2026-12-11）

> 审核基线：`origin/main` (`0.8.17-dev.6`) + 本次 dsh ACP / Team 命令变更
> 审核范围：
> - `apps/control-plane/src/command-service.ts`
> - `apps/control-plane/src/main.ts`
> - `apps/control-plane/src/worker.ts`
> - `packages/control/src/task-runner.ts`
> - `apps/control-plane/src/agent-runtime/dsh-web-driver.ts`
> - `apps/broker/src/agent-model-proxy-config.ts`
> - `apps/companion/sandbox-agent-recipes.mjs`
> - `apps/companion/sandbox-agent-image-build.mjs`
> - 对应测试与文档

## 1. 结论

未发现新的高危凭据泄漏或任意宿主机命令执行路径。

本次重点收口了以下行为边界：

- Gateway 命令复用既有 Agent 切换语义，没有用“列成员”覆盖原有 `/agent <agent-id>`；
- `/session` 修改当前 ConversationRoute，而不是只写一个命令私有状态；
- `/submit` 与普通消息统一经过 TaskSubmissionService，避免绕过 session 解析；
- 只读 Team context 只进入 agent prompt，不进入用户消息/transcript；
- dsh ACP model-proxy 配置扩展到 `acp` profile；
- dsh-web 保留但明确标记没有 host-mediated Team MCP。

## 2. 关键审核项

### 2.1 `/agent` 兼容性

实现为：

```text
/agent                  -> 列出当前 connector/TeamGroup 成员
/agent list             -> 同上
/agent <agent-id>       -> 保留原 Agent 切换
/agent new <agent-id>   -> 保留原切 Agent + 新 Session
```

审核结论：

- 无参数和 `list` 分支先于旧的 `args.startsWith('agent ')` 分支；
- `/agent <id>` 与 `/agent new <id>` 的行为和授权入口保持不变；
- `resolveTeamAgentGroupsForCommand` 优先使用 Connector 绑定 Group，其次回退到当前 Agent 所属 TeamGroup；
- 成员列表只暴露 displayName、agentId、role、enabled 和配置模型，不包含凭据。

### 2.2 `/model agent` 兼容性

实现为：

```text
/model agent                    -> 列 TeamGroup Agent 与当前配置模型
/model agent <agent-id>         -> 保留原 Agent 模型目录查看
/model agent <agent-id> <p/m>   -> 保留原 Agent 默认模型设置
```

审核结论：

- 空参数分支先于旧的 `body.startsWith('agent ')`；
- 原有 `resolveAgentModelCatalog` / `selectAgentModel` 权限检查未改动；
- 新列表只读，不触发模型写入。

### 2.3 `/session` 与 ConversationRoute

新增：

```text
/session
/session new
/new
/session use <session-id>
/session resume <session-id>
```

审核结论：

- session 必须属于当前 Topic 和当前 active Agent；
- `use` 拒绝 closed session，要求使用 `resume`；
- `create` / `use` / `resume` 成功后都通过 `ConversationRouteService.switch()` 更新 active session；
- 写操作调用 `authorizeConnectorOwner()`；
- session 历史与 Task 不做删除或改写；
- `/agent new <id>` 仍保留独立语义。

### 2.4 `/submit` 会话一致性

- 新增可注入 `submitCommand`；
- control-plane 将 `/submit` 接到 `TaskSubmissionService.submit()`；
- 使用 `sessionMode=reuse`，并继承当前 ConversationRoute 的 `agentSessionId`；
- 创建 Task 后仍通过 `rememberCommandTask()` 持久化路由；
- 避免旧实现“每条 `/submit` 都绕过 session 解析”的分叉。

### 2.5 Team context 注入

- `TaskRunner` 新增 `promptContextForTask`；
- prompt context 只拼接到调用 runtime 的 prompt 文本；
- `task.user_message` 仍保存原始用户输入；
- 只包含 Agent 实际所属且启用的 TeamGroup；
- 注入失败不阻断任务，回退到原始用户请求。

### 2.6 dsh-web 能力标记

- `dsh-web` 仍保留为外部 Web API / REST/OpenAI-compatible 兼容 runtime；
- 诊断增加 `team-tools: warn` 与 `teamTools: prompt-context-only`；
- `dsh-web` 若继续作为 SHE Team Agent runtime，仍需单独的 Team MCP bridge 需求。

### 2.7 dsh ACP recipe 与 model-proxy

- 新增 `dsh-acp` runtime-worker recipe；
- 端口 `4103`、health `/v1/health`；
- sidecar 资产与 launcher 均写入只读镜像 rootfs；
- broker dsh managed provider 配置覆盖 `headless + web + acp`；
- sandbox 内只保留占位 `SHE_MODEL_PROXY_API_KEY`，真实 key 留在宿主；
- 推荐顺序：`opencode -> dsh-acp -> qwen-code-0`。

## 3. 剩余风险

### HIGH（产品/运行时依赖）：dsh ACP 真实 Docker E2E 尚未执行

本次通过 TypeScript、单元/集成测试和镜像构建生成逻辑验证，但未在本机启动真实
dsh ACP worker 容器。发布后必须补：

- 真实 `dsh --profile acp` 启动；
- `/v1/health`；
- session create/resume/prompt/cancel；
- Team MCP tool call；
- model-proxy 下 provider key 不进入 sandbox；
- rootless Docker + UDS tunnel。

### MEDIUM：Connector 直聊 → TeamGroup Topic 对齐仍需端到端验收

`team_delegate_task` 要求当前 Task Topic 等于 TeamGroup `topicId`。Connector
直聊是否稳定进入 TeamGroup Topic，仍需要真实 Feishu/DingTalk 验收。

### MEDIUM：dsh ACP 当前单 active prompt

ACP backend 对 host tool actor 的约束是“每个 sidecar 同时只允许一个 active prompt”。
这与 SHE 当前按 Agent 串行的模型兼容，但后续多 session 并发需要 per-session tool token
或可由 tool request 携带 session id。

### MEDIUM：保留 dsh-web 时仍缺 Team MCP

如仍需要 dsh-web Agent 自主查看成员、发消息、委派任务，必须实施：

`docs/20261211-需求-dsh-web-Team-MCP桥接.md`

### LOW：dsh ACP recipe 尚未进入长期真实镜像回归

当前构建路径已实现，但镜像 digest、启动健康、重启恢复仍应纳入持久 E2E。

## 4. 验证

```text
tsc -b                  ✓
vitest run              ✓ 161 files / 789 tests
apps/pwa vue-tsc        ✓
node --check companion  ✓
git diff --check        ✓
```
