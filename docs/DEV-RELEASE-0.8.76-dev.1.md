# SHE dev release 0.8.76-dev.1 / core 0.4.73-dev.1

> Channel: `dev`
> Companion: `0.8.76-dev.1`
> Core: `0.4.73-dev.1`
> 主题：feishu4dsh 0.30.2 协同接入与飞书/钉钉进度展示托管配置
> 状态：已发布并完成 GitHub Release `dev` 资产、Pages dev 在线 manifest/bundle/launcher、connector 0.30.2 镜像与 actions 复核。

## 发布内容

本版本建立在已发布的 `0.8.75-dev.1` 之上，除包含其 Prompt 委派边界与角色隔离改动外，新增以下 feishu4dsh 协同开发内容。

### 1. feishu4dsh connector 0.30.2 固定

- `apps/companion/feishu4dsh-connector-release.mjs` 新增 `0.30.2` immutable pin：
  - tag：`connector-v0.30.2`；
  - `feishu4dsh-0.30.2.tgz`：754,198 bytes，SHA-256 `26a4c3e79f45339824ba7986c30fa00863a015a81c2f6cabb4d47b43daa176e0`；
  - `@she/client 0.1.6` / `@she/protocol 0.1.4` 继续使用 `v0.1.6-packages.1` 不可变资产；
  - `LATEST_FEISHU4DSH_CONNECTOR_VERSION` 推进到 `0.30.2`；`0.30.1` 及旧 pinned release 保留，显式安装旧版本时仍按各自 release 校验 package 版本。
- connector 0.30.2 已包含飞书话题回复锚点 fail-closed、普通卡片目标持久化与安全降级、钉钉文本通道节流过程摘要及 Worker 展示配置。

### 2. 飞书/钉钉进度与 Worker 展示环境变量透传

`apps/companion/connector-env.mjs` 在生成 0600 Connector env 文件时写入并校验：

| 渠道 | 环境变量 | 允许值 | 默认 |
| --- | --- | --- | --- |
| 飞书 | `FEISHU4DSH_PROGRESS_MODE` | `collapse` / `compact` / `verbose` | `collapse` |
| 飞书 | `FEISHU4DSH_WORKER_TASK_DISPLAY` | `summary-only` / `visible` | `summary-only` |
| 钉钉 | `DINGTALK4DSH_PROGRESS_MODE` | `collapse` / `compact` / `verbose` | `collapse` |
| 钉钉 | `DINGTALK4DSH_WORKER_TASK_DISPLAY` | `summary-only` / `visible` | `summary-only` |

- 非法值在 env 生成阶段直接失败；
- `readManagedConnectorEnv` 回传 `progressMode` / `workerTaskDisplay`，旧 env 文件缺少这些键时回退安全默认值；
- 上述配置仅存在于 0600 env 文件和 Connector env 状态，不进入 Connector Registry，不涉及 Secret 回显。

### 3. PWA Connector 托管表单

- 飞书和钉钉 Connector 表单统一增加“Agent 过程进度模式”和“Worker 独立结果展示”；
- 保存时按渠道写入对应环境变量，并纳入非 Secret 变更检测；
- 状态回填与 companion 读取结果保持一致，`scripts/pwa-layout-mock-api.mjs` 同步 connector `0.30.2` 状态。

## 审核结论

| 项目 | 状态 | 位置 |
| --- | --- | --- |
| feishu4dsh 0.30.2 immutable pin | 已实现 | `apps/companion/feishu4dsh-connector-release.mjs` |
| 飞书/钉钉进度模式透传与校验 | 已实现 | `apps/companion/connector-env.mjs` |
| Worker 独立结果展示配置透传与校验 | 已实现 | `apps/companion/connector-env.mjs` |
| PWA 托管表单保存与回填 | 已实现 | `apps/pwa/src/components/GatewayPanel.vue`、`apps/pwa/src/connector-form.ts`、`apps/pwa/src/api/gateway.ts` |
| 非法配置拒绝与旧 env 安全回退 | 已实现 | `apps/companion/connector-env.mjs` |
| Prompt 优化改动 | 由另一条线提供，已包含 | `apps/control-plane/src/team-prompt-context.ts` 等 |

审核确认：本版本不修改 Team MCP input schema、Gateway API、Companion API、SQLite schema 或 Agent Runtime Protocol。

## 兼容性与边界

- feishu4dsh 0.30.2 依赖仍为 `@she/client 0.1.6` / `@she/protocol 0.1.4`（SHE packages `v0.1.6-packages.1`），不要求新的 SHE package 发布；
- 新配置项只影响 Connector 进程 env；运行中的 Connector 需通过 PWA“保存并启动/重启”后生效；
- `FEISHU4DSH_WORKER_TASK_DISPLAY` / `DINGTALK4DSH_WORKER_TASK_DISPLAY` 需要 feishu4dsh `0.30.2`；本版本已同步推进 companion 的默认 pin；
- 真实飞书/钉钉租户联合验证仍待执行：双话题并发、普通卡片重启/淘汰恢复、钉钉运行中过程摘要节奏、Worker `visible` 展示；
- 仅凭 `threadId` 发送仍不实现，话题目标缺少 `messageId` 时由 connector fail-closed。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.76-dev.1 core=0.4.73-dev.1
pnpm security:check                      ✓ release hygiene ok: 1455 files scanned
pnpm notices:check                       ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 254 files / 1575 tests
git diff --check                         ✓
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.73-dev.1 (control=ok, broker=ok)
companion bundle verify                  ✓ 0.8.76-dev.1
runtime image manifest                   ✓ 10/10 present
release hygiene (tracked + generated)    ✓ 1599 files scanned
```

新增/更新回归覆盖：

- connector 0.30.2 资产 SHA、旧 pinned release 保留与最新版本判定；
- 飞书/钉钉 env 进度模式与 Worker 展示配置写入、校验和旧 env 默认回退；
- PWA 表单状态回填、默认值与不泄露 Secret；
- connector `0.30.2` 的 Pages 镜像资产 staging 校验通过。

## 产物校验值

```text
sha256 core:                   627eeb6d1c2a849ff7952fc7691fdc6cab7ed53bafffd08a2bd2981bfd7e8308
bytes core:                    551910

sha256 companion:              cb5f1dd97204978b031f13247be844780a841fc479e9a971ce850cac09b15ae7
bytes companion:               4521263

sha256 launcher:               7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:                37987

sha256 companion manifest:     5e15adb92b9ff2d031ef9bffb091bab3f880e0c71c380afb35f0c9625e977394
bytes companion manifest:      1201

sha256 core manifest:          29597c25bd2905f55f9cb64abbf9df24f37f674f62c5a2a69c92b480715fe606
bytes core manifest:           773

sha256 runtime images:         afbb9c38523f956f30e2a511cd66779d69e566320126e26f09c385b6648dd919
bytes runtime images:          9115

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261228083908
source commit:     06f55f9296dc597ccdebac835963da1f2e99d749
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

- 本地构建与门禁通过：版本一致性、tracked release hygiene（1455 files）、第三方 notices、typecheck、完整测试（254 files / 1575 tests）、PWA build、dev release bundle、core bundle smoke、companion bundle verify、runtime image manifest（10/10）与生成产物 release hygiene（1599 files）均通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.76-dev.1`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.76-dev.1.md` 与 `DEV-RELEASE.md` 共 10 个资产；Release asset size 与 SHA-256 digest 和本地 staging 逐一一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.73-dev.1` / `0.8.76-dev.1`（buildId `20261228083908`，source commit `06f55f92`），在线 core/companion bundle 与 launcher 的 SHA-256/bytes 均与 manifest 一致；`/connectors/0.30.2/` 下三个 connector 资产 SHA-256 与 companion pin 一致；
- GitHub Actions：CI run `52196850724` success；Pages run `52196850682` success；Platform Smoke run `52196850741` success（Windows 与 macOS 均通过）；
- 发布前已完成去敏检查：tracked + generated release hygiene、提交 diff 与发布说明未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。
