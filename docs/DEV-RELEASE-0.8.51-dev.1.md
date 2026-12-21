# SHE dev release 0.8.51-dev.1 / core 0.4.48-dev.1

> Channel: `dev`
> Companion: `0.8.51-dev.1`
> Core: `0.4.48-dev.1`
> 主题：入站附件发布收口 + Core 重启存活修复 + Codex BYOK 模型目录修复
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

## 发布内容

本版完成 feishu4dsh 入站附件链路的 SHE 侧与发布收口，并修复 App Shell 更新时 Core 被 companion 管道带停、Codex BYOK 模型目录缓存过期以及 Agent 别名可见性问题。

### 1. 入站附件发布收口（`v0.1.5-packages.1` + connector `0.29.0`）

- SHE public packages `v0.1.5-packages.1` 已发布：
  - `@she/client 0.1.5`：`uploadAttachment()`（`POST /v1/attachments`）、Broker inbox staging 与最新管理 API；
  - `@she/protocol 0.1.3`（新 immutable tarball）：`AgentInstanceView.alias`、附件上传结果、备份与模型目录契约；
  - `@she/gateway-sdk 0.1.3`：普通 `message`（含附件）转发与事件泵游标/重连增强。
- 发布 SHA-256：
  - `she-client-0.1.5.tgz`：`97cb01b2d0b1311f7d585b0ab60296ebca65978b020f747b0397af2f3e94298b`；
  - `she-protocol-0.1.3.tgz`：`34a4130c71b01708085907a53db5e548c2305933310aaf27c28723b1ea57418e`；
  - `she-gateway-sdk-0.1.3.tgz`：`cb44958a57f9d5b38a58b25a3e7da38f35def3685b84eec91b9527f5dfd525ea`。
- feishu4dsh `connector-v0.29.0` 已发布，资产 `feishu4dsh-0.29.0.tgz`（SHA-256 `de307c4a3589b9fdd7182faf202ff04ae294a980a6300cc8aeb42d014974d607`）、
  `SHA256SUMS-feishu4dsh-0.29.0.txt` 与 `compatibility-0.29.0.json` 可从 GitHub Release 获取。
- SHE companion 新增 connector `0.29.0` immutable pin，同时固定 `@she/client 0.1.5` 与 `@she/protocol 0.1.3`；
  companion bundle 内嵌连接器资产并逐个校验 SHA-256。
- SHE 内部投递断点修复：
  - `@she/gateway-sdk` bridge 把普通 `message` 事件（含 `attachments`）透传到 `SheClient.message()`；
  - `/submit` fallback TaskService 路径保留命令附件引用；
  - broker 对 `/v1/sandboxes/:name/inbox-files` 使用独立 base64 请求体预算，避免大附件在物化阶段被默认 20 MiB 上限误拒；
  - 新增 connector scoped token 上传附件并在 `/v1/messages` 引用的回归测试。

### 2. Core 在 companion 重启后继续存活（App Shell 更新修复）

- Core stdout/stderr 改为写入持久日志文件（默认 `$SHE_STATE_HOME/core/core.log`，可用 `SHE_CORE_LOG_FILE` 覆盖）；
- POSIX 下 Core 以独立进程组启动，不再绑定 companion 拥有的管道；companion 因 App Shell 更新退出时 Core 继续运行；
- companion 启动时若已安装 Core 但 control/broker 不可达，会自动拉起 Core 并等待健康检查，然后恢复 companion-managed connector；
- `coreStatus` 从持久日志尾部返回最近日志，并正确标记外部存活 Core；Core 更新健康检查失败回滚前会输出日志尾部；
- 新增 fake Core 生命周期回归测试，覆盖 companion 被杀后 Core 存活、第二 companion 识别 external Core 且不重复启动。

### 3. Codex ACP OpenCode Zen BYOK 模型目录修复

- `CodexAcpBackend` 在 `health` / `listModels` / `createSession` / `resumeSession` / `prompt` 前检测
  `config.toml` 与 `she-model-catalog.json` 内容指纹；Route 模型目录更新后，在无活跃 prompt 时自动重启 ACP bridge 重读配置；
- `selectAcpModelChoice` 增加原始 choice value 精确匹配兜底，避免 `she-proxy/<model>` 因 provider 归一化无法命中；
- Model Access 的 OpenCode Zen 预设补充 `openai-responses`，Codex 可直接创建 Responses BYOK Route；
- host model-proxy 测试确认请求按 Route `upstreamBaseUrl` 转发到 OpenCode Zen，真实 URL 与 API Key 不进入 sandbox。

### 4. Agent 别名展示与作用域

- `AgentInstanceView` 增加 owner-managed `alias`，PWA Agent 列表与选择器展示别名；
- `/agent alias` 列表按当前 connector 可见的 TeamGroup 成员过滤，未加入 TeamGroup 的 Agent 别名不会泄漏。

## 验证

```text
pnpm typecheck                           ✓
pnpm test                                ✓ 212 个测试文件 / 1114 个测试
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1281 files scanned
pnpm release:check-versions              ✓ companion=0.8.51-dev.1 core=0.4.48-dev.1
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.48-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.51-dev.1
companion connector asset SHA verify     ✓ 0.29.0 / client 0.1.5 / protocol 0.1.3
release hygiene (tracked + generated)    ✓
core bundle clean install smoke          ✓ 0.4.48-dev.1
companion bundle clean install smoke     ✓ 0.8.51-dev.1
npm clean-prefix connector install smoke ✓ connector=0.29.0 client=0.1.5 protocol=0.1.3 uploadAttachment=true
online Packages/Connector assets         ✓ SHA-256 与本地 staging 一致
```

## 产物校验值

```text
sha256 core:     032c481a2791e70dbea77d10dc2084f8a9c15e702086b0812927b94869efcb39
bytes core:       418546

sha256 companion: 019daa9d89f3c3a0907cfd3f4e0357405ff9230d10cff6de1a3afcb848c5d1ec
bytes companion:  3180585

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: 15b6d33aa275ad344cdc25b82ccb7956820f8a90fc42e5cb2a4ef6ddcc022be7
sha256 core manifest:      fa6a8b3fb61f492151263459fede12dd0f9a7126b895b9300e9d59a585aca74a
sha256 runtime images:     5fd5aeb4718bc9caa518eac56b7ef128dc947204aebec4503359a0186c0c61d6

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261221102720
source commit:     ebceb8b309397aee81aec8cf1fa474aa07fe945f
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

- 本地产物已构建并完成 core bundle smoke、companion bundle 校验、PWA build 与 release hygiene 扫描；
- `v0.1.5-packages.1` 已创建 GitHub Release，上传 `she-client-0.1.5.tgz`、`she-protocol-0.1.3.tgz`、`she-gateway-sdk-0.1.3.tgz` 与 `SHA256SUMS`，在线下载 SHA-256 复核一致；
- `connector-v0.29.0` 已创建 GitHub Release，上传 `feishu4dsh-0.29.0.tgz`、`SHA256SUMS-feishu4dsh-0.29.0.txt` 与 `compatibility-0.29.0.json`，connector 包 SHA-256 为 `de307c4a3589b9fdd7182faf202ff04ae294a980a6300cc8aeb42d014974d607`；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.51-dev.1`（prerelease），上传并覆盖 manifests、core/companion bundle、launcher、`runtime-image-manifest.json`、installers 与 `DEV-RELEASE-0.8.51-dev.1.md`；Release asset digest 与本地 staging 一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.48-dev.1` / `0.8.51-dev.1`，在线下载的 core/companion bundle 与 launcher SHA-256 均与下方校验值一致；`/connectors/0.29.0/` 镜像资产 SHA-256 与 pin 一致；
- clean-prefix 安装验收通过：core bundle `0.4.48-dev.1`、companion bundle `0.8.51-dev.1`、npm 全局布局 connector `0.29.0` + `@she/client 0.1.5` + `@she/protocol 0.1.3`，`SheClient.prototype.uploadAttachment` 存在；两个 gateway `--version` 均输出 `0.29.0`；
- GitHub Actions：CI run `50714658218` success、Platform Smoke run `50714658237` success、Pages run `50714658255` success；
- 远端 `main` 与 `dev` tag 指向包含本次发布产物的 commit。

## 兼容性

- 不修改 SQLite schema、gateway.v1 既有必填字段或 model-proxy capability/token 持久化格式；
- `@she/protocol` 版本保持 `0.1.3`，但 `v0.1.5-packages.1` 是新的 immutable tarball，下游必须使用新 SHA-256；
- companion 固定 connector `0.29.0`；旧 connector 继续可通过历史 pinned 版本安装，但入站附件端到端需要 0.29.0；
- 本版同时更新 companion `0.8.51-dev.1` 与 core `0.4.48-dev.1`。

## 已知限制

- 钉钉入站附件的真实企业租户回调 `content` 字段形状、机器人 `messageFiles/download` 权限与实际下载域名仍需真机联调；
- 飞书/钉钉 zip、图片、超限、失败提示及沙箱 `/inbox/attachments/<taskId>/` 真机验收仍需在真实租户环境完成；
- `$SHE_HOME/state/attachments/` 尚无 TTL/配额清理；多附件上传中途失败可能遗留无引用字节（不会提交半截消息）；
- runtime image manifest 反映构建机本地镜像状态，缺失镜像不影响 core/companion 发布产物本身。
