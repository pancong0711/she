# SHE dev release 0.8.52-dev.1 / core 0.4.49-dev.1

> Channel: `dev`
> Companion: `0.8.52-dev.1`
> Core: `0.4.49-dev.1`
> 主题：记录 MCode 模型代理 400 排查结论，维持已验证的 MCode 基线
> 状态：构建与发布准备中。

## 发布内容

本版无功能性代码变更，产品代码与 `0.8.51-dev.1` / core `0.4.48-dev.1` 一致；新增 MCode 模型代理 400 排查记录并明确维护暂停边界。

### 1. MCode 模型代理 400 排查记录

- 新增 `docs/20261221-讨论-MCode模型代理400排查记录.md`，记录：
  - `minimax/minimax-m4` 经 SHE model-proxy 调用 aliyun-qwen 转发链路时仍返回 400；
  - 同一 `she-proxy` 路由下 `qwen4-max` 可正常收到 MCode 回复；
  - 0.8.49 / 0.8.50 / 0.8.51 已包含此前的 MCode OpenAI-compatible 兼容修复，但 MiniMax 转发链路尚未验证成功；
  - 尚未排除的怀疑点（`stream_options`、旧 sandbox `compat`、网关模型 ID 映射、上游公共字段校验、空 body 400 可见性）；
  - 恢复开发后的最小二分验证步骤。
- MCode 相关维护与开发暂停；本版不包含未经验证的 MCode 兼容性代码修改，现有 MCode 行为保持不变。

### 2. 基线继承

- 继承 `0.8.51-dev.1` 的全部已验证改动：feishu4dsh 入站附件发布收口、Core 在 companion 重启后存活、Codex BYOK 模型目录刷新、Agent 别名展示与作用域；
- feishu4dsh connector pin 保持 `0.29.0`，`@she/client 0.1.5`、`@she/protocol 0.1.3` 不变。

## 验证

```text
pnpm typecheck                           ✓
pnpm test                                ✓ 212 个测试文件 / 1114 个测试
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1283 files scanned
pnpm release:check-versions              ✓ companion=0.8.52-dev.1 core=0.4.49-dev.1
bash scripts/build-dev-release.sh artifacts/dev  ✓
```

## 产物校验值

待构建完成后补充。

## 安装与更新

Dev manifests：

```text
https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json
https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json
```

Pages dev channel：

```text
https://pancong0711.github.io/she/dev/core-release-manifest.json
https://pancong0711.github.io/she/dev/companion-release-manifest.json
```

Release URL：

```text
https://github.com/pancong0711/she/releases/tag/dev
```

## 兼容性

- 无功能性代码变更；不修改 SQLite schema、gateway.v1 既有必填字段、model-proxy capability/token 持久化格式；
- companion `0.8.52-dev.1`、core `0.4.49-dev.1`；connector 仍固定为 `0.29.0`；
- MCode 经 aliyun-qwen 转发 MiniMax 模型的 400 问题尚未解决，MCode 维护暂停。

## 已知限制

- MCode MiniMax-M4 经 aliyun-qwen 转发仍返回 400（无 body），需上游网关日志或直接 curl 二分定位；本轮不发布未经验证的修复；
- `0.8.51-dev.1` 文档中列出的真实飞书/钉钉租户附件验收仍待具备租户凭据的环境完成。
