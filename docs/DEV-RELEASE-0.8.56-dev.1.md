# SHE dev release 0.8.56-dev.1 / core 0.4.53-dev.1

> Channel: `dev`
> Companion: `0.8.56-dev.1`
> Core: `0.4.53-dev.1`
> 主题：修复非 ASCII artifact 文件名下载与 ACP 权限请求事件
> 状态：构建与发布准备中。

## 发布内容

### 1. 修复中文等非 ASCII 文件名 artifact 下载误报

- 现象：Agent 通过 `task_publish_artifact` 发布中文文件名后，connector 下载报
  `SHE artifact ... could not be delivered: artifact file is missing`；
- 根因：control-plane 下载响应把原始非 ASCII 文件名直接写入 `Content-Disposition`，
  Node.js HTTP header 拒绝 U+00FF 以上字符并抛 `ERR_INVALID_CHAR`；原 `try/catch`
  将 header 异常误报为文件不存在；
- 修复：
  - `Content-Disposition` 改为 ASCII fallback `filename` + RFC 5987 `filename*=UTF-8''...`；
  - 仅 `readFile` 失败时返回 `artifact file is missing`；
  - 新增中文文件名 artifact 下载与真实缺文件回归测试。

### 2. ACP 结构化权限请求

- 通用 ACP harness 收到 `session/request_permission` 时输出结构化 `permission-request` 事件，
  不再退化为 `interaction-request`；
- 覆盖 Claude Code、Codex、DSH、Kimi、MCode 等 ACP runtime；
- 统一推断 tool action 种类与 approve/reject/cancel、once/session 选项语义，
  control-plane 可持久化 `approval.requested` 审批卡并回传选择结果。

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
- artifact 下载保留 ASCII `filename` 并新增 RFC 5987 `filename*` 参数，兼容既有客户端；
- ACP 权限请求事件升级需重启对应 sandbox worker/sidecar 后生效；
- companion `0.8.56-dev.1`、core `0.4.53-dev.1`。

## 已知限制

- 无 artifact TTL/清理、无大文件流式下载；
- 真实 Docker + feishu4dsh 文件发送/群聊审批端到端仍待环境复验。
