# SHE dev release 0.7.93-dev.1 / core 0.3.68-dev.1

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-10
> Companion: `0.7.93-dev.1`
> Core: `0.3.68-dev.1`
> 状态：已发布到 GitHub Release `dev`；资产下载 SHA-256 已复验

## 主要内容

- 统一 Agent Runtime WebService 四个生产 runtime 收敛：
  - Qoder CN
  - OpenCode
  - Qwen Code 0
  - dsh ACP
- OpenCode runtime sidecar 生产 image / recipe / driver 切换；
- dsh ACP sidecar、model discovery、Team MCP；
- Qwen Code 0 daemon sidecar + Team MCP；
- Flat Team 异步协作：
  - idle/busy recipient mailbox wake；
  - queued wake coalescing；
  - child result automatic lead wake；
  - startup child-result reconciliation；
- Team model policy：
  - default / allowed model；
  - `maxCreditsPerTask` soft token-credit guard；
- 新增 runtime image manifest 与 multi-runtime Docker E2E。

## Runtime support

| Runtime | Team member | Task worker | Team MCP | Sidecar image |
|---|---|---|---|---|
| Qoder CN | yes | yes | yes | `she-qoder-worker:0.1.0`（需单独构建） |
| OpenCode | yes | yes | yes | `she-opencode-worker:0.1.0` |
| Qwen Code 0 | yes | yes | yes | `she-qwen-code0-worker:0.1.0` |
| dsh | yes | yes | yes | `she-dsh-worker:0.1.0` |
| Qwen Code 1 Preview | PoC | PoC | no | no |

## Runtime images

| Image | Image ID |
|---|---|
| `she-opencode-worker:0.1.0` | `sha256:ed0d151a0e8fed4be2f63c43518e45dcf1e43a1f385cf7bff38371c67af8094a` |
| `she-qwen-code0-worker:0.1.0` | `sha256:3749441d58bba3e637ae82b4bd4613c4a7715558df1b7a02b8762d4d0cf8a3ef` |
| `she-dsh-worker:0.1.0` | `sha256:3365421af576c044b5728493e8d429b463778c01b3880d13e58dbe18cd43ec0b` |
| `she-qoder-worker:0.1.0` | pending |

Multi-runtime E2E：

```text
pnpm e2e:runtime-sidecars
```

本轮实际结果：OpenCode / Qwen Code 0 / dsh 均通过 health、capabilities、
session create/dispose；Qoder 镜像未能在当前网络环境完成构建，脚本标记 skipped。

## Bundle

```text
she-core-0.3.68-dev.1.tar.gz
sha256:d29e476781887000e6c26e1650cc1c66a31a809b32b4c4b7f89b0907a6266874
bytes:211631

she-companion-0.7.93-dev.1.tar.gz
sha256:f859c86c9b2eb2347839b2068c722be65faf83061f74489f13e5059857a6e9a1
bytes:2007201

she-launcher.mjs
sha256:c870fcbd60945308cab801314289253b2f717b0bbeebabd5409e18e95dc20b00
bytes:33777
```

## 安装

Dev manifests：

```text
https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json
https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json
```

## Known limits

- 跨 team federation 已按要求暂缓；
- Team message wake 依赖 control-plane worker 正常运行；
- child result wake 是新的 queued task，不会修改正在执行的 prompt；
- `maxCreditsPerTask` 是 streamed usage 的 soft token-credit guard，不是 provider USD 真实扣费；
- Qoder 镜像构建依赖 Qoder 静态安装源和 npm registry；
- Qwen Code 1.0 Preview 仍为独立 PoC，不替换 0.29.x。
