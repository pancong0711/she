# SHE 全局建设路线图（2026-12）

> 日期：2026-12-01
> 当前发布基线：Companion `0.7.70` / Core `0.3.49`
> 当前质量基线：70 test files / 340 tests + core bundle start smoke；real rootless Docker E2E
> 关联：`docs/PRODUCT-VISION.md`、`docs/ARCHITECTURE.md`、`docs/TASKS.md`、`docs/CODE-AUDIT-2026-12-01.md`

## 1. 当前项目判断

SHE 已经具备可运行的 local-first agent control plane 基础：

```text
PWA / CLI / Gateway
  → control-plane
  → Topic / AgentSession / Task / Schedule / Artifact / Event
  → broker
  → sandbox
  → agent runtime
  → host-only model credential proxy
```

已经完成的关键能力：

- Topic 中心管理模型、Session/Task/Lane/Lease；
- OpenCode / Qwen / dsh command runtime；
- Sandbox 生命周期、Workspace 授权、Agent recipe；
- Host credential store 与 opaque capability；
- per-sandbox internal network + sidecar；
- provider/model path-aware model proxy；
- token / estimated cost / request 软预算；
- OpenCode JSONC comment-preserving merge；
- cross-sandbox model-proxy audit 与 readiness dashboard；
- stable companion/core release、checksum、Pages + GitHub fallback、启动失败回滚。

下一阶段不应继续只做零散单点，而应围绕以下五个工作流收敛。

## 2. 工作流与优先级

### A. 运行可靠性（P0）

目标：用户创建、停止、重启、升级 sandbox 时不需要理解 Docker 内部细节。

已完成：

- sidecar 镜像缺失时本地自动构建；
- stopped model-proxy sandbox 启动时自动修复 token；
- sandbox start 失败时停止 sidecar，避免半启动；
- health 自动刷新与跨 sandbox audit；
- stopped sandbox 用当前镜像重建 main container，保留 home/cache/workspace、capability 与 credential；失败自动恢复旧容器；
- internal-network model-proxy sandbox 的 OpenCode HTTP runtime 通过 sidecar `0.2.0` host UDS tunnel 暴露给 control-plane，不发布 Agent TCP 端口、不扩大 egress；
- Agent `disabledByUser` 与 health-derived not-routable 状态分离，诊断与 PWA 显示真实原因。

后续：

1. `sandbox repair` 诊断/修复 API：
   - sidecar 容器缺失；
   - network 缺失；
   - token/capability 不一致；
   - registry/container 漂移。
2. image preflight 面板：
   - local / built / missing；
   - 镜像大小、digest、构建来源；
   - 一键构建/重建 sidecar。
3. sandbox E2E 浏览器级生命周期测试；
4. Windows/macOS Docker Desktop 验收。

### B. Agent Runtime 平台化（P0）

目标：Agent 不再依赖容器启动时联网 npm install。

已完成：

- pinned recipe、版本注册表；
- model-proxy + preinstalled Agent 模式；
- Agent 安装状态检测与按钮隐藏；
- agent runtime metadata；
- 预构建镜像声明 `she.agent.*` 构建元数据，broker agent-check 返回 image ID/Agent 版本/兼容性；
- 已停止 egress sandbox → model-proxy 的安全替换流程，保留 home/cache/workspace 与已安装 Agent；
- Agent 镜像构建 PATH/login-shell 假阴性修复，验证改为显式 PATH + writable HOME + 真实 `--version` smoke；
- npm postinstall 受控 `--allow-scripts`、Kimi/Pi model-proxy provider writers、OpenAI/DeepSeek env aliases；
- real-Docker Agent image matrix：opencode/dsh/pi/kimi/qwen/zcode；Hermes/ZCode 限制明确化。
- 预构建 Agent 镜像 image ID/repository digest pin、recipe/version label 校验、sandbox 版本绑定与 PWA pin 流程。
- dsh headless profile 的 managed model-proxy YAML merge、真实 dsh headless smoke，以及主容器 `/tmp` exec 修正。
- 全局审核修复：Unix socket 长路径 deterministic short fallback、runtimeDir 短路径选择、model-proxy path prefix 边界匹配。
- model-proxy capability 默认 30 天 TTL、rotate 续期、start/health/repair/task-resolve 自动 reissue 与 PWA expiry 可见性。
- Topic-centric Chat：多 AgentSession 独立 transcript、颜色区分、per-session 并发、interactive form 回复、stale OpenCode outcome 修复、Tasks/Events 合并 History。
- Chat 历史清空边界（仅隐藏 transcript，不删除审计历史）与最新消息自动滚动/上拉阅读体验。

后续：

1. Hermes/Pi/ZCode 真实 runtime smoke；
2. Agent 安装/升级/回滚历史视图；
3. 长 dataRoot 的 Agent UDS short-path fallback；
4. recipe→image 的 registry push/provenance 与 CI artifact 发布；
5. dsh 原生 session resume / streaming transport 评估。

### C. 模型访问与安全（P1）

已完成：

- host-only credential；
- capability TTL/quota/usage/audit；
- provider base URL presets；
- OpenCode Go `x-opencode-session` 与安全 upstream headers；
- estimated cost price table；
- PWA Model Access 分配 key 给多个 sandbox。

后续：

1. OS keychain / secret service backend；
2. 价格表管理 UI 与内置可更新 price catalog；
3. provider-specific capability 模板：
   - path、headers、models、pricing、budget preset；
4. 费用/额度审批与告警；
5. credential rotation 审计历史；
6. upstream header 值加密或引用 secret，避免在 metadata 中放敏感 session token。
7. model-proxy capability 配额运行中编辑：`maxRequests` / `maxRequestBytes` / `maxTotalTokens` / `maxEstimatedCostUsd`（`0` = 不限），不重建 sandbox、不改 capability token，保留 usage 并写入审计（T8.16）。

### D. 可观测性与运维（P1）

已完成：

- global readiness dashboard；
- model-proxy health 自动刷新；
- cross-sandbox audit feed；
- task/schedule/event inspector 基础；
- store integrity/stats/backup；
- Unified Operational Health API：companion `/api/operational-health` 聚合 control/broker/proxy/credential/capability/sandbox/agent/task，返回 checks、remediation、target/route；Dashboard 优先使用统一 API，旧 companion 自动 fallback。

后续：

1. Agent health history 与 sandbox lifecycle timeline；
3. Task attempt、tool-call、token/cost 汇总；
4. PWA 审计筛选、分页、导出；
5. 告警规则与本地通知。

### E. PWA 管理与信息架构（P1）

已完成：

- 分组导航、hash 深链；
- Dashboard / Topics / Tasks / Agents / Sandboxes / Model Access；
- 页面级 API 加载与表单 dirty 保护。

后续：

1. 拆 SandboxesPage / SettingsPage 大组件；
2. 页面级 loading/error/empty 统一组件；
3. Sandbox detail route（`#/sandboxes/:name`）；
4. Model Access key 详情页与 assignment matrix；
5. interaction form 多选/权限 prompt 统一；
6. 浏览器 E2E 与可访问性检查。

### F. 跨平台与交付（P2）

已完成：

- stable launcher/supervisor；
- companion/core版本目录、checksum、rollback；
- Pages fallback 与 manifest；
- Linux rootless Docker E2E。

后续：

1. macOS Docker Desktop / Colima / OrbStack smoke；
2. Windows WSL2 / Docker Desktop smoke；
3. named pipe/路径翻译/权限矩阵；
4. 自动发布 workflow 与 provenance、SBOM；
5. bundle 自检、schema migration 回滚演练。

## 3. 推荐执行顺序

```text
Sprint 1  Reliability foundation
  sandbox repair API
  image preflight/repair UI
  lifecycle browser E2E

Sprint 2  Agent platform
  prebuilt agent image spec
  recipe→image UX
  dsh patch overlay

Sprint 3  Model access hardening
  OS keychain
  provider templates
  pricing UI

Sprint 4  Observability / UX
  unified health API
  sandbox detail page
  audit pagination/export
```

## 4. 全局质量门禁

每次发布必须：

```text
tsc -b
vue-tsc --noEmit
vitest run
build:core
build:companion + bundle verifier
real model-proxy Docker E2E（涉及 runtime/proxy 时）
online manifest/bundle SHA verification
CI success
Pages success
```

新增高风险功能还需要：

- 负例安全测试；
- 失败 rollback 测试；
- 文档和 release note；
- 关键 UI 的 E2E 或可自动化的纯逻辑测试。

## 5. 当前最近 5 项

1. runtime Docker E2E 进 CI / nightly；
2. 统一 companion/control-plane credential store 运行时实现；
3. OS keychain credential backend；
4. PWA browser E2E 与可访问性基线；
5. Hermes/Pi/ZCode 真实 runtime smoke；
6. Windows/macOS Docker Desktop 验收任务单。
