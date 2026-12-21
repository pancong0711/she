# SHE dev release 0.8.56-dev.1 / core 0.4.53-dev.1

> Channel: `dev`
> Companion: `0.8.56-dev.1`
> Core: `0.4.53-dev.1`
> 主题：修复非 ASCII artifact 文件名下载与 ACP 权限请求事件
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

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

```text
pnpm typecheck                           ✓
pnpm test                                ✓ 214 个测试文件 / 1144 个测试
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1435 files scanned
pnpm release:check-versions              ✓ companion=0.8.56-dev.1 core=0.4.53-dev.1
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.53-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.56-dev.1
release hygiene (tracked + generated)    ✓ 1435 files scanned
```

## 产物校验值

```text
sha256 core:      be51d30e742021c52251b9c59d75d43d29d601073511b350c9df2cd7a8923ea9
bytes core:       425838

sha256 companion: b8eab54ad739e73d9a636a472626c1fc20f1cf9463a172fe8c58c3a6dd86f032
bytes companion:  3190212

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: 6c298a3c8c6e3328239997f8653985f755d497dd469b36cee8b7cf1a8e2c4c25
sha256 core manifest:      38073e4adc247c351517755e8b6c4d4d4dd0a995701d0fc048f21a6a0f05abf5
sha256 runtime images:     b33b101f8ad852c24c5beb29c46adc28efd145ae301e89bd7e5901459acca19f

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261221191332
source commit:     1a7b9ef8b5c5a986ec300dda617ab19fdfb6597c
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

- 本地构建与校验完成：core/companion bundle smoke、companion bundle verify、PWA build 与 release hygiene（1435 files）通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.56-dev.1`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.56-dev.1.md` 与 `DEV-RELEASE.md`；Release asset digest 与本地 staging 一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.53-dev.1` / `0.8.56-dev.1`（buildId `20261221191332`），在线 core/companion bundle 与 launcher SHA-256 均与下方校验值一致；
- GitHub Actions（发布提交 `bd1174f`）：CI run `50789374157` success、Platform Smoke run `50789374026` success、Pages run `50789374268` success；
- 本次发布已完成去敏检查：无真实凭据、租户 ID、附件 ID 或开发者本地路径进入提交、发布说明与发布资产。

## 兼容性

- 不修改 SQLite schema、gateway.v1 既有必填字段、model-proxy capability/token 持久化格式或 feishu4dsh connector `0.29.0` pin；
- artifact 下载保留 ASCII `filename` 并新增 RFC 5987 `filename*` 参数，兼容既有客户端；
- ACP 权限请求事件升级需重启对应 sandbox worker/sidecar 后生效；
- companion `0.8.56-dev.1`、core `0.4.53-dev.1`。

## 已知限制

- 无 artifact TTL/清理、无大文件流式下载；
- 真实 Docker + feishu4dsh 文件发送/群聊审批端到端仍待环境复验。
