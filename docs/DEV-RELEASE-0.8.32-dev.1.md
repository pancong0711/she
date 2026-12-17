# SHE dev release 0.8.32-dev.1 / core 0.4.29-dev.1

> Channel: `dev`
> Companion: `0.8.32-dev.1`
> Core: `0.4.29-dev.1`
> 主题：Kimi/MCode ACP 收口：MCode no-subagent recipe、共享配置策略与 Qwen `session/close` 实测
> 状态：已构建并通过发布卫生扫描；GitHub Release / Pages 发布记录见文末

## 发布内容

本版在 0.8.31-dev.1 基础上完成 Kimi/MCode ACP 线收口：落地锁版本的
`mcode-acp-no-subagent` worker recipe，新增共享 `@she/agent-config` 配置策略包，
进一步复用共享 ACP sidecar，并给出 Qwen 0.29.5 `session/close` 真机实测结论。

### MCode `mcode-acp-no-subagent`

- 新增 `mcode-acp-no-subagent` recipe，锁定 `@minimax-ai/code@0.8.8`；
- 新增独立 worker 镜像 `she-mcode-acp-no-subagent-worker:0.1.0` 与 launcher
  `she-mcode-no-subagent-sidecar-start`，ENV 固化
  `SHE_MCODE_WORKER_POLICY=no-subagent`；
- sidecar 启动时向 `${MINIMAX_DATA_DIR:-~/.minimax}/config.yaml` 幂等合并
  `agents.default.features.delegation: false`，保留用户 provider、defaultModel、
  注释与其他 agents 配置；非法 YAML / 非 mapping 结构 fail-closed；
- 真实 Docker native tool schema：`task` / `task_append` 消失；
  `run_code`、`tool_search`、`skill`、PTC Team MCP、model catalog、cancel、
  restart-resume 与跨 session 并发保留；
- `mcode-acp` official standard recipe 不变，仍保留 `task` / `task_append`；
- MCode driver 诊断更新为报告已验证的
  `disabled (agents.default.features.delegation)` 或官方 `standard`。

### 共享配置策略（`@she/agent-config`）

- 新增内部共享包，收敛安全配置读写与 Kimi/MCode 配置策略：
  - symlink 拒绝、1 MiB 大小上限、目录 0700 / 文件 0600 原子替换；
  - Kimi 官方 `[tools] disabled = ["Agent", "AgentSwarm"]` 幂等合并；
  - MCode `agents.default.features.delegation: false` 幂等合并；
  - 空 YAML mapping header（`agents:` / `agents.default:`）安全补齐，非 mapping
    仍 fail-closed；临时文件名使用随机 UUID 避免并发冲突；
- `@she/agent-kimi`、`@she/agent-mcode` 与 broker `model-proxy-writers` 共用该包，
  不再各自维护一份配置解析/原子写入实现；
- `@she/agent-config` 按子路径导出，Kimi sidecar bundle 不打包 YAML parser；MCode
  sidecar bundle 使用 esbuild `createRequire` banner 解决 YAML CJS 互操作。

### ACP sidecar 复用与 Qwen 实测

- Kimi/MCode/Qwen ACP sidecar 包装类直接继承共享
  `AcpRuntimeSidecar<TBackend>`，删除重复的 backend/start/close 转发；
- dsh standard/minimal 双模式、Qwen daemon-http 兼容逃生口与旧 command runtime
  继续保留为 harness 特有实现，不强行拆模块；
- 真实 `qwen --acp` 0.29.5 stdio ACP 实测：`session/close` 返回
  `-32601 Method not found`（该能力位于 `qwen serve` HTTP 分发器，而非 stdio ACP）；
  因此 `closeOnDispose` / `closeCatalogSession` 继续保持 `false`，新增回归测试防止误开启；
- Qwen E2E 偶发失败定位：0.29.5 在 `session/new` 返回后才异步连接 MCP server，
  post-restart 新会话立刻探测会偶发 `tool_search` 找不到 `she_team`。E2E 修正 probe
  作用域（仅当前 user prompt，避免后台 memory/suggestion/classifier 子请求继承）并在
  post-restart 新会话先做 warmup turn；Qwen 连续 5 次重复 E2E 全部通过。

### 缺陷修复

- 补齐 MCode 缺失的 no-subagent recipe / 镜像 / 启动策略；
- 修复共享原子写入同毫秒临时文件名冲突风险；
- 修复 MCode YAML 空 mapping header 无法安全补齐的问题；
- 修复 E2E mock probe 泄漏到 Qwen 后台子请求、以及 post-restart MCP 异步发现竞态；
- 修复 E2E 失败时无法看到 sidecar exec 日志的问题。

## 预期结果

升级 Companion + Core 并重启后：

- PWA Sandbox 创建页可选择 `mcode-acp-no-subagent` worker recipe 与独立 worker 镜像；
- MCode no-subagent worker 默认通过官方 `agents.default.features.delegation:false`
  移除 `task` / `task_append`，保留 PTC/Team MCP、model catalog、压缩与 restart resume；
- Kimi/MCode worker 的 model-proxy 配置与 worker policy 在 sidecar 启动时幂等合并，
  保留用户已有 provider 与注释，真实 provider key 不进入 sandbox；
- Qwen Code 0 ACP 路径保持现有 session/prompt/cancel/Team MCP/并发能力，
  `session/close` 等待上游 stdio ACP 实现；
- `she-agent-runtime.v1` HTTP/UDS 协议、错误码枚举、Session 事件格式与既有 adapter
  导出保持兼容。

## 验证

```text
pnpm typecheck               ✓
pnpm test                    ✓ 197 files / 985 tests
pnpm notices:check           ✓
pnpm security:check          ✓
pnpm release:check-versions  ✓ companion=0.8.32-dev.1 core=0.4.29-dev.1
build-dev-release.sh         ✓ core smoke + companion bundle + PWA build + hygiene
git diff --check             ✓

Docker E2E (kimi/mcode/mcode-no-subagent/qwen-code-0/dsh,
            SHE_E2E_PROMPT=1 SHE_E2E_RESTART=1 SHE_E2E_CONCURRENCY=1 SHE_E2E_DSH_MODES=1):
  kimi               ✓ prompt / Team MCP / cancel / restart / concurrency ratio=1.00
                         nativeTools: Agent/AgentSwarm absent, Bash/TaskList retained
  mcode              ✓ prompt / PTC Team MCP / cancel / restart / concurrency ratio=1.03
                         nativeTools: task/task_append retained
  mcode-no-subagent  ✓ prompt / PTC Team MCP / cancel / restart / concurrency ratio=1.02
                         nativeTools: task/task_append absent; run_code/tool_search/skill retained
  qwen-code-0        ✓ prompt / Team MCP / cancel / restart / concurrency ratio=1.02
  dsh                ✓ prompt / Team MCP / cancel / restart / standard+minimal modes
```

## 产物校验值

```text
sha256 core:      c26aaf7c6c288f0042b4fa2903a35c7ecd402eda1dfa639313b4fbdecc324535
bytes core:       378737

sha256 companion: 49f4c4ec313d46ecef45c7fa37f58e0ca333ae1fcbd4f4c6eb475017774ec8b6
bytes companion:  1855934

sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes launcher:   36006

buildId:          20261217161619
source commit:    17ff39474d6390d9e49eb068834a173f77f47480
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
- `mcode-acp` official standard recipe 保持不变；新增 recipe 使用独立镜像与 launcher；
- Kimi no-subagent 策略与既有 `kimi-acp-no-subagent` 行为兼容；
- Qwen `daemon-http` 继续冻结为兼容逃生口，不新增能力；
- dsh standard/minimal 双模式与既有 recipe/镜像行为不变。

## 已知限制

- Qwen 0.29.5 stdio ACP 不支持 `session/close`（-32601）；`closeOnDispose` /
  `closeCatalogSession` 保持关闭，QW-1/QW-4 等待上游支持；
- Qwen ACP 在 `session/new` 后异步连接 MCP server；生产侧如需“新建会话首轮立即使用
  Team MCP”，仍需后续评估 Qwen adapter/sidecar 的 MCP readiness 等待；
- model-proxy 多路由已完成单测与本地真实配置启动验证，尚缺 Docker 全链路 E2E；
- Kimi/MCode/Qwen system prompt / compaction 逐项官方原味 diff 审计仍待后续补充；
- ZCode 继续暂停，等待官方 runtime 分发、第三方 `zcode-acp-server` 供应链与
  host model-proxy 边界明确；
- Docker E2E 使用本地构建的 worker 镜像，未向公共 registry 推送镜像。

## 发布状态

- GitHub fixed Release `dev` assets 已上传并覆盖最新 manifests、core/companion bundle、
  launcher、`runtime-image-manifest.json`、`DEV-RELEASE-0.8.32-dev.1.md` 与
  `DEV-RELEASE.md`；Release 标题与正文已更新为 `SHE dev 0.8.32-dev.1`；
- Pages dev 通道部署成功（workflow run `50009796585`，publish commit `c2ea4c6`）；
- CI workflow run `50009796505`（success，Node 22 / Node 24）；
- Platform Smoke workflow run `50009796595`：`windows-latest` success；
  `macos-latest` 因 GitHub-hosted runner 长时间排队首次被取消，已触发 rerun，
  复核时仍在排队（基础设施调度问题，非本版代码失败）；
- 已在线下载 Pages dev 与 GitHub Release 的 core/companion/launcher/manifests/
  runtime-image-manifest 并复核 SHA-256、bytes 与提交的 manifests 一致：
  - `https://pancong0711.github.io/she/dev/companion-release-manifest.json`
  - `https://pancong0711.github.io/she/dev/core-release-manifest.json`
  - `https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json`
  - `https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json`
- 远端 `main`、`feat/connector-access-simplification` 与 `dev` tag 指向最终发布验证 commit。
