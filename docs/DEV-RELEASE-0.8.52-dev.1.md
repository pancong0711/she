# SHE dev release 0.8.52-dev.1 / core 0.4.49-dev.1

> Channel: `dev`
> Companion: `0.8.52-dev.1`
> Core: `0.4.49-dev.1`
> 主题：记录 MCode 模型代理 400 排查结论，维持已验证的 MCode 基线
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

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
pnpm security:check                      ✓ release hygiene ok: 1284 files scanned
pnpm release:check-versions              ✓ companion=0.8.52-dev.1 core=0.4.49-dev.1
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.49-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.52-dev.1
release hygiene (tracked + generated)    ✓ 1421 files scanned
```

## 产物校验值

```text
sha256 core:      d5ccefe89d6125d93720a8bd96ddb312ebf31805d2ac102a968cec8884c425d2
bytes core:       418555

sha256 companion: 70457385e4751d58297a69f2739b19e884404944d9d87ee99333cc903e05a79e
bytes companion:  3180831

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: 9a39a68eaa13dbf829aaa580716ec99fe3cc2088b8a989a4bedd8c4cb7bcced7
sha256 core manifest:      68e7167bcb7d86d3f939cc6f4fbbd90ac353b72d052cb17fb2e2b8b77beaaf1a
sha256 runtime images:     084972ab56af59b638d5895e02c0ab62c279208b20e057bb383116ab87891990

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261221112849
source commit:     046c7eeacb8105df0acf23db21d857def2e6bc00
```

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

## 发布状态

- 本地构建与校验完成：core/companion bundle smoke、companion bundle verify、PWA build 与 release hygiene（1421 files）通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.52-dev.1`（prerelease），上传 core/companion bundle、launcher、manifests、`runtime-image-manifest.json`、installers 与 `DEV-RELEASE-0.8.52-dev.1.md`；Release asset digest 与本地 staging 一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.49-dev.1` / `0.8.52-dev.1`，在线 core/companion bundle 与 launcher SHA-256 均与下方校验值一致；
- GitHub Actions（发布提交 `15d20ea`）：CI run `50721653211` success、Platform Smoke run `50721653134` success、Pages run `50721653153` success；
- 本版无功能性代码变更；MCode MiniMax 转发 400 问题按排查决策暂停，未合入未经验证的修复。

## 兼容性

- 无功能性代码变更；不修改 SQLite schema、gateway.v1 既有必填字段、model-proxy capability/token 持久化格式；
- companion `0.8.52-dev.1`、core `0.4.49-dev.1`；connector 仍固定为 `0.29.0`；
- MCode 经 aliyun-qwen 转发 MiniMax 模型的 400 问题尚未解决，MCode 维护暂停。

## 已知限制

- MCode MiniMax-M4 经 aliyun-qwen 转发仍返回 400（无 body），需上游网关日志或直接 curl 二分定位；本轮不发布未经验证的修复；
- `0.8.51-dev.1` 文档中列出的真实飞书/钉钉租户附件验收仍待具备租户凭据的环境完成。
