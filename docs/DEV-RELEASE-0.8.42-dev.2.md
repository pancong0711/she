# SHE dev release 0.8.42-dev.2 / core 0.4.39-dev.2

> Channel: `dev`
> Companion: `0.8.42-dev.2`
> Core: `0.4.39-dev.2`
> 主题：Gateway 更新/模型交互安全加固、0.8.42-dev.1 发布复核与运维可观测性修复
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

## 发布内容

本版是对 `0.8.42-dev.1` 的代码审核修复版本，不新增用户功能，也不修改公开协议 schema、SQLite schema、Broker 或模型代理持久化格式。重点收紧 Gateway 入口校验与 `/update` owner 权限边界，并修复更新任务状态摘要。

### 1. Gateway 权限与入口校验加固

- 修复 `/update` 外部 Connector 权限绕过：
  - 当命令携带 `connectorId` 时，必须解析为 Connector owner 才能执行；
  - 缺失/无法解析 owner access、User Connector 普通用户和 agent actor 一律拒绝；
  - 无 `connectorId` 的本机 PWA/CLI 调用保持原有本机 owner 行为；
- control plane 在调用 companion `GET /api/updates/status` 与 `POST /api/updates/apply` 前，再次按 Connector Registry 校验 actor 为 owner，形成命令层与更新桥双层保护；
- `/v1/commands` 与 `/v1/interactions` 增加 envelope 校验：
  - 校验 `kind`、`requestId`、`actor.id`、`conversation.id`、`rawCommand`、`interactionId`、`values`；
  - 空 actor、缺少 rawCommand、错误 kind、非对象 values 等畸形请求在进入命令服务前返回 `protocol_mismatch` 400；
  - 不再让空 actor 绕过外部 Connector 身份解析，也避免畸形 interaction 触发未捕获异常。

### 2. `/model` 交互卡片兼容

- `/model` 状态卡片上的“选择 Team Agent 模型”按钮现在同时携带一次性 `interactionId` 与 `value` token；
- Connector 回传任一字段均可解析同一 pending 交互，兼容不同卡片回调实现；
- pending token 仍绑定 actor/Connector，TTL 10 分钟、最多 512 条，提交后仍经过 owner 与 Team 成员权限校验。

### 3. 更新状态可观测性修复

- `/api/updates/status` 返回的最近 `she-update` job `detail` 改为最后一个可读日志事件；
- 修复终态 `done` 事件没有 `text` 导致 `/update status` 丢失“已是最新”或 manifest 检查失败原因的问题；
- worker 显式禁用时的日志与 health detail 文案统一为 `SHE_WORKER_ENABLED=0`，与 worker 默认开启的新语义一致。

### 4. 文档与发布记录修正

- 修正 `docs/GATEWAY.md` 中 Connector 本地 HTTP `/status` 与 SHE 聊天任务命令 `/status <task-id>` 的混淆说明；
- 补充 `/update` 外部 Connector owner 校验与 `/model` 卡片 token 兼容说明；
- 记录 `0.8.42-dev.1` 已发布到 GitHub Release `dev` 与 Pages dev 的线上复核结果。

## 预期结果

升级 Companion + Core 并重启后：

- 合法 owner 的 `/update`、`/update status`、`/model`、`/model select`、`/help` 行为与 `0.8.42-dev.1` 一致；
- 外部 Connector 的普通 user、agent actor、空 actor 或畸形 command/interaction envelope 无法触发更新或进入命令服务；
- `/update status` 能显示最近一次 `she-update` job 的最终成功摘要或失败原因；
- 飞书卡片按钮无论回传 `interactionId` 还是 `value` 都能打开 Team Agent 模型选择表单。

## 验证

```text
pnpm typecheck                           ✓
pnpm test                                ✓ 208 files / 1068 tests
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1256 files scanned
pnpm release:check-versions              ✓ companion=0.8.42-dev.2 core=0.4.39-dev.2
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ control=ok broker=ok
release hygiene (tracked + generated)    ✓ 1390 files scanned
```

## 产物校验值

```text
sha256 core:       ba9a9540dd3bac08562f27d8def5e41a5159af95fe98e60e390356fc9bd39473
bytes core:        400161

sha256 companion:  72f89a74365f41b77bf9aaa12fae38e9dec2e5749064726d0bba2f719227d071
bytes companion:   1928948

sha256 launcher:   03dc906563f40d2823699ac69e28d0df5457d48e063626e2142c1d4b488d5079
bytes launcher:    37662

sha256 companion manifest: 53a0d6e89cff2ee25400ed9668fa4979ff0f7c45c841a8563905d8d049b7695b
sha256 core manifest:      7762129b09ea102e617076227154f98d0b306e2c522755ab6e16e095f112d523
sha256 runtime images:     63003d6c46870cef18c1dc750074b68e3e2110a0f6d1214c0dc89858b86a41a9

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261220131549
source commit:     8e7e17acb55616daa66bd534a219bac03495cf7b
```

## 安装与更新

Dev manifests：

```text
https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json
https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json
```

Pages dev channel：

```text
https://pancong0711.github.io/she/dev/core-release-manifest.json
https://pancong0711.github.io/she/dev/companion-release-manifest.json
```

Release URL：

```text
https://github.com/pancong0711/she/releases/tag/dev
```

## 发布状态

- 本地产物已构建并完成 core smoke、companion bundle 校验、PWA build 与 release hygiene（1390 files）扫描；
- GitHub fixed Release `dev` 已于 2026-12-20 更新为 `SHE dev 0.8.42-dev.2`（prerelease），上传并覆盖 manifests、core/companion bundle、launcher、`runtime-image-manifest.json`、installers 与 release notes；
- GitHub Release asset digest 已逐一复核：companion bundle `72f89a74365f41b77bf9aaa12fae38e9dec2e5749064726d0bba2f719227d071`（1928948 bytes）、core bundle `ba9a9540dd3bac08562f27d8def5e41a5159af95fe98e60e390356fc9bd39473`（400161 bytes）、launcher `03dc906563f40d2823699ac69e28d0df5457d48e063626e2142c1d4b488d5079`（37662 bytes）、manifests 与 runtime image manifest 均与本地 staging 一致；
- Pages dev 在线复核通过：core manifest、companion manifest、core bundle、companion bundle 与 launcher 下载后的 SHA-256 与字节数全部与下方产物校验值一致；
- GitHub Actions：CI run `50585439633` success、Platform Smoke run `50585439628` success、Pages run `50585439682` success；
- 远端 `main`、`feat/connector-access-simplification` 与 `dev` tag 指向包含本次发布验证文档的最终 commit。

## 兼容性

- 不修改 `@she/protocol` / `@she/client` 版本、SQLite schema、Broker、model-proxy capability 与历史 Provider Route 数据；
- 合法 Gateway command / interaction / message 请求保持既有 wire 行为；
- `/she <command>` 继续作为兼容别名解析；旧 `/model agent <agent-id> [...]` 继续兼容；
- `0.8.42-dev.1` 的 Gateway、Worker、Sandbox Agent、Team Coordinator 与 Connector 配置保持兼容；
- 已有 `worker.json` 中显式 `"enabled": false` 仍不会被静默覆盖。

## 已知限制

- Gateway envelope 校验现在要求 command 的 `rawCommand` 非空且 interaction 的 `values` 为对象；依赖旧版畸形 payload 的第三方适配器需要按 gateway.v1 契约补齐字段；
- 飞书 `/model select` 的 pending token 仍仅存在当前 control-plane 进程内，Core 重启或超过 10 分钟后需重新发送；
- 钉钉 connector 0.27.3 仍为纯文本适配，交互表单/卡片需 `feishu4dsh` 侧后续支持；
- `/update` 先 Core 后 App Shell 的顺序与单次 job 限制保持不变。
