# SHE companion 0.7.19（SHE App Shell）发布说明

> Release：`v0.7.19-companion.1`
> 日期：2026-11-27

## App 目录

- 新安装默认放到 `start.sh` / `start.bat` 所在目录，行为对齐
  assignment-assistant 的“脚本所在目录即 App 根目录”。
- 如果已有旧 XDG 安装，启动脚本会优先升级旧安装，避免重复安装。
- `SHE_HOME` 仍可显式覆盖。
- PWA Settings 新增“更改 SHE_HOME 并自动迁移”：
  - 停止 Core；
  - 复制持久目录；
  - 跳过运行时/staging；
  - 写入 home pointer；
  - 重启 Companion 并继续使用同一端口。

## 路径

- 首页迁移 pointer：
  - Linux/macOS：`${XDG_CONFIG_HOME:-~/.config}/she/home.json`
  - Windows：`%APPDATA%\SHE\home.json`
- 启动脚本、launcher、PWA 共用同一 pointer 规则。
- 迁移不会自动删除旧目录。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 41 files / 142 tests
Pages deployment               ✓
```
