# SHE dev release 0.8.59-dev.1 / core 0.4.56-dev.1

> Channel: `dev`
> Companion: `0.8.59-dev.1`
> Core: `0.4.56-dev.1`
> 主题：Team 共享工作区、一写多读挂载、publish-first 文件交接与 PWA 管理面板
> 状态：构建与发布进行中

## 发布内容

### 1. Broker 共享工作区

- 新增 broker 管理的共享资源，容器内固定挂载 `/shared/<resourceId>`；
- `SandboxSpec.sharedMounts` 创建时绑定；`SandboxRecreateRequest.sharedMounts` 停止后重建时切换/卸载；
- 单资源最多一个 rw 挂载；设置 `ownerAgentId` 时只有 owner Agent 可以 rw；
- 共享资源路径强制 realpath 为 broker shared root 下的直接子目录，拒绝 symlink 逃逸；
- 新增共享文件上传、outbox publish、资源列表与删除 API；
- 可选 `expiresAt` TTL；broker 定时清理到期且未挂载的资源。

### 2. Control-plane 安全重绑与上传

- 新增 `/v1/shared-workspaces` 系列 API：创建、查询、绑定、解绑、上传、删除；
- 运行中 sandbox 默认拒绝挂载变更；
- `rebind=true` 时校验 active turn、busy/starting session、queued/running/waiting task，空闲后 `stop → recreate → start`；
- 同一 sandbox 绑定操作串行化；recreate 失败尝试恢复启动原容器；二次 rw 在停止目标前拒绝。

### 3. Team 协作与 publish-first

- 新增 Coordinator 工具 `team_shared_workspace`：list / grant / revoke，仅同 Team 授权；
- `team_delegate_task` / `team_send_message` 支持 `sharedWorkspaces` 引用，自动注入 `/shared/<id>` 路径并校验目标已挂载；
- `team_send_file` 支持 `sharedWorkspaceId` publish-first：只发布一次到共享区，接收方直读，不再逐个复制到 `/inbox`；未指定时保留 fallback；
- 只读发送方不能发布文件到共享区；ownerless 外部资源不会被 Team 工具发现或授权。

### 4. PWA 管理面板

- Workspaces 页面新增共享工作区管理面板；
- 支持创建/删除、owner/TTL、绑定/解绑、ro/rw、空闲自动重建、上传文件与到期时间展示。

## 验证

```text
pnpm typecheck                          待执行
pnpm test                               待执行
pnpm notices:check                      待执行
pnpm security:check                     待执行
pnpm release:check-versions             待执行
bash scripts/build-dev-release.sh artifacts/dev
core bundle smoke
verify-companion-bundle
release hygiene
```

## 产物校验值

```text
待构建后写入
```

## 发布状态

- 待发布并在线复核。
