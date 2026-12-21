# SHE dev release 0.8.55-dev.1 / core 0.4.52-dev.1

> Channel: `dev`
> Companion: `0.8.55-dev.1`
> Core: `0.4.52-dev.1`
> 主题：Agent→用户文件出站与 connector-scoped artifact 下载
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

## 发布内容

本版打通 sandbox Agent 向当前任务用户回传文件的受控链路：

1. Agent 只写自己的 `/outbox` 并调用 `task_publish_artifact`；
2. broker 校验并导出文件，control-plane 登记为 task artifact 并发出 `artifact.created`；
3. connector 通过按 task/topic 授权的 artifact 下载接口拉取 bytes，再按自身 `file.outbound` 能力与平台文件审批策略发送；
4. Agent 不接触平台凭据、reply target 或用户身份，接收人由 task/conversation 路由隐式决定。

### 主要变更

- 新增 `task_publish_artifact` host tool、broker `outbox-exports`、`TaskArtifactService` 与 `SHE_ARTIFACT_FILES_ROOT`；
- `artifact.created` 增加可选 `sha256`/`mediaType`，artifact 下载按扩展名设置 `content-type`；
- connector scoped token 可按授权访问 `/v1/artifacts` 与 `/v1/artifacts/:id/download`，未授权/跨 connector 仍返回 `forbidden`；
- 新增文档 `docs/20261221-实现-Agent用户文件出站.md`。

## 验证

```text
pnpm typecheck                           ✓
pnpm test                                ✓ 213 个测试文件 / 1138 个测试
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1295 files scanned
pnpm release:check-versions              ✓ companion=0.8.55-dev.1 core=0.4.52-dev.1
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.52-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.55-dev.1
release hygiene (tracked + generated)    ✓ 1433 files scanned
```

## 产物校验值

```text
sha256 core:      fe41070a242ead3a625f4e47c0a6449a9516c7d91784a48b90ef358e15a18e50
bytes core:       424609

sha256 companion: 4ed93451ba370edf6955e4062d0ac46989b19a75e438f5858adacf485e20068c
bytes companion:  3185532

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: 4227ccf088d7081a1fe2809b4a2d2ef3b0821a114339911606b614e600b4c69b
sha256 core manifest:      46dd64ceda2ebf81dea9757d56b7fc8ededea5791a05612408f44ca0838e6c3c
sha256 runtime images:     a55d0e25f59ecd8529c266d41f011bf62a231176b8fe95a8952b81bb2079429b

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261221155019
source commit:     ea6c3c79fb01b39d44bc99eb699bf22cabb0eb85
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

- 本地构建与校验完成：core/companion bundle smoke、companion bundle verify、PWA build 与 release hygiene（1433 files）通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.55-dev.1`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.55-dev.1.md` 与 `DEV-RELEASE.md`；Release asset digest 与本地 staging 一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.52-dev.1` / `0.8.55-dev.1`（buildId `20261221155019`），在线 core/companion bundle 与 launcher SHA-256 均与下方校验值一致；
- GitHub Actions（发布提交 `0f57aca`）：CI run `50754912821` success、Platform Smoke run `50754912933` success、Pages run `50754912813` success；
- 本次发布已完成去敏检查：无真实凭据、租户 ID、附件 ID 或开发者本地路径进入提交、发布说明与发布资产。

## 兼容性

- 不修改 SQLite schema、gateway.v1 既有必填字段、model-proxy capability/token 持久化格式或 feishu4dsh connector `0.29.0` pin；
- companion `0.8.55-dev.1`、core `0.4.52-dev.1`；
- 新增 `task_publish_artifact` 需要重建/重启对应 sandbox worker 镜像或 sidecar 后才会暴露；
- User→Worker→Coordinator→User 频道回写仍为后续项。

## 已知限制

- `task_publish_artifact` 当前通过 host-mediated MCP tool 暴露，受 sandbox `teamToolsPolicy != none` 约束（sandbox 默认 `worker`）；
- 无 artifact TTL/清理、无大文件流式下载；
- 真实 Docker + feishu4dsh 文件发送/群聊审批端到端仍待环境复验。
