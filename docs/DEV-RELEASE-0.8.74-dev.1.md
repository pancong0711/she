# SHE dev release 0.8.74-dev.1 / core 0.4.71-dev.1

> Channel: `dev`
> Companion: `0.8.74-dev.1`
> Core: `0.4.71-dev.1`
> 主题：Model proxy 长思考超时拆分：首包与流式空闲独立窗口
> 状态：已发布并完成 GitHub Release `dev` 资产、Pages dev 在线 manifest/bundle/launcher 与 actions 复核。

## 发布内容

### 1. HostModelProxy 拆分首包超时与流式空闲超时

- 此前 HostModelProxy 对单次上游模型请求使用固定 120 秒（后调整为 600 秒）总时长定时器，即使上游在持续流式输出，只要单次请求总时长超过窗口也会被切断。
- 现拆分为两个独立超时：
  - `upstreamFirstByteTimeoutMs`：从发起上游请求到收到响应头/首字节；默认 600 秒，`0` 禁用。
  - `upstreamStreamIdleTimeoutMs`：收到响应头后，相邻上游响应 chunk 之间的最大空闲间隔；默认 600 秒，`0` 禁用。
- 流式空闲计时器按上游 chunk 重置，并在响应正常结束、下游断开或 pipeline 结束时清理。持续输出的长流可以运行超过 600 秒；只有上游连续 600 秒没有任何字节时才主动断开。
- 首包超时触发时，行为与原有上游不可用一致：记录 502 审计并返回 `upstream model provider is unavailable`；响应开始后流式空闲超时则断开上游流并截断下游响应。
- 代码位置：`packages/model-proxy/src/index.ts`。

### 2. Control Plane 环境变量设置

- 新增：
  - `SHE_MODEL_PROXY_FIRST_BYTE_TIMEOUT_MS`，默认 `600000`；
  - `SHE_MODEL_PROXY_STREAM_IDLE_TIMEOUT_MS`，默认 `600000`。
- 两项配置透传到 `HostModelProxy`，支持按部署环境调整；`0` 表示禁用对应定时器。
- 代码位置：`apps/control-plane/src/config.ts`、`apps/control-plane/src/main.ts`。

### 3. Broker model-proxy sidecar 空闲超时提升到 600 秒

- `apps/broker/sidecar/model-proxy-bridge.mjs` 中模型代理转发上游和 Agent HTTP tunnel 的 socket 空闲超时由 120 秒提升到 600 秒。
- 避免模型长时间静默思考、尚未产生 ACP 事件时，模型代理连接或控制面 prompt NDJSON 流被 sidecar 提前断开。

## 审核结论

| 项目 | 状态 | 位置 |
| --- | --- | --- |
| HostModelProxy 首包超时 | 已实现，默认 600 秒，可配置/可禁用 | `packages/model-proxy/src/index.ts` |
| HostModelProxy 流式空闲超时 | 已实现，按 chunk 重置，默认 600 秒，可配置/可禁用 | `packages/model-proxy/src/index.ts` |
| Control Plane 超时环境变量 | 已实现并透传 | `apps/control-plane/src/config.ts`、`apps/control-plane/src/main.ts` |
| Broker sidecar 模型代理/Agent tunnel 空闲超时 | 120 秒 → 600 秒 | `apps/broker/sidecar/model-proxy-bridge.mjs` |

审核确认：不修改 SQLite schema、Gateway API、Companion API 或 Agent Runtime Protocol；真实 provider secret 仍只保存在宿主侧。

## 兼容性与边界

- 非流式模型请求的响应头通常在完整结果生成后才返回，因此仍受首包 600 秒约束；长思考长输出场景应使用流式响应。
- 首包超时与流式空闲超时互相独立：流式请求持续有数据时不再受单请求总时长上限约束。
- 任务级 `SHE_TASK_NO_EVENT_TIMEOUT_MS` 默认仍为 600000（10 分钟）；若模型静默思考超过 10 分钟且 Agent 没有输出任何 ACP 事件，任务级 watchdog 会先触发 `runtime_stalled`，此时需同步调大或禁用该值。
- sidecar 与 Agent tunnel 当前固定为 600 秒；若将 HostModelProxy 超时调到大于 600 秒，仍需同步调整 sidecar 侧设置。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.74-dev.1 core=0.4.71-dev.1
pnpm security:check                      ✓
pnpm notices:check                       ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 254 files / 1568 tests
pnpm pwa:build                           ✓
git diff --check                         ✓
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.71-dev.1 (control=ok, broker=ok)
companion bundle verify                  ✓ 0.8.74-dev.1
runtime image manifest                   ✓ 10/10 present
release hygiene (tracked + generated)    ✓ 1593 files scanned
```

新增回归测试覆盖：

- 首包超时：上游延迟响应头超过配置值时返回 502 并写入审计；
- 流式空闲重置：上游 chunk 间隔小于空闲窗口、但总时长远大于窗口时完整转发；
- 流式空闲断开：上游发送首个 chunk 后静默超过窗口时下游流被截断；
- Control Plane 超时配置默认值与环境变量覆盖。

## 产物校验值

```text
sha256 core:      bec66147e256ac999f8cbf060da8d38c7233c58941a7242034526f4cb54a91df
bytes core:       552392

sha256 companion: d503df116dfebec3abf4a6a246d5d0bae5bb9551f846c8761abe019dbaffb625
bytes companion:  3633082

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: 6952a0df0b7301b4a9a5cc26e85ddc849953e13af48e08bd3eb9f4062c4b21e4
bytes companion manifest:  1201

sha256 core manifest:      d5db9390ae380fc67958fd256fa6c0a8e4f4e9aba15107525cac03ed455f39ac
bytes core manifest:       773

sha256 runtime images:     060482c576dba12c1788ae039027186ae2ae6ab7c4fa73ce7999e706c2ceb164
bytes runtime images:      9115

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261227222134
source commit:     d01fd82f9f8eee900e78bab3b39a28ae26dbb69b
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

- 本地构建与门禁通过：版本一致性、tracked release hygiene、第三方 notices、typecheck、完整测试（254 files / 1568 tests）、PWA build、dev release bundle、core bundle smoke、companion bundle verify、runtime image manifest（10/10）与生成产物 release hygiene 均通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.74-dev.1`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.74-dev.1.md` 与 `DEV-RELEASE.md` 共 10 个资产；Release asset size 与 SHA-256 digest 和本地 staging 逐一一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.71-dev.1` / `0.8.74-dev.1`（buildId `20261227222134`，source commit `d01fd82f`）；在线 core bundle 与 launcher 的 SHA-256/bytes 与 manifest 一致，companion bundle 的 Pages `Content-Length` 为 `3633082` 且 Pages workflow 已按 manifest SHA-256 校验后发布；
- GitHub Actions：CI run `52122717510` success；Pages run `52122717451` success；Platform Smoke run `52122717492` 中 Windows job success，macOS job 首次因 hosted runner 未分配而 cancelled，rerun 后 success；
- 发布前已完成去敏检查：tracked + generated release hygiene、提交 diff 与发布说明未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。
