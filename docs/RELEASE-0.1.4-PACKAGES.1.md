# SHE public packages v0.1.4-packages.1

> 日期：2026-12-10
> Git tag：`v0.1.4-packages.1`
> 目的：发布包含 Approval / TaskExecutionGrant 契约和 signed actor client 的正式依赖包，
> 供 feishu4dsh 等 connector 收敛本地类型镜像。

## 1. 包版本

| Package | Version | 说明 |
|---|---|---|
| `@she/protocol` | `0.1.3` | approval / grant / routing contract 与 golden fixtures |
| `@she/client` | `0.1.4` | approval resolve/cancel、signed actor、grant/client 新方法 |
| `@she/gateway-sdk` | `0.1.2` | gateway adapter bridge 依赖同步到新 protocol/client |

## 2. 新增或稳定化的公开契约

### `@she/protocol`

- `AnyApprovalView` / `TaskExecutionApprovalView` / `PermissionApprovalView`；
- `GatewayApprovalEvent` / `GatewayApprovalServerEvent`；
- permission / task_execution approval payload；
- `ApprovalGrantView` / `CreateApprovalGrantRequest`；
- `TaskExecutionGrantView` / `CreateTaskExecutionGrantRequest`；
- `ApprovalContextView.extensions`；
- WorkTask result-list 视图；
- 顶层 Gateway approval fixtures：
  - `gatewayApprovalPermissionRequestedEvent`
  - `gatewayApprovalTaskExecutionRequestedEvent`
  - `gatewayApprovalResolvedEvent`
  - `gatewayApprovalReplyFailedEvent`
  - `gatewayApprovalServerEvents`

### `@she/client`

- `resolveApproval()` / `cancelApproval()`；
- approval actor HMAC：
  - `approvalActorHeaders()`
  - `SHE_APPROVAL_ACTOR_HEADERS`
  - `SheApprovalActorAuth`
- `requestProposalApproval()` 支持 signed actor；
- `workTaskResults()` / `updateWorkTaskResult()`；
- `approvalGrants()` / `createApprovalGrant()` / `revokeApprovalGrant()`；
- `taskExecutionGrants()` / `createTaskExecutionGrant()` / `revokeTaskExecutionGrant()`；
- `SHE_CLIENT_VERSION = 0.1.4`。

### `@she/gateway-sdk`

- 依赖同步到 `@she/protocol 0.1.3`、`@she/client 0.1.4`；
- `GatewayAdapter.onApprovalEvent` 保持现有接口。

## 3. Release assets

```text
she-protocol-0.1.3.tgz
she-client-0.1.4.tgz
she-gateway-sdk-0.1.2.tgz
SHA256SUMS
```

SHA-256：

```text
79c1894ed2fe4fe139c796e768b73ee7c54241c36b24e7258cfbfeb9bbdf4dbf  she-client-0.1.4.tgz
c14f9deab08fc6b57dcfc5c90ebd713f2edf103c692985f8d55b1bc0dc09579a  she-gateway-sdk-0.1.2.tgz
e5ab433c6e0212db07bfdba6fc4552e5cf1809625b54ab5f32e256e004509d0b  she-protocol-0.1.3.tgz
```

## 4. feishu4dsh 使用方式

GitHub Release 下载地址：

```text
https://github.com/pancong0711/she/releases/download/v0.1.4-packages.1/<asset>
```

可选依赖：

```json
{
  "optionalDependencies": {
    "@she/protocol": "https://github.com/pancong0711/she/releases/download/v0.1.4-packages.1/she-protocol-0.1.3.tgz",
    "@she/client": "https://github.com/pancong0711/she/releases/download/v0.1.4-packages.1/she-client-0.1.4.tgz"
  }
}
```

pnpm 消费方仍需要：

```yaml
blockExoticSubdeps: false
```

或在 overrides 中把传递依赖固定到同一 release 的 tarball。

## 5. 类型镜像收敛建议

feishu4dsh 可以：

1. 先升级 optional deps 到本 release；
2. 将 `approval-types.ts` 从手写镜像改为 `@she/protocol` re-export；
3. 保留 `approval-client.ts` 现有 HTTP/HMAC 实现，或迁移到 `@she/client` 新方法；
4. 运行现有 approval 专项回归；
5. 单独发布 connector patch/minor 版本。

注意：本 release 不改变 companion 的 connector client target 常量。新 connector 发布并实际内置
`@she/client 0.1.4` 后，再更新 companion 的 `SHE_CONNECTOR_CLIENT_VERSION`，避免现有
feishu4dsh v0.27.0 被误判需要重装。

## 6. 构建命令

原 `pnpm pack:public` 已改为使用：

```sh
pnpm pack:public [output-dir]
```

底层执行：

```sh
node scripts/pack-public-packages.mjs [output-dir]
```

该脚本不依赖 pnpm 的 dependency-status install，直接 staging 后 `npm pack`，并将
`workspace:*` 依赖改写为本次 release 的精确版本。
