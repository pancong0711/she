# SHE dev release 0.8.26-dev.1 / core 0.4.23-dev.1

> Channel: `dev`
> Companion: `0.8.26-dev.1`
> Core: `0.4.23-dev.1`
> 主题：复核 User Connector 与 Coordinator 有效能力判断

## 复核结论

上一版已修复 dsh-web 因 legacy `teamToolsPolicy=coordinator` 被误判的问题。
本轮继续检查所有能力判断路径，补充了以下收敛：

- `hasEffectiveCoordinatorCapability()` 提升到 `@she/protocol`，control-plane
  与 PWA 共用同一判断；
- `ConversationEntryRouteService`、owner entry route 运行时复验、Teams /
  Conversation Route / TeamAuthorization 的 Coordinator 候选全部改用有效能力；
- Gateway User Connector 下拉直接显示 effective team tools 与 direct/coordinator
  判定；
- Sandbox 卡片将原始 `teamToolsPolicy` 标记为“策略字段”，提示有效能力以
  Agent 能力矩阵为准；
- 修正残留文案：Owner Connector 绑定 Entry Agent，不是 Coordinator Agent；
- User Connector 的 Direct Worker 可以使用 Team 工具 none 或 worker readonly；
- PWA 与后端都增加 legacy Agent 的 worker 角色校验。

## 有效能力定义

```text
hasEffectiveCoordinatorCapability(profile)
  = profile.canCoordinate || profile.teamTools === 'full'
```

`teamToolsPolicy=coordinator` 只是部署意图/旧配置回退，不能单独作为协调能力。
对于 dsh-web-service：

```text
canCoordinate   = false
teamTools       = none
teamToolsPolicy = coordinator（仅旧配置回退）
=> 可以作为 User Connector Direct Worker
```

## 预期结果

升级 Companion + Core 并重启后：

- Gateway User Connector 下拉会显示 `team tools none / direct only` 等有效信息；
- dsh-web-service 可以作为 User Connector 的 Direct Worker；
- 真正 `canCoordinate=true` 或 `teamTools=full` 的 Agent 仍会被拒绝；
- Teams 页面和 Conversation Route 高级配置不会再把 legacy policy 当成
  Coordinator 能力；
- 旧 Sandbox 不需要重建。

## 验证

```text
pnpm typecheck                    ✓
pnpm test                         ✓ 179 files / 865 tests
notices:check                     ✓
security:check                    ✓
```

## 产物校验值

```text
sha256 core:      85660c647ba6a436f26a8f903971726565f503f13d6d93e5e4e497f2e5edf31c
bytes core:       355644

sha256 companion: c6ac557c8851903d294036f6372b5880dec265109a343660dd977e2171a80791
bytes companion:  1739039

sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes launcher:   36006

buildId:          20261214201459
source commit:    138d251d0b1cbe5de5227610eeb625a9dc055846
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
- Connector / Sandbox 配置格式未变；
- 旧 `legacy-grant` Connector 仍只读兼容；
- 旧无 profile Agent 仍按 legacy `worker` / `secretary` 角色兼容；
- 本版不改变 Gateway / Agent 协议版本。

## 发布状态

- GitHub fixed Release `dev` assets 已上传；
- Pages dev 通道部署成功；
- Pages workflow run：`49284225839`（success）；
- CI workflow run：`49284225941`（success，Node 22 / Node 24）；
- 已在线下载 core / companion bundle 并复核 SHA-256 与 manifest 一致：
  - `https://pancong0711.github.io/she/dev/companion-release-manifest.json`
  - `https://pancong0711.github.io/she/dev/core-release-manifest.json`
- 远端 `main` 与 `dev` tag 已指向发布记录 commit。
