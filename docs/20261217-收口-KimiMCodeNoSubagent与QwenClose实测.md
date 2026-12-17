# 实施记录：Kimi/MCode 收口、MCode no-subagent recipe 与 Qwen session/close 实测

> 日期：2026-12-17 ｜ 状态：本轮收口完成；共享率高且已复用的能力继续结构化，无法共享的 harness 特有实现不再强行拆模块
> 关联：
> - `docs/20261217-实施-KimiCode-MCode-ACP-Sidecar.md`
> - `docs/20261217-审核-新Harness适配复用与模块化规划.md`
> - `docs/AGENT-RUNTIME-RECIPES.md`
> - `docs/AGENT-IMAGE-BUILD.md`
> - `docs/SANDBOX-AGENT-CONFIG.md`

## 1. 收口口径

本轮先关闭 Kimi/MCode ACP 线的实际 P0 缺口，同时按以下口径收敛模块边界：

- **共享率高、已有多个调用方的逻辑继续抽取/复用**：ACP 状态机、sidecar host、Team MCP host、sandbox driver base、runtime-worker registry、broker model-proxy writers、agent 配置读写与 Kimi/MCode 配置策略合并。
- **harness 特有的运行逻辑不强行改造成独立模块**：dsh standard/minimal 双后端路由、Qwen `daemon-http` 兼容逃生口、旧 command runtime 路径保持现状；后续出现第二个复用方再整理。
- **不复制状态机**：Kimi/MCode no-subagent 策略只在启动配置层和 model-proxy 配置层实现，不进入共享 `AcpSessionBackend`，也不改官方 system prompt/普通工具/compaction/modes。

## 2. 本轮交付

### 2.1 共享配置策略与原子读写（`@she/agent-config`）

新增内部 workspace 包 `@she/agent-config`，避免 adapter sidecar 与 broker writer 各维护一套配置解析/原子写入逻辑：

- `config-io.ts`：拒绝 symlink、限制 1 MiB、目录 0700、原子替换 0600 的共享配置读写。
- `kimi-tools-policy.ts`：官方 `config.toml [tools] disabled = ["Agent", "AgentSwarm"]` 幂等合并。
- `mcode-delegation-policy.ts`：MCode `config.yaml` 的 `agents.default.features.delegation: false` 幂等合并。
- 调用方：`@she/agent-kimi`、`@she/agent-mcode` 与 `apps/broker/src/model-proxy-writers/{config-io,kimi,mcode}.ts`。
- 通过 package `exports` 子路径导入，Kimi sidecar bundle 不会连带打入 YAML parser；MCode sidecar bundle 用 esbuild `createRequire` banner 解决 `yaml` CJS 依赖的 ESM 互操作问题（与 core bundle 同一处理方式）。

### 2.2 MCode `mcode-acp-no-subagent` recipe 落地

- 新增 recipe：`mcode-acp-no-subagent`，锁定 `@minimax-ai/code@0.8.8`，版本升级前必须重新探针。
- 独立 worker 镜像：`she-mcode-acp-no-subagent-worker:0.1.0`。
- 独立 launcher：`she-mcode-no-subagent-sidecar-start`，镜像 ENV 固化 `SHE_MCODE_WORKER_POLICY=no-subagent`。
- `runtime-worker-registry.mjs` 新增 registry 入口（runtimeId `mcode-no-subagent`）、ENV、启动检查、builder 脚本与 E2E native tool schema 断言。
- 新增 `scripts/build-mcode-no-subagent-worker-image.sh` 与 `pnpm mcode:worker-image:no-subagent`。
- sidecar `bin.ts` 启动前调用 `applyMcodeWorkerPolicy`：
  - `SHE_MCODE_WORKER_POLICY=no-subagent` 时，向 `${MINIMAX_DATA_DIR:-~/.minimax}/config.yaml` 幂等合并 `agents.default.features.delegation: false`；
  - 保留用户 `custom_provider`、`defaultModel`、注释和其它 agents 配置；
  - 非法 YAML 或非 mapping 结构 fail-closed，不重写原文件，sidecar 不启动；
  - `standard` 或未设置时不改配置。
- MCode driver 诊断改为报告已验证的 `disabled (agents.default.features.delegation)` 或官方 `standard`，不再显示“未验证/experimental”口径。
- 真实 0.8.8 tool schema 结果：
  - no-subagent：`task` / `task_append` 消失；`run_code`、`tool_search`、`skill`、PTC Team MCP、model catalog、prompt、cancel、restart-resume、并发保留。
  - standard：`task` / `task_append` 仍存在，证明策略仅作用于 no-subagent recipe。

### 2.3 共享 sidecar host 进一步复用

- Kimi/MCode/Qwen ACP 的 runtime sidecar 包装类改为直接继承共享 `AcpRuntimeSidecar<TBackend>`，不再重复维护 `backend`、`start()`、`close()` 和 bearer/body/timeout/teamTools 转发。
- 各 adapter 仅保留 backend 构造与 `teamMcpLabel` 差异。

### 2.4 Qwen Code 0 `session/close` 实测结论

真实 `qwen --acp`（`@qwen-code/qwen-code@0.29.5`，stdio ACP）探针结果：

- `initialize` 与 `session/new` 成功；
- `session/close` 返回 JSON-RPC `-32601`：`"Method not found": session/close`；
- Qwen 包内 `session/close` 处理逻辑属于 `qwen serve` HTTP/SSE 分发器，与 `qwen --acp` stdio ACP 方法面不同；
- 结论：**0.29.5 stdio ACP 不具备可用的 `session/close`**，因此 `QWEN_CODE0_ACP_PROFILE.session.closeOnDispose` 与 `closeCatalogSession` 保持 `false`；已新增回归测试，防止误开启后静默吞掉 -32601。
- QW-1 / QW-4 由上游 stdio ACP 支持进度阻塞，不是 SHE 侧可关闭的缺陷；`qwen serve` daemon-http 兼容路径继续冻结，不为该问题扩展。

## 3. 验证结果

### 3.1 构建与单测

```text
pnpm typecheck                  ✓
pnpm test                       ✓ 197 files / 984 tests
pnpm notices:check              ✓
pnpm security:check             ✓
pnpm release:check-versions     ✓
```

新增/更新测试：

- `packages/agent-config/tests/config-policy.spec.ts`：Kimi/MCode 共享配置策略幂等与注释/用户字段保留。
- `packages/adapters/agent-mcode/tests/worker-policy.spec.ts`：配置创建、用户配置保留、非法 YAML fail-closed、`MINIMAX_DATA_DIR` 与 `SHE_MCODE_WORKER_POLICY` 门禁。
- `packages/adapters/agent-qwen-code/tests/acp-backend.spec.ts`：0.29.5 dispose 不发送 `session/close` 的回归断言。
- `apps/control-plane/tests/kimi-mcode-driver.spec.ts`：MCode standard / no-subagent 两套诊断口径。
- `apps/companion/tests/{sandbox-agent-recipes,sandbox-agent-image-build,runtime-worker-build}.spec.ts`：新 recipe、镜像、launcher、ENV 与安装脚本契约。
- `scripts/e2e-runtime-sidecars.mjs`：mock provider 抓取 native tool schema，Kimi/MCode standard/no-subagent 在真实 Docker 中强制断言。

### 3.2 真实 Docker E2E

镜像重新构建并通过全矩阵：

```text
she-qwen-code0-worker:0.1.0
she-dsh-acp-worker:0.1.0
she-kimi-acp-worker:0.1.0
she-mcode-acp-worker:0.1.0
she-mcode-acp-no-subagent-worker:0.1.0
```

执行：

```bash
SHE_E2E_RUNTIME=kimi,mcode,mcode-no-subagent,qwen-code-0,dsh \
SHE_E2E_PROMPT=1 SHE_E2E_RESTART=1 SHE_E2E_CONCURRENCY=1 SHE_E2E_DSH_MODES=1 \
SHE_E2E_REQUIRE_ALL=1 node scripts/e2e-runtime-sidecars.mjs
```

结果：全部 `status=ok`。

| Runtime | prompt / Team MCP / cancel / restart / 并发 | Native tool schema / 备注 |
|---|---|---|
| Kimi `2.10.1` | 全通过，ratio `1.00` | `Agent`、`AgentSwarm` 不存在；`Bash`、`TaskList` 等保留 |
| MCode standard `0.8.8` | 全通过，ratio `1.02` | `task`、`task_append`、`run_code`、`tool_search`、`skill` 均在 |
| MCode no-subagent `0.8.8` | 全通过，ratio `1.02` | `task`、`task_append` 消失；`run_code`、`tool_search`、`skill` 保留 |
| Qwen Code 0 `0.29.5` | 全通过，ratio `1.02` | ACP 路径；`session/close` 保持关闭 |
| dsh `0.3.0-rc.2` | 全通过 | standard/minimal 双模式与重启恢复通过；仅 minimal=`bash` |

补充定位与修正（本轮同步排查）：

- 真实 Qwen 0.29.5 `qwen --acp` 在 `session/new` 返回后才异步连接 MCP server（实测约 80ms 后才收到 `tools/list`）；post-restart 若新建会话后立刻发起 Team tool probe，`tool_search` 偶尔找不到 `she_team`。
- E2E mock provider 的 probe 标记原先是扫描整段 `messages`，会被 Qwen 的 memory/suggestion/security-classifier 后台子请求继承，进一步放大竞态与耗时。
- 修正：mock provider 只根据当前最后一条 user prompt 判断 `TOOL_PROBE` / `SLOW_PROBE` / `CONCURRENCY_PROBE`；post-restart 新会话先执行一次 warmup turn，再探测 Team MCP；同时把 sidecar exec 日志纳入失败诊断。
- 修正后 Qwen 连续 5 次 `SHE_E2E_RESTART=1 SHE_E2E_CONCURRENCY=1` 重复 E2E 全部通过。
- 该异步 MCP discovery 属于 Qwen ACP 初始化语义。若生产场景需要“新建会话后第一轮立即使用 Team MCP”，后续应评估 Qwen adapter/sidecar 的 MCP readiness 等待（记为 P1，不在本轮共享底座强行加固定 sleep）。

## 4. 本轮不处理的项

- dsh `dsh-acp` / `dsh-acp-minimal` 成对 recipe 不再强行工厂化：其差异是 dsh 特有模式与 overlay，当前 recipe 定义可读且不复制 ACP 状态机。
- Qwen `daemon-http` 兼容 sidecar 不拆分：已冻结为逃生口，后续无新功能即按退场条件清理。
- ZCode 不启动：继续等待官方 runtime 分发、`zcode-acp-server` 供应链与 host model-proxy 边界明确。
- model-proxy 多路由 Docker 全链路 E2E、Kimi/MCode/Qwen system prompt/compaction 逐项原味 diff、worker 镜像公共 registry 发布仍为后续 P1/P2。
