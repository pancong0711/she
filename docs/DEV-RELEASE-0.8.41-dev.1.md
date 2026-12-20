# SHE dev release 0.8.41-dev.1 / core 0.4.38-dev.1

> Channel: `dev`
> Companion: `0.8.41-dev.1`
> Core: `0.4.38-dev.1`
> 主题：千问AI平台 Anthropic 预设与 Sandbox 名称自动刷新修复
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道已更新并完成在线 manifest SHA-256 与产物 content-length 复核。

## 发布内容

本版为 Model Access 与 Sandbox 创建表单的增量修复：新增千问AI平台 Anthropic Messages 预设并明确其模型发现限制；
修复连续创建 Sandbox 时稳定名称随机后缀不自动更新的问题。不修改协议字段、Provider Route 持久化结构与历史数据。

### 1. Model Access：千问AI平台 Anthropic 预设

- 新增内置预设 `qianwen-anthropic`：
  - 显示名称：`千问AI平台（Anthropic Messages）`
  - Base URL：`https://maas.qianwenaiapi.com/apps/anthropic`
  - 协议：`anthropic-messages`
  - 默认认证头模式：`x-api-key`
- `MODEL_PROXY_CREDENTIAL_PRESETS` 增加 Provider 自动匹配别名：
  `qianwen`、`qianwen-ai`、`qianwenai`、`qianwenaiapi`、`qianwen-anthropic`；
- Model Access Provider 下拉建议补充 `qianwen` 与 `qianwen-anthropic`；
- Model Access 与 Help 页面补充说明：千问AI平台 `/apps/anthropic` 仅提供 `/v1/messages`，不提供 `/v1/models`；
  模型刷新返回 404 时需手动添加模型 ID，不影响 Claude Code 正常对话。

### 2. Sandbox 名称自动刷新

- 修复 `SandboxesPage.vue` 中 `sandboxDraft.name` 只在组件初始化时生成一次的问题；
- 创建成功后自动重新生成 `sbx-xxxxxxxx` 稳定名称，并保持旧名称用于 bootstrap 监控；
- 打开新建表单或刷新 sandbox 列表时，若当前草稿名称已与现有 sandbox 冲突，也会自动重新生成；
- 新增纯函数 `createSandboxName()`，统一生成满足 `sbx-[a-z0-9-]` 约束的唯一名称。

### 3. 回归测试

- `apps/pwa/tests/model-proxy-presets.spec.ts`：千问AI平台预设、URL/Provider 自动匹配、认证元数据与手动添加模型提示；
- `apps/pwa/tests/sandbox-model-proxy.spec.ts`：`qianwen` Provider 到 `qianwen-anthropic` 预设映射；
- `apps/pwa/tests/sandbox-command.spec.ts`：`createSandboxName()` 格式与唯一性。

## 预期结果

升级 Companion + Core 并重启后：

- Model Access 选择 Anthropic Messages 时可直接选用千问AI平台预设，无需手动填写 Base URL；
- 填写 Provider 为 `qianwen` 等别名且 Base URL 为空时可自动匹配该预设；
- 连续创建 Sandbox 时，表单默认名称自动更新为新的 `sbx-xxxxxxxx`，不再需要整页刷新；
- 既有 Provider Route、模型目录、Sandbox 与 Agent 配置保持兼容。

## 验证

```text
pnpm typecheck                           ✓
pnpm exec vitest run                     ✓ 207 files / 1062 tests
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1253 files scanned
pnpm release:check-versions              ✓
bash scripts/build-dev-release.sh artifacts/dev  ✓ core smoke + companion bundle + PWA build + release hygiene 1387 files
```

## 产物校验值

```text
sha256 core:       cd8e53b66f195103209073eda67250b4142a0f2f183156e0a03487e98f22afbb
bytes core:        394322

sha256 companion:  bea431dd453af40d62db5badd822dd5674936d03d4f270e5fbcbf51fab142e24
bytes companion:   1925379

sha256 launcher:   03dc906563f40d2823699ac69e28d0df5457d48e063626e2142c1d4b488d5079
bytes launcher:    37662

buildId:           20261220091327
source commit:     97461cc578c86acc569e712f1a1681ecd068987c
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
  `runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.41-dev.1.md` 与 `DEV-RELEASE.md`；
  Release 标题与正文已更新为 `SHE dev 0.8.41-dev.1`，保持 prerelease；
- Pages dev 通道部署成功（workflow run `50564697729`，source commit `32107bc`），在线 manifest 与本地
  `sha256` 完全一致，core/companion bundle 与 launcher HTTP 200 且 content-length/内容一致；
- CI workflow run `50564697725`：success（Node 22 / Node 24）；
- Platform Smoke workflow run `50564697754`：success（`windows-latest` / `macos-latest`）；
- 已从 GitHub Release 重新下载全部 10 个资产并与本地 staging 文件逐一比对 SHA-256，全部匹配；
- 发布前 release hygiene（含 tracked、生成 bundle、manifest、文档）扫描 1401 个文件通过，未包含真实凭据或本机绝对路径；
- 线上 SHA-256：
  - companion bundle `bea431dd453af40d62db5badd822dd5674936d03d4f270e5fbcbf51fab142e24`（1925379 bytes）
  - core bundle `cd8e53b66f195103209073eda67250b4142a0f2f183156e0a03487e98f22afbb`（394322 bytes）
  - launcher `03dc906563f40d2823699ac69e28d0df5457d48e063626e2142c1d4b488d5079`（37662 bytes）
  - companion manifest `24fe5a30a0a2cd424ed6f26ad435658c15abf587245b4cedb354477f16bb3461`（1201 bytes）
  - core manifest `965ac26999165c5398d9d9f1595a792e213dc397d952b75994e4e432663c47c4`（773 bytes）
  - runtime image manifest `6f4c2c652ca03beb251bdb685713a81d64e8a7c777403ada2b988cf00d58a07b`（8585 bytes）
- 远端 `main`、`feat/connector-access-simplification` 与 `dev` tag 指向最终发布验证 commit。

## 兼容性

- 兼容 Companion `0.8.40-dev.1` / Core `0.4.37-dev.1` 的 state、config、credential 与 sandbox registry；
- 不修改 `apiProtocols` / `authMode` / model-proxy capability 持久化格式；
- 不修改 broker spec、Agent runtime、Team 与 Gateway 数据契约；
- 既有 Anthropic、OpenAI、GLM、Z.AI、OpenCode Go 预设和历史无协议 Route 保持兼容。

## 已知限制

- 千问AI平台 Anthropic 兼容端点不提供 `/v1/models`，无法使用“从上游刷新模型”，需手动添加模型 ID（例如 `qwen3.7-plus`、`qwen3.8-max`、`qwen3.8-flash`、`qwen4-max`，以实际套餐为准）；
- 预设使用本次请求指定的 `https://maas.qianwenaiapi.com/apps/anthropic`；若使用 Token Plan 或其它地域，请按官方文档改为对应地域/套餐域名；
- 真实千问AI平台 API Key 与 Claude Code 端到端对话仍需用户侧验收。
