# 2026-12-11 代码优化与细节审核（第三轮）

## 范围

继续执行上一轮遗留优先级，本轮完成：

1. worker image Dockerfile/start script 单一来源；
2. PWA layout smoke 使用 mock API 大数据、长 ID 和渲染异常检查；
3. 根据 mock 数据暴露的真实版式问题修复窄屏溢出；
4. 可选 key-route screenshot 捕获，供视觉基线更新和人工复核。

## 1. Worker image 单一模板

新增：

```text
scripts/build-runtime-worker-image.mjs
```

独立 release 脚本不再手写 Dockerfile 和 start script，而是直接复用：

```text
apps/companion/sandbox-agent-image-build.mjs
apps/companion/sandbox-agent-recipes.mjs
```

统一了：

- runtime sidecar 路径；
- start script 名称与内容；
- `SHE_DSH_MAX_CONCURRENT_PROMPTS` / Qwen ACP env；
- install script；
- provenance labels；
- runtime-worker smoke 命令；
- npm registry override。

`build-dsh-worker-image.sh` 和 `build-qwen-code0-worker-image.sh` 已缩减为参数封装。

同时修复旧脚本与 Companion recipe 的实际漂移：

| 项 | 旧独立脚本 | Companion recipe / 新脚本 |
| --- | --- | --- |
| dsh sidecar | `/opt/she/dsh/dsh-sidecar.mjs` | `/opt/she/dsh-acp/dsh-acp-sidecar.mjs` |
| dsh launcher | `she-dsh-start` | `she-dsh-acp-start` |
| dsh 并发 env | 缺失 | `SHE_DSH_MAX_CONCURRENT_PROMPTS=2` |
| 镜像用户 | 创建 UID 1000 agent | 保持 root，兼容只读 rootfs + host home bind mount |

新增测试验证独立构建 helper 生成的 Dockerfile 与 Companion canonical Dockerfile 完全一致。

## 2. PWA mock API 压力门禁

新增：

```text
scripts/pwa-layout-mock-api.mjs
```

layout smoke 默认启用 mock API，覆盖：

- Dashboard / Topics / Tasks / Agents / Teams / Backups / Sandboxes / Gateway / Settings / Setup / Packages 等；
- 超长 ID；
- 无空格长文本；
- 长路径、长错误文本、长 image 名称；
- 长 Team message / audit / workspace / sandbox model-proxy route。

同时增加：

- renderer `Runtime.exceptionThrown` 检查；
- `SHE_PWA_MOCK_API=0` 回退；
- `SHE_PWA_SCREENSHOT_DIR` 可选截图捕获；
- key routes × 5 viewports 截图。

截图只在显式设置目录时生成，不纳入仓库，避免大二进制和跨平台字体噪声。

## 3. mock 数据暴露并修复的版式问题

### 3.1 Teams deferred status 长错误撑宽页面

长 error 文本没有 `overflow-wrap`，在 1440px 下把文档撑到 2178px。

修复：

- 全局 `.small-note` 增加 `overflow-wrap: anywhere`。

### 3.2 Workspace 授权卡窄屏溢出

workspace card/head/meta grid item 保留 intrinsic min-width，320px 视口下越界到 640px。

修复：

- `.workspace-card` / `.workspace-card-head` / `.workspace-meta` 增加 `min-width: 0`；
- label、ID、path、realpath 使用 `overflow-wrap: anywhere`。

### 3.3 长 sandbox route pill 撑宽页面

`.pill` 原本 `white-space: nowrap`，长 model-proxy route ID 把 320px 页面撑到 733px。

修复：

- `.pill` 增加 `max-width: 100%`；
- 允许换行并使用 `overflow-wrap: anywhere`。

### 3.4 clipped-text 检查误报表单控件

`<input>` / `<textarea>` 内部文本滚动是预期行为，不应按普通文本裁切处理。

修复：

- layout smoke 跳过表单控件。

## 4. 验证

```text
tsc -b                              ✓
vitest                              ✓
apps/pwa vue-tsc                    ✓
vite production build               ✓
PWA mock layout smoke               ✓ 120 / 120
renderer runtime exceptions         ✓ 0
standalone worker image helper      ✓
version consistency                 ✓
release hygiene scan                ✓
git diff --check                    ✓
```

## 5. 剩余建议

1. 继续拆分 `GatewayPanel.vue`、`SandboxesPage.vue`、`ChatPage.vue`；
2. 为 screenshot 建立可选 CI artifact diff 流程；
3. 评估 Qwen `daemon-http` 路径的最终维护策略；
4. 抽共享 `PageHeader` / `DataTable` / `FieldGrid`；
5. 增加 PWA query cache / refresh coordinator。
