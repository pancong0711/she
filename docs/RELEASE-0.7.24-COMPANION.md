# SHE companion 0.7.24（SHE App Shell）发布说明

> Release：`v0.7.24-companion.1`
> 日期：2026-11-30

## Sandbox Agent 通过 Chat 执行

- OpenCode recipe 安装后自动执行 `opencode serve --service`，不再只 `sleep infinity`。
- broker 为声明的 agent port 发布宿主 `127.0.0.1` 随机端口，不暴露公网。
- Chat 新增执行目标栏：
  - 选择 host 或 sandbox Agent 实例；
  - 新建 AgentSession；
  - 复用/恢复已有 AgentSession；
  - 显示 health、sessionMode、sandbox 和 endpoint。
- Agents 页面新增可路由实例表，host OpenCode 与 sandbox OpenCode 使用不同稳定 ID。
- Sandboxes、Help、README 明确推荐 **一个 sandbox 只运行一个主要 agent**。
- Agent 连接失败时会展示 OpenCode provider/model 的具体错误，不再只有 “OpenCode session failed”。

## 兼容说明

旧 sandbox 如果没有 agentRuntime 端口元数据，不能被 Chat 路由；需要重建 sandbox。
sandbox 内的模型 provider、API key 和 profile 由用户配置，SHE 不复制宿主 secret。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 47 files / 170 tests
PWA production build           ✓
```
