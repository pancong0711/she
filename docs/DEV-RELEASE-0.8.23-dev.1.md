# SHE dev release 0.8.23-dev.1 / core 0.4.20-dev.1

> Channel: `dev`
> Companion: `0.8.23-dev.1`
> Core: `0.4.20-dev.1`
> 主题：修复旧 Worker Agent 的 Team 工具兼容策略

## 修复内容

上一版已经允许 User Connector 绑定 `teamToolsPolicy=worker` 的 Worker，但旧 Sandbox 没有 `teamToolsPolicy` 字段，兼容默认值被当成 `coordinator`，因此：

- 旧 OpenCode / dsh ACP / Qwen0 Worker 仍显示 `teamTools=full`；
- User Connector 的 Agent 下拉仍只显示没有 Team 工具的 Agent；
- 看起来像“worker Team 工具仍然不可选”。

现在旧 Sandbox 未设置策略时按 `agentRole` 推导：

```text
agentRole=worker      -> teamToolsPolicy=worker
                          teamTools=readonly
                          canCoordinate=false
agentRole=secretary   -> teamToolsPolicy=coordinator
agentRole=custom      -> teamToolsPolicy=coordinator（兼容）
```

新建 Sandbox 仍可在创建表单显式选择：

```text
none | worker | coordinator
```

显式策略始终优先于 agentRole 兼容推导。

## 预期结果

升级 Core 并重启后：

- 旧 Worker Agent 会显示 `Team 工具：Worker（仅回复 Coordinator / 自己的任务）`；
- User Connector 的 Direct Worker Agent 下拉中会出现该 Agent；
- 它仍不能联系其他 Worker、委派任务或做审批决定；
- Coordinator 仍可以向它发消息和分配任务。

## 验证

```text
pnpm typecheck                    ✓
pnpm test                         ✓ 179 files / 860 tests
notices:check                     ✓
release hygiene                   ✓
```
