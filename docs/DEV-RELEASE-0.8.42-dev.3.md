# SHE dev release 0.8.42-dev.3 / core 0.4.39-dev.3

> Channel: `dev`
> Companion: `0.8.42-dev.3`
> Core: `0.4.39-dev.3`
> 主题：飞书 `/model select` 卡片兼容修复与 Connector 升级后自动重启
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

## 发布内容

本版修复两项升级/交互问题，不修改公开协议 schema、SQLite schema、Broker 或模型代理持久化格式。

### 1. 飞书 `/model select` 不再显示“该消息不支持预览”

根因：

- `/model select` 原先返回 `FormRenderIntent`；
- 飞书 connector 0.27.x 的表单渲染器把 `div`（描述、字段标题）直接放入卡片 JSON 1.0 的 `form` 容器；
- 飞书表单容器不允许直接内嵌 `div`，客户端无法正常渲染该卡片，回退显示“该消息不支持预览”。

修复：

- `/model select` 与 `/model` 状态卡片上的“选择 Team Agent 模型”按钮现在优先使用 `card.outbound` 的两阶段交互卡片按钮：
  - 第一步选择 enabled Team Agent；
  - 第二步选择该 Agent 的默认模型；
  - 卡片支持分页与返回，翻页/返回不会消费 pending token；
  - 只有最终选定模型时才消费 token，并继续执行 actor 绑定、owner 与 Team 成员权限校验。
- 仍仅声明 `form.outbound` 的通道继续走原两阶段表单兼容路径；
- 纯文本通道继续返回 Agent 列表与 `/model <agent-id> <provider/model>` 文字降级指引；
- `/model` 状态卡片按钮同时携带 `interactionId` 与 `value` token，connector 回传任一字段均可继续。

### 2. 升级后自动恢复 Connector 连接

确认原因：

- Companion 重启（包括 App Shell 升级和 launcher 重启）后，原有 companion-managed Connector 子进程不会自动恢复；旧进程还可能残留并占用 status 端口；
- Connector 安装/升级只更新 wrapper 与版本目录，不会重启正在运行的旧进程；
- Core 升级后运行中的 Connector 也可能仍持有旧连接状态。

修复：

- Companion 启动后在 control-plane socket 可达时，自动启动 Registry 中 `enabled=true` 且 `processMode=companion-managed` 的 Connector；
- 启动前仍执行状态端口预检：若旧 companion 遗留的同 Connector 进程占用端口，则回收旧 PID 再启动新进程；
- Core 升级通过健康检查后，自动重启当前运行中的 companion-managed Connector；
- `feishu4dsh` Connector 安装/升级完成后，自动重启当前运行中的 Connector，使子进程切到新 wrapper/版本；
- Companion 正常退出、重启或 App Shell 更新前先停止托管的 Connector 子进程，下一次启动自动拉起；
- 启动前等待 Core 可达，避免 connector 首次握手失败后长期停留在 `unavailable`；若 Companion 启动时 Core 尚未运行，则在用户启动 Core 后补做自动启动；
- 增加并发 start 保护，避免启动同步与 PWA 手动操作重复 spawn；
- 新增 `ConnectorProcessManager.startEnabled()` / `restartRunning()` 与 Companion 启动自动拉起集成测试。

## 预期结果

升级 Companion + Core 并重启后：

- 飞书发送 `/model select` 或点击 `/model` 卡片按钮，会收到可正常渲染的交互卡片，不再出现“该消息不支持预览”；
- 选择 Agent 后显示模型列表；选择模型后该 Agent 新 session 使用新默认模型；
- App Shell、Core 或 feishu4dsh Connector 升级后，无需手工点击“重启 Connector”，运行中的 Connector 会自动用新进程重新连接；
- 原有 `/model`、`/model <agent-id> <provider/model>`、`/model list`、`/model effort` 与旧兼容别名保持可用。

## 验证

```text
pnpm typecheck                           ✓
pnpm test                                ✓ 209 files / 1070 tests
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1258 files scanned
pnpm release:check-versions              ✓ companion=0.8.42-dev.3 core=0.4.39-dev.3
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ control=ok broker=ok
verify-companion-bundle                  ✓ 0.8.42-dev.3
release hygiene (tracked + generated)    ✓
```

## 产物校验值

```text
sha256 core:       c0b399b27f8e51d549ce72bc294b24dba2ef153768677a1fd3c6e4778121e9bd
bytes core:        402353

sha256 companion:  d56777c99ff1270111d676b031e677b71e8e75cad0cec5eccb726842ded233e6
bytes companion:   1929943

sha256 launcher:   03dc906563f40d2823699ac69e28d0df5457d48e063626e2142c1d4b488d5079
bytes launcher:    37662

sha256 companion manifest: 90d6fe66d4146c7d09407f064c3da19c1dc724b2bea1849db92b2511bde40d18
sha256 core manifest:      76248d6e8ac04a5d7dfed3f6619c37c8c848c72aab0b6dc3caee67ed97a7896c
sha256 runtime images:     b46285c18fa4c24635a971dba07d4af1cca26c91ed17d7c30d571e717f3fab06

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261220140013
source commit:     1ef0a90b3ff902ee6c36a7dc068124a039783900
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
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.42-dev.3`（prerelease），上传并覆盖 manifests、core/companion bundle、launcher、`runtime-image-manifest.json`、installers 与 release notes；
- Release asset digest 已复核：companion bundle `d56777c99ff1270111d676b031e677b71e8e75cad0cec5eccb726842ded233e6`（1929943 bytes）、core bundle `c0b399b27f8e51d549ce72bc294b24dba2ef153768677a1fd3c6e4778121e9bd`（402353 bytes）、launcher `03dc906563f40d2823699ac69e28d0df5457d48e063626e2142c1d4b488d5079`（37662 bytes）、两个 manifest 与 runtime image manifest 均与本地 staging 一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.39-dev.3` / `0.8.42-dev.3`，下载的 core/companion bundle 与 launcher SHA-256 均与下方校验值一致；
- GitHub Actions：CI run `50589034839` success、Platform Smoke run `50589034912` success、Pages run `50589034836` success；
- 远端 `main`、`feat/connector-access-simplification` 与 `dev` tag 指向包含本次发布产物的 commit。

## 兼容性

- 不修改 `@she/protocol` / `@she/client` 版本、SQLite schema、Broker、model-proxy capability 与历史 Provider Route 数据；
- 合法 Gateway command / interaction / message 请求保持既有 wire 行为；
- `/she <command>` 继续作为兼容别名解析；旧 `/model agent <agent-id> [...]` 继续兼容；
- Connector Registry 字段、env 文件格式与已安装 Connector 版本保持不变；
- 仅 `companion-managed` Connector 由 Companion 自动启停；`external` Connector 不受影响。

## 已知限制

- `/model select` 的 pending token 仍存在当前 control-plane 进程内存中，TTL 10 分钟、最多 512 条；Core 重启或超时后旧卡片会提示重新发送 `/model select`；
- 飞书 connector 0.27.3 的 `FormRenderIntent` 渲染器仍未修复；SHE 侧通过 `card.outbound` 交互卡片规避，其他仅依赖该 connector 表单路径的功能仍需 connector 侧修复嵌套 `div` 问题；
- 钉钉 connector 0.27.3 仍为纯文本适配，不声明 `card.outbound`；
- Companion 启动时会自动启动 Registry 中 `enabled=true` 的 companion-managed Connector；如不希望某 Connector 自动恢复，应在 Registry 中将其设为 disabled 或 external。
