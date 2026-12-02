# SHE companion 0.7.74（SHE App Shell）发布说明

> Release：`v0.7.74-companion.1`
> Core：`0.3.53`
> 日期：2026-12-02

## Topic-centric Chat 与多 Session

Chat 现在以 Topic 为项目上下文，但不再把所有 AgentSession 的消息混在一个时间线：

- 选中 Topic 后顶部显示该 Topic 下全部 AgentSession；
- 不同 Agent 的 session 同列展示；
- session 使用稳定色相区分（色点、边框、背景）；
- 点击 session 加载独立 transcript；
- 后台 session 的实时事件只增加未读 badge，不混入当前消息；
- Topic 页面 session 卡片增加“进入会话”。

并发语义：

```text
same session  -> serial
different sessions with per-session policy -> parallel
```

如果 Topic 仍是 `serial`，Chat 会提示并提供“切换为 per-session”。

## Session transcript

新增：

```http
GET /v1/sessions/:sessionId/messages?limit=200
```

返回该 session 的历史 user/assistant/tool/interaction/system 消息及 tasks。
完整 user prompt 由新的 durable `task.user_message` 事件保存。

## Agent 提问与会话内回复

OpenCode `question` tool 现在会：

1. adapter 检测 pending form；
2. 发出 `interaction-request`；
3. broker/event/gateway 实时转发到 PWA；
4. Chat 渲染选项并允许提交回答；
5. reply 通过 control-plane 转发给 OpenCode；
6. 同一 turn 继续执行，直到真正 `turn-end`。

新增：

```http
POST /v1/sessions/:sessionId/interactions/:interactionId/reply
```

并持久化 `task.interaction_replied`，重新加载 transcript 后仍显示已回复。

## OpenCode 复用 Session 的 stale outcome 修复

修复新 prompt 刚提交时可能读到上一轮 `outcome: succeeded` 的竞态：

- 必须观察到新 prompt message / 新 message id / active running 后才接受终端状态；
- 只读取 prompt 之后的 assistant 内容；
- 不再提前把新回合显示为“任务完成”；
- 问题表单出现时 turn 保持 running。

## History 页面

Tasks 与 Events 合并为一级 `History` 双 tab：

- Tasks：操作、状态、session、sandbox、artifact、cancel/retry；
- Events：同一批持久化事件的 JSON 审计视图；
- `#/tasks/:id` 与 `#/events` 深链继续兼容。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.74-companion.1
code:    29a71e2
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-companion-0.7.74.tar.gz
bytes:  808840
sha256: 3c0f62ec611ded111ee7048637d4a0011338645c0a82e340481d23b901ea9c00
```

```text
file:   she-launcher.mjs
bytes:  33777
sha256: c870fcbd60945308cab801314289253b2f717b0bbeebabd5409e18e95dc20b00
```

## Verification

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 70 files / 337 tests
build:companion + bundle verify             ✓
real Docker OpenCode question/form smoke    ✓
real Docker model-proxy / capability E2E    ✓
```
