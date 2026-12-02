# SHE core 0.3.55 发布说明

> Release：`v0.3.55-core.1`
> 日期：2026-12-02

## 修复 0.3.49 → 0.3.53/0.3.54 Core 升级失败

根因：

- dsh profile merge 引入了 CommonJS `yaml` 包；
- core bundle 使用 esbuild `--format=esm`；
- 打包后的 broker 在 ESM 中没有 CommonJS `require`；
- 启动时报：

```text
Dynamic require of "process" is not supported
```

broker 立即退出，companion 的 control-plane + broker health check 超时，于是回滚到
旧版本。

## 修复

- core control-plane/broker ESM bundle 增加：

```js
import { createRequire } from "node:module"
const require = createRequire(import.meta.url)
```

- `build:core` 现在在生成 manifest 前执行真实启动 smoke：
  - 启动打包后的 `run-core.sh`；
  - 同时检查 control-plane 与 broker Unix socket `/v1/health`；
  - 校验 health 返回版本与 bundle `VERSION` 一致；
  - 失败则 build 直接失败，不再产出可发布 bundle。
- 新增 `scripts/smoke-core-bundle.mjs`。

## 升级实测

已使用真实 `0.3.49` 数据目录验证：

```text
0.3.49 current
→ install 0.3.55
→ start run-core.sh
→ control-plane /v1/health = ok, version 0.3.55
→ broker /v1/health = ok, version 0.3.55
```

保留 `previous -> 0.3.49`，可继续回滚。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.55-core.1
code:    1c5331c
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-core-0.3.55.tar.gz
bytes:  168891
sha256: c16d3b5686553eb2505bb96404e8b7636acf98bb78028134697457036793954b
```

## Verification

```text
tsc -b                                      ✓
vitest                                      ✓ 70 files / 340 tests
build:core + real start health smoke        ✓
real 0.3.49 data upgrade to 0.3.55          ✓
CI / Pages / online manifest SHA            ✓
```
