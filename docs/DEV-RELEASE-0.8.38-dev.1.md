# SHE dev release 0.8.38-dev.1 / core 0.4.35-dev.1

> Channel: `dev`
> Companion: `0.8.38-dev.1`
> Core: `0.4.35-dev.1`
> 主题：Model Access 接口类型优先交互优化
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道已更新并完成在线 manifest SHA-256 与产物 content-length 复核。

## 发布内容

本版只调整 PWA Model Access / Sandboxes 的配置交互与提示，不改 broker、protocol、credential-store、
model-proxy 或 control-plane 数据契约。历史 Provider Route、capability 与 credential 行为保持兼容。

### 1. 接口类型前置到 Base URL 之前

- 新增 API Key 与已有 Provider Route 编辑面板均增加“接口类型”选择：
  - `OpenAI-compatible（Chat Completions）` → `openai-chat`，默认 `bearer`；
  - `OpenAI Responses（Codex）` → `openai-responses`，默认 `bearer`；
  - `Anthropic Messages（Claude Code）` → `anthropic-messages`，默认 `x-api-key`。
- Base URL 预设下拉按当前接口类型过滤：
  - OpenAI Chat 显示 OpenCode Go / OpenCode Zen / DeepSeek / 阿里云 / 智谱 OpenAI / Kimi / OpenAI；
  - OpenAI Responses 显示 OpenAI；
  - Anthropic Messages 显示 Anthropic 官方 / 智谱 Anthropic / Z.AI Anthropic；
  - 始终保留“自定义”与当前已选预设，避免已有 Route 出现空下拉。
- 选择预设自动带出 Base URL、接口协议、接口类型与认证头模式；选择 GLM / Z.AI Anthropic 预设后
  认证方式自动为 `bearer`，Anthropic 官方为 `x-api-key`。

### 2. Provider、预设与协议联动

- Provider 保持自由文本 + datalist，不改成封闭枚举；
- Base URL 为空时，填写已知 Provider 会自动匹配预设；已填写 Base URL 时不覆盖；
- 切换接口类型或手动修改协议勾选导致当前预设不兼容时，切到“自定义”并清理与旧预设一致的 URL，
  避免残留“Anthropic 协议 + OpenAI URL”等误导配置；
- 保留接口协议多选，OpenAI 官方端点仍可同时声明 `openai-chat` + `openai-responses`。

### 3. 历史 Route 元数据补齐

- 打开历史无 `apiProtocols` / `authMode` 的 Route 时，按 Base URL 优先、Provider 次之匹配预设，
  从预设补齐缺失协议与认证模式；
- 显式保存过的协议或认证方式始终优先，不被回填覆盖；
- 无匹配预设的旧 Route 保持空协议与 `bearer` 旧行为；保存或刷新模型后写回显式元数据。

### 4. 模型刷新提示与文案修正

- 编辑面板新增与 companion 一致的刷新策略提示：
  - Anthropic Messages：请求 `<baseUrl>/v1/models`，已以 `/v1` 结尾不重复拼接，携带 `anthropic-version: 2023-06-01`；
  - OpenAI Chat / Responses：请求 `<baseUrl>/models`；
  - 混合协议：明确说明当前按 OpenAI 方式探测，建议拆成独立 Route。
- 更新 Sandboxes 页 egress-proxy 说明：上游认证头由宿主按 Provider Route 的认证头模式注入
  `Authorization: Bearer` 或 `x-api-key`。

### 5. 回归测试

- 新增 `apps/pwa/tests/model-proxy-presets.spec.ts`，覆盖：
  - 接口类型 ↔ 协议 ↔ 默认认证映射；
  - 按接口过滤预设、保留自定义与当前选中项；
  - 接口切换 / 协议手选导致的预设、URL、认证联动；
  - 历史 Route 元数据补齐、显式值优先、无预设回退；
  - OpenAI / Anthropic / 混合协议刷新策略与提示。

## 预期结果

升级 Companion + Core 并重启后：

- Model Access 新增 Key 时先选接口类型，再看到过滤后的 Base URL 预设与默认认证方式；
- 选择 `Anthropic Messages` 时默认只推荐 Anthropic / GLM Anthropic / Z.AI Anthropic / 自定义端点；
- 打开旧 Route 不再出现“显示 Anthropic 预设但协议为空、认证为 bearer”的状态；
- 模型刷新前界面能明确显示将请求 `/models` 还是 `/v1/models`；
- Sandboxes 页不再错误声称认证方式固定为 `Authorization: Bearer`。

## 验证

```text
pnpm build                               ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 207 files / 1050 tests
pnpm --filter @she/pwa build             ✓
pnpm notices:check                       ✓
pnpm security:check                      ✓ (1250 tracked files)
pnpm e2e:model-proxy                     ✓ capability rotate/recover/assign, detach/reattach, JSONC merge, convert, recreate
pnpm release:check-versions              ✓
build-dev-release.sh artifacts/dev       ✓ core smoke + companion bundle + PWA build + release hygiene
```

新增测试：

```text
apps/pwa/tests/model-proxy-presets.spec.ts  ✓ 接口/预设过滤、元数据补齐、协议联动与刷新提示
```

## 产物校验值

```text
sha256 core:       ac44c8f7f1bb72fa3981705596b4823f9dcf4779a22da26da482ffc73f844794
bytes core:        393387

sha256 companion:  db1790aba12d30cf403e7c7619e13a288853303f5d4be4d3dfc77b836ba309c6
bytes companion:   1913261

sha256 launcher:   ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes launcher:    36006

buildId:           20261218234009
source commit:     d6be4d96ce01982eceb694d018b453c00b8f3019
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

- GitHub fixed Release `dev` assets 已上传并覆盖最新 manifests、core/companion bundle、launcher、
  `runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.38-dev.1.md` 与 `DEV-RELEASE.md`；
  Release 标题与正文已更新为 `SHE dev 0.8.38-dev.1`，保持 prerelease；
- Pages dev 通道部署成功（workflow run `50329723669`，source commit `f3b0923`）；在线 manifest 与本地
  `sha256` 完全一致，bundle/launcher HTTP 200 且 content-length 与本地一致；
- CI workflow run `50329723705`：success（Node 22 / Node 24）；
- Platform Smoke workflow run `50329723710`：`windows-latest` success；`macos-latest` 因 GitHub macOS
  runner 排队超时被取消，已触发 rerun 复跑（该 job 只执行 typecheck / version / security hygiene，不涉及本次
  发布产物构建）；
- 已核对 GitHub Release asset digest 与本地 bundle / launcher / manifest / runtime manifest 完全一致；
- 线上 SHA-256：
  - companion bundle `db1790aba12d30cf403e7c7619e13a288853303f5d4be4d3dfc77b836ba309c6`（1913261 bytes）
  - core bundle `ac44c8f7f1bb72fa3981705596b4823f9dcf4779a22da26da482ffc73f844794`（393387 bytes）
  - launcher `ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef`（36006 bytes）
  - companion manifest `2ab33315121691d8d595e9fde4ee512ffec9ed68cb5f3a85ea244f44d518a371`
  - core manifest `5ec6d9758bf82c2d428b19b59ef1253ea62bdab21a917f948ecbe2737969b79c`
  - runtime image manifest `13296cc7f591abd928540dc18d8284a684cc02905bd7abdd8f0cd1608142ef53`
- 远端 `main`、`feat/connector-access-simplification` 与 `dev` tag 指向最终发布验证 commit。

## 兼容性

- 兼容 Companion `0.8.37-dev.1` / Core `0.4.34-dev.1` 的 state、config、credential 与 sandbox registry；
- 不修改 `apiProtocols` / `authMode` 持久化格式、broker spec、model-proxy sidecar token 或 Agent runtime；
- 历史无协议 Route 继续按旧 OpenAI 风格刷新与运行；
- 不新增 OpenCode Anthropic 预设，等待精确 Base URL、认证头、session header 与 `/v1/models` 实测后再加入。

## 已知限制

- OpenCode Anthropic-compatible Base URL 尚未实测，本轮不凭猜测添加预设；
- 真实 Anthropic / OpenAI / GLM 生产账号及 Claude Code / Codex 模型切换仍需用户侧验收；
- 同一条 API Key 同时用于 OpenAI 与 Anthropic 端点仍需保存两条 Provider Route；
- 本机 `e2e:runtime-sidecars` 全矩阵依赖 `she-qoder-worker:0.1.0` 镜像与各 runtime/provider auth，本轮未重复运行该矩阵。
