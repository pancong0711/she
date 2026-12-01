# SHE companion 0.7.60（SHE App Shell）发布说明

> Release：`v0.7.60-companion.1`
> Core：`0.3.42`（无变更）
> 日期：2026-12-01

## egress 模式也可构建预装 Agent 镜像

预装 Agent 镜像构建按钮不再只显示在 model-proxy 模式。egress recipe 也可以：

- 使用普通 Docker bridge 启动沙箱；
- 如果 npm bootstrap 受网络/registry 影响失败，可先构建本地预装 Agent 镜像；
- 再勾选“镜像已预装该 Agent（跳过安装）”创建 sandbox。

这为当前 `container exited with code 1` 的 egress bootstrap 失败提供了不依赖容器内 npm 的恢复路径。

## 发布产物

```text
file:   she-companion-0.7.60.tar.gz
bytes:  791650
sha256: 0b889f55cb1e38b11de7cf72dfcc91f6a49499f27f9643f340553dcdc035dfdb
```

## Verification

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 65 files / 297 tests
build:companion + bundle verify             ✓
```
