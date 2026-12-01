# SHE companion 0.7.55（SHE App Shell）发布说明

> Release：`v0.7.55-companion.1`
> Core：`0.3.39`（无变更）
> 日期：2026-12-01

## 全局规划

新增：

```text
docs/GLOBAL-ROADMAP-2026-12.md
```

按六个工作流收敛后续建设：

1. 运行可靠性；
2. Agent Runtime 平台化；
3. 模型访问与安全；
4. 可观测性与运维；
5. PWA 管理与信息架构；
6. 跨平台与交付。

`docs/TASKS.md` 新增 M8 全局运维与平台化任务组。

## Operational Readiness Dashboard

Dashboard 新增全局就绪卡，聚合：

- companion；
- control plane；
- sandbox broker；
- model proxy；
- host API key 数量；
- proxy capability 数量；
- sandbox 状态；
- enabled agent / degraded agent；
- running / failed task。

每个检查提供 PWA 深链和 remediation 提示；页面可见时每 30 秒刷新一次。新增纯函数
`buildOperationalReadiness()` 与 3 个回归测试。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.55-companion.1
target:  53996e66926eb53b4cdf2dda64a5e1280d052fc6
Pages:   deployed / online SHA verified
PWA:     Operational readiness verified
```

## 发布产物

```text
file:   she-companion-0.7.55.tar.gz
bytes:  788989
sha256: 9fba681e86d3a590d7873c07331f77b784cc2d1177a7468f5650945a7e0de2b1
```

## 验证

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 65 files / 292 tests
build:companion + bundle verify             ✓
```

Core 保持 `0.3.39`，本次不重新发布 core。
