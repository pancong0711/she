# SHE dev release 0.8.31-dev.1 / core 0.4.28-dev.1

> Channel: `dev`
> Companion: `0.8.31-dev.1`
> Core: `0.4.28-dev.1`
> 主题：Kimi Code / MiniMax Code ACP sidecar 接入、共享 ACP 运行时与模块化收口
> 状态：已构建并通过发布卫生扫描；GitHub Release / Pages 发布记录见文末

## 发布内容

本版在 0.8.30-dev.1 基础上接入 Kimi Code 与 MiniMax Code（MCode）官方 ACP
sidecar，同时把 dsh / Qwen / Kimi / MCode 四条 ACP 路径收敛到共享运行时底座，
并完成真实 Docker E2E 全矩阵验证。

### Kimi Code ACP（`kimi-acp-no-subagent`）

- 新增 `@she/agent-kimi`，直接启动官方 `kimi acp`（`@moonshot-ai/kimi-code@2.10.1`），
  支持 session/new、resume、prompt stream、cancel、permission、model catalog/override、
  Team MCP 注入与重启后会话恢复；
- Kimi worker 默认 recipe 为 `kimi-acp-no-subagent`：仅通过官方
  `config.toml [tools] disabled = ["Agent", "AgentSwarm"]` 禁用 subagent 派发工具，
  保留 Kimi 官方 system prompt、其它工具、compaction、modes 与 `mcp__she_team__*`；
- 删除首版 SHE 自造 Kimi minimal profile / `kimi-acp-minimal` / `SHE_KIMI_AGENT_PRESET`
  路线，避免替换官方提示词与工具面；
- `configureKimi` 升级为幂等 TOML 合并：保留用户其它 provider、模型与 `[tools]`
  既有配置，只管理 `providers.she-proxy`、模型别名与必要的 `disabled` 条目；
- 新增 `she-kimi-acp-worker:0.1.0` runtime-worker 镜像、sidecar 资产与构建脚本，
  端口 4104、默认 2 路跨 session 并发。

### MiniMax Code（MCode）ACP（`mcode-acp`）

- 新增 `@she/agent-mcode`，直接启动官方 `mcode acp`（`@minimax-ai/code@0.8.8`），
  支持 session lazy/new、resume/close、prompt stream、cancel、permission、models catalog、
  `session/set_config_option(model)` 与 HTTP Team MCP；
- 新增 MCode model-proxy writer：写入 `~/.minimax/config.yaml` 的 `custom_provider`
  路由，使用 `${SHE_MODEL_PROXY_API_KEY}` 占位，支持多路由并保留用户其它 provider；
- MCode 通过 PTC `run_code` 调用 `mcp__she_team__*`，真实 Docker E2E 已验证
  Team MCP、并发、cancel 与 restart-resume；
- MCode worker 镜像显式允许 `@minimax-ai/code` 与 `better-sqlite3` install scripts，
  端口 4105、默认 2 路跨 session 并发；
- MCode 当前保持官方 standard；`agents.default.features.delegation:false` 探针已通过
  （`task` / `task_append` 消失，其余工具与 restart resume 正常），
  `mcode-acp-no-subagent` recipe 将在后续版本锁定版本后提供。

### 共享 ACP 底座与模块化

- 新增 `AcpSessionBackend`、`AcpHarnessProfile`、`AcpModelCatalog`，统一 ACP
  session/prompt/cancel/permission/model catalog/Team token/事件映射状态机；
  dsh、Qwen、Kimi、MCode 四个 backend 仅保留 profile 与启动参数差异；
- 新增 `AcpRuntimeSidecar` + `SessionTeamMcpHost`，统一 Team MCP token 绑定、轮换、
  撤销与 loopback HTTP MCP 生命周期；ACP 路径默认不允许 query token；
- 新增 `SidecarSandboxDriver` 与 driver registry，Kimi/MCode 新 driver 只保留
  元数据、分类与扩展诊断；删除 `AgentRuntimeManager` / capability profile 中的
  端口号魔法数白名单；
- 新增 `runtime-worker-registry.mjs`，统一驱动 worker 镜像构建、launcher、ENV、
  manifest、E2E 与 runtime asset 构建；
- broker model-proxy 配置拆分为 `model-proxy-writers/*`，dispatcher 降至不足 100 行；
  Kimi/MCode/Qwen/Pi writer 不再静默截断多路由，且不写死模型 context/reasoning 元数据；
- 新增 `FakeAcpProcess` 共享测试夹具、ACP transport 契约测试、Kimi/MCode driver 与
  多路由 model-proxy 回归测试。

### 缺陷修复与安全收口

- 修复 ACP 子进程退出后向已死 transport 写入 pending permission 的清理路径（SH-1）；
- 修复 ACP 子进程退出时并发槽释放语义，避免排队 prompt 越限并发（SH-2）；
- 修复 ACP JSON-RPC 错误码过度折叠，补充 `-32000` / `-32602` / `-32601` 映射与
  SIGKILL 关闭兜底（SH-3）；
- 扩展 ACP 诊断脱敏，覆盖 `SHE_MODEL_PROXY_API_KEY` 等敏感环境变量（SH-4）；
- 未声明官方 preset 时不再把调用方 `agentPreset` 写入 Session view（KM-1）；
- 修复 `scripts/e2e-runtime-sidecars.mjs` 重启探针等待竞态、MCode mock 配置
  `${SHE_MODEL_PROXY_API_KEY}` 模板转义与 PTC Team MCP mock；
- 更新 Kimi 第三方 notices 至 2.10.1，新增 `@minimax-ai/code@0.8.8`；
- 发布前执行凭据/本地路径扫描与 bundle 解包扫描，生成产物未包含真实密钥或本机路径。

## 预期结果

升级 Companion + Core 并重启后：

- PWA Sandbox 创建页可选择 `kimi-acp-no-subagent` 与 `mcode-acp` runtime-worker；
- Kimi worker 默认通过官方 `[tools]` 禁用 `Agent`/`AgentSwarm`，其余官方工具、
  prompt、compaction、modes 与 Team MCP 保留；
- MCode worker 可经 orchestrator 注入的 model-proxy 配置启动，并能通过 PTC 调用
  `mcp__she_team__*` 完成 Team 协作；
- dsh / Qwen / Kimi / MCode 四个 ACP sidecar 均支持跨 session 并发、cancel、
  permission、Team MCP 与 sidecar 重启后 resume；
- Kimi/MCode/Qwen/dsh 的 driver 诊断只报告真实能力与官方模式，不再展示虚假 preset 或
  stdio 端口白名单推断；
- `she-agent-runtime.v1` HTTP/UDS 协议、错误码枚举与 Session 事件格式保持兼容。

## 验证

```text
pnpm typecheck               ✓
pnpm test                    ✓ 195 files / 975 tests
pnpm notices:check           ✓
pnpm security:check          ✓ (1185 tracked files)
pnpm release:check-versions  ✓ companion=0.8.31-dev.1 core=0.4.28-dev.1
build-dev-release.sh         ✓ (core smoke + companion bundle + PWA build + release hygiene 1312 files)
git diff --check             ✓

Docker E2E (kimi/mcode/qwen-code-0/dsh, SHE_E2E_PROMPT=1, SHE_E2E_RESTART=1,
            SHE_E2E_CONCURRENCY=1, SHE_E2E_DSH_MODES=1):
  kimi         ✓ prompt / Team MCP / cancel / restart-resume / concurrency ratio=1.00
  mcode        ✓ prompt / PTC Team MCP / cancel / restart-resume / concurrency ratio=1.03
  qwen-code-0  ✓ prompt / Team MCP / cancel / restart-resume / concurrency ratio=1.02
  dsh          ✓ prompt / Team MCP / cancel / restart-resume / standard+minimal modes
```

## 产物校验值

```text
sha256 core:      5b0745a4f10bb6f72d945d58a5272595958d48191c0958b8087407d0ac9c0f9c
bytes core:       378683

sha256 companion: 9187e484e1568367e7a40efb927558536abb10aa95b454a34852a2a275ccd325
bytes companion:  1800248

sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes launcher:   36006

buildId:          20261217142050
source commit:    a1c481cb91f98d119edfe02a82421cd9ffe79363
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

## 兼容性

- 不修改 `she-agent-runtime.v1` HTTP/UDS 契约、错误码枚举与 Session 事件格式；
- dsh / Qwen ACP 迁移到共享 backend/sidecar/driver 后对外接口与现有 adapter 导出保持兼容；
- Qwen `daemon-http` 继续作为兼容逃生口保留并冻结功能，不在本版新增能力；
- Kimi 默认 worker recipe 名改为自解释的 `kimi-acp-no-subagent`；旧 `kimi-acp-minimal`
  不再提供；
- MCode 当前只提供官方 standard `mcode-acp` 镜像；不承诺 minimal 工具面；
- ZCode 仍保持暂停，不进入本版推荐 runtime 序列。

## 已知限制

- MCode `mcode-acp-no-subagent` recipe 尚未暴露；需在锁定 `@minimax-ai/code@0.8.8`
  配置契约并加入后续版本探针后启用；
- Qwen 0.29.5 的 `session/close` 支持尚未实测，`closeOnDispose` / `closeCatalogSession`
  暂时保持关闭（QW-1/QW-4）；
- Kimi 项目级 `agent.md` 无法绕过官方 `[tools].disabled` 的隔离验证与 model-proxy
  多路由 Docker 全链路仍待后续补充；
- ZCode 仍需确认官方 runtime 合法分发、第三方 `zcode-acp-server` 供应链与
  host model-proxy 边界；
- Docker E2E 使用本地构建的 worker 镜像，未向公共 registry 推送镜像。

## 发布状态

- GitHub fixed Release `dev` assets 已上传并覆盖最新 manifests、core/companion
  bundle、launcher、`runtime-image-manifest.json`、`DEV-RELEASE-0.8.31-dev.1.md`
  与 `DEV-RELEASE.md`；Release 标题与正文已更新为 `SHE dev 0.8.31-dev.1`；
- Pages dev 通道部署成功（workflow run `49992739603`，publish commit `aa47719`）；
- CI workflow run `49992739561`（success，Node 22 / Node 24）；
- Platform Smoke workflow run `49992739572`（success，macOS / Windows）；
- 已在线下载 core / companion / launcher 并复核 SHA-256、bytes 与 manifests 一致：
  - `https://pancong0711.github.io/she/dev/companion-release-manifest.json`
  - `https://pancong0711.github.io/she/dev/core-release-manifest.json`
  - `https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json`
  - `https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json`
- 远端 `main` 与 `dev` tag 指向最终发布验证 commit。
