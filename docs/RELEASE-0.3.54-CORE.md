# SHE core 0.3.54 发布说明

> Release：`v0.3.54-core.1`
> 日期：2026-12-02

## Chat history clear boundary

- `AgentSessionView.historyClearedAt`；
- TopicManagementService 新增 `clearSessionHistory` / `clearTopicHistory`；
- 清空只影响 Chat transcript 投影，不删除 Task/Event/Artifact 审计记录；
- transcript 只包含 clear boundary 之后的 user/assistant/tool/interaction/system 消息；
- 新增事件：

```text
agent_session.history_cleared
topic.history_cleared
```

- 新增 API：

```http
DELETE /v1/sessions/:id/messages
DELETE /v1/topics/:id/messages
```

## Chat scroll support

PWA 的滚动跟随逻辑同时发布；core 仅新增历史边界字段和接口。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.54-core.1
code:    ec4cdb2
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-core-0.3.54.tar.gz
bytes:  168812
sha256: 855224eddb6cf4611ad271c94da15e22494c324f58c98ec0860a0b707d238e22
```

## Verification

```text
tsc -b                                      ✓
vitest                                      ✓ 70 files / 340 tests
build:core                                  ✓
CI / Pages / online manifest SHA            ✓
```
