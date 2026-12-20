# SHE dev release 0.8.48-dev.1 / core 0.4.45-dev.1

> Channel: `dev`
> Companion: `0.8.48-dev.1`
> Core: `0.4.45-dev.1`
> 主题：删除入口 Agent 后的会话恢复与 Sandbox Kimi Code 模型目录修复
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

## 发布内容

本版包含两条修复线：删除当前 `/connect` Agent 后 Feishu/钉钉端无法恢复的问题，以及 Sandbox Kimi Code 在 model-proxy 下的模型发现/Model Access 布局问题。

### 1. 删除入口 Agent 后的会话恢复

- 根因：`/connect` 会在 `conversation_entry_routes` 中记录入口 Agent；删除对应 sandbox 后该路由仍指向已不可用 Agent。此前 `resolveCommandRoute()` 在命令解析前就校验入口 Agent，导致包括 `/connect`、`/help` 在内的所有 Feishu/钉钉命令都失败，形成无法从聊天端恢复的死锁；
- 命令路由解析现在允许当前入口 Agent 不可用，使 `/connect`、`/help`、`/update` 等恢复/管理命令仍可执行；需要活跃 Agent 的命令在各自 handler 内再次校验；
- owner 会话消息在 `/connect` 选中的 Agent 已删除时，会安全回退到 connector 默认入口 Agent，校验 enabled、entry/coordinator 能力以及是否被外部 user 独占绑定；
- 若 connector 默认 Agent 也不可用，返回明确错误：
  `请在 Feishu/钉钉发送 /connect <agent-id> 选择另一个可用 Agent，或在 SHE PWA 恢复该 Agent。`；
- 说明：connector 的 `errorIntent()` 会把所有 SHE 错误统一前缀为 `SHE is unavailable:`，此前容易误判为 SHE 服务不可用；实际是 stale route 冲突。

### 2. Sandbox Kimi Code 模型目录与 model-proxy 配置

- Kimi Code 2.10.1 要求每个 `[models.<alias>]` 表必须声明正整数 `max_context_size`；
- broker 的 Kimi model-proxy writer 在模块化重构后遗漏该字段，真实 `kimi acp` 在 `session/new` 阶段解析模型失败并报 `Authentication required` / `does not resolve to a configured provider`，sidecar `listModels()` 因此为空，最终 `/model select` 显示“没有可用模型”；
- 修复为每个托管模型写入 `max_context_size = 128000`，覆盖单路由、多路由及模型合并场景；
- 同一修复也同步修正 MCode 多路由场景中的 Kimi 模型配置断言。

### 3. Model Access 卡片单列布局

- 已保存 API Key 卡片由自适应多列改为单列 `minmax(0, 1fr)`，并为卡片增加 `min-width: 0`，避免展开模型目录后被挤压、模型 ID/名称无法完整查看；
- 新增 PWA 布局守卫测试，防止恢复为多列布局。

## 验证

```text
pnpm typecheck                           ✓
pnpm test                                ✓ 211 个测试文件 / 1097 个测试
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1271 tracked files
pnpm release:check-versions              ✓ companion=0.8.48-dev.1 core=0.4.45-dev.1
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.45-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.48-dev.1
release hygiene (tracked + generated)    ✓ 1405 files scanned
```

## 产物校验值

```text
sha256 core:      624439bb7d8a94e886b94e718cb0433b4c4ab19a1025c805c034ef87374bf3ca
bytes core:        416205

sha256 companion: 1070f2cd66b42c21e0306fb7abe109e6c37d86265eb38bdc9234e1369e19335c
bytes companion:   1932525

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:    37987

sha256 companion manifest: 6a7a2876a1a120ef9c793e92bc9f5d822d289a6a7ca168168a9fb246821b7945
sha256 core manifest:      1bd8be56b441fb8577c1b6ef1ce347e35b66b790e4166165fc2eca34935986f1
sha256 runtime images:      8370a1918314ea612baac1c45389bd31c2c6e2c6917c949135d36248e03ebc90

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261220235316
source commit:     ac1b43856de06373859b5309c289010bbf13e371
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
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.48-dev.1`（prerelease），上传并覆盖 manifests、core/companion bundle、launcher、`runtime-image-manifest.json`、installers 与 release notes；
- Release asset digest 已复核：companion bundle `1070f2cd66b42c21e0306fb7abe109e6c37d86265eb38bdc9234e1369e19335c`（1932525 bytes）、core bundle `624439bb7d8a94e886b94e718cb0433b4c4ab19a1025c805c034ef87374bf3ca`（416205 bytes）、launcher `7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997`（37987 bytes）、两个 manifest 与 runtime image manifest 均与本地 staging 一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.45-dev.1` / `0.8.48-dev.1`，在线下载的 core/companion bundle 与 launcher SHA-256 均与下方校验值一致；
- GitHub Actions：CI run `50647880578` success、Platform Smoke run `50647880525` success、Pages run `50647880534` success；
- 远端 `main`、`feat/connector-access-simplification` 与 `dev` tag 指向包含本次发布产物的 commit。

## 兼容性

- 不修改 SQLite schema、`@she/protocol` / `@she/client` 既有字段与 model-proxy capability/token 协议；
- 删除入口 Agent 的恢复逻辑仅在 owner 会话中回退到 connector 默认入口 Agent；外部 user 的 exclusive 绑定仍 fail-closed；
- 已存在的旧 sandbox 的 Kimi `config.toml` 不会因升级自动重写；若仍缺少 `max_context_size`，需要重建 sandbox 或重新触发 model-proxy 配置写入；
- connector 固定版本仍为 `0.27.3`，入站文件仍需 connector 升级后才会端到端进入 SHE；
- 本版同时更新 companion `0.8.48-dev.1` 与 core `0.4.45-dev.1`。

## 已知限制

- 旧版 `0.8.47-dev.1` 仍存在删除 `/connect` Agent 后 Feishu 命令死锁问题；需要升级到本版后 `/connect` 才能从聊天端恢复；
- 旧 Kimi sandbox 不自动重写 `config.toml`；
- Mailbox 命令仍为只读查看；Coordinator 主动向 owner 推送简报/投递原件仍属于后续 OwnerNotice 能力。
