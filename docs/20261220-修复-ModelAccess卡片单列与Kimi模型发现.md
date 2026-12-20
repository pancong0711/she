# 修复记录：Model Access 卡片单列与 Kimi 模型发现

> 日期：2026-12-20
> 范围：PWA Model Access 页面布局；Broker Kimi model-proxy writer

## 1. 已保存 API Key 卡片并列导致模型行被挤压

### 现象

Model Access 页面“已保存的 API Keys”区域使用自适应多列网格：

```css
.credential-grid {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr));
}
```

在宽屏下多张 API Key 卡片并排显示，每张卡片宽度被压缩。展开“模型与 Provider 设置”后，模型目录行需要同时显示复选框、模型 ID、模型名称和 efforts 输入框，列宽不足时模型 ID / 名称无法完整查看。

### 处理

- 将 `.credential-grid` 改为单列 `minmax(0, 1fr)`，保证每张 API Key 卡片独占一行；
- 为 `.credential-card` 增加 `min-width: 0`，避免长内容撑破网格；
- 在 `apps/pwa/tests/layout-guards.spec.ts` 增加布局守卫，防止以后恢复多列卡片。

## 2. Kimi `/model select` 显示“没有可用模型”

### 现象

`/model select` 对 `sandbox:sbx-*:kimi` 返回：

```text
Agent sandbox:...:kimi 没有可用模型；请先在 Model Access 配置 Provider Route。
```

但同一 Provider Route / API Key 供 qwencode0、mcode 使用时模型列表正常，Kimi 沙箱内的 API Key 与模型也确实已配置。

### 根因

调用链：

```text
/model select
  → resolveAgentModelCatalog
  → AgentRuntimeManager.sandboxDiagnostics
  → Kimi sidecar listModels()
  → AcpSessionBackend.loadModelCatalog()
  → kimi acp session/new
```

Kimi Code 2.10.1 要求每个 `[models.<alias>]` 表必须声明正整数 `max_context_size`。但 broker 的 `apps/broker/src/model-proxy-writers/kimi.ts` 在模块化重构后只写入：

```toml
[models."she-proxy/<model>"]
provider = "she-proxy"
model = "<model>"
```

缺少 `max_context_size` 时，真实 `kimi acp` 在认证/模型就绪检查阶段无法解析该模型，`session/new` 返回 `-32000 Authentication required`，stderr 报：

```text
model she-proxy/<model> does not resolve to a configured provider
```

sidecar 的 `listModels()` 因此抛错，Kimi driver 捕获后返回空模型列表，最终 `/model select` 显示“没有可用模型”。Qwen 与 MCode 的配置格式不要求该字段，所以同一 Key 在这两个 Agent 下不受影响。

该字段在重构前由旧 writer 写入 `max_context_size = 128000`；重构时被移除，且单元测试曾断言配置中不包含该字段，导致回归未被发现。历史 Kimi 探针手写配置都带有 `max_context_size = 128000`，因此当时的真实 ACP 验证也未暴露此问题。

### 处理

- 恢复 Kimi model-proxy writer 对每个模型别名写入 `max_context_size = 128000`；
- 保留保留用户 provider 与多路由（`she-proxy-<route-id>`）行为，每个托管模型都写入该必填字段；
- 更新 `apps/broker/tests/agent-model-proxy-config.spec.ts`，断言单路由、合并后多模型和多路由场景都会为每个托管模型写入 `max_context_size`；
- 在 `docs/SANDBOX-AGENT-CONFIG.md` 记录 Kimi 2.10.1 的这一硬性要求。

### 验证

- 单元测试：`agent-model-proxy-config.spec.ts`、PWA tests 均通过；
- 真实 Kimi 验证：用修复后的 writer 生成 `config.toml` 并运行真实 `kimi acp`，`session/new` 正常返回 `sessionId` 与 `configOptions.model` 模型项，不再返回认证错误。

### 兼容性

- 不修改 `@she/protocol` / `@she/client`、SQLite schema、model-proxy 持久化格式或 capability/token 协议；
- 已存在的旧 sandbox 的 `config.toml` 不会因升级自动重写；若其中仍缺少 `max_context_size`，需要重建 sandbox 或重新触发 model-proxy 配置写入。
