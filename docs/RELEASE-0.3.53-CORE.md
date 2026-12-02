# SHE core 0.3.53 发布说明

> Release：`v0.3.53-core.1`
> 日期：2026-12-02

## Topic / AgentSession Chat 后端

- 新增 durable `task.user_message` 事件，保存完整用户请求；
- `task.status_changed` / `task.agent_event` 携带 `agentSessionId`；
- 新增 `GET /v1/sessions/:id/messages` transcript 投影；
- 新增 `POST /v1/sessions/:id/interactions/:id/reply`；
- 新增 `task.interaction_replied` 持久化；
- gateway task events 新增 `agentSessionId`、`user.message`、
  `interaction.requested`；
- AgentAdapter 新增可选 `replyInteraction()`。

## OpenCode interactive form

- adapter 轮询 `/api/session/:id/form`；
- 将 question form 映射为 `interaction-request`；
- 新增 OpenCode form reply client；
- 修复 reused session stale outcome 导致提前 turn-end；
- poll interval 默认降到 250ms，提高实时性。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.53-core.1
code:    29a71e2
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-core-0.3.53.tar.gz
bytes:  168130
sha256: 93426d5e790dfc02fe219dad5608dcbb6c81e301af64be944e508b8149b18bf0
```

## Verification

```text
tsc -b                                      ✓
vitest                                      ✓ 70 files / 337 tests
build:core                                  ✓
real Docker OpenCode question/form smoke    ✓
real Docker model-proxy / capability E2E    ✓
```
