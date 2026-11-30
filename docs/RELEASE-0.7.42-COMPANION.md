# SHE companion 0.7.42（SHE App Shell）发布说明

> Release：`v0.7.42-companion.1`
> 日期：2026-11-30

## Topic ↔ AgentSession 关联增强

- 新增 `#/chat/:topicId` 深链。
- Topics 表格和详情支持“在 Chat 中继续”。
- Chat 使用 topicId 提交任务并加载该 Topic 的 sessions。
- Chat 会自动选择该 Topic + Agent 最近的未关闭 AgentSession。
- 提交后消息显示 task、topic、session id。
- 新增 `docs/TOPIC-SESSION-RELATION.md` 和纯函数测试。

## Agent recipe 能力分级

Recipe catalog 新增：

```text
runtimeStatus: chat-routable | install-only | bridge-only
capabilities:
  chatRoutable
  modelDiscovery
  sessionResume
```

PWA 创建 Sandbox 时显示真实能力，避免把“安装成功”误认为“可路由 Agent”。

新增 recipe：

- Kimi Code：`@moonshot-ai/kimi-code@2.8.1`，binary `kimi`；
- Qwen Code：`@qwen-code/qwen-code@0.29.1`，binary `qwen`；
- ZCode ACP bridge：`zcode-acp-server@0.98.0`，binary `zcode-acp`。

当前状态：

- OpenCode：`chat-routable`；
- dsh / Hermes / Pi / Kimi / Qwen：`install-only`；
- ZCode ACP bridge：`bridge-only`，需要官方 ZCode runtime / `ZCODE_BIN`。

> 安装 recipe 不等于实现 AgentRuntimeDriver。非 OpenCode agent 暂时不能在 Chat/Task 中选择。

## 架构决策

- 新增 `docs/ADR-0007-agent-runtime-driver.md`。
- 明确 recipe 安装能力与 Agent 路由能力分离。
- 后续 Kimi/Qwen/ZCode 接入必须逐项实现 health、session、prompt、cancel、模型发现和凭据边界。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 55 files / 232 tests
PWA production build           ✓
Companion bundle               ✓
```
