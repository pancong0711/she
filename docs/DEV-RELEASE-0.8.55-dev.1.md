# SHE dev release 0.8.55-dev.1 / core 0.4.52-dev.1

> Channel: `dev`
> Companion: `0.8.55-dev.1`
> Core: `0.4.52-dev.1`
> 主题：Agent→用户文件出站与 connector-scoped artifact 下载
> 状态：构建与发布准备中。

## 发布内容

本版打通 sandbox Agent 向当前任务用户回传文件的受控链路：

1. Agent 只写自己的 `/outbox` 并调用 `task_publish_artifact`；
2. broker 校验并导出文件，control-plane 登记为 task artifact 并发出 `artifact.created`；
3. connector 通过按 task/topic 授权的 artifact 下载接口拉取 bytes，再按自身 `file.outbound` 能力与平台文件审批策略发送；
4. Agent 不接触平台凭据、reply target 或用户身份，接收人由 task/conversation 路由隐式决定。

### 主要变更

- 新增 `task_publish_artifact` host tool、broker `outbox-exports`、`TaskArtifactService` 与 `SHE_ARTIFACT_FILES_ROOT`；
- `artifact.created` 增加可选 `sha256`/`mediaType`，artifact 下载按扩展名设置 `content-type`；
- connector scoped token 可按授权访问 `/v1/artifacts` 与 `/v1/artifacts/:id/download`，未授权/跨 connector 仍返回 `forbidden`；
- 新增文档 `docs/20261221-实现-Agent用户文件出站.md`。

## 验证

待构建完成后补充。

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

## 发布状态

- 构建与发布准备中。

## 兼容性

- 不修改 SQLite schema、gateway.v1 既有必填字段、model-proxy capability/token 持久化格式或 feishu4dsh connector `0.29.0` pin；
- companion `0.8.55-dev.1`、core `0.4.52-dev.1`；
- 新增 `task_publish_artifact` 需要重建/重启对应 sandbox worker 镜像或 sidecar 后才会暴露；
- User→Worker→Coordinator→User 频道回写仍为后续项。

## 已知限制

- `task_publish_artifact` 当前通过 host-mediated MCP tool 暴露，受 sandbox `teamToolsPolicy != none` 约束（sandbox 默认 `worker`）；
- 无 artifact TTL/清理、无大文件流式下载；
- 真实 Docker + feishu4dsh 文件发送/群聊审批端到端仍待环境复验。
