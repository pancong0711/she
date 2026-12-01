# Unified Operational Health API

> Status: companion `GET /api/operational-health`, PWA Dashboard integration, fallback preserved.

## 1. Goal

SHE already had a client-side readiness projection. This unified API moves the aggregation to the
local companion so every client sees the same status, remediation text and deep-link target.

```text
PWA / CLI / future clients
  -> GET /api/operational-health (companion)
     -> control-plane /v1/health, /v1/snapshot, /v1/agents
     -> control-plane /v1/admin/model-proxy/{status,capabilities}
     -> broker /v1/sandboxes
     -> companion credential store metadata
```

Secrets are never read into the response. The credential store only contributes a count.

## 2. Response shape

```json
{
  "ok": true,
  "value": {
    "schema": 1,
    "generatedAt": 1700000000000,
    "status": "warn",
    "ok": 8,
    "warn": 3,
    "fail": 0,
    "checks": [
      {
        "id": "broker",
        "label": "Sandbox broker",
        "status": "warn",
        "detail": "broker 离线；现有任务可继续，但不能管理 sandbox",
        "remediation": "启动 broker 并检查 Docker daemon 与 broker token。",
        "target": "sandboxes",
        "route": "#/sandboxes"
      }
    ],
    "components": {
      "companion": { "version": "0.7.66", "supervised": true },
      "control": { "reachable": true, "worker": "running", "schedulerLeader": true },
      "broker": { "reachable": false },
      "modelProxy": { "state": "running", "activeCapabilities": 2 },
      "credentials": { "count": 1 },
      "capabilities": { "count": 2 },
      "sandboxes": { "total": 1, "running": 1, "failed": 0, "proxyDegraded": 0 },
      "agents": { "enabled": 1, "unhealthy": 0 },
      "tasks": { "total": 1, "running": 1, "attention": 0 }
    },
    "errors": ["broker: broker unavailable: ..."]
  }
}
```

`ok` means the API call succeeded. The operational `status` is one of `ok | warn | fail`.
A reachable API can still report `fail` if the control plane is down.

## 3. Checks

| id | failure/warn meaning | remediation route |
|---|---|---|
| `companion` | companion API not available | `#/setup` |
| `control-plane` | gateway.v1/control socket unavailable | `#/setup` |
| `broker` | Docker broker unavailable | `#/sandboxes` |
| `model-proxy` | host proxy disabled/error/starting | `#/model-access` |
| `credentials` | no host API keys | `#/model-access` |
| `capabilities` | no active proxy capabilities | `#/model-access` |
| `sandboxes` | failed/unknown sandbox or degraded sidecar | `#/sandboxes` |
| `agents` | no enabled agent or unhealthy registration | `#/agents` |
| `tasks` | failed/needs-attention tasks | `#/tasks` |
| `worker` | worker disabled | `#/setup` |
| `scheduler` | scheduler disabled | `#/setup` |

Every check includes:

- `status`: `ok | warn | fail`;
- `detail`: operator-readable evidence;
- `remediation`: next safe action;
- `target` and `route`: PWA deep link when applicable.

## 4. Failure isolation

All component probes use `Promise.allSettled`. One unavailable component does not fail the API:

- control-plane down -> control/snapshot/agent/proxy checks degrade;
- broker down -> sandbox list is empty and broker check warns;
- credential store unreadable -> count is `null`;
- capability API down -> count is `null`.

The companion returns HTTP 200 with the aggregated report unless its own aggregation throws.

## 5. PWA behavior

Dashboard calls `/api/operational-health` first. If the endpoint is unavailable (older companion or
pre-update cache), it falls back to the existing pure `buildOperationalReadiness()` projection.
The card shows `unified API` or `local fallback` as its source.

Unified checks render remediation text for non-`ok` items. Clicking a check opens the relevant tab.

## 6. Tests

- pure aggregation tests: healthy, control/broker down, proxy error, zero credentials/capabilities,
  failed sandboxes/agents/tasks, worker/scheduler disabled;
- every check has non-empty remediation and matching target/hash route;
- companion integration test starts with missing control/broker sockets and asserts HTTP 200,
  fail/warn aggregation, CORS and remediation;
- PWA typecheck covers Dashboard fallback and unified rendering.
