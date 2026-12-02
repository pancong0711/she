# SHE companion 0.7.75（SHE App Shell）发布说明

> Release：`v0.7.75-companion.1`
> Core：`0.3.54`
> 日期：2026-12-02

## Chat 历史清空

新增两个二次确认操作：

- Chat：清空当前 session 聊天历史；
- Chat / Topics：清空当前 Topic 下全部 session 聊天历史。

清空语义不是删除审计数据，而是设置 Chat transcript 投影边界：

```text
AgentSession.metadata.historyClearedAt = epochMs
```

- Task、Event、Artifact、AgentSession、sandbox、registry 均保留；
- `History` 页面仍可查看完整 Task/Event 历史；
- 清空后的 session 可以继续发送新消息；
- 新消息只显示在清空边界之后。

新增 API：

```http
DELETE /v1/sessions/:id/messages
DELETE /v1/topics/:id/messages
```

## Chat 滚动到最新消息

修复打开 session 后停留在最早消息的问题：

- 打开/切换 session 后自动滚动到底部；
- 新消息和流式 delta 在用户接近底部时自动跟随；
- 用户向上滚动阅读历史时停止自动跟随；
- 显示“↓ 跳到最新消息”按钮；
- 点击后恢复自动跟随。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.75-companion.1
code:    ec4cdb2
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-companion-0.7.75.tar.gz
bytes:  809725
sha256: b73727436f762446d9e0808eb9334743b9c2fafe0c9801eb6ab20ddee7cc5f03
```

```text
file:   she-launcher.mjs
bytes:  33777
sha256: c870fcbd60945308cab801314289253b2f717b0bbeebabd5409e18e95dc20b00
```

## Verification

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 70 files / 340 tests
build:companion + bundle verify             ✓
CI / Pages / online manifest SHA            ✓
```
