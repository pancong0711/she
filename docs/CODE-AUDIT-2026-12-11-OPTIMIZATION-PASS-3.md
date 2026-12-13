# 2026-12-11 代码优化与细节审核（第四轮）

## 范围

继续执行已记录的遗留优先级，本轮完成：

1. PWA 共享 in-flight GET 请求去重；
2. `ChatPage.vue` 消息渲染拆分；
3. CI 保存 PWA mock layout screenshots artifact；
4. Qwen Code 0 `daemon-http` 维护策略和兼容告警；
5. 为下一 dev 发布整理版本、文档和发布材料。

## 1. PWA GET 请求去重

新增：

```text
apps/pwa/src/api/request-deduper.ts
```

`http.ts` 的 `getJson` 对无 AbortSignal 的相同 URL 请求做 in-flight 合并：

- App 全局刷新与页面自身刷新同时请求 `/v1/health`、`/v1/topics` 等时只发一次；
- 带调用方 AbortSignal 的请求保持独立，避免一个调用方取消影响其他调用；
- mutation 前清空 pending read identity；
- 请求成功、失败后都清理 key，允许后续重试；
- 新增单元测试覆盖合并、失败重试和 clear。

该优化不引入持久 TTL cache，不改变 API 数据新鲜度。

## 2. ChatPage 消息渲染拆分

新增：

```text
apps/pwa/src/chat-message.ts
apps/pwa/src/components/ChatMessageItem.vue
```

拆分内容：

- `ChatMessage` view model；
- session hue / CSS variable；
- interaction required-field readiness；
- 单条 message 渲染；
- permission approval card；
- interaction 回答表单；
- 本地回答草稿和必填校验。

`ChatPage.vue` 从 951 行降到 860 行。父页面继续负责：

- 事件流与消息状态；
- API 提交；
- approval resolve；
- 滚动和自动选择 session。

新增 chat message helper 单元测试。

## 3. CI screenshot artifact

CI 的 PWA layout smoke 现在：

```text
SHE_PWA_MOCK_API=1
SHE_PWA_SCREENSHOT_DIR=$RUNNER_TEMP/she-pwa-screenshots
```

并在 smoke 后上传：

```text
pwa-layout-screenshots-node-22
pwa-layout-screenshots-node-24
```

保留 7 天。当前作为视觉复核 artifact，不做跨平台像素级 fail gate，避免字体渲染差异造成误报。

## 4. Qwen daemon-http 策略

新增：

```text
packages/adapters/agent-qwen-code/src/backend-policy.ts
docs/20261211-决策-QwenCode0-daemon-http维护策略.md
```

处理：

- 默认和推荐 backend 固定为 `acp`；
- `daemon-http` / `http` 作为兼容别名保留；
- 未知 backend 启动时 fail closed；
- 使用 daemon-http 时输出结构化 deprecated warning；
- 明确删除条件和提前一个发布周期的 breaking-change 要求。

## 5. 验证

```text
tsc -b                              ✓
vitest                              ✓
apps/pwa vue-tsc                    ✓
vite production build               ✓
PWA mock layout smoke               ✓ 120 / 120
renderer runtime exceptions         ✓ 0
release hygiene scan                ✓
version consistency                 ✓
git diff --check                    ✓
```
