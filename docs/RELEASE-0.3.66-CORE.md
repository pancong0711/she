# SHE core 0.3.66 发布说明

> Release：`v0.3.66-core.1`
> 日期：2026-12-03
> 通道：stable

## Connector → Secretary Agent fail-closed 路由

- Connector Registry 的 `agentId` 成为消息路由的唯一正式来源；
- 有 `connectorId` 的消息只使用该 Connector 绑定的 Agent；
- Connector 未绑定、Agent 不存在、Agent 不可用或非 Secretary Agent 时返回明确错误；
- 不回退到 legacy SecretaryRoute、全局默认 Agent 或宿主 OpenCode；
- `/submit` 命令使用同一路由规则；
- 普通 Registry 更新不允许改变已有 Connector 的 Agent 绑定，旧 Connector 可一次性补绑。

## gateway.v1 任务进度折叠契约

- `GATEWAY_TASK_PROGRESS_STAGES_V1` 固定进度阶段；
- `task.failed` 增加 `outcome` / `terminal`；
- `artifact.created` 使用真实 `topicId`，并支持 `kind` / `caption` / `final`；
- 新增 task event golden fixtures；
- `@she/protocol` 升级到 `0.1.2`。

## 钉钉消息路由

DingTalk Connector 与 Feishu Connector 共用相同的 `connectorId → agentId` 路由，不做平台特判。钉钉平台连接、Stream Mode、消息格式和凭据仍完全留在 `dingtalk4dsh-gateway` 内。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.66-core.1
```

## 发布产物

```text
file:   she-core-0.3.66.tar.gz
bytes:  185867
sha256: 6552e79eb95c36289881e18b09e28e0089c61582a00565c6a04a624e49966076
```

## Verification

```text
tsc -b                                      ✓
Vitest                                      ✓ 80 files / 388 tests
core bundle real start smoke                ✓
control-plane /v1/health = ok, version 0.3.66
broker /v1/health = ok, version 0.3.66
```
