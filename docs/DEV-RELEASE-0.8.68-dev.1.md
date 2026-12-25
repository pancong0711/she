# SHE dev release 0.8.68-dev.1 / core 0.4.65-dev.1

> Channel: `dev`
> Companion: `0.8.68-dev.1`
> Core: `0.4.65-dev.1`
> 主题：Sandbox 重建修复、新镜像构建与新镜像选择
> 状态：已发布并完成线上复核；GitHub Release `dev` 资产 digest、Pages dev 通道、Release fallback URL 与产物 SHA-256/bytes 一致，发布提交 CI / Pages / Platform Smoke 均 success。

## 发布内容

### 1. Sandbox 重建链路修复

- **旧容器已缺失不再触发错误 rename**
  - recreate swap 第二次 inspect 明确区分 `missing` / `stopped` / `running` / `unknown`。
  - 仅 `stopped` 执行旧容器备份 rename；`missing` 跳过；`running` 抛 `conflict`；`unknown` 抛 `unavailable` 并清理临时容器。
- **Docker inspect 解析更严格**
  - 非对象、数组、`null`、缺少合法 `State` 的响应返回 `unknown`，不再被当作 `stopped`。
  - `No such object` / `No such container` 统一映射为 `missing`。
- **无配置变化不再静默 no-op**
  - 新增 `SandboxApplySettingsRequest.forceRecreate?: boolean`；PWA 重建向导固定发送 `forceRecreate: true`。
  - Broker 在 no-op 判断前检查 main container：显式 `forceRecreate` 或容器 `missing` 均进入 recreate 事务；`unknown` 继续 fail-closed。
- **镜像 pin 不再残留**
  - 切换镜像、手动改镜像或本地检测失败时清除自动发现的旧 image ID；检测到新 ID 后再填入。
  - 最终提交携带完整 `agentImage` pin，仍由 broker 做 fail-closed 校验。

### 2. 重建面板内构建新镜像

- 根据 `SandboxView.agentId`、`agentImage.agentId`、`agentRuntime.kind` 解析受管 recipe。
- 复用 Companion `agent-image-build` job，支持 Agent 版本、新镜像 tag、基础镜像与 `--no-cache`。
- 构建完成并通过 job 内 binary/smoke 校验后：
  1. 新 tag 加入本地镜像候选；
  2. 自动选中到“镜像”栏；
  3. 通过 `POST /v1/images/inspect` 发现并填入新 image ID；
  4. 等待用户确认后再执行“应用设置并重建”。

### 3. 选择新镜像重建 Sandbox

- 新增“从本地镜像选择”下拉框，候选含当前镜像、recipe 默认/标准构建 tag、本地 `she-` 镜像和本次构建产物；仍支持手动输入。
- 自动检测并提示：image ID 与当前 pin 的差异、Agent recipe 是否不匹配、是否缺少或过期 `she.agent.asset-revision`。
- 新增只读 Broker API `POST /v1/images/inspect`（能力 `image.inspect`），client 与 PWA API 已接线。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.68-dev.1 core=0.4.65-dev.1
pnpm security:check                      ✓ release hygiene ok
pnpm notices:check                       ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 249 files / 1529 tests
pnpm pwa:build                           ✓
git diff --check                         ✓
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.65-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.68-dev.1
runtime image manifest                   ✓ 9/10 present (qoder missing in local Docker)
release hygiene (tracked + generated)    ✓ 1572 files scanned
```

## 产物校验值

```text
sha256 core:      430f53cecdd825398d62fdd4c9dec00490d654d75e077aa81c5495ccdf4b2ba2
bytes core:       541704

sha256 companion: effc1c2f3142bd715b7e5703ef4c7467e9b52404cb43917b28c17a490f7dcba1
bytes companion:  3632082

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: ba51efef05fcfb07fd5876e574e79fa97b7c577b9f35432566c21433a26219ee
bytes companion manifest:  1201

sha256 core manifest:      e74d3c54d6a4be5e4840294b96c570d37be5d659b71fc0440847f1840478bb3d
bytes core manifest:       773

sha256 runtime images:     14918b497b730c33d41d94073a07be92af6e1984101b2914cb4d9db0cbf728ff
bytes runtime images:      8585

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261225164859
source commit:     2a9cbd6d473a68786b4cdb0f20717b9ac5f5cddf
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

- 本地构建与校验完成：`pnpm release:check-versions`、`pnpm security:check`、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（249 files / 1529 tests）、`pnpm pwa:build`、`build-dev-release.sh`、core bundle smoke、companion bundle verify、runtime image manifest 与 release hygiene（1572 files，含生成产物）均通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.68-dev.1`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.68-dev.1.md` 与 `DEV-RELEASE.md` 共 10 个资产；Release asset digest 与本地 staging 逐一一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.65-dev.1` / `0.8.68-dev.1`（buildId `20261225164859`，source commit `2a9cbd6d`），在线 core/companion bundle、launcher 与其 SHA-256/bytes 均与下方校验值一致；
- GitHub Release fallback URL 已复核 core/companion bundle 与 launcher 的 SHA-256/bytes，与 Pages 产物一致；
- GitHub Actions：发布提交 `2e5b0e74` 的 CI run `51758666968`、Pages run `51758666937` 与 Platform Smoke run `51758666907`（`windows-latest` + `macos-latest`）均 success；
- 发布前去敏检查通过：tracked + generated release hygiene（1572 files）通过，提交 diff、发布说明与解压 bundle 文本未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。

## 兼容性与已知限制

- 不修改 gateway/companion/broker 既有 SSRF、capability、credential 或 SQLite schema；`/v1/images/inspect`、`forceRecreate` 与相关状态均为 additive。
- 同名 tag 重建仍会把 tag 指向新 image ID，旧容器继续引用旧 image ID；需要并行保留旧镜像时应在构建区改用新 tag。
- 仅更新 image ID 不会更新旧镜像内的 sidecar/harness；需使用面板内构建能力或先外部重建 worker 镜像，再重建 sandbox。
- 自动发现仅填充并提示，仍需用户确认，不绕过 broker fail-closed image pin 校验。
- `SandboxSettingsService.canonicalAgentId()` 的 recipe ID / canonical Agent ID 语义问题仍是独立待办；修复前重建时仍建议不要勾选“按 Team/Workspace 当前关系重算共享挂载”。
- core `0.4.65-dev.1` 随 dev 通道统一版本号并包含本次 control-plane/broker 契约与修复。
