# SHE dev release 0.8.59-dev.1 / core 0.4.56-dev.1

> Channel: `dev`
> Companion: `0.8.59-dev.1`
> Core: `0.4.56-dev.1`
> 主题：Team 共享工作区、一写多读挂载、publish-first 文件交接与 PWA 管理面板
> 状态：本地构建与校验通过，等待 GitHub Release 与 Pages dev 发布复核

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
pnpm typecheck                           ✓
pnpm test                                ✓ 222 个测试文件 / 1234 个测试
pnpm notices:check                       ✓
pnpm security:check                      ✓
pnpm release:check-versions              ✓ companion=0.8.59-dev.1 core=0.4.56-dev.1
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.56-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.59-dev.1
release hygiene (tracked + generated)    ✓ 1461 files scanned
```

## 产物校验值

```text
sha256 core:      03883bc5562f6ddb75c10011a6c7796b44c41a8b5e1cdb319b9ecb2a099527bd
bytes core:       457683

sha256 companion: 9d2b31c258e5c0038797def69f703a67ec606f10ff1accbf8160f1d43d35a2ef
bytes companion:  1856808

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: 1bcc3e7bc94cc35cbf789d4bae8844eb20b174f1e804ef8364d45c798ed489c5
sha256 core manifest:      51ef0e417e09c7ff5c7cec9755305fe283f5b7897e4756ee13c39df75e8a49eb
sha256 core release-manifest: fa47d56dcf9eaaca1f888a36bfcc9d9f60a3aa53adf8d1fd229f8f1f4ea20fa3
sha256 runtime images:     4b81f84cec6409e4125c3c2663210a640b8b8059736f6ebd8be210e1f0fd38e1

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261222222139
source commit:     fc8f10901fbe602b69e948bf9481c18557cd9819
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

## 发布状态

- 本地构建与校验完成：core/companion bundle smoke、companion bundle verify、PWA build 与 release hygiene（1461 files）通过；
- 待上传 GitHub Release `dev`、推送 `main` 并复核 Pages dev 在线 manifest/bundle。

## 兼容性

- 不修改 SQLite schema、gateway.v1 既有必填字段、model-proxy capability/token 持久化格式或既有 sandbox 默认挂载；
- `SandboxSpec.sharedMounts`、`SandboxRecreateRequest.sharedMounts`、Team 消息/任务 `sharedWorkspaces`、`team_send_file.sharedWorkspaceId` 均为可选增量；旧 `/inbox` 文件复制 fallback 继续保留；
- 共享资源依赖 broker shared root（默认 `SHE_HOME/shared`，可用 `SHE_SHARED_ROOT` 覆盖）；
- 跨 Team Agent 级授权当前由操作者通过 `/v1/shared-workspaces/:id/bindings/:agentId` 显式绑定；
- 多 Worker worktree 编排、Task 完成自动解绑与共享文件浏览 UI 不在本版范围；
- 本次发布已完成本地去敏检查：tracked + generated release hygiene 通过；发布说明与产物不含真实凭据、租户 ID 或开发者本地路径。
