# SHE dev release 0.8.25-dev.1 / core 0.4.22-dev.1

> Channel: `dev`
> Companion: `0.8.25-dev.1`
> Core: `0.4.22-dev.1`
> 主题：修复 User Connector 将 dsh-web 误判为 Coordinator

## 修复内容

旧 Sandbox 没有显式 `teamToolsPolicy` 时，会按 `agentRole` 兼容回退：

```text
agentRole=worker      -> teamToolsPolicy=worker
其他/未设置角色       -> teamToolsPolicy=coordinator
```

dsh-web-service 没有 host-mediated Team MCP，能力 profile 实际为：

```text
canCoordinate   = false
teamTools       = none
teamToolsPolicy = coordinator（旧配置意图）
```

但 User Connector / external user 绑定校验把
`teamToolsPolicy=coordinator` 单独视为协调能力，导致：

```text
User Connector dingtalk-owner 必须绑定不能协调或委派的 Worker Agent；
worker Team 工具策略允许回复 Coordinator。
```

本版新增统一判断：

```ts
hasEffectiveCoordinatorCapability(profile)
  = profile.canCoordinate || profile.teamTools === 'full'
```

所有 User Connector、GatewayPrincipalResolver 和 UserAgentGrant 校验改为使用
有效能力，不再因 legacy policy 字段误伤 dsh-web Worker。

## 预期结果

升级 Core 并重启后：

- dsh-web-service sandbox 可以作为 User Connector 的 Direct Worker；
- `canCoordinate=true` 或 `teamTools=full` 的 Agent 仍会被拒绝；
- `teamToolsPolicy=worker` 的 Worker 继续允许；
- 旧无策略 dsh-web Sandbox 不需要重建或重新配置。

## 验证

```text
pnpm typecheck                    ✓
pnpm test                         ✓ 179 files / 865 tests
notices:check                     ✓
security:check                    ✓
```

新增回归：

- dsh-web legacy policy 回退为 coordinator，但有效协调能力仍为 false；
- `teamToolsPolicy=coordinator + teamTools=none` 的 Agent 可作为 User Connector 入口；
- 同 profile 可创建 external user direct grant。

## 产物校验值

```text
sha256 core:      6f97dff3e4cda043dd815ca0bb010094493760c3a6e79eaa6115e72e93857d1d
bytes core:       355608

sha256 companion: d78b4b698d9e766e5b189f7ae1e31882729837ee2049844002b78d58acce082d
bytes companion:  1737400

sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes launcher:   36006

buildId:          20261214193909
source commit:    2cf9bc0b4297578a465f2b5fae2cd3c75e389919
```

## 安装与更新

Dev manifests：

```text
https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json
https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json
```

Release URL：

```text
https://github.com/pancong0711/she/releases/tag/dev
```

## 兼容性

- 数据表 schema 未变；
- 不改 Connector / Sandbox 配置格式；
- 不需要重建旧 dsh-web sandbox；
- 如果 Agent 将来真正获得完整 Team MCP，能力 profile 会重新计算，届时再按有效能力拒绝。

## 发布状态

- GitHub fixed Release `dev` assets 已上传；
- Pages dev 通道已更新并部署成功；
- Pages workflow run：`49278080027`（success）；
- CI workflow run：`49278080100`（success，Node 22 / Node 24）；
- 已在线下载 core / companion bundle 并复核 SHA-256 与 manifest 一致：
  - `https://pancong0711.github.io/she/dev/companion-release-manifest.json`
  - `https://pancong0711.github.io/she/dev/core-release-manifest.json`
- 远端 `main` 与 `dev` tag 已指向发布记录 commit。
