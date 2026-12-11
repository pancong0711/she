# PWA 页面版式与全局结构审核（2026-12-11）

> 范围：`apps/pwa` 全部路由/页面/组件、全局 CSS、导航与 hash route；同时从全局结构检查 apps/packages 的功能与代码重叠。
> 方法：静态模板/CSS 审查 + headless Chrome DOM 几何检查 + 单元测试 + production PWA build。

## 1. 结论

本轮发现并修复了 6 类会影响页面显示或结构一致性的问题：

1. Workspaces 页面存在未闭合的 Vue 插值，页面直接显示 `{(...)} read-only` 长文本并撑破移动端；
2. `tasks` / `events` 不在合法路由表中，任务深链刷新后会被重置到 Dashboard，页面标题可能为空；
3. 多处表格缺少横向滚动容器，窄屏可能撑破页面；
4. 多个页面使用了未定义的 `--border`、`--muted`、`--accent`、`--surface-*` CSS 变量，导致边框/文字颜色缺失；
5. 移动端 sidebar/nav 的自动最小宽度把整页撑宽；
6. 两个依赖固定 px 的 grant 双栏布局以及 Model Access 的 340px 卡片最小宽度，在中等宽度可能溢出。

同时清理了重复的 Unix-socket fetch 实现，并修复 dsh-web 驱动仍使用 buffered fetch 的潜在流式响应阻塞问题。

浏览器门禁结果：

```text
Chrome headless 149
24 routes × 5 viewports = 120 checks
PASS 120 / FAIL 0
```

视口：

```text
1440x900
1024x768
768x1024
390x844
320x700
```

## 2. PWA 页面显示修复

### 2.1 Workspaces 字面量插值

`WorkspaceAuthorizationPanel.vue`：

```vue
<span class="pill">{(registry?.workspaces.length ?? 0) - writableCount} read-only</span>
```

缺少 `{{`。在 390px 视口下该 span 实测 363px，并把文档撑到 402px。已修复为：

```vue
<span class="pill">{{ (registry?.workspaces.length ?? 0) - writableCount }} read-only</span>
```

### 2.2 任务深链与导航重叠

修复前：

- `navGroups` 只有 `history`，没有 `tasks` / `events`；
- `tabs` 仅由 nav 生成，却被用于 `parseHashRoute` 合法 tab 列表；
- `#/tasks/<id>` 在刷新时解析失败并被替换为 `#/dashboard`；
- `active === 'tasks'` 时标题查找返回 undefined，h1 可能为空；
- 同时存在可见的 History 与隐藏的 Tasks 重复语义。

修复：

- 新增 `apps/pwa/src/navigation.ts`，明确区分：
  - `NAV_GROUPS`：可见导航；
  - `ROUTE_TABS`：可见导航 + 兼容/深链 tab；
  - `TAB_LABELS`：稳定标题映射；
- Workbench 导航改为单入口 `Tasks / History`；
- `events` 与旧 `history` hash 保留为兼容路由；
- 新增 `navigation.spec.ts`，验证 tab 唯一性和深链解析。

### 2.3 表格窄屏溢出

新增/统一 `.support-table-wrap`：

- `TopicsPage`
- `GroupBackupsPage`（历史任务、恢复请求）
- `HelpPanel`（页面能力表）

并新增 `layout-guards.spec.ts`：每个 `.vue` 中的 `<table>` 数量不得超过 responsive wrapper 数量。

### 2.4 全局布局硬化

`style.css`：

- `html, body, #app { max-width: 100%; }`；
- `body { overflow-x: hidden; }`；
- `.shell` 使用 `240px minmax(0, 1fr)`；
- `main`、`.card`、grid/flex 子元素补 `min-width: 0`；
- `section-head`、`task-list li` 允许换行；
- `th/td`、`code`、chat message 增加 `overflow-wrap: anywhere`；
- `input/select/textarea` 补统一深色基线和 `max-width: 100%`；
- 表格滚动容器带 `-webkit-overflow-scrolling: touch`。

### 2.5 移动端导航

修复前移动端 sidebar 会被 nav 内容撑到 2182px 宽，整页横向溢出。

修复后：

- sidebar sticky + 横向滚动 nav；
- nav 按钮不换行，但整体在 nav 内部滚动；
- sidebar 使用 `minmax(0, 1fr)` 和 `align-self: start`；
- 移动端 sidebar 高度稳定在约 126px，不再随页面内容拉伸；
- 隐藏低优先级状态 footer/repo link，保留主操作区。

### 2.6 CSS 变量缺口

页面 scoped CSS 使用：

```text
--accent --bg --border --card --muted --surface --surface-2 --surface-muted
```

但 `:root` 未定义这些变量。已统一补齐并让 body 使用 `var(--bg)` / `var(--text)`。

新增 `layout-guards.spec.ts`：扫描所有 Vue/CSS 中的 `var(--...)`，除组件局部 `--session-hue` 外必须已定义。

### 2.7 中宽屏双栏布局

- ApprovalGrants / TaskExecutionGrants 的双栏从固定 `320px + 420px` 改为 `minmax(0, ...)`，并在 1000px 以下切换单栏；
- Approvals 同样改 `minmax(0, ...)`；
- ModelAccess credential grid 使用 `minmax(min(100%, 340px), 1fr)`；
- Teams 的 topic select 去掉 240px 最小宽度，防止窄屏撑开。

## 3. 全局结构与冗余分析

### 3.1 分层总体合理

```text
packages/protocol       共享 wire/domain contract
packages/agent-runtime  runtime sidecar/client/session store
packages/adapters/*     具体 agent runtime 实现
packages/control        Task/Topic/Goal 等编排
packages/approval       审批 Kernel/Policy/Grant
packages/model-proxy    host-side capability proxy
apps/control-plane      gateway/API/worker composition
apps/broker             Docker sandbox boundary
apps/companion          本机 PWA host / installer / doctor
apps/pwa                本地与 GitHub Pages 控制台
```

主要边界清楚，未发现协议模型在 PWA/control-plane 中大面积重复定义；PWA API 主要复用 `@she/protocol` 类型。

### 3.2 过度冗余 / 已清理

1. **Unix-socket fetch**
   - 原 `http-transport.ts` 与 `unix-socket-fetch.ts` 是 buffered/streaming 两份近似实现；
   - `qoder-legacy-driver.ts` 又复制了一份 streaming 实现；
   - 已统一到 `unix-socket-fetch.ts`，删除 `http-transport.ts`。

2. **dsh-web buffered fetch**
   - `dsh-web-driver` 仍使用 buffered transport；
   - 对长 prompt/SSE 响应会造成等待整个响应结束才返回 Response 的风险；
   - 已切换为共享 streaming transport。

3. **CSS 重复**
   - 删除重复的 `.sandbox-preferences-form` 定义；
   - 合并重复 `.support-table-wrap`；
   - 合并重复 `.topic-detail`。

4. **导航双入口**
   - 修复 History 与 Tasks 的隐式重复，改为单一 `Tasks / History` 入口，保留兼容 hash。

### 3.3 仍然存在的合理冗余

1. **Qwen daemon-http 与 Qwen ACP**
   - `agent-qwen-code/backend.ts` 与 `acp-backend.ts` 有约 300 行相似的事件队列/错误处理；
   - ACP 是推荐路径，daemon-http 是兼容路径；
   - 建议后续抽出共享 `RuntimeBackendBase` 或共享 ACP JSON-RPC transport，但当前保留可降低迁移风险。

2. **三个 Team MCP server**
   - dsh / Qwen / OpenCode 各自实现 Streamable-HTTP-like MCP 请求解析、鉴权、tools/list、tools/call；
   - 建议后续提取 `@she/agent-runtime` 下的通用 SessionScopedMcpServer，统一 token 验证与错误码。

3. **运行时 Sidecar 壳层**
   - dsh/Qwen/OpenCode 的 `RuntimeSidecar` 都重复 backend 构造、MCP 启动、close 顺序；
   - 可提取 generic `TeamToolRuntimeSidecar`，减少生命周期差异。

4. **Worker image 构建**
   - `scripts/build-qwen-code0-worker-image.sh` 与 `apps/companion/sandbox-agent-image-build.mjs` 维护相似的 start script/Dockerfile；
   - 本轮修 Qwen start script 时需要同步改两处，存在漂移风险；
   - 建议后续只保留一份模板，由脚本生成 Companion 侧内容。

### 3.4 冗余不足 / 建议补齐

1. 缺少统一的 `PageHeader` / `DataTable` / `FieldGrid` 组件，导致各页面重复 `section-head`、toolbar、表格 wrapper、表单 grid；
2. 浏览器视觉门禁此前缺失，现已新增 `scripts/e2e-pwa-layout.mjs`；
3. 版本号需要同步 Companion/Core/PWA 常量/README/manifest，建议增加版本一致性检查；
4. Help 页面内容与 docs/README 手工重复，后续可从 markdown/生成的 help manifest 构建。

## 4. 新增门禁

### 4.1 浏览器布局 smoke

`scripts/e2e-pwa-layout.mjs`：

- 启动 built SPA 静态服务；
- 通过 CDP 驱动 headless Chrome；
- 检查全部 24 个路由/深链；
- 5 个视口；
- 检查：
  - document/body/main 横向溢出；
  - 非滚动容器内元素越出 viewport；
  - `overflow:hidden` 下的无 ellipsis 文本裁切；
  - 空 h1；
  - 未解析的 `{{` 模板字面量。

命令：

```sh
pnpm e2e:pwa-layout
```

CI 在 `pnpm pwa:build` 后执行；无 Chrome 时安全 skipped。

### 4.2 单元门禁

```text
apps/pwa/tests/navigation.spec.ts
apps/pwa/tests/layout-guards.spec.ts
```

覆盖导航唯一性、深链、表格 wrapper、CSS 变量完整性、全局 shrink 规则。

## 5. 验证

```text
tsc -b                              ✓
vitest run                          ✓ 165 files / 804 tests
apps/pwa vue-tsc                    ✓
vite production build               ✓
PWA browser layout smoke            ✓ 120 / 120 checks
release hygiene scan                ✓ 1018 files
third-party notices check           ✓
git diff --check                    ✓
```

## 6. 剩余风险

1. 浏览器布局 smoke 在无业务数据时运行，数据驱动表格已由 wrapper/CSS/单元测试保护，但仍应增加 mock API 的大文本/长 ID 场景；
2. 当前没有截图像素级 diff，未来可增加 Playwright screenshot baseline；
3. Qwen ACP 与 dsh ACP 的共享 transport 重构尚未执行，属于维护成本而非当前功能缺陷；
4. GatewayPanel、SandboxesPage、TeamsPage 仍超过 1000 行，后续应按子功能拆分；
5. PWA 依赖 5 秒轮询与页面自身加载可能产生重复 API 请求，建议后续引入共享 query cache/refresh coordinator。
