# SHE companion 0.8.8（SHE App Shell）发布说明

> Release：`v0.8.8-companion.1`
> Core：`0.4.7`（本次无 Core 变更）
> 日期：2026-12-04
> 通道：stable

## DingTalk 回复投递错误诊断加固

现场日志中的：

```text
dingtalk4dsh: SHE error: fetch failed
```

并不表示 SHE control plane 或 sandbox Agent 失败。该错误来自 connector 向钉钉
`sessionWebhook` 发送回复时的网络层；旧实现把 Node fetch 的裸 `fetch failed`
交给 runtime 的通用错误回调，因此被误标成了 `SHE error`。

0.8.8 内置 feishu4dsh `0.26.2`：

- webhook 回复 POST 改用 Node `https.request`，不再依赖 undici/global fetch；
- Node HTTPS 失败时自动回退系统 `curl`；curl 配置通过 stdin 传入，
  sessionWebhook 与回复正文不出现在进程 argv；
- 失败日志展开底层 `code/errno/syscall/hostname/address/port` 和嵌套 `cause`；
- 回复网络失败命名为 `DingTalk reply transport failed`，不再误报为 SHE 错误；
- 钉钉平台返回 `errcode != 0` 时仍显示 `DingTalk reply failed: <errmsg>`。

## 现场判断

- `connect success`、`ready (SHE 0.4.7)`、`running (SHE backend)` 说明 DingTalk Stream
  与 SHE 协议连接已建立；
- `Disconnecting.` 是 `dingtalk-stream` SDK 在 connector 收到 SIGTERM/SIGINT 或
  companion 主动 stop/restart 时输出的正常关闭日志；
- connector 进程退出 `code=0 signal=null` 表示有正常停止动作，不是未捕获异常崩溃；
- 更新后若仍出现回复失败，日志会直接给出 DNS/TLS/连接/代理等根因，而不是只有
  `fetch failed`。

## Connector 固定版本

```text
feishu4dsh: 0.26.2
tag:        connector-v0.26.2
sha256:     7b850266692baa031436aae93c6508f3d09fd3af71d9e6c3606545b57a088feb
```

`@she/client` 仍固定为 `0.1.3`，`@she/protocol` 为 `0.1.2`。

## 发布产物

```text
file:   she-companion-0.8.8.tar.gz
bytes:  882544
sha256: cbbf753d25524b7cd7cc335a40d92415f293239ba316d3eb100aa30368cfdcf9

file:   she-launcher.mjs
bytes:  34777
sha256: 75d0a79127c7379e8d4e3d22ea54228834c7833d3fa8a9583e94d1a05c4ca978
```
