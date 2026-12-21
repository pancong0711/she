# 修复记录：Codex egress-proxy + OpenCode Zen BYOK 模型不可用

> 日期：2026-12-21
> 范围：Codex ACP sidecar / 共享 ACP 模型目录 / Model Access 预设

## 现象

Codex sandbox 使用 `egress-proxy`（或 `model-proxy`），Model Access 中配置 OpenCode Zen
Base URL 与 BYOK API Key，并允许 `gemini-4-carbon` 时，任务失败：

```text
OpenAI Codex (ACP) model is not available: she-proxy/gemini-4-carbon
```

## 架构确认：BYOK，不直连 Gemini 官方 Provider

Codex 与其它托管 Agent 共用同一条 host model-proxy 链路：

```text
Codex ACP
  → ~/.codex/config.toml 的 model_providers.she-proxy
  → sandbox 内 SHE model-proxy sidecar 路由（egress-proxy 同样启用）
  → 宿主 HostModelProxy
  → Provider Route 的 upstreamBaseUrl（OpenCode Zen）与宿主 credential store 中的 API Key
```

- `~/.codex/config.toml` 只写入 sandbox 内代理 endpoint、`env_key = "SHE_MODEL_PROXY_API_KEY"`
  和 `wire_api = "responses"`；
- 真实 OpenCode Zen Base URL 与 API Key 只存在于宿主 capability / credential store；
- `HostModelProxy` 按 capability 的 `upstreamBaseUrl` 转发并注入 `Authorization: Bearer <route key>`，
  不按 provider 名称改写为 Gemini 官方地址，也不会改用 Gemini 官方 API Key；
- `egress-proxy` 与 `model-proxy` 复用同一套 capability、sidecar 和配置 writer。

## 根因

1. Codex App Server 只在进程启动时读取 `~/.codex/config.toml` 与
   `model_catalog_json`。Provider Route 的 `allowedModels` 更新后，broker 会重写这两个文件，
   但运行中的 Codex App Server 仍保留启动时的模型目录；
2. 控制面会把 ACP 上报的模型 provider 归一化为 `she-proxy`（单 Route）。如果 Codex 侧
   仍在上报旧目录，或选择时 configOptions 与缓存目录不一致，就会在
   `session/set_config_option(model)` 之前报
   `OpenAI Codex (ACP) model is not available: she-proxy/<model>`；
3. OpenCode Zen Base URL 预设此前只声明 `openai-chat`，Codex recipe 要求
   `openai-responses`，导致用户无法直接以该预设创建兼容的 Codex BYOK Route。

## 修复

- `CodexAcpBackend` 在 `health` / `listModels` / `createSession` / `resumeSession` / `prompt`
  前计算 `config.toml` 与 `she-model-catalog.json` 的内容指纹；文件变化且当前没有活跃 prompt
  时，重启 Codex ACP 子进程以重新读取配置与模型目录；
- 共享 `AcpSessionBackend` 增加可选的 `beforeOperation` / `restartTransportForReload` 钩子，
  重启时清空进程内模型目录缓存与本地 session 映射，已有 session 通过持久化 session store
  和 `session/resume` 恢复；子进程异常退出时同样清空模型目录缓存；
- `selectAcpModelChoice` 在多个 ACP choice 解析出不同 provider 时，增加原始 choice value
  精确匹配兜底，避免 `she-proxy/<plain-model-id>` 因 provider 归一化无法命中；
- PWA 的 OpenCode Zen 预设补充 `openai-responses`，Codex 可直接选择该 BYOK Route；
- 增加测试覆盖：
  - Codex 配置/模型目录变更后自动重启 bridge，并成功选择
    `she-proxy/gemini-4-carbon`；
  - broker Codex writer 对 OpenCode Zen + provider=`gemini` 只写 sandbox 代理地址和占位
    env key，不写 OpenCode Zen 真实 URL、Gemini 官方 URL 或真实 key；
  - HostModelProxy 将 Codex Responses 请求按 route `upstreamBaseUrl` 转发到
    `/zen/v1/responses` 并注入宿主 BYOK key。

## 操作提示

- 升级后新创建的 Codex sandbox 直接使用上述修复；
- 已存在的 sandbox 在 Model Access 重新保存/分配 Route 后，下一次模型查询或任务会触发
  Codex bridge 重读配置，无需手工重启容器；
- 若 Codex worker 镜像是在较早版本构建的（`she-agent-codex-acp:*`），镜像内的 sidecar
  代码不会随 Core 升级自动更新，请在 Sandboxes 页重新构建预装镜像，或运行
  `pnpm codex:worker-image` 后重建 sandbox。
