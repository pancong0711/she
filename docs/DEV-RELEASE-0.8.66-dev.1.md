# SHE dev release 0.8.66-dev.1 / core 0.4.63-dev.1

> Channel: `dev`
> Companion: `0.8.66-dev.1`
> Core: `0.4.63-dev.1`
> 主题：共享工作区策略解除调用绑定修复
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

## 发布内容

### 1. 修复策略解除的 broker receiver 丢失

- `SharedWorkspaceService.detachPolicy()` 原先把 `this.deps.broker.detachSharedMountsPolicyOnly` 解构成局部函数后直接调用，导致 `SandboxBrokerClient` 方法内的 `this` 为 `undefined`，在读取 `this.requestJson` 时抛出：
  `Cannot read properties of undefined (reading 'requestJson')`。
- 现在对可选 broker 方法显式 `.bind(this.deps.broker)`；策略解除请求可以正常到达 broker，并沿用既有停止/活跃任务/force 安全门。
- 修复后，被旧共享挂载阻塞的 sandbox 可在停止后执行 policy-only detach，移除 `spec.sharedMounts` 并删除旧容器、保留 sandbox 记录与持久数据、标记 `pendingRecreate`；随后即可删除旧共享资源，无需删除整个 sandbox，也无需绕过 image pin 校验。

### 2. 回归测试

- 新增 `SharedWorkspaceService` regression test，使用依赖 `this` 的 broker 方法模拟 `SandboxBrokerClient` 的 `this.requestJson()` 调用，验证 policy-only detach 保留 receiver。
- 原有测试桩使用箭头函数，无法暴露 receiver 丢失；回归测试在修复前可稳定复现 `Cannot read properties of undefined (reading 'requestJson')`。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.66-dev.1 core=0.4.63-dev.1
pnpm security:check                      ✓ release hygiene ok
pnpm notices:check                       ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 248 个测试文件 / 1503 个测试
pnpm pwa:build                           ✓
git diff --check                         ✓
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.63-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.66-dev.1
runtime image manifest                   ✓ 9/10 present (qoder missing in local Docker)
release hygiene (tracked + generated)    ✓ 1563 files scanned
```

## 产物校验值

```text
sha256 core:      7db727885385b4f106947ae26dcdbffd534ab6247e6c44c0f5fd032f87780258
bytes core:       535361

sha256 companion: b2f2c6423a005dff5997ff82f40f4439638a15a2413fde0287aff79d173b8602
bytes companion:  3628946

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: 2bc974b23374853939ecc4f11afb2fc4461b5b56d5c5cd4280ccafc2ec0e6964
bytes companion manifest:  1201

sha256 core manifest:      0732a88091d89248ced9428e20394390c4e006d003500730ebdebf1f309edc03
bytes core manifest:       773

sha256 runtime images:     8b991298cc960c5ee059f577c800fbd9db8fbb5575a7a7d258244d4ad8dbe9f2
bytes runtime images:      8585

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261225120458
source commit:     5a4f15e46ce6b8c691567e00d0ad0d39ddf1526c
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

- 本地构建与校验完成：`pnpm release:check-versions`、`pnpm security:check`、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（248 files / 1503 tests）、`pnpm pwa:build`、`build-dev-release.sh`、core bundle smoke、companion bundle verify、runtime image manifest 与 release hygiene（1563 files，含生成产物）均通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.66-dev.1`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.66-dev.1.md` 与 `DEV-RELEASE.md`；Release asset digest 与本地 staging 逐一一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.63-dev.1` / `0.8.66-dev.1`（buildId `20261225120458`，source commit `5a4f15e4`），在线 core/companion bundle、launcher 与其 SHA-256/bytes 均与下方校验值一致；
- GitHub Release fallback URL 已复核 core/companion manifest、bundle 与 launcher 的 SHA-256/bytes，与 Pages 产物一致；
- GitHub Actions：发布提交 `de94e75c` 的 CI run `51721840391`、Pages run `51721840540` 与 Platform Smoke run `51721840531`（`windows-latest` + `macos-latest`）均 success；
- 发布前去敏检查通过：tracked + generated release hygiene（1563 files）通过，发布说明与解压 bundle 文本未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。

## 兼容性与已知限制

- 本次仅修复 control-plane 的 broker 方法 receiver 绑定；不修改 gateway/companion/broker wire 契约、shared resource 删除语义或 Agent image identity fail-closed 校验。
- 共享资源仍不能在仍被 sandbox `spec.sharedMounts` 引用时直接删除；需要先正常 unbind 或执行 policy-only detach。
- 本地镜像 tag 与 sandbox image pin 漂移时，普通 unbind/rebind/recreate 仍会拒绝；policy-only detach 不触发 recreate，后续重建前需显式确认当前镜像身份。
- core `0.4.63-dev.1` 仅随 dev 通道统一版本号，无新增 schema 或运行时代码变更。
