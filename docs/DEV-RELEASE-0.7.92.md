# SHE dev release 0.7.92-dev.1 / core 0.3.67-dev.1

> Channel: `dev` (fixed GitHub Release tag: `dev`)
> Date: 2026-12-06
> Companion: `0.7.92-dev.1`
> Core: `0.3.67-dev.1`

## 主要内容

- Qoder CN runtime bridge and in-sandbox SDK adapter
- Qoder host-mediated Flat Team MCP tools:
  - `team_context`
  - `team_list_members`
  - `team_send_message`
  - `team_list_messages`
  - `team_delegate_task`
  - `team_get_task`
  - `team_read_result`
  - `team_cancel_child_task`
- Flat Team management:
  - team/member persistence
  - capability and `allowedDelegateTargets`
  - topic team binding and active lead switching
  - team-bound task routing guards
- PWA team management and topic lead switching
- Child task delegation depth/fanout guards and persisted team messages
- Runtime classification and Qoder auth/remote-control boundary documentation

## Runtime support

| Runtime | Team member | Task worker | Team MCP tools |
|---|---|---|---|
| Qoder CN | yes | yes | yes |
| OpenCode | yes | yes | no |
| dsh | yes | yes | no |

OpenCode/dsh can execute delegated tasks and their results are readable by a
Qoder lead via `team_read_result`. They cannot yet call Team MCP tools or act as
a fully capable Flat Team lead themselves.

## Known limits

- Team messages are mailbox/pull based; no idle-agent wake-up yet.
- Child result is not automatically injected into the lead prompt.
- Delegation depth is 1 and fanout is capped at 3.
- Model policy budgets are persisted but not yet enforced in execution.
- Qoder remains a custom sandbox-native auth runtime; remote-control network
  blocking still requires egress path allowlists.

## Install

Use the dev manifests:

```text
https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json
https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json
```
