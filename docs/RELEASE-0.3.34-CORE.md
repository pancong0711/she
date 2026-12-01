# SHE core 0.3.34 发布说明

> Release：`v0.3.34-core.1`
> 日期：2026-12-01

## OpenCode JSONC 注释保留式合并

此前 broker 对已有 OpenCode `opencode.jsonc` 使用严格 `JSON.parse`。只要用户配置包含
`//` 注释、`/* */` 注释或尾随逗号，就标记为 `preserved`，不再自动接入 model-proxy provider。

0.3.34 新增本地 JSONC parser 与局部文本编辑：

- 支持 line/block comments 与 trailing commas；
- 只修改 `providers.she-proxy` 和受 SHE 管理的默认 `model`；
- 保留其他 provider、未知字段和用户注释；
- 支持 sparse config 自动插入 `providers` 与 `model`；
- 已被 SHE 管理的默认模型会随 allowed models 更新；
- 重复关键属性、非法结构或无法安全插入时不覆盖原文件，仍返回 `preserved`。

示例：

```jsonc
{
  // user preference
  "theme": "dark",
  "model": "custom/model",
  "providers": {
    // existing provider
    "other": { "name": "Other" },
  },
}
```

合并后用户注释与 `other` provider 保留，同时新增/更新 `providers.she-proxy`。

## 发布状态

```text
release:   https://github.com/pancong0711/she/releases/tag/v0.3.34-core.1
target:    2868a747902d0bbc517e4849940bfd815530e505
Pages:     https://pancong0711.github.io/she/core-release-manifest.json
状态:      published / Pages deployed / online SHA verified
```

## 发布产物

```text
file:   she-core-0.3.34.tar.gz
bytes:  95196
sha256: 12d4b7ed50ef2b6f7aa221333d52c1caf2e12f5753a0767aa9d58d8dfd674cc0
```

## 安全边界

- 不写 provider key 或 capability token；
- JSONC 文件内容不进入日志、event、artifact；
- 只做局部受管字段编辑；
- 无法安全解析时不覆盖。

## 验证

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 64 files / 284 tests
build:core                                  ✓
real rootless Docker E2E                    ✓
  OpenCode JSONC comments-preserved         ✓
```

新增测试覆盖：

- comments + trailing comma 合并；
- 保留 existing default model；
- sparse config 插入；
- managed provider 幂等更新；
- malformed JSONC 保持原文件。
