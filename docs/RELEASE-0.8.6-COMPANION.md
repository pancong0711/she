# SHE companion 0.8.6（SHE App Shell）发布说明

> Release：`v0.8.6-companion.1`
> Core：`0.4.6`
> 日期：2026-12-04
> 通道：stable

本版本修复 Model Access / Provider Route 请求头读取与 Connector 诊断显示。

## OpenCode Go Provider Route

- companion credential API 与 core credential store 使用同一规则：
  - OpenCode Go Base URL 缺少 `x-opencode-session` 时自动补稳定 session id；
  - 旧 credential 文件在读取时也会自动修复，不需要删除或重新添加 API Key；
- 请求头表单明确提示：
  - Name：`x-opencode-session`
  - Value：session ID / UUID
  - 不要把 header 名称填进 value；
- 误填的旧 header 行可以删除；新版本也会自动补正确 header。

## Connector 未就绪提示

- Connector `ok` 需要同时满足：
  - 进程运行；
  - DingTalk transport 已连接；
  - transport 未处于重连状态；
  - SHE runtime 为 ready；
  - 必需能力齐全。
- 如果只是历史 `SHE error: aborted` 残留，而 connector 已 ready，诊断不再继续显示旧错误；
- transport 重连时会明确显示“正在重连”。

## 发布产物

```text
file:   she-companion-0.8.6.tar.gz
bytes:  908834
sha256: e30c79e8dc914f98ef39b12a51ff2a524daefa2d8a661ec5dcc15bab98a764ad

file:   she-launcher.mjs
bytes:  34777
sha256: 75d0a79127c7379e8d4e3d22ea54228834c7833d3fa8a9583e94d1a05c4ca978
```
