# SHE core 0.4.4 发布说明

> Release：`v0.4.4-core.1`
> 日期：2026-12-04
> 通道：stable

本版本是 0.4.3 的稳定性补丁。

## host model-proxy socket 漂移检测加固

- model-proxy sidecar 标签中的 host socket 身份从 `device:inode` 扩展为 `device:inode:ctime`。
- 某些文件系统会在 unlink 后立即复用 inode；仅比较 dev/inode 可能漏掉 Core 重启造成的旧 bind mount。
- 加入 socket ctime 后，Control Plane 重启会可靠触发 sidecar 重建，避免继续返回 `502 host model proxy is unavailable`。
- 其余修复与 0.4.3 相同：sidecar 周期自愈、Provider Route 同步、OpenCode Go `x-opencode-session` 校验与自动修复。

## 发布产物

```text
file:   she-core-0.4.4.tar.gz
bytes:  196603
sha256: f2e04b878ca9d1582eac2c308d0bfe97e5aaa45e1756755e41116619c163bda1
```
