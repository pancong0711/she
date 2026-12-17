# 实施记录：Kimi Code / MiniMax Code（MCode）ACP Sidecar 接入

> 日期：2026-12-17 ｜ 状态：R0–R5 与收口补丁已实施：Kimi `kimi-acp-no-subagent`、MCode `mcode-acp-no-subagent`（已验证 `features.delegation:false`）、共享 ACP backend/sidecar/driver registry/runtime-worker registry/model-proxy writers/`@she/agent-config` 已落地；Qwen 0.29.5 stdio ACP `session/close` 实测为 -32601，保持关闭；真实 Docker E2E 全矩阵通过。ZCode gate 保留，详见 `docs/20261217-收口-KimiMCodeNoSubagent与QwenClose实测.md`
> 分支：`feat/official-harness-sidecars`（从代码优化线基线独立 worktree 开出，避免与优化线未提交改动冲突）
> 关联：
> - `docs/20261217-规划-KimiCode-ZCode-MCode-Sidecar-Bridge.md`
> - `docs/20261217-审核-新Harness适配复用与模块化规划.md`
> - `docs/20261217-复核-KimiCode-MCode-Harness模块化与QwenCode0评估.md`
> - `docs/AGENT-RUNTIME-RECIPES.md`
> - `docs/AGENT-IMAGE-BUILD.md`
> - `docs/SANDBOX-AGENT-CONFIG.md`

## 1. 本次交付范围

按规划先执行 Kimi / MCode 两条线，ZCode 暂不启动（等待官方 runtime 分发与认证边界结论）。

### 1.1 新 Adapter 包

| 包 | 内容 |
|---|---|
| `@she/agent-kimi` | `KimiAcpBackend`（共享 AcpSessionBackend 薄包装）、`KimiRuntimeSidecar`（共享 AcpRuntimeSidecar）、`KimiTeamMcpServer` 兼容别名、`tools-policy.ts`（官方 `[tools]` worker policy）、sidecar `bin.ts` |
| `@she/agent-mcode` | `McodeAcpBackend`（共享 AcpSessionBackend 薄包装）、`McodeRuntimeSidecar`（继承共享 AcpRuntimeSidecar）、`McodeTeamMcpServer` 兼容别名、`worker-policy.ts`（已验证 `agents.default.features.delegation:false` worker policy）、sidecar `bin.ts` |

两者现在通过共享 `AcpSessionBackend` / `AcpRuntimeSidecar` / `SessionTeamMcpHost` 复用 ACP 状态机、模型目录、Team token、sidecar 与 Team MCP，仅保留 harness profile、launch args 与官方配置差异。

### 1.2 Control-plane 接线

- 新增 `KimiSandboxDriver`（kind `kimi`，sidecar 端口 4104）与 `McodeSandboxDriver`（kind `mcode`，sidecar 端口 4105）。
- 注册到 `AgentRuntimeManager` driver map 与 sidecar 端口探测（4104/4105）。
- `agent-capability-profile.ts` 将 `kimi` / `mcode` 纳入 host-mediated Team MCP 能力。
- 诊断：
  - Kimi：展示官方 ACP modes + worker subagent policy（`disabled (official [tools])`），不再展示 fake `standard,minimal`；`SidecarSandboxDriver` 基类统一 credential/model-proxy/runtime/models/Team MCP/concurrency 检查。
  - MCode：报告官方 standard 或已验证的 no-subagent policy（`disabled (agents.default.features.delegation)`）；`mcode-acp-no-subagent` recipe 已暴露并锁版本。

### 1.3 Model-proxy 配置 writer

- `configureKimi` 从“已有配置即跳过”升级为 TOML merge：
  - 保留其他 provider 与用户非 `she-proxy` 默认模型；
  - 替换/写入 `[providers.she-proxy]` 与 `[models."she-proxy/<model>"]`；
  - `api_key_env = "SHE_MODEL_PROXY_API_KEY"`，不写真实 secret；
  - 幂等，多次调用不重复表。
- 新增 `configureMcode`：
  - 合并 `~/.minimax/config.yaml` 的 `custom_provider` 路由（单路由保留 `she-model-proxy`，多路由写 `she-model-proxy-<id>`）；
  - `apiKey: "${SHE_MODEL_PROXY_API_KEY}"` 使用 MCode 官方支持的 `${ENV}` 引用；
  - `defaultModel` 指向首个 managed provider；
  - 保留用户其他 custom provider；非法 YAML 保持原文件并返回 preserved；
  - 模型条目不硬编码 reasoning/thinking/context 元数据。
- model-proxy 配置已拆分到 `apps/broker/src/model-proxy-writers/{opencode,qwen,kimi,mcode,pi,dsh}.ts`，dispatcher 支持多路由且不静默丢弃。
- `normalize` 支持 `mcode` / `mcode-acp` / `minimax` / `minimax-code` / `minimax_code`。

### 1.4 Recipe、镜像构建与脚本

- 最终 recipes：
  - `kimi-acp-no-subagent`（`@moonshot-ai/kimi-code@2.10.1`，`she-kimi-acp-worker:0.1.0`）：官方 `[tools] disabled=["Agent","AgentSwarm"]` worker 策略；Kimi 自造 minimal profile / `kimi-acp-minimal` 已删除。
  - `mcode-acp`（`@minimax-ai/code@0.8.8`，`she-mcode-acp-worker:0.1.0`）：官方 standard；`features.delegation:false` 探针已通过。
  - `mcode-acp-no-subagent`（`@minimax-ai/code@0.8.8`，`she-mcode-acp-no-subagent-worker:0.1.0`）：sidecar 启动时按 `SHE_MCODE_WORKER_POLICY=no-subagent` 幂等合并 `agents.default.features.delegation:false`，保留用户配置；真实 tool schema 中 `task`/`task_append` 消失，PTC/Team MCP/model catalog/restart resume 保留。
- 推荐顺序在原有四项之后追加：`kimi-acp-no-subagent`、`mcode-acp`。
- `runtime-worker-registry.mjs` 作为镜像/launcher/ENV/checks/manifest/E2E 的单一事实源，image-build/manifest/e2e/build-runtime-worker-image 均改为消费 registry。
- 镜像构建：
  - Kimi 使用 `/opt/she/kimi-acp/kimi-acp-sidecar.mjs`；已删除 minimal variant，默认 launcher/recipe 为 `kimi-acp-no-subagent`（官方 `[tools]` 禁委派），固定 `SHE_KIMI_MAX_CONCURRENT_PROMPTS=2`、端口 4104。
  - `mcode-acp` 使用 `/opt/she/mcode-acp/mcode-acp-sidecar.mjs`，ENV 固化端口 4105、`SHE_MCODE_MAX_CONCURRENT_PROMPTS=2`。
  - MCode 安装脚本显式 `--allow-scripts=@minimax-ai/code,better-sqlite3`；Kimi/MCode 均启用 `engine-strict`。
- 新增脚本：
  - `scripts/build-kimi-runtime-asset.sh`
  - `scripts/build-mcode-runtime-asset.sh`
  - `scripts/build-kimi-worker-image.sh`
  - `scripts/build-mcode-worker-image.sh`
  - `scripts/build-mcode-no-subagent-worker-image.sh`
  - `packages/agent-config/`（共享 config IO 与 Kimi/MCode 配置策略纯函数）
- 更新 `scripts/build-runtime-worker-image.mjs`、`scripts/runtime-image-manifest.mjs`、`scripts/e2e-runtime-sidecars.mjs`、根 `package.json` `runtime:assets` 脚本。

### 1.5 文档与 notices

- 更新 `AGENT-RUNTIME-RECIPES.md`、`AGENT-IMAGE-BUILD.md`、`SANDBOX-AGENT-CONFIG.md`。
- 更新第三方 notices：Kimi `2.10.1`，新增 `@minimax-ai/code@0.8.8`。

## 2. 验证结果

### 2.1 TypeScript / 单测

- `pnpm build`（`tsc -b` + runtime assets，含 Kimi/MCode sidecar bundle）：通过。
- `pnpm typecheck`（server + PWA `vue-tsc`）：通过。
- `vitest run`：197 files / 984 tests 全部通过（收口补丁后）。
- `pnpm notices:check`：通过。
- `node scripts/check-release-hygiene.mjs --tracked`：通过（1185 files scanned）。

新增测试覆盖：

- `packages/adapters/agent-kimi/tests/acp-backend.spec.ts`：session/new、model list、MCP 注入、prompt stream、permission reply、cancel、restart resume、Team token 路由/拒绝、agentPreset 拒绝。
- `packages/adapters/agent-kimi/tests/tools-policy.spec.ts`：官方 `[tools] disabled` 幂等合并与用户配置保留。
- `packages/adapters/agent-mcode/tests/acp-backend.spec.ts`：`custom_provider:` 模型值解析、`#variant` 聚合、models.availableModels fallback、`session/set_config_option(model)`、MCP 注入、permission、cancel、restart resume。
- `apps/control-plane/tests/kimi-mcode-driver.spec.ts`：driver classify / diagnostics / model discovery / Team MCP / 官方 modes + worker subagent policy 口径。
- `apps/control-plane/tests/agent-capability-profile.spec.ts`：Kimi/MCode sidecar coordinator capability。
- `apps/broker/tests/agent-model-proxy-config.spec.ts`：Kimi merge 幂等 + `[tools]` 合并、MCode YAML writer、malformed preserve、多路由（dsh/OpenCode/Kimi/MCode/Qwen/Pi）。
- `apps/companion/tests/sandbox-agent-recipes.spec.ts` / `sandbox-agent-image-build.spec.ts`：新 recipe、worker Dockerfile、launcher、allow-scripts、engine-strict。

### 2.2 本地真实 harness E2E（非 Docker，已通过）

使用真实官方二进制 + mock OpenAI provider + SHE sidecar HTTP 接口：

| 场景 | 结果 |
|---|---|
| Kimi `kimi-acp-no-subagent` | health / models / session / prompt / Team MCP 调用的 permission 往返 / cancel / 重启 resume / 跨 session 并发全部通过；实测 tool schema 中 `Agent`、`AgentSwarm` 消失，其它官方工具、Team MCP、compaction 与 modes 保留 |
| Kimi 跨 session 并发 | `providerMaxActive=2`，`SHE_KIMI_MAX_CONCURRENT_PROMPTS=2` 时两条 prompt 实际重叠（~1.3s vs 串行 ~2.4s） |
| MCode `mcode acp` | health / models / session / prompt / usage / cancel / 重启 resume 全部通过；broker writer 生成的 `config.yaml`（空模型条目、`${SHE_MODEL_PROXY_API_KEY}` 引用）可直接启动真实 `mcode acp`；真实 key 不落盘 |
| MCode 跨 session 并发 | `providerMaxActive=2`，`SHE_MCODE_MAX_CONCURRENT_PROMPTS=2` 下两条 prompt 实际重叠（~1.7s vs 串行 ~2.4s） |
| MCode `mcode-acp-no-subagent`（0.8.8） | sidecar 启动时幂等合并 `agents.default.features.delegation:false`；真实 `mcode acp` tool schema 中 `task` / `task_append` 消失，`run_code` / `tool_search` / `skill` / PTC Team MCP / model catalog / prompt / 重启 resume 正常 |

### 2.3 真实 Docker E2E（2026-12-17，已通过）

在可用的 rootless Docker 环境中构建 worker 镜像并执行 `scripts/e2e-runtime-sidecars.mjs`
（`SHE_E2E_PROMPT=1 SHE_E2E_RESTART=1 SHE_E2E_CONCURRENCY=1 SHE_E2E_DSH_MODES=1`）：

| Runtime | 结果 |
|---|---|
| Kimi `kimi-acp-no-subagent` (`2.10.1`) | health / session / prompt / Team MCP / cancel / restart-resume / 跨 session 并发全部通过，`ratio=1.00`；mock provider 抓到的工具列表确认 `Agent`、`AgentSwarm` 不存在，`TaskList`/`TaskOutput`/`TaskStop`、其它官方工具与 `mcp__she_team__*` 保留 |
| MCode `mcode-acp` (`0.8.8`) | health / session / prompt / Team MCP（PTC `run_code` 直调 `mcp__she_team__team_context`）/ cancel / restart-resume / 跨 session 并发全部通过，`ratio=1.02`；native tool schema 中 `task`/`task_append` 保留 |
| MCode `mcode-acp-no-subagent` (`0.8.8`) | 同上全部通过，`ratio=1.02`；native tool schema 中 `task`/`task_append` 消失，`run_code`/`tool_search`/`skill` 保留 |
| Qwen Code 0 (`0.29.5`) | health / session / prompt / Team MCP / cancel / restart-resume / 跨 session 并发全部通过，`ratio=1.02` |
| dsh ACP (`0.3.0-rc.2`) | health / session / prompt / Team MCP / cancel / restart-resume / standard-minimal 双模式（含重启恢复）全部通过；minimal 仅暴露 `bash`，standard 保留完整官方工具面 |

本轮同时修复了 Docker E2E 脚本中三个会影响验收真实性的问题：

1. `restartRuntimeSidecar` 的 `pgrep` 等待条件在进程仍存活时也会返回 true，导致新 sidecar 与旧进程竞争端口（EADDRINUSE）；已改为显式输出 `running/stopped` 后再判断；
2. MCode mock provider 配置中的 `${SHE_MODEL_PROXY_API_KEY}` 未在 JS 模板字符串中转义，导致实际写入的是 undefined 变量；
3. MCode Team MCP 通过 PTC（`run_code` + `mcp__she_team__*`）调用，已补 mock provider 的 PTC 直调分支并恢复 Qwen 的 `tool_search` 查询路径。

### 2.4 尚未在本环境验证

- MCode `mcode-acp-no-subagent` 与 Qwen `session/close` 已于收口轮完成：MCode recipe/策略已落地并锁 0.8.8；真实 `qwen --acp` 0.29.5 stdio ACP 的 `session/close` 返回 `-32601 Method not found`，`closeOnDispose` / `closeCatalogSession` 保持 `false`，QW-1/QW-4 等待上游 ACP 支持（见 `docs/20261217-收口-KimiMCodeNoSubagent与QwenClose实测.md`）。
- Kimi 项目级 `agent.md` 无法绕过官方 `[tools].disabled` 的隔离验证（当前 Docker E2E 已确认官方工具面与 no-subagent 结果）。
- model-proxy 多路由已完成单测与本地真实配置启动验证；尚未把 broker writer 生成的多路由配置纳入 Docker E2E 全链路。
- ZCode 未开始；等待官方 runtime 分发与认证边界确认。

## 3. 重要实现约束与注意

1. **Kimi 官方 no-subagent 策略**：SHE 自造 `minimal-profile.ts`、`SHE_KIMI_AGENT_PRESET`、`kimi-acp-minimal` 已全部删除。`kimi-acp-no-subagent` 通过官方 `config.toml [tools] disabled=["Agent","AgentSwarm"]` 禁委派，由 worker image ENV `SHE_KIMI_WORKER_POLICY=no-subagent` 触发，sidecar 启动幂等合并并保留用户 `[tools] enabled/disabled`；不改官方 prompt/其它工具/压缩/modes。
2. **Kimi/MCode 官方原味边界**：不修改官方 system prompt、普通工具、压缩或权限模式；worker no-subagent 通过官方配置面实现，不进入共享 ACP backend。调用方 `agentPreset` 在无官方 preset 声明时必须拒绝/忽略且不得写入 Session view（KM-1，R0 修复）。Kimi `[tools]` 合并必须保留用户既有 `enabled/disabled` 且不产生重复 TOML 表（KM-7，R4 整理）。
3. **MCode `custom_provider` 无 `apiKeyEnv` 字段**：采用官方运行时支持的 `${ENV}` 引用写法；真实 key 仅由 model-proxy capability token/SHE_MODEL_PROXY_API_KEY 占位。不要把真实 key 写入 config.yaml。
4. **MCode 官方标准模式 + delegation 策略**：不提供 SHE minimal，不把 `--mode lightweight` 当作编码 minimal；真实 `mcode acp` 0.8.8 已验证 `agents.default.features.delegation:false` 移除 `task`/`task_append` 且 PTC/Team MCP/compaction/restart resume 正常，因此只对 `mcode-acp-no-subagent` recipe 启用，并锁版本到 0.8.8；升级必须重新探针（KM-6）。
5. **Kimi/MCode 并发默认 2**：已用本地真实 harness 与真实 Docker E2E 验证跨 session 并行；`SHE_*_MAX_CONCURRENT_PROMPTS=1` 可回退串行。SHE 侧仍需 Agent `concurrencyLimit >= 2` 与 per-session Topic policy 才能端到端并行。
6. **Kimi MCP 工具可能触发 permission interaction**：`kimi acp` 在 default mode 下对 MCP 工具会有 `session/request_permission`；这是预期的 SHE approval 通路。真实 Docker E2E 的 `runPromptProbe` / `runTeamToolProbe` 已补充自动应答 interaction，以便验证桥接。
7. **与代码优化线隔离**：本次全部在独立 worktree / 分支完成；后续合并前需 rebase 到优化线最终基线，重点检查 `agent-runtime-manager.ts` 与共享控制面文件的冲突。

## 4. 后续任务

> 收口结论：R0–R5、MCode no-subagent recipe 与 Qwen close 实测均已闭环；剩余 model-proxy 多路由 Docker E2E、官方原味逐项 diff 与 ZCode gate。

- [x] 基于已通过的 MCode delegation 探针，接入 `mcode-acp-no-subagent` recipe / 配置策略并锁版本。
- [x] Qwen 0.29.5 ACP `session/close` 实测：stdio ACP 不支持 `-32601`，保持关闭并加回归测试（QW-1/QW-4 等待上游）。
- 补充 Kimi 项目级 `agent.md` 隔离与 model-proxy 多路由全链路 Docker E2E。
- ZCode 专项：官方 runtime 可分发性、第三方 `zcode-acp-server` 供应链、host model-proxy 可行性；只写薄 profile。
- 后续如 Kimi/MCode 官方提供正式 preset/minimal ACP 接口，再按“原样透传 + E2E”评估，不提前自造。
- 详细缺陷清单 R0–R5 见 `docs/20261217-审核-新Harness适配复用与模块化规划.md` 与 `docs/20261217-复核-KimiCode-MCode-Harness模块化与QwenCode0评估.md`。
