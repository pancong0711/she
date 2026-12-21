# SHE dev release 0.8.53-dev.1 / core 0.4.50-dev.1

> Channel: `dev`
> Companion: `0.8.53-dev.1`
> Core: `0.4.50-dev.1`
> 主题：修复入站附件 connector 归属校验误判与 legacy connector token 迁移遗漏
> 状态：构建与发布准备中。

## 发布内容

本版修复 feishu4dsh 0.29.0 上传入站附件后在 SHE 提交任务阶段被误判为 `attachment ... does not belong to this connector` 的问题，并加固 companion 的 legacy connector token 迁移。

### 1. 入站附件归属校验修复

- 根因：控制面在 message / command 提交时使用客户端自报的 `message.connectorId` 作为附件所有权依据；但 owner 认证（包括无 token 本地安装和仍使用 full owner token 的旧 connector）上传的附件没有绑定 `connectorId`，导致 `stored.connectorId !== message.connectorId` 被误判为跨 connector 引用。
- 修复：
  - `ControlPlaneAuthContext` 从 gateway HTTP server 透传到 `SheCommandService` 的 message / `/submit` 提交回调；
  - 新增 `attachmentConnectorScope(auth)`，仅 connector scoped token 认证会产生附件归属边界；owner 认证不再被客户端自报 `connectorId` 约束；
  - connector scoped token 的跨 connector 附件引用仍保持 `forbidden` 隔离。
- 同步新增开发/联调说明：`docs/20261221-修复-入站附件连接器归属校验.md`。

### 2. Companion legacy connector token 迁移加固

- 不再只匹配 `SHE_TOKEN_FILE=<controlTokenFile>` 的精确路径字符串；
- 按解析后的 token 文件内容识别 owner token，覆盖不同路径、复制文件和符号链接；
- 支持 `export`、引号等 env 写法以及缺失 `SHE_TOKEN_FILE` 时继承默认 owner token 的场景；
- 仅更新 `SHE_TOKEN_FILE` 为 connector scoped token 文件，保留 connector 其他凭据与配置不变。

### 3. 基线继承

- 继承 `0.8.52-dev.1` / core `0.4.49-dev.1` 的全部内容；
- feishu4dsh connector pin 保持 `0.29.0`，`@she/client 0.1.5`、`@she/protocol 0.1.3` 不变；
- 不修改 `@she/protocol` / `@she/client`、SQLite schema 或 gateway.v1 既有契约。

## 验证

```text
pnpm typecheck                           ✓
pnpm test                                ✓ 212 个测试文件 / 1122 个测试
pnpm notices:check                       ✓
pnpm security:check                      ✓
pnpm release:check-versions              ✓ companion=0.8.53-dev.1 core=0.4.50-dev.1
bash scripts/build-dev-release.sh artifacts/dev  ✓
```

## 产物校验值

待构建完成后补充。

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

- 不修改 SQLite schema、gateway.v1 既有必填字段、model-proxy capability/token 持久化格式或 connector pin；
- companion `0.8.53-dev.1`、core `0.4.50-dev.1`；
- 已配置 connector scoped token 的隔离语义不变；owner / tokenless 本地安装恢复入站附件可用性；
- 真实飞书/钉钉租户端到端附件验收仍待具备租户凭据的环境完成。

## 已知限制

- 真实租户 zip/图片、超限、失败提示与沙箱 `/inbox/attachments/<taskId>/` 联调仍需在具备真实凭据的环境完成；
- `$SHE_HOME/state/attachments/` 尚无 TTL/配额清理；
- MCode MiniMax-M4 经 aliyun-qwen 转发仍返回 400，本轮未修改 MCode 转发逻辑。
