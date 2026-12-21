# 需求：model-proxy capability 配额运行中调整

> 日期：2026-12-21
> 状态：待开发（T8.16）
> 关联文档：`docs/MODEL-CREDENTIAL-PROXY.md`、`docs/MODEL-PROXY-PRICING.md`、`docs/TASKS.md`

## 1. 背景

2026-12-21 测试 Codex（`she-proxy/gemini-4-neon`）时出现：

```text
exceeded retry limit, last status: 429 Too Many Requests. Try again at ... UTC.
```

PWA Settings → Model proxy 状态显示：

```text
Requests: 3 / 3
Tokens:   0
```

排查结论：

- 该 capability 签发时的 `maxRequests` 为 `3`，已累计使用 3 次；后续模型请求由 SHE 本地 `HostModelProxy` 直接返回 429（`Retry-After: 60`，错误体为 `model proxy capability request quota exceeded`），不是上游服务端限流；
- Codex 一轮包含工具调用的对话会发起多次模型请求，包括主请求、自动标题生成、Guardian Review、工具结果后的继续请求以及失败重试，因此 `maxRequests=3` 很快耗尽；`team_list_members` 因 Guardian Review/后续模型请求失败而被级联标记为 failed；
- 重新创建 sandbox 并将 `maxRequests` 设为 `0`（不限制）后，Codex 连续多个问题均正常回复；
- `Tokens: 0` 不是本次阻断原因。当前没有设置 token 预算；另外 Codex 使用 OpenAI Responses SSE 时 usage 位于 `response.completed.response.usage`，现有 usage 提取器尚未覆盖该嵌套位置，调整 token 预算前需要一并核对 token usage 统计。

现有实现只在创建/转换 sandbox 或低层 capability 签发/rebind 时写入配额；运行中的 sandbox/Team Agent 没有用户可操作的配额编辑入口。额度耗尽后只能重建 sandbox，代价过高，也容易在测试中误判为模型服务端限流。

## 2. 目标

允许 owner 在 **不重建 sandbox、不重启 sidecar/Agent、不改变 capability id/token/会话状态** 的前提下，运行中调整现有 model-proxy capability 的配额：

- `maxRequests`：生命周期内最大请求数；
- `maxRequestBytes`：单请求体最大字节数；
- `maxTotalTokens`：累计 token 软预算；
- `maxEstimatedCostUsd`：估算费用软预算。

并保证 PWA、broker、control-plane、持久化与审计状态一致。

## 3. 功能需求

### QTA-01 配额语义

- 四个字段均支持运行中修改，且 `0` 统一表示“不限制”（持久化时清除对应可选字段，而不是保存 0）；
- 允许提高、降低或清除配额；降低后若当前累计值已达新上限，则后续请求按既有规则返回 429，不得回滚或清零；
- 修改配额不得重置 `requestCount`、`totalTokens`、`estimatedCostUsd` 等 usage 计数；
- 如后续需要清零计数，应提供单独、显式确认且带审计的 reset 操作，不能混入“调整配额”；
- 修改后下一次请求立即生效，无需重建 sandbox、重启 sidecar 或重启 Agent。

### QTA-02 Control-plane capability 更新

- `ModelProxyCapabilityManager` 增加专用配额更新方法，或新增只更新 quota 字段的接口；不得通过省略 route 字段的方式意外清除 `allowedModels`、`upstreamHeaders`、`apiProtocols`、`authMode` 等路由配置；
- 校验：`maxRequests`、`maxRequestBytes`、`maxTotalTokens` 为非负整数，`maxEstimatedCostUsd` 为非负有限数；超过现有上限时按既有上限拒绝；
- 持久化到 `capabilities.json`，core 重启后保持；
- 返回更新后的 capability view，供 PWA 刷新；
- 增加 audit metadata：capability id、sandbox、字段旧值/新值、操作时间；不记录 token 和 provider secret。

### QTA-03 Broker sandbox spec 同步

- 为 broker 增加运行中配额更新 API（例如 `PATCH /v1/sandboxes/:name/model-proxy/quota`，支持按 `capabilityId` 或 `routeId` 定位；单 Route 可省略定位参数）；
- 原子更新：
  1. control-plane 中该 capability 的配额；
  2. broker registry 中 `record.spec.modelProxy` / 对应 route 的配额字段；
- control-plane 更新失败时不得留下 broker spec 与 capability 不一致的状态；
- 保留 capability id、opaque token、TTL、sidecar token 文件、agent session 与 sandbox 容器；
- 对多 Route sandbox，按 capability/route 粒度修改；若提供 sandbox 级快捷入口，必须明确其作用范围并逐 Route 展示结果。

### QTA-04 PWA / CLI 入口

PWA 建议在以下位置提供编辑入口：

- Settings → Model proxy 状态表的每个 capability 行增加“编辑配额”；
- Model Access / Sandbox 详情展示当前 capability 配额并可跳转编辑；
- 表单字段：`Max requests`、`Max request bytes`、`Max total tokens`、`Max estimated cost USD`，明确标注 `0 = 不限制`；
- 编辑前展示当前 usage 与当前上限；若新上限低于当前 usage，给出将立即导致 429 的提示并要求确认；
- 保存成功后原地刷新 capability 列表，不要求用户重建 sandbox。

CLI 可选增加 `she proxy update <capability-id>`，复用同一 control-plane API；至少必须保证 API 可编程调用。

### QTA-05 权限与安全

- 仅 local owner/admin token 可修改配额；sandbox 内 Agent、connector token、普通 gateway user 不可调用；
- 不读取/回显 capability token 或 provider key；
- 修改操作写入审计，不把完整请求 body 或 prompt 写入审计。

### QTA-06 测试与验收

单元/集成测试至少覆盖：

- 提高 `maxRequests` 后，已耗尽（例如 `3/3`）的 capability 下一次请求立即成功，且 `requestCount` 保持原值继续累加；
- 设置为 `0` 后清除限制（无 `maxRequests` 字段）并持久化，重启 control-plane/broker 后仍不限制；
- 降低上限后，达到新上限的请求返回 429，未达到时正常放行；
- route 字段（`allowedModels`、`upstreamHeaders`、`apiProtocols`、`authMode`）在配额更新后保持不变；
- 多 Route sandbox 按 route 更新准确，不误改其他 route；
- 非 owner/无效数值/超过上限的负例被拒绝；
- 审计事件包含旧值/新值且不含 secret；
- PWA 表单校验、`0 = 不限制`、低配额确认提示；
- 真实/模拟 Codex 场景：`3/3` 配额耗尽报 429 → 运行中改为 `0` 或 `1000` → 不重建 sandbox，下一轮对话成功。

## 4. 非目标

- 本次不修改 Provider Route 的 Base URL、API key、模型 allowlist、协议或认证方式；
- 本次不绕过上游 provider 的 429 限流；
- 本次不自动增加配额，也不在达到 80% 时自动扩额；
- 本次不把 usage 清零作为默认副作用。

## 5. 相关改进（可另行排期）

- Team Agent 创建表单当前硬编码 `maxRequests: 1000`，建议改为显式可配置字段并说明其对 Codex 多模型请求场景的影响；
- 修复 OpenAI Responses API 的 token usage 提取（`response.completed.response.usage`），让 `maxTotalTokens` / `maxEstimatedCostUsd` 在 Codex 场景下具有准确计数基础。
