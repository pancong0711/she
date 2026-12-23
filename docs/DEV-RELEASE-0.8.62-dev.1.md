# SHE dev release 0.8.62-dev.1 / core 0.4.59-dev.1

> Channel: `dev`
> Companion: `0.8.62-dev.1`
> Core: `0.4.59-dev.1`
> 主题：共享文件夹路径解析、PWA 多选授权与 Sandbox-Agent 工作区权限对齐
> 状态：准备发布。

## 发布内容

### 1. 共享文件夹真实挂载路径解析

- Team context 构建时读取 broker 权威 shared-workspace 视图，解析每个 Agent 实际挂载的 `/shared/<resourceId>`，不再用 `agentId` 哈希路径猜测。
- Coordinator 的自身目录、成员列表中的 Worker 目录、Worker 看到的 Coordinator 目录与任务目录统一基于实际挂载路径生成。
- 实际共享目录为只读绑定时，prompt 会输出只读提示，避免误报 `(read-write)`。
- 已有共享文件夹和文件不需要重建或迁移；只有后续修改挂载权限时才按需重建 sandbox 容器，共享目录本身保持不动。

### 2. PWA 共享工作区授权交互

- 共享区绑定 Agent 改为复选框多选：ro 可同时选择多个 Agent，rw 按 broker 单 writer 约束限制为一个。
- personal folder 的 share2x 只读共享支持一次选择多个目标 Agent，部分失败时保留成功结果并展示失败原因。
- Team 同步入口明确为一键准备/复用全部 Agent 个人共享区：本人 rw，Team 其他成员（含当前 Coordinator）ro；重复执行幂等，不删除、不重建已有目录和文件。

### 3. Sandbox-Agent 内部权限对齐

- DSH ACP overlay 的 `additionalWritableRoots` 增加 `/shared`（保留 `/outbox`）；DSH worker 镜像预建 `/shared`，避免无共享挂载时校验失败；legacy headless command runtime 通过 `--add-dir` 仅追加实际 rw 挂载的共享路径。
- OpenCode 在 `external_directory` 全局 deny 之后显式允许 `/shared`、`/outbox`、`/inbox` 的文件工具访问，其他容器外部路径继续拒绝。
- Claude Code、Codex、Kimi、Qwen、MCode 的 ACP backend 新增 workspace additional-directories 支持：Session 创建/恢复时自动下发容器内实际存在的 `/shared`、`/outbox`、`/inbox`。
- 容器只读 rootfs、capability drop、no-new-privileges 与 Docker ro 挂载保持不变；Agent harness 的内部放行不绕过挂载级只读约束。

### 4. 文档

- `docs/SANDBOX-BROKER.md` 增加 Sandbox-Agent 内部权限约定。
- `docs/OPENCODE-ADAPTER.md` 更新 `external_directory` 放行说明。

## 验证

```text
待执行
```

## 产物校验值

```text
待构建后写入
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

## 兼容性与已知限制

- 不新增 SQLite schema 或协议破坏性变更；已有共享文件夹、绑定和文件保持不变。
- DSH 与 ACP sidecar 的权限相关修复打包在 worker 镜像内，需重建对应 worker 镜像并重建 sandbox 后生效。
- Codex 保持内置 Auto review/Guardian 与 `review_model`；其他 runtime 的 LLM/分类器自动审查能力不同，SHE 不默认强制开启。
- ro 共享目录仍由 Docker 内核挂载强制只读，Agent 不能写其他成员或只读共享区。
