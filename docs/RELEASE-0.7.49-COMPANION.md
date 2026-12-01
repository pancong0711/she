# SHE companion 0.7.49（SHE App Shell）发布说明

> Release：`v0.7.49-companion.1`
> Core：`v0.3.33-core.1`
> 日期：2026-12-01

## Model proxy 费用估算与 USD 软预算

- 新增 provider/model 价格表，默认路径：

```text
$SHE_STATE_HOME/model-proxy/prices.json
```

可通过 `SHE_MODEL_PROXY_PRICES` 覆盖。

- 价格表按每百万 input/output token 的美元价格估算请求费用；
- capability 新增 `maxEstimatedCostUsd` 软预算；
- 新增持久化字段 `estimatedCostUsd`、`lastCostUsd`；
- 达到费用软预算后，后续请求返回 429；
- PWA Sandboxes 创建表单支持设置费用上限；
- PWA Model Access 展示 request/token/estimated cost；
- Settings 显示价格表路径、条目数或加载错误；
- CLI `she proxy issue` 新增 `--max-estimated-cost-usd`；
- capability rebind 保留已累计费用，并支持更新费用上限。

价格表缺失或模型未匹配时只记录 token usage，不伪造费用。真实费用以 provider 账单为准。

## 发布状态

```text
companion release: https://github.com/pancong0711/she/releases/tag/v0.7.49-companion.1
core release:      https://github.com/pancong0711/she/releases/tag/v0.3.33-core.1
target commit:     ef9dc8e6759103218b02213852b2e249f6fb1517
Pages manifest:    https://pancong0711.github.io/she/companion-release-manifest.json
Pages status:      deployed
online SHA:        verified
update smoke:      0.7.44 -> 0.7.49 via live Pages manifest
```

## 发布产物

```text
companion file:   she-companion-0.7.49.tar.gz
companion bytes:  783842
companion sha256: 1f0f55042177ad5c0e8ac609553a114ec6b8a68a57f64175c96e0bde1d0e9960

core file:        she-core-0.3.33.tar.gz
core bytes:       92946
core sha256:      3049f19c94e47ae13dcc7160112d97c83aeb658d3a1bce4205307edef3038c6c
```

## 文档

新增：

```text
docs/MODEL-PROXY-PRICING.md
```

更新：

```text
docs/MODEL-CREDENTIAL-PROXY.md
docs/CLI.md
CHANGELOG.md
docs/TASKS.md
```

## 安全边界

- 价格表不包含 provider secret；
- proxy audit 仍只写 metadata；
- prompt、响应正文、真实 API key、opaque token 不进入价格或费用记录；
- 费用超限是软预算：单次请求可超额，后续请求被拒绝。

## 验证

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 64 files / 282 tests
build:core                                  ✓
build:companion + bundle verify             ✓
real rootless Docker E2E                    ✓ estimatedCostUsd=0.000024
0.7.44→0.7.48 upgrade regression path       ✓
```
