# SHE companion 0.7.68（SHE App Shell）发布说明

> Release：`v0.7.68-companion.1`
> Core：`0.3.47`
> 日期：2026-12-01

## 用当前镜像重建 Sandbox 容器

PWA 对 stopped sandbox 新增：

```text
用当前镜像重建容器
```

用于 Agent image tag 已重新构建、但现有 Docker container 仍使用旧 rootfs 的场景。

- 只替换 main container；
- 保留 sandbox 名称、home/cache/inbox/outbox/workspace；
- 保留 model-proxy capability 与 sidecar token；
- 保留 credential/provider 分配；
- 支持 `expectedBinary` 在真实 home mount 后预检；
- 旧容器先 rename 为 backup，失败自动恢复；
- 成功后写入 `sandbox.container_recreated` audit。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.68-companion.1
code:    f100f61
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-companion-0.7.68.tar.gz
bytes:  801649
sha256: 773c7167bd7a0d0c3551f17489c4328db2a05dd08260015267769c86f5aa26f2
```

```text
file:   she-launcher.mjs
bytes:  32660
sha256: 16fd7b8f5f90dff4652b6a7349c8c5b95e6e6ee85b0c6db49da63f7cf79e0bd9
```

## Verification

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 67 files / 312 tests
build:companion + bundle verify             ✓
real rootless Docker model-proxy recreate   ✓
```

文档：`docs/SANDBOX-CONTAINER-RECREATE.md`。
