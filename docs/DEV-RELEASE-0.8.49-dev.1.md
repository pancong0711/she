# SHE dev release 0.8.49-dev.1 / core 0.4.46-dev.1

> Channel: `dev`
> Companion: `0.8.49-dev.1`
> Core: `0.4.46-dev.1`
> 主题：MCode model-proxy 第三方 OpenAI 兼容参数修复
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

## 发布内容

本版整合另一条 `fix/mcode-model-proxy-compat` 分支的修复：MCode sandbox 经 SHE model-proxy 调用阿里云 DashScope 等第三方 OpenAI-compatible 网关时，因兼容参数不匹配返回 HTTP 400 的问题。

### 根因

MCode 只能看到 sandbox 内的 model-proxy 地址，无法根据真实上游域名推断 OpenAI 兼容差异，因此落回通用默认请求，发送：

- `store: false`
- `max_completion_tokens`
- developer role
- 工具 schema 中的 `strict: false`

严格校验的第三方网关（例如 DashScope compatible-mode）只接受 `max_tokens` 并拒绝上述字段，返回 HTTP 400；MCode 将其包装为 `400 status code (no body)`。

### 修复

- broker 内部 writer 输入增加可选 `upstreamBaseUrl`；
- sandbox 创建、egress→model-proxy 转换、model-proxy Route 重新分配时均把真实上游 Base URL 传给 writer；
- `apps/broker/src/model-proxy-writers/mcode.ts` 对第三方 OpenAI-compatible 上游的每个托管模型写入 MCode 0.8.8 支持的 `compat`：
  ```yaml
  compat:
    supportsStore: false
    supportsDeveloperRole: false
    supportsReasoningEffort: false
    supportsStrictMode: false
    maxTokensField: max_tokens
  ```
- 第一方 `api.openai.com` / Azure OpenAI 上游不写该 `compat`，保持 MCode 原生默认；
- `stream_options` 保留，兼容接口继续支持流式 usage 统计。

## 验证

```text
pnpm typecheck                           ✓
pnpm test                                ✓ 211 个测试文件 / 1099 个测试
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1273 tracked files
pnpm release:check-versions              ✓ companion=0.8.49-dev.1 core=0.4.46-dev.1
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.46-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.49-dev.1
release hygiene (tracked + generated)    ✓ 1407 files scanned
```

## 产物校验值

```text
sha256 core:      d370622641bd6ead331ec571d3b2dd433c92b679697d6b0076b86d1cea813fc8
bytes core:       416503

sha256 companion: 230c7803cf7df692843cf53bf4ee02930f656cf0e19dfeb58bb74f75494c4338
bytes companion:  1932584

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: 1da3e939c5232ac19e5883512e844b45cf7215a1d17224d958e144434b8617dd
sha256 core manifest:      29f524b13a6e440158b2e2f53f4779493afc4fcc4895b08e94fa124dc6f7d428
sha256 runtime images:     2494701ab3e4c2747a9d7af9428b404fd04f1017fc8000a2f7d79e8c619c6f85

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261221070110
source commit:     4d98a99e97e97294c02c2f4cd3b260f31ead0c94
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
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.49-dev.1`（prerelease），上传并覆盖 manifests、core/companion bundle、launcher、`runtime-image-manifest.json`、installers 与 release notes；
- Release asset digest 已复核：companion bundle `230c7803cf7df692843cf53bf4ee02930f656cf0e19dfeb58bb74f75494c4338`（1932584 bytes）、core bundle `d370622641bd6ead331ec571d3b2dd433c92b679697d6b0076b86d1cea813fc8`（416503 bytes）、launcher `7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997`（37987 bytes）、两个 manifest 与 runtime image manifest 均与本地 staging 一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.46-dev.1` / `0.8.49-dev.1`，在线下载的 core/companion bundle 与 launcher SHA-256 均与下方校验值一致；
- GitHub Actions：CI run `50692910921` success、Platform Smoke run `50692910948` success、Pages run `50692910949` success；
- 远端 `main`、`feat/connector-access-simplification` 与 `dev` tag 指向包含本次发布产物的 commit。

## 兼容性

- 不修改 `@she/protocol` / `@she/client`、SQLite schema、model-proxy 持久化格式与 capability/token 协议；
- 已存在的 MCode sandbox 不会自动重写 `~/.minimax/config.yaml`；升级后需要重建 sandbox，或在 Model Access 中重新保存/分配 Route 触发 writer 重写；
- 第一方 OpenAI / Azure OpenAI 路由行为不变；
- 本版同时更新 companion `0.8.49-dev.1` 与 core `0.4.46-dev.1`。

## 已知限制

- 旧 MCode sandbox 的 `~/.minimax/config.yaml` 不会自动迁移；
- 只有 broker 在下一次写入配置时才会应用新的 compat hints。
