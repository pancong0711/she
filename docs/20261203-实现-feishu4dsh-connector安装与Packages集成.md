# 实现：feishu4dsh Connector 安装按钮与 Packages 集成

> 日期：2026-12-03 ｜ 状态：已实现；Packages 一键安装入口与安装后状态刷新已接入

## 1. 目标

用户不再需要手工执行 npm 安装 feishu4dsh standalone connector。
在 PWA Gateway 页面可以：

1. 检查 `feishu4dsh-gateway` 是否已安装；
2. 一键安装/更新固定版本 `feishu4dsh` connector；
3. 查看安装日志；
4. 安装完成后在 Packages 页面看到已安装版本。

SHE 仍不读取、不保存 Feishu App Secret。

## 2. 安装方式

当前固定版本：

```text
feishu4dsh 0.26.0
connector release: connector-v0.26.0
```

PWA 启动 companion job：

```text
feishu4dsh-connector-install
```

feishu4dsh 不在 npm registry 发布，connector 以 GitHub Release 资产分发。Companion 先下载并校验固定资产：

```text
feishu4dsh-0.26.0.tgz
sha256 8b6145500c2613b585454216bc35e6c310aa5fcdada2b5a2119552cfb838e72c

she-client-0.1.3.tgz（v0.1.3-packages.1）
sha256 6cf01e920763bf07f31aa2b67aece00d594365ab41430c65b4887d2cc075134e

she-protocol-0.1.2.tgz（v0.1.2-packages.1）
sha256 b698b6d2c887d372533c10d2752f1b2aed684ef281d8b7ed1a89c45e9251babe
```

然后执行：

```text
npm install --global \
  --prefix <SHE_HOME>/tools/feishu4dsh/0.26.0 \
  --no-fund --no-audit --loglevel=warn \
  --omit=optional --ignore-scripts \
  --registry=<SHE_NPM_REGISTRY 或 npmmirror> \
  <verified she-client tgz> \
  <verified she-protocol tgz> \
  <verified feishu4dsh tgz> \
  dingtalk-stream@2.1.6-beta.1
```

`@she/client`、`@she/protocol` 与 connector 同版本锁定；`dingtalk-stream`
是钉钉 connector 所需的固定 npm 依赖。安装完成后执行
`feishu4dsh-gateway --version`，版本必须与固定 release 一致。

然后在用户级 bin 目录创建：

```text
<companionBinDir>/feishu4dsh-gateway
```

该包装器调用已安装包内的：

```text
<prefix>/lib/node_modules/feishu4dsh/lib/gateway/main.js
```

因此 connector process manager 可以直接通过 PATH 找到：

```text
feishu4dsh-gateway
```

## 3. Gateway 页面

Gateway → Connector 实例增加：

```text
feishu4dsh-gateway: installed 0.26.0 / not installed
install root
安装/更新 feishu4dsh Connector
安装日志
```

安装完成后：

- `feishu4dshConnector.installed = true`；
- `version` 来自 `feishu4dsh-gateway --version`；
- 可以在 Connector Registry 中注册 `processMode=companion-managed`；
- 填写 envFile 后由 PWA 启停 connector。

## 4. Packages 页面

`/api/packages` 增加：

```text
id: feishu4dsh-connector
name: feishu4dsh Standalone Connector
kind: component
management: companion-process
requiredFor: Feishu/Lark connector, Secretary routing
```

Packages 页面会显示：

- installed version；
- state: installed / not-installed；
- 安装说明；
- PWA 一键安装提示。


## 安装版本与性能策略

- 默认安装版本是 `LATEST_FEISHU4DSH_CONNECTOR_VERSION`，当前为 `0.26.0`；
- `latest` 是 SHE 已验证版本别名，不允许运行时解析上游 mutable tag；
- 新版接入必须先固定 tarball URL 与 SHA-256，并完成协议/安装/健康检查；
- 同版本 gateway 已可运行时跳过下载与 npm install；
- release 资产缓存在 `$SHE_HOME/tools/feishu4dsh/.cache/<version>/`；
- npm 缓存持久化在 `$SHE_HOME/tools/feishu4dsh/.npm-cache/`；
- 多个资产并行下载，下载完成后逐个校验 SHA-256；
- companion bundle 内置当前离线安装所需的最新已验证 connector 资产，首次安装不再依赖 GitHub/Pages 下载；
- 未内置的历史版本优先使用 SHE Pages 镜像 `https://pancong0711.github.io/she/connectors/<version>/<file>`，GitHub Release 为 fallback；
- Pages workflow 通过 `scripts/stage-connector-assets.mjs` staging allowlist 中的 connector 资产；
- `build-companion-bundle.sh` 默认把 latest connector 资产复制到 `apps/companion/connector-assets/<version>/`。

## 5. 安全边界

- 安装 job 不读取 env 文件；
- 不写入 App ID/Secret；
- 不把 Secret 返回 PWA；
- connector / `@she/client` / `@she/protocol` 只接受代码内固定 release 资产；
- 三个 tgz 下载后均校验 SHA-256，任一不匹配即终止；
- 不接受任意 URL 或任意版本；未知版本直接报错；
- npm 安装只使用已校验的本地 tgz，并固定 `dingtalk-stream` 版本；
- npm registry 只用于固定 npm 依赖，使用 `SHE_NPM_REGISTRY` 或默认国内镜像；
- 安装日志经过现有 job 日志链路；
- connector 启动仍然只读取自己的 0600 env。

## 6. 代码路径

```text
apps/companion/feishu4dsh-connector-release.mjs
  - 固定 release 资产清单与 SHA-256
  - resolveFeishu4dshConnectorRelease()
  - verifyFeishu4dshConnectorAsset()

apps/companion/server.mjs
  - feishu4dshConnectorStatus()
  - downloadFeishu4dshConnectorRelease()
  - executeFeishu4dshConnectorInstall()
  - JOB_KINDS: feishu4dsh-connector-install
  - GET /api/feishu4dsh/connector
  - /api/packages 增加 connector item

apps/pwa/src/api/companion.ts
  - Feishu4dshConnectorStatus
  - loadFeishu4dshConnectorStatus()
  - installFeishu4dshConnector()

apps/pwa/src/components/GatewayPanel.vue
  - 安装/更新按钮
  - 安装日志
  - 已安装版本展示
```

## 7. 验收

- [ ] PWA 显示 feishu4dsh connector not installed；
- [ ] 点击安装后 job 成功，三个 release 资产 SHA-256 校验通过；
- [ ] `feishu4dsh-gateway --version` 返回 0.26.0，且 @she/client、@she/protocol、dingtalk-stream 可解析；
- [ ] Connector Registry 可以启动 connector；
- [x] Packages 页面显示 feishu4dsh connector installed version；
- [x] Packages 页面提供一键安装/更新按钮，安装结束后自动刷新状态；
- [ ] 日志中无 secret；
- [ ] 安装/更新不修改 env 文件。
