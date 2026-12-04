# SHE core 0.4.7 发布说明

> Release：`v0.4.7-core.1`
> 日期：2026-12-04
> 通道：stable

本版本完善 OpenCode Go session header 的自动修复。

## 自动修复错误 header 值

- 若 `x-opencode-session` 的值被误填成字面量 `x-opencode-session`：
  - credential store 在读取/保存 route 时替换为稳定的 route-scoped session id；
  - host model proxy 在转发旧 capability 时同样替换；
- 不再要求用户手工填写或重新创建 API Key；
- 普通自定义 provider header 仍可按需手工编辑。

## 发布产物

```text
file:   she-core-0.4.7.tar.gz
bytes:  196700
sha256: e249af3b75d6c821a695b6fd5311afeab761d0e72de14e3361d3c09991342b5e
```
