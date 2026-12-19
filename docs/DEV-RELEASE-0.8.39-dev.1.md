# SHE dev release 0.8.39-dev.1 / core 0.4.36-dev.1

> Channel: `dev`
> Companion: `0.8.39-dev.1`
> Core: `0.4.36-dev.1`
> 主题：Model Access Base URL 提示、自定义预设与 Sandbox 镜像源默认值优化
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道已更新并完成在线 manifest SHA-256 与产物 content-length 复核。

## 发布内容

本版只调整 PWA Model Access 预设/提示、Sandbox 镜像源默认值与相关回归测试，不改 broker、protocol、
credential-store、model-proxy 或 control-plane 数据契约。历史 Provider Route、capability、credential
与 Sandbox 配置保持兼容。

### 1. Base URL 提示与接口类型联动

- 新增 API Key 与已有 Provider Route 编辑面板的 Base URL 灰色提示改为随接口类型变化：
  - OpenAI-compatible（Chat Completions）：`https://opencode.ai/inference/go/openai/v1`
  - OpenAI Responses（Codex）：`https://opencode.ai/inference/go/openai/v1`
  - Anthropic Messages（Claude Code）：`https://opencode.ai/inference/go/anthropic`
- 界面说明 OpenAI Chat 与 Responses 可共用同一 Base URL，区别在 `/chat/completions` 与 `/responses`
  协议路径；Anthropic Messages 只填到 `/anthropic`，Claude Code 会追加 `/v1/messages`。

### 2. OpenCode Go 预设补齐

- `opencode-go` 预设扩展为同时声明 `openai-chat` 与 `openai-responses`，Base URL 保持
  `https://opencode.ai/inference/go/openai/v1`；
- 新增 `opencode-go-anthropic` 预设：`https://opencode.ai/inference/go/anthropic`，协议
  `anthropic-messages`，默认认证头模式 `x-api-key`；
- Provider/协议匹配可区分 `opencode-go` 的 OpenAI 与 Anthropic 场景，并保留原有其他供应商预设；
- OpenCode Go 路径检测统一按 URL 的 `/inference/go` 前缀判断，自动维护 `x-opencode-session`。

### 3. 自定义 Base URL 预设

- 手动填写 Base URL 后，新增与编辑面板均可点“保存为预设”；
- 自定义预设把非 secret 的 URL、接口协议与认证头模式保存到当前浏览器 origin 的
  `localStorage`（key：`she.modelProxyBaseUrlPresets.v1`），刷新页面后仍可选择；
- 选中自定义预设时，预设下拉旁显示 `×` 删除按钮；内置预设保持只读；
- 删除自定义预设不会改动已有 Provider Route 中的 Base URL、协议与模型目录。

### 4. Credential ID、Provider 与认证模式说明

- Credential ID 明确为唯一凭据 / Provider Route 主键，PWA 新增时拒绝重复 ID，避免静默覆盖已有凭据；
- Provider 明确为可重复的来源标签，不决定上游协议；实际行为由 Base URL、`apiProtocols` 与
  `authMode` 决定；
- Base URL、接口协议与认证头模式继续按既有数据契约透传，不新增 secret 暴露面。

### 5. Sandbox 镜像源顺序与默认值

- 镜像源顺序调整为：DaoCloud → 1ms → 1Panel → Docker Hub 官方源，官方源移到末尾；
- 新安装默认镜像源改为 `daocloud`，未知镜像源回退也改为 `daocloud`；
- 已有 Sandbox preferences 中显式保存的镜像源保持不变；显式选择 `official` 的旧配置不做强制迁移；
- Packages 页与 Agent Migration 面板的镜像源兜底列表同步调整。

### 6. 回归测试

- 扩充 `apps/pwa/tests/model-proxy-presets.spec.ts`：覆盖接口类型 Base URL 提示、OpenCode Go 的
  Chat / Responses / Anthropic 预设、自定义预设本地持久化与删除、接口切换保留兼容自定义预设；
- 更新 `apps/companion/tests/sandbox-preferences.spec.ts`：覆盖官方源末尾顺序、`daocloud` 默认值、
  未知来源回退、显式 `official` 保留与默认镜像重写路径。

## 预期结果

升级 Companion + Core 并重启后：

- 新增或编辑 Model Access Provider Route 时，Base URL 提示随接口类型明确对应 `/openai/v1` 或 `/anthropic`；
- OpenCode Go 可在 OpenAI Chat、OpenAI Responses、Anthropic Messages 三种接口下直接选择对应预设；
- 手动输入的 Base URL 可保存为本地可复用预设并用 `×` 删除，不涉及任何 secret 持久化；
- 新建 Sandbox 的镜像源不再默认 Docker Hub 官方源，官方源保留在列表末尾；
- 历史 Provider Route、capability 与 Sandbox preferences 保持兼容。

## 验证

```text
pnpm build                               ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 207 files / 1054 tests
pnpm --filter @she/pwa build             ✓
pnpm notices:check                       ✓
pnpm security:check                      ✓ (1251 tracked files)
pnpm e2e:model-proxy                     ✓ capability rotate/recover/assign, detach/reattach, JSONC merge, convert, recreate
pnpm release:check-versions              ✓
build-dev-release.sh artifacts/dev       ✓ core smoke + companion bundle + PWA build + release hygiene
```

## 产物校验值

```text
sha256 core:       c08af3369593759ea25f2ab162aba3a048171f33697378ced15a31f8742b6b42
bytes core:        393369

sha256 companion:  76cf395e24ddb8d2dd7952ef461e9b45d8036a90b3530661c0288e3aafffbb1d
bytes companion:   1916855

sha256 launcher:   ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes launcher:    36006

buildId:           20261219120008
source commit:     efa69f05ef3ab48ca787f9de30c8368e02d9a3d2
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

- GitHub fixed Release `dev` 的 10 个资产已上传并覆盖最新 manifests、core/companion bundle、launcher、
  `runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.39-dev.1.md` 与 `DEV-RELEASE.md`；
  Release 标题与正文已更新为 `SHE dev 0.8.39-dev.1`，保持 prerelease；
- Pages dev 通道部署成功（workflow run `50442090746`，source commit `1d7f9c8`）；在线 manifest 与本地
  `sha256` 完全一致，core/companion bundle 与 launcher HTTP 200 且 bytes 与本地一致；
- CI workflow run `50442090791`：success（Node 22 / Node 24）；
- Platform Smoke workflow run `50442090743`：success（`windows-latest` / `macos-latest`）；
- 已从 GitHub Release 重新下载全部 10 个资产并与本地 staging 文件逐一比对 SHA-256，全部匹配；
- 发布前 release hygiene 扫描 1262 个文件通过，生成的 bundle、manifest 与文档未包含真实凭据、用户私有路由名或本机绝对路径；
- 线上 SHA-256：
  - companion bundle `76cf395e24ddb8d2dd7952ef461e9b45d8036a90b3530661c0288e3aafffbb1d`（1916855 bytes）
  - core bundle `c08af3369593759ea25f2ab162aba3a048171f33697378ced15a31f8742b6b42`（393369 bytes）
  - launcher `ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef`（36006 bytes）
  - companion manifest `afdf12f13b9dde6b01c230edd23a25ba857ef00ede38cfd52cb3e3fa615763cd`
  - core manifest `5a8f474de659915d0906f52f2f06f8a20fbbf0f76fade2c2134d0e5d2b626af6`
  - runtime image manifest `e58f91dccf3d8624154da1a48417ed9f1f51cb874ddef4495af53a4ef8c70759`
- 远端 `main`、`feat/connector-access-simplification` 与 `dev` tag 指向最终发布验证 commit。

## 兼容性

- 兼容 Companion `0.8.38-dev.1` / Core `0.4.35-dev.1` 的 state、config、credential 与 sandbox registry；
- 不修改 `apiProtocols` / `authMode` 持久化格式、broker spec、model-proxy sidecar token 或 Agent runtime；
- 历史无协议 Route 继续按旧 OpenAI 风格刷新与运行；
- 自定义 Base URL 预设仅保存在当前浏览器 origin 的 `localStorage`，不跨浏览器/origin 同步；
- 已保存的 Sandbox 镜像源偏好与默认镜像不做强制迁移。

## 已知限制

- 自定义 Base URL 预设仅保存在浏览器 `localStorage`，不同 origin（如 Pages 与本地 127.0.0.1）之间不共享；
- 删除自定义预设不影响已保存 Provider Route 中的实际 Base URL；
- 真实 Anthropic / OpenAI / GLM / OpenCode 生产账号验收仍需用户侧完成；
- 同一条 API Key 同时用于 OpenAI 与 Anthropic 端点仍需保存两条 Provider Route；
- 本机 `e2e:runtime-sidecars` 全矩阵依赖 `she-qoder-worker:0.1.0` 镜像与各 runtime/provider auth，本轮未重复运行该矩阵。
