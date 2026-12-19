# SHE dev release 0.8.40-dev.1 / core 0.4.37-dev.1

> Channel: `dev`
> Companion: `0.8.40-dev.1`
> Core: `0.4.37-dev.1`
> 主题：安全审计修复、Model Proxy 加固与 PWA 可读性优化
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道已更新并完成在线 manifest SHA-256 与产物 content-length 复核。

## 发布内容

本版是一次安全与可用性收敛：修复 Core 更新来源校验、Model Proxy IPv4-mapped IPv6 SSRF 绕过、
Secret 轮换清空 Provider Route 元数据等问题，并集中修复 PWA 结构、按键语义、帮助说明和页面行显示。
不新增协议字段；历史 Provider Route、capability、credential、Sandbox 与本地数据保持兼容。

### 1. 发布与更新链路安全加固

- Core 更新增加 release manifest / bundle URL 白名单：
  - 仅允许 SHE Pages 通道、SHE GitHub Release 与 loopback 预览；
  - 浏览器 API 传入的 `file://` manifest 被拒绝；
  - 仅显式配置的 `SHE_CORE_MANIFEST_URL` 按 trusted 来源处理；
- companion 更新、core 更新与 launcher 统一使用发布资产 URL 校验，拒绝远程 manifest 引用任意外部主机或本地文件；
- `install-core-bundle.sh`、`install-companion.sh`、`install-companion.ps1` 校验 bundle `VERSION` 合法字符；
- 安装脚本使用安全 `printf` 参数写入 `state.json`，避免未转义 heredoc 的 Shell 展开/路径穿越风险。

### 2. Model Proxy SSRF 策略修复

- 修复 IPv4-mapped IPv6 绕过私网/回环/元数据策略的问题，覆盖：
  - `::ffff:127.0.0.1`、`::ffff:10.0.0.1`、`::ffff:169.254.169.254` 等 IPv4-mapped 地址；
  - `fc00::/7` 唯一本地地址、`fe80::/10` 链路本地地址、`ff00::/8` 组播地址；
  - 元数据地址在 canonical IPv6 形式下同样按 blocked 处理。

### 3. Credential / Provider Route 数据安全

- 修复更新 API Key Secret 时未传 `modelRoute` 会清空 Base URL、接口协议、认证模式、模型目录与 label 的问题；
- “更新 Secret”现在只替换密钥，Provider Route 元数据保持不变；可通过 PATCH 显式清空或替换；
- PWA Settings 阻止重复 Credential ID 静默覆盖已有 Provider Route；
- PWA 配对令牌优先使用 `#pairingToken=<token>` 片段形式（不进入 HTTP 访问日志），仍兼容旧 query 形式，并在读取后立即从地址栏移除。

### 4. PWA 结构、按键与页面可读性

- 修复 `TasksPage.vue` 的 `<style scoped>` 被错误嵌套在 `<template>` 内的问题；
- 修复 Chat “Ctrl/Cmd + Enter”提示与实现不一致，补齐 macOS Cmd+Enter；
- Model Access：
  - 删除按钮不再在存在分配时永久禁用，由实际运行状态校验决定先解绑或阻止；
  - sandbox 分配计数改为按唯一 sandbox 计算；
  - 本地 Route 校验失败时不再继续刷新模型；
  - 模型目录改为可换行网格行，移动端自动降为两列；
- Sandboxes：
  - 移除重复的“查看容器日志”按钮；
  - 操作错误不再一律显示为 broker 离线；
  - 创建按钮不再被长 pull 状态撑开；
  - 修正 runtime-worker 文案与按钮中英文混用；
- Schedule：修复未定义的 error/success 样式，补齐运行详情网格与标题布局，统一按钮和表头文案；
- Settings：移除 App 外层与 Settings 内层重复卡片嵌套；
- Packages：安装 Core 改为遵循 Install & Doctor 选择的 stable/dev 通道；
- 全局补齐 `.warn-text`、`.pill.ok/.fail/.pill-muted`、`.wide-label`、`.readiness-check`、`.job-log`、`.gateway-form` 等共享样式；
- 表格增加最小宽度与表头不换行，窄屏通过容器横向滚动避免列被压成逐字换行；
- Help：PWA 版本动态读取，修正 Companion 自更新、Sandbox Agent recipe、Chat/Worker 过时说明，新增 Model Access、配对令牌与模型刷新排障说明。

### 5. 回归测试

- 新增 Model Proxy IPv4-mapped IPv6 私网/元数据拦截测试；
- 新增 companion credential secret 轮换保留 Provider Route/label 测试；
- 新增 core manifest URL / release asset URL 白名单测试；
- 新增 PWA SFC 结构、共享可读性样式与 Ctrl/Cmd+Enter 静态守卫测试。

## 预期结果

升级 Companion + Core 并重启后：

- 非受支持来源的 Core manifest / bundle 更新请求会被拒绝；显式 `SHE_CORE_MANIFEST_URL` 仍可用；
- Model Proxy 对 IPv4-mapped IPv6 私网/元数据地址 fail-closed；
- Model Access “更新 Secret”不再丢失 Provider Route 与模型目录；
- PWA 不再出现 Tasks 页面样式块错误、Sandboxes 重复按钮、Chat Cmd+Enter 失效、帮助说明过时等问题；
- 历史 Provider Route、capability、credential、Sandbox 配置与模型选择保持兼容。

## 验证

```text
pnpm build                               ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 207 files / 1059 tests
pnpm --filter @she/pwa build             ✓
pnpm launcher:build                      ✓
pnpm notices:check                       ✓
pnpm security:check                      ✓
pnpm e2e:model-proxy                     ✓ capability rotate/recover/assign, detach/reattach, JSONC merge, convert, recreate
pnpm release:check-versions              ✓
build-dev-release.sh artifacts/dev       ✓ core smoke + companion bundle + PWA build + release hygiene
```

## 产物校验值

```text
sha256 core:       c18b8dc0a656fe1480db28b59d2ddbda9fcd32f979b40081d6414fbc37edbdb6
bytes core:        394037

sha256 companion:  d6bc4a223abea79fed10c81bb70843feb5c67b1cf5fa006ab189a622bff20992
bytes companion:   1920554

sha256 launcher:   03dc906563f40d2823699ac69e28d0df5457d48e063626e2142c1d4b488d5079
bytes launcher:    37662

buildId:           20261219171516
source commit:     d64678ac889e038143cb7384ef7a8781fa96fd83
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

- GitHub fixed Release `dev` 的 10 个资产已上传并覆盖最新 manifests、core/companion bundle、launcher、
  `runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.40-dev.1.md` 与 `DEV-RELEASE.md`；
  Release 标题与正文已更新为 `SHE dev 0.8.40-dev.1`，保持 prerelease；
- Pages dev 通道部署成功（workflow run `50469853375`，source commit `68026c5`）；在线 manifest 与本地
  `sha256` 完全一致，core/companion bundle 与 launcher HTTP 200 且 content-length/内容一致；
- CI workflow run `50469853337`：success（Node 22 / Node 24）；
- Platform Smoke workflow run `50469853333`：success（`windows-latest` / `macos-latest`）；
- 已从 GitHub Release 重新下载全部 10 个资产并与本地 staging 文件逐一比对 SHA-256，全部匹配；
- 发布前 release hygiene（含 tracked、生成 bundle、manifest、文档）扫描 1391 个文件通过，未包含真实凭据或本机绝对路径；
- 线上 SHA-256：
  - companion bundle `d6bc4a223abea79fed10c81bb70843feb5c67b1cf5fa006ab189a622bff20992`（1920554 bytes）
  - core bundle `c18b8dc0a656fe1480db28b59d2ddbda9fcd32f979b40081d6414fbc37edbdb6`（394037 bytes）
  - launcher `03dc906563f40d2823699ac69e28d0df5457d48e063626e2142c1d4b488d5079`（37662 bytes）
  - companion manifest `92b1d637673be1c0afbe5fc2a24a831bb76649bde07fbacf46e6ab49eef44894`（1201 bytes）
  - core manifest `e8e1653756a3473a6f10e9c0afc9a66360256384ab05122d15f67834b277787f`（773 bytes）
  - runtime image manifest `d9881d0f51afa2828306cc855f16ea9d12fa5c2d701f1f2dfb62f5ceabf431c2`（8585 bytes）
- 远端 `main`、`feat/connector-access-simplification` 与 `dev` tag 指向最终发布验证 commit。

## 兼容性

- 兼容 Companion `0.8.39-dev.1` / Core `0.4.36-dev.1` 的 state、config、credential 与 sandbox registry；
- 不修改 `apiProtocols` / `authMode` / model-proxy capability 持久化格式；
- 不修改 broker spec、Agent runtime、Team 与 Gateway 数据契约；
- Core 更新 manifest 来源改为 fail-closed：非受支持 Release 来源需通过 `SHE_CORE_MANIFEST_URL` 显式配置；
- PWA 旧 `?pairingToken=` 链接仍兼容，但推荐 `#pairingToken=` 片段；
- 历史无协议 Route 继续按旧 OpenAI 风格刷新与运行。

## 已知限制

- 本机真实浏览器布局 smoke 仍需在具备 Chrome 的环境执行；本轮通过 SFC 结构检查、静态布局守卫、PWA build 与单测验证；
- 真实 Anthropic / OpenAI / GLM / OpenCode 生产账号验收仍需用户侧完成；
- PWA 配对令牌 localStorage 仍受整个 GitHub Pages origin 共享；高安全场景建议独立域名；
- Model Proxy DNS rebinding 防护仍建议在生产侧结合上游 host allowlist / 固定解析结果；
- `pnpm e2e:runtime-sidecars` 全矩阵仍依赖本机 qoder 镜像与各 runtime/provider auth。
