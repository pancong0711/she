# SHE public packages v0.1.5-packages.1

> 日期：2026-12-21
> Git tag：`v0.1.5-packages.1`
> 目的：发布包含入站附件上传、Gateway message 透传与最新管理/备份契约的正式依赖包，
> 供 feishu4dsh connector `0.29.0` 等下游以 immutable tarball 安装。

## 1. 包版本

| Package | Version | 说明 |
|---|---|---|
| `@she/protocol` | `0.1.3` | 重新打包同一 semver，包含 latest management/backup/gateway attachment 类型 |
| `@she/client` | `0.1.5` | `uploadAttachment()`、Broker inbox staging、Agent/Team/Conversation/Backup API |
| `@she/gateway-sdk` | `0.1.3` | `onInbound(kind:'message')` 透传、事件游标持久化与重连 event pump |

> `@she/protocol` 的版本号保持 `0.1.3`，但本 release 的 tarball 是新的 immutable 构建，
> 下游必须使用下方 SHA-256 校验，不能沿用 `v0.1.4-packages.1` 的旧文件。

## 2. 主要公开契约变化

### `@she/client 0.1.5`

- 新增 `uploadAttachment({ fileName, mediaType?, bytes, signal? })`，通过
  `POST /v1/attachments` 上传 connector 下载的平台附件并返回服务端签发的 `AttachmentRef`；
- 新增 `SandboxBrokerClient.stageInboxFile()`，用于把控制面附件物化到 Sandbox `/inbox/attachments/`；
- 新增 Agent 模型目录/设置、Agent work/tasks、Team lead grant、Conversation route、WorkTask execute
  与 Group Backup / Restore 等管理 API；
- `subscribe()` 增加 `tail: 'latest' | 'earliest'` 显式首连回放策略；
- `SHE_CLIENT_VERSION` 更新为 `0.1.5`。

### `@she/protocol 0.1.3`

- `AgentInstanceView.alias`，让 owner 管理的短别名随 Agent registry 返回；
- `GatewayAttachmentUploadResult` 与入站附件相关请求/响应类型；
- Group Backup / Restore、模型目录、会话路由、Team lead grant、Sandbox inbox file 等最新类型契约；
- 新增 `./backup.js` 导出。

### `@she/gateway-sdk 0.1.3`

- `SheGatewayBridge.onInbound()` 支持普通 `message` 事件（含 `attachments`）并转发给
  `SheClient.message()`；
- 事件泵增加游标持久化、断线重连与可观测状态；
- 依赖同步到本 release 的 `@she/protocol 0.1.3` / `@she/client 0.1.5`。

## 3. Release assets

```text
she-protocol-0.1.3.tgz
she-client-0.1.5.tgz
she-gateway-sdk-0.1.3.tgz
SHA256SUMS
```

SHA-256：

```text
97cb01b2d0b1311f7d585b0ab60296ebca65978b020f747b0397af2f3e94298b  she-client-0.1.5.tgz
cb44958a57f9d5b38a58b25a3e7da38f35def3685b84eec91b9527f5dfd525ea  she-gateway-sdk-0.1.3.tgz
34a4130c71b01708085907a53db5e548c2305933310aaf27c28723b1ea57418e  she-protocol-0.1.3.tgz
```

## 4. feishu4dsh 使用方式

GitHub Release 下载地址：

```text
https://github.com/pancong0711/she/releases/download/v0.1.5-packages.1/<asset>
```

可选依赖：

```json
{
  "optionalDependencies": {
    "@she/client": "https://github.com/pancong0711/she/releases/download/v0.1.5-packages.1/she-client-0.1.5.tgz",
    "@she/protocol": "https://github.com/pancong0711/she/releases/download/v0.1.5-packages.1/she-protocol-0.1.3.tgz"
  }
}
```

connector `0.29.0` 的 `compatibility.json` 与 `pnpm-lock.yaml` 已同时记录上述 URL、版本和 SHA-256。

## 5. 构建与校验

```sh
pnpm build
pnpm pack:public
```

打包结果由 `scripts/pack-public-packages.mjs` 生成，`workspace:*` 依赖会改写为本次 release
对应的精确版本。SHE companion 的 connector 资产 staging 会在安装前逐个校验 SHA-256。

## 6. 兼容性说明

- 本次不修改 SQLite schema 或 gateway.v1 wire protocol 的既有必填字段；
- 入站附件上传端点 `POST /v1/attachments` 仅对已授权 connector token 与本地 owner 开放；
- companion connector pin 在 connector `0.29.0` 发布后同步更新，避免旧 connector 被误判需要重装。
