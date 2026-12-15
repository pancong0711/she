# SHE dev release 0.8.27-dev.1 / core 0.4.24-dev.1

> Channel: `dev`
> Companion: `0.8.27-dev.1`
> Core: `0.4.24-dev.1`
> 主题：dsh 0.3.0-rc.2 升级、dsh-web 下线与 acp-minimal 模式

## 发布内容

本版将 SHE 的 dsh runtime 升级到 `@deepseek-ai/dsh@0.3.0-rc.2`，下线
`dsh-web` / `dsh-web-service`，并完整落地 `acp-minimal`：

- **dsh 0.3.0-rc.2**：dsh recipe 默认版本升级；Node.js 要求
  `^24.22.3 || >=26.13.1`，安装时启用 `engine-strict`；
- **dsh-web 下线**：移除 dsh-web recipe、Web adapter、HTTP runtime 分支、
  PWA 入口与相关第三方声明；保留 legacy dsh headless command runtime；
- **acp-minimal overlay**：模型可见原生工具收敛为持久 bash（Windows 为 pwsh）
  + 宿主自动压缩 + 固定 SHE persona + Team MCP；禁用 fs/search/skill/goal/
  plan/subagent/workflow/todo/web/plugin-manager 等宿主模型面行；
- **独立 minimal 镜像/recipe**：`dsh-acp-minimal` worker 镜像与
  `she-dsh-acp-minimal-start` launcher；推荐顺序
  `opencode → dsh-acp → dsh-acp-minimal → qwen-code-0`；
- **双后端路由**：同一个 dsh ACP sidecar 可同时运行 standard 与 minimal
  Session；模式在 Session 创建时固定，sidecar 重启后按 session store 恢复；
- **模式优先级**：`Session 显式 > Connector 默认 > Agent 默认 > 运行时默认`；
- **入口**：PWA Chat 新建 Session 可覆盖模式；Gateway 面板可设 Connector 默认；
  Agents 诊断面板可设 Agent 默认；Gateway 新增 `/mode [standard|minimal|default]`；
- **诊断**：dsh ACP 诊断新增 `agent-preset` 检查；旧 sidecar 未提供双后端能力时
  明确告警，不静默忽略模式设置；
- **model-proxy**：只写 `headless` / `acp` 两个 dsh profile；acp-minimal 复用
  `profiles/acp/cordis.patch.yml`，真实 API key 仍只留在宿主。

## 预期结果

升级 Companion + Core 并重启后：

- PWA 创建 Sandbox 时可以看到 `dsh-acp-minimal` recipe；
- 新建 dsh ACP Session 可按优先级选择 `standard` / `minimal`，已有 Session 不被
  静默切换；
- Connector 会话可使用 `/mode` 查看当前模式与默认值，owner 可调整 Connector
  新会话默认模式；
- Agents 诊断面板显示 dsh 模式与 `agent-preset` 能力检查；
- dsh-web recipe 不再出现在可选列表中。

## 验证

```text
pnpm typecheck                       ✓
pnpm test                            ✓ 181 files / 889 tests
pnpm notices:check                   ✓
pnpm security:check                  ✓
真实 Docker E2E（双 dsh ACP 镜像）    ✓
  - minimal 原生工具 = ['bash']
  - standard 原生工具 = 23 个
  - 重启前后 mixed-mode 工具面保持一致
  - prompt / Team MCP / cancel / restart-resume 全部通过
```

## 产物校验值

```text
sha256 core:      f2e05bb46def49ab841c8c74342dd72505b2d2fda082a70fa25f5865053c7294
bytes core:       353209

sha256 companion: 8c9930d8bcdca9d39bc9a08e4f48c5e28b37a794b391fed91a9e0ec50690eceb
bytes companion:  1745608

sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes launcher:   36006

buildId:          20261215210522
source commit:    d754348d1536ff6fe0e02ea6d516d3c8804e2b42
```

## 安装与更新

Dev manifests：

```text
https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json
https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json
```

Release URL：

```text
https://github.com/pancong0711/she/releases/tag/dev
```

## 兼容性

- 数据表 schema 未变；
- Connector / Sandbox 配置格式仅新增可选 `agentPreset`；
- `dsh` recipe 默认版本升级到 `0.3.0-rc.2`，保留 `0.2.2-rc.5` 为可选回滚版本；
- `dsh-web` / `dsh-web-service` 已下线，旧 dsh-web sandbox 需重建；
- 本版不改变 Gateway / Agent / Runtime 协议版本号，仅增加可选字段与能力位。

## 发布状态

- GitHub fixed Release `dev` assets 已上传（core / companion / launcher / dev manifests / release note）；
- Pages dev 通道部署成功；
- Pages workflow run：`49547564413`（success）；
- CI workflow run：`49547564771`（success，Node 22 / Node 24）；
- 已在线下载 core / companion / launcher 并复核 SHA-256 与 manifests 一致：
  - `https://pancong0711.github.io/she/dev/companion-release-manifest.json`
  - `https://pancong0711.github.io/she/dev/core-release-manifest.json`
- 远端 `main` 与 `dev` tag 已指向发布记录 commit。
