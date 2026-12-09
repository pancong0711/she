# SHE dev release 0.8.13-dev.1 / core 0.4.10-dev.1

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-09
> Companion: `0.8.13-dev.1`
> Core: `0.4.10-dev.1`
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道已更新，并完成在线下载与 SHA-256 复核。

## 本次变更

- PWA Sandbox Runtime 一级列表新增 `Qwen Code 0（sidecar / Team MCP）`，排在已验证的 `opencode`、`dsh`、`dsh-web` 之后。
- Qwen Code 0 recipe 固定使用：
  - runtime kind：`qwen-code-0`
  - mode：`http`
  - container port：`4102`
  - health path：`/v1/health`
  - start command：`she-qwen-code0-start`
  - worker image：`she-qwen-code0-worker:0.1.0`
- Companion 新增 runtime-worker 镜像构建路径：把 Qwen CLI、`qwen serve` launcher 和 SHE runtime sidecar 打进同一个本地镜像，并写入 `she.agent.*` provenance labels。
- PWA 选中 Qwen Code 0 时默认进入预装镜像模式；本地镜像缺失时可通过创建流程或“构建/重建 worker 镜像”按钮构建。
- `qwen-code-0` 现在复用 Qwen 0.x model-proxy provider config writer；`egress-proxy` 也按 managed host-credential 边界分类。
- 修复 Agent 诊断模型选择器对所有 runtime 都提示“配置 OpenCode provider/auth”的误导文案。

## 验证

```text
pnpm typecheck                         ✓
pnpm test                              ✓ 102 files / 515 tests
Qwen Code 0 worker image build         ✓
Qwen Code 0 image binary/runtime check ✓
Docker runtime prompt                  ✓ OpenCode / Qwen 0 / dsh
Docker Team MCP host round-trip        ✓ OpenCode / Qwen 0 / dsh
Docker cancel                          ✓ OpenCode / Qwen 0 / dsh
Docker sidecar restart + resume        ✓ OpenCode / Qwen 0 / dsh
Docker Team MCP after restart          ✓ OpenCode / Qwen 0 / dsh
Qoder                                   skipped（本地无镜像）
```

Qwen Code 0 E2E 结果：

```json
{
  "id": "qwen-code-0",
  "status": "ok",
  "adapterId": "qwen-code-0",
  "protocolVersion": "she-agent-runtime.v1",
  "sessionCreated": true,
  "sessionResumed": true,
  "prompted": true,
  "teamToolBridged": true,
  "cancelProbe": true,
  "restartResumed": true,
  "teamToolBridgedAfterRestart": true
}
```

## Release assets

```text
Build ID: 20261209164140
Release commit: 18473e001d51f4a7f1381b439194bb84af5c1758

she-core-0.4.10-dev.1.tar.gz
sha256: f2ac666886a211516e2c91f682c722273668c64390cfd5566f4536760e0257ce
bytes: 264651

she-companion-0.8.13-dev.1.tar.gz
sha256: 480c36a0246702f26443dfe93ccd03b420f298781f298cae684b212d28f3bce4
bytes: 942086

she-launcher.mjs
sha256: 75d0a79127c7379e8d4e3d22ea54228834c7833d3fa8a9583e94d1a05c4ca978
bytes: 34777

runtime-image-manifest.json
sha256: dfe9cc61ff4eab800317490ed9c149ac1ea63677716d7eb97be65e0d7821aaa8
```

Runtime image manifest 中 Qwen Code 0 worker：

```text
image: she-qwen-code0-worker:0.1.0
imageId: sha256:ee6efcbc8941a2584671def7102702d89cf635cbe8c39c2c0ceec88801572e30
port: 4102
```

## 使用说明

1. 更新 Companion/Core 到本次 dev 版本。
2. 在 Sandboxes 的 `Runtime 一级：Agent / 系统` 选择 `Qwen Code 0（sidecar / Team MCP）`。
3. 若本地没有 worker 镜像，点击“构建/重建 Qwen Code 0 worker 镜像”；构建完成后选择该镜像并创建 sandbox。
4. model-proxy / egress-proxy 下在 Model Access 选择 Provider Route 和 allowed models；broker 只写非 secret provider 配置，真实 API key 保留在宿主。

## Known limits

- Qwen Code 1.0 preview 尚未接入；当前 recipe 是 Qwen Code 0.29.5。
- Qwen Code 0 worker 镜像默认不发布到公共 registry；本地缺失时由 Companion builder 构建。
- Team MCP 仍依赖 `tool_search` / `tool_call` deferred bridge，提示词需要允许 Agent 发现工具。
