# SHE dev release 0.8.18-dev.1 / core 0.4.15-dev.1

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-11
> Companion: `0.8.18-dev.1`
> Core: `0.4.15-dev.1`

## 本版重点

### 1. dsh ACP sidecar 进入推荐 runtime

- 新增 `dsh-acp` PWA/Companion recipe；
- PWA Agent recipe 顺序调整为：
  - OpenCode
  - dsh ACP sidecar
  - Qwen Code 0
  - 其它
- 新增 `scripts/build-dsh-acp-runtime-asset.sh`；
- `pnpm runtime:assets` 同时生成 Qwen Code 0 与 dsh ACP sidecar 资产；
- runtime-worker 镜像支持：
  - `/opt/she/dsh-acp/dsh-acp-sidecar.mjs`
  - `/usr/local/bin/she-dsh-acp-start`
  - `4103` / `/v1/health`

### 2. dsh model-proxy 支持 `acp` profile

- broker 为 dsh managed provider 写入：
  - `headless`
  - `web`
  - `acp`
- dsh ACP 在 `networkMode=model-proxy` / `egress-proxy` 下可使用宿主侧模型代理；
- 真实 Provider API Key 不进入 sandbox；
- sandbox 内只保留占位 `SHE_MODEL_PROXY_API_KEY`。

### 3. Gateway 命令

- `/help` 按功能分类，每条命令独立卡片 text block；
  - 修复 DingTalk 文本降级吞换行；
  - Feishu 也改为多个独立卡片元素；
- `/agent` 无参数列出当前 Connector/TeamGroup 成员；
- `/model agent` 无参数列出 TeamGroup Agent 与当前模型；
- 保留原 `/agent <id>` Agent 切换和 `/model agent <id> [provider/model]`；
- 新增：
  - `/session`
  - `/session new`
  - `/new`
  - `/session use <session-id>`
  - `/session resume <session-id>`
- `/submit` 改走 `TaskSubmissionService`，和普通消息共享 session 复用。

### 4. Team context

- TaskRunner 支持只读 TeamGroup prompt context；
- 只注入 agent prompt，不写入用户消息/transcript；
- dsh-web runtime 诊断标记 `teamTools: prompt-context-only`；
- 保留 dsh-web 作为外部 Web API 兼容 runtime，但不再推荐作为 SHE Team Agent runtime。

## 升级说明

- Companion/Core 可直接通过 dev 通道更新。
- 新增 dsh ACP recipe 的用户需要先构建/重建 runtime-worker 镜像：
  - 先在 Packages/Agent 页面构建 `dsh-acp` worker 镜像；
  - 再创建或重建 sandbox。
- 已有 dsh-web sandbox 不会自动切换 runtime；
  - 如需 Team MCP，建议新建 dsh ACP sandbox 或后续实施 dsh-web Team MCP bridge。
- `/agent` 无参数语义从“用法错误”变为“列出当前 TeamGroup 成员”；
  - `/agent <agent-id>` 与 `/agent new <agent-id>` 语义不变。
- `/model agent` 无参数语义为“列出 TeamGroup Agent 与模型”；
  - 带 `<agent-id>` 时语义不变。

## 验证

```text
tsc -b                  ✓
vitest run              ✓ 161 files / 789 tests
apps/pwa vue-tsc        ✓
git diff --check        ✓
```

完整审核记录：

`docs/CODE-AUDIT-2026-12-11-DSH-ACP.md`

## 产物

由 `scripts/build-dev-release.sh artifacts/dev` 生成，发布到固定 dev release：

```text
she-core-0.4.15-dev.1.tar.gz
she-companion-0.8.18-dev.1.tar.gz
she-launcher.mjs
core/core-release-manifest.json
companion/companion-release-manifest.json
```

## 校验值

```text
sha256 core:      5230ecc90f7b976ee17d99c4d53d09e8dd8a466a0535ae0652a07100f3c121e6  she-core-0.4.15-dev.1.tar.gz
sha256 companion: 6bbd6ad430000887cd9ac8faa7fb2ff4885e738b2859cb523eb00f73568cdd22  she-companion-0.8.18-dev.1.tar.gz
sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef  she-launcher.mjs
buildId:          20261211181006
source commit:    169163289e8a3e5e278e00063253fac10eafc3f0
```

## 安装产物验证

```text
core bundle smoke       ✓
install-core-bundle     ✓
companion bundle verify ✓
install-companion       ✓
```
