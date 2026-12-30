# dsh 多 API Key 兼容：P1/P2 补强实施记录

> 来源：`dsh-multikey-code-package-20261229`（快照 `7f20c544` / 0.8.84-dev.1）主报告 §2.6。
> 结论复核：dsh minimal / standard 已原生支持同一 sandbox 绑定 1–16 条 Provider Route；本次不改变单/多 route 的 provider key 约定（单 `she-proxy`，多 `she-proxy-<routeId>`），只补齐 route 变化后的会话、进程重载与配置健壮性。

## 已实施

### A. apply-settings 的 route/provider/model 集变化使旧 session 失效

- `apps/broker/src/service.ts`：新增基于 writer 实际输入的 provider-key + model-set 稳定签名；`applySettings` 检测到模型代理 provider/model 集变化时返回 `sessionsInvalidated: true`，由 control-plane 清除旧 `externalSessionId`，下一任务自动新建 dsh session。
- 仅改 quota、Base URL、credential 或 default* 字段而 provider/model 集不变时保持 `sessionsInvalidated: false`，避免无谓清会话。
- PWA Sandboxes 重建说明同步补充 route/model 集变化也会清除旧会话。

### B. dsh 长驻 ACP 进程不热加载配置

- `apps/broker/src/service.ts`：`assignModelProxyCredential` 对运行中的 dsh sandbox 比较实际写入的 provider/model/endpoint/metadata 配置签名；只有配置确有变化且 writer 状态为 `configured`/`merged` 时，自动重启主容器，使 dsh 重新读取 `cordis.patch.yml`。
- 仅改 quota 或只替换 host credential 且配置不变时，不重启进程。
- assign 路径增加 managed Agent config 快照，失败时随 capability/registry 事务一起回滚。

### D. allowedPathPrefixes 传递与 rebind 重新派生

- `apps/broker/src/model-proxy-provisioner.ts`：issue / rebind 请求体透传 `allowedPathPrefixes`。
- `packages/protocol/src/management.ts`、`packages/model-proxy/src/index.ts`：rebind 接受显式 `allowedPathPrefixes`；未显式提供且 `upstreamBaseUrl` path 变化时按新 URL 重新派生默认前缀，不再无条件保留旧前缀；同 URL 重绑仍保留现有 allowlist。
- `apps/broker/src/service.ts`：assign 的成功与回滚路径透传目标 route 的 `allowedPathPrefixes`。

### E/F/G. DSH 配置体验与健壮性

- 每 route 唯一 `displayName`：单 route 保持 `SHE model proxy`，多 route 为 `SHE model proxy · <routeId>`。
- 尊重 `defaultRouteId` / `defaultModelId`：Broker 构造 `ModelProxyWriterContext.defaultRoute/defaultModel`，dsh 的 `agent-default-model` 与 `acp` 默认同时使用；OpenCode / Kimi / MCode / Qwen 多 route writer 同步使用。非法 route/model 安全回退首条 route 的首个模型。
- `assertModelProxySpec` 增加 `defaultModelId` 校验；Model Access assign 在修改 allowedModels 后自动丢弃已失效的 `defaultModelId`，避免旧默认模型导致重绑失败。
- dsh `reasoningEfforts` 过滤到 dsh 0.3.0 支持集合（`off/minimal/low/medium/high/xhigh/max`）；空集、纯未知或仅 `off` 时省略字段，避免 dsh 将该模型判为 invalid。

### H. 文案与文档

- 更新 `apps/companion/sandbox-agent-recipes.mjs` 的 dsh recipe 描述：多 route provider 约定、standard/minimal 共用 `profiles/acp/cordis.patch.yml`。
- 重写 `docs/DSH-MODEL-PROXY-PATCH.md` 的多 route 示例、默认模型、efforts 过滤、route 变化失效与 assign 自动重启说明。
- 更新 `apps/pwa/src/pages/SandboxesPage.vue` 的受管 Agent 自动配置与 session 失效说明。

## 验证

- `pnpm typecheck` 通过。
- `pnpm test` 通过：**258 files / 1622 tests**。
- 新增/扩展回归：
  - `apps/broker/tests/agent-model-proxy-config.spec.ts`：dsh 多 route displayName、efforts 过滤、defaultRouteId/defaultModelId 回退、OpenCode/Kimi/MCode 默认模型。
  - `apps/broker/tests/broker.spec.ts`：单→多 route `sessionsInvalidated=true`、quota-only `false`、dsh assign 自动重启（quota-only 不重启）、失效 defaultModelId 清理。
  - `apps/broker/tests/sandbox-model-proxy.spec.ts`：`defaultModelId` 校验。
  - `apps/broker/tests/model-proxy-provisioner.spec.ts`、`packages/model-proxy/tests/proxy.spec.ts`：`allowedPathPrefixes` 透传、URL 变化重新派生、显式 allowlist 优先。

## 未包含 / 后续

- 主报告 §2.6 C（通用 MK-D5：Model Access 多 route 按 route 增删/重绑、单 route detach、PWA `capabilityBySandbox` 路由级映射）为跨 protocol/broker/PWA 的较大改造，本次未动。
- 主报告 §2.6 I（真实 Docker 多 route dsh E2E）尚未执行；`minimax/minimax-m4` 经 aliyun 上游实际可用性仍需真实 endpoint 验证。
