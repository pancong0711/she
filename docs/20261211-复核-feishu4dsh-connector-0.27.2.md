# 复核：feishu4dsh connector 0.27.2 发布物

> 日期：2026-12-11
> 上游 release：`connector-v0.27.2`
> 结论：协议/兼容声明已就绪，但**当前 tarball 不可安装，暂不能进入 SHE pinned allowlist**。

## 1. 已确认

GitHub Release 已发布：

```text
tag: connector-v0.27.2
assets:
  compatibility-0.27.2.json
  feishu4dsh-0.27.2.tgz
  SHA256SUMS-feishu4dsh-0.27.2.txt
```

`compatibility-0.27.2.json` 声明：

```text
feishu4dsh       0.27.2
@she/client      0.1.4
@she/protocol    0.1.3
gateway.v1
approval events + signed HMAC actor
```

connector tarball 实际 SHA-256：

```text
d710b95f6f8aba08477c82bf81fef7697b64e1eaf21f338821244635ddd45860
```

与 `SHA256SUMS-feishu4dsh-0.27.2.txt` 中的 digest 一致。

## 2. 阻塞问题

### P0：tarball 缺少 `lib/`

`feishu4dsh-0.27.2.tgz` 的 `package.json` 声明：

```text
main: lib/index.js
bin:
  feishu4dsh-gateway -> ./lib/gateway/main.js
  dingtalk4dsh-gateway -> ./lib/platforms/dingtalk/main.js
exports: ./lib/*
```

但归档内 `package/lib/` 文件数为 0，只有 `package/src/`、docs、package.json 等文件。
因此 npm install 后两个 gateway 入口都不存在，SHE companion 会判定 connector 不可运行。

### P1：SHA256SUMS 文件包含临时绝对路径

当前内容类似：

```text
<sha256>  /tmp/feishu4dsh-0.27.2.tgz
```

发布资产中的校验文件应引用可重定位文件名：

```text
<sha256>  feishu4dsh-0.27.2.tgz
```

否则用户下载后执行 `sha256sum -c SHA256SUMS-feishu4dsh-0.27.2.txt` 会查找错误的路径。

## 3. 需要 feishu4dsh 侧修复

建议发布新的 immutable `connector-v0.27.3`，不要覆盖已公开的 0.27.2：

1. 重新执行正式构建，确保 tarball 包含 `lib/`；
2. 验证：
   ```text
   node lib/gateway/main.js --version
   node lib/platforms/dingtalk/main.js --version
   ```
   两者均输出 `0.27.2`（或 0.27.3）；
3. 重新生成 `SHA256SUMS-feishu4dsh-<version>.txt`，使用相对文件名；
4. 提供 archive SHA-256；
5. 保持 `compatibility.json` 的 client/protocol pin 与实际 tarball 一致；
6. 审批卡片只渲染 `permissionApprovalCardView()` / `redactSensitiveText()` 的展示字段，
   不要把原始 `payload.action.command/path` 写入卡片或日志；
7. 发布后通知 SHE 做 clean install 与审批/事件流回归。

## 4. SHE 侧当前处理

- 继续固定使用 `0.26.3`，不提升 `SHE_CONNECTOR_CLIENT_VERSION`；
- 不将 0.27.2 加入 `FEISHU4DSH_CONNECTOR_RELEASES`；
- 待上游修复并发布新 connector release 后，再增加 pinned entry、SHA-256 和安装回归。
