# SHE dev release 0.8.50-dev.1 / core 0.4.47-dev.1

> Channel: `dev`
> Companion: `0.8.50-dev.1`
> Core: `0.4.47-dev.1`
> 主题：MCode 纯文本 content 兼容修复 + 托管 Sandbox 模型目录收敛
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

## 发布内容

本版在 `0.8.49-dev.1` 的 MCode 顶层 compat 参数修复基础上，补齐真实 MCode ACP 请求仍会触发阿里云百炼 HTTP 400 的 messages 结构问题，并统一所有托管 Sandbox Agent 的模型候选列表。

### 1. MCode 纯文本 content 与多轮 assistant content 兼容

MCode 0.8.8 ACP 实际链路除 `store` / `max_completion_tokens` / `strict` 外，还会发送：

- 用户消息 `content: [{"type":"text","text":"..."}]`；阿里云纯文本模型要求 `content` 必须是字符串，错误码文档明确给出 `input content must be a string`；
- 工具调用后的 assistant 消息在没有文本时发送 `content: null`；百炼函数调用示例要求物化为 `content: ""`，同时保留 `reasoning_content` 与 `tool_calls`。

修复位于宿主 model-proxy（`packages/model-proxy/src/index.ts`），在转发上游前做窄范围归一化：

- 所有 `POST .../chat/completions` JSON 请求：
  - 纯文本 content block 数组合并为字符串；包含图片或额外元数据（如 `cache_control`）的 block 保持原样；
  - 空数组、`null` 或缺失的 message `content` 归一化为 `""`；
  - 不改动 `reasoning_content`、`tool_calls`、工具调用结果。
- 仅对阿里云/DashScope 系列上游额外处理：
  - 删除顶层 `store`；
  - `max_completion_tokens` 改写为 `max_tokens`；
  - `developer` 角色改写为 `system`；
  - 删除 `tools[].function.strict`。
- 非 JSON、非 `/chat/completions` 与未知结构保持原样转发；allowlist、审计和 capability 边界不变。

归一化在宿主转发层执行，因此已存在的 MCode sandbox 升级 core 后无需重建即可兼容；broker writer 继续写入 MCode `compat` 作为双重保险。

### 2. 托管 Sandbox 模型列表统一收敛到 SHE Provider Route

只要 sandbox 存在至少一个有有限模型目录的 `modelProxy.routes`：

- `AgentRuntimeManager.sandboxDiagnostics` 只暴露 Route `allowedModels` 内可调用的模型；
- 单 Route 归一化为 `she-proxy`，多 Route 归一化为 `she-proxy-<route-id>`；
- 保留 harness 上报的 `name`、`variants`、`efforts`，合并重复项；
- 隐藏 harness 自带的官方默认模型（例如 MCode 内置 `minimax/*`、Codex 内置 GPT 模型），避免 sandbox 内没有 API Key 时误选后失败；
- `models` 诊断项显示 `N SHE-managed model(s) are available`，detail 报告隐藏模型数量，`info` 写入 `modelCatalog: "managed-routes"` 与 `hiddenSandboxModels`；
- Agent 模型目录 API、PWA `AgentModelSelector`、Chat/Teams 模型选择、Gateway `/model` 与任务 readiness 统一复用该结果；
- 已保存但不再可用的旧模型会在 `configured_model` 检查中显式告警并阻止任务进入执行；
- 没有有限 Route 模型目录的 sandbox-native 场景保持原模型发现行为。

## 验证

```text
pnpm typecheck                           ✓
pnpm vitest run                          ✓ 211 个测试文件 / 1102 个测试
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1274 tracked files
pnpm release:check-versions              ✓ companion=0.8.50-dev.1 core=0.4.47-dev.1
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.47-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.50-dev.1
release hygiene (tracked + generated)    ✓ 1408 files scanned
```

## 产物校验值

```text
sha256 core:      d70c906b5a1e7635f876c4dcd60709267a27fa702f9124b42550757f990ec816
bytes core:       418267

sha256 companion: 3264679b7079dd57e3d10cd3fbacd43a38a6bae18c2cd18b82cdc767c4e95f4d
bytes companion:  1932378

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: d26a2f093aa0a3315046b0c3618882dfdd2ea2c6cf5d4f152fb10bfed16cc73c
sha256 core manifest:      7acb8658d9744cbef023fd278536cbff92e387fb8b7701745794efa9a8bbce51
sha256 runtime images:     5fd5aeb4718bc9caa518eac56b7ef128dc947204aebec4503359a0186c0c61d6

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261221083611
source commit:     dbfe3619564566aa45de8be1039a7d50dfb525ed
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

- 本地产物已构建并完成 core bundle smoke、companion bundle 校验、PWA build 与 release hygiene 扫描；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.50-dev.1`（prerelease），上传并覆盖 manifests、core/companion bundle、launcher、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.50-dev.1.md` 与 release notes；
- Release asset digest 已复核：companion bundle `3264679b7079dd57e3d10cd3fbacd43a38a6bae18c2cd18b82cdc767c4e95f4d`（1932378 bytes）、core bundle `d70c906b5a1e7635f876c4dcd60709267a27fa702f9124b42550757f990ec816`（418267 bytes）、launcher `7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997`（37987 bytes）、两个 manifest、`runtime-image-manifest.json` 与 installers 均与本地 staging 一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.47-dev.1` / `0.8.50-dev.1`，在线下载的 core/companion bundle 与 launcher SHA-256 均与下方校验值一致；
- GitHub Actions：CI run `50702132737` success、Platform Smoke run `50702132747` success、Pages run `50702132799` success；
- 远端 `main` 与 `dev` tag 指向包含本次发布产物的 commit。

## 兼容性

- 不修改 `@she/protocol` / `@she/client`、SQLite schema、model-proxy capability/token 持久化格式；
- 归一化不改变 allowlist 校验、capability 生命周期与审计语义；
- 没有有限 Route 模型目录或未启用 model-proxy 的 sandbox-native 场景不隐藏模型；
- 第一方 OpenAI / Azure OpenAI 路由的顶层参数语义不变；
- 本版同时更新 companion `0.8.50-dev.1` 与 core `0.4.47-dev.1`。

## 已知限制

- 旧的 MCode sandbox 不会自动重写 `~/.minimax/config.yaml`；升级 core 后运行时归一化已覆盖 content/字段兼容，若需要落盘 `compat` 元数据仍需重建或重新分配 Route；
- runtime image manifest 反映构建机本地镜像状态，缺失镜像不影响 core/companion 发布产物本身。
