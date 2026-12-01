# SHE companion 0.7.47（SHE App Shell）发布说明

> Release：`v0.7.47-companion.1`
> 日期：2026-11-30
>
> **状态：撤回。** 0.7.47 的发布 bundle 漏打包 `apps/companion/credentials.mjs`，
> 新进程启动即报 `ERR_MODULE_NOT_FOUND`，supervisor 会回滚到旧版本。
> 请使用 [SHE companion 0.7.48](RELEASE-0.7.48-COMPANION.md)。

## PWA 宿主凭据入口

Settings 新增：

```text
宿主模型凭据
```

支持：

- 保存/更新 credential id + provider + label + secret；
- 查看 metadata 列表；
- 删除 credential；
- 显示宿主 credential store 路径；
- 不回显 secret；
- 不写入浏览器 localStorage。

## Companion API

新增：

```text
GET    /api/credentials
POST   /api/credentials
DELETE /api/credentials/:id
```

- POST/DELETE 需要 `x-she-local-action: 1`；
- GET 只返回 metadata；
- secret 不进入 response；
- 文件仍为目录 0700 / 文件 0600；
- PWA secret 只在提交请求中存在，不持久化到浏览器。

## 边界

当前 PWA 凭据入口只负责宿主 credential store 管理。sandbox 尚未通过 model proxy 自动使用这些凭据；proxy 网络接入仍是下一阶段。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 60 files / 249 tests
PWA production build           ✓
Companion bundle               ✓
```
