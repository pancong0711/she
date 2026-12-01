# Agent HTTP Tunnel for Internal-Network Sandboxes

> Status: model-proxy sidecar `0.2.0`; OpenCode HTTP runtime over host Unix socket.

## 1. Problem

A model-proxy sandbox's main container joins only a Docker network created with
`--internal`. Docker does not publish ports from such a network:

```text
docker run --network <internal> --publish 127.0.0.1::4096 ...
# NetworkSettings.Ports => {"4096/tcp":null}
```

The rootless Docker host also cannot connect directly to the container's internal
IP. As a result, an OpenCode sandbox could be `running` while its Agent runtime
stayed `starting` and the control plane reported:

```text
agent endpoint is unavailable
```

## 2. Solution

The trusted model-proxy sidecar is already attached to the internal network. It
now exposes a second, narrowly scoped endpoint:

```text
host:   <sandbox-root>/agent-runtime/agent.sock
sidecar: /run/she-agent/agent.sock
target: she-<sandbox>:<agent-port>
```

The sidecar runs an HTTP-over-Unix-socket forwarder. The host control plane uses
the same socket to reach `/api/info`, `/api/model`, and normal OpenCode HTTP API
routes.

No host TCP port is published for the sandbox. The main container remains on the
internal network only, so it still cannot reach any provider or arbitrary host.

## 3. Trust boundary

- The sidecar is trusted SHE code, read-only rootfs, `cap-drop ALL`,
  `no-new-privileges`, and attached only to the internal sandbox network.
- It forwards only to the configured Agent host/port on that network.
- It does not receive the Host provider API key or the model-proxy capability
  token unless those are already part of its existing model-proxy mount.
- Agent HTTP Basic credentials remain in the sandbox's persistent home and are
  read by control-plane through a constrained broker exec.
- The host Unix socket directory is `0700`; only the local user and sidecar UID
  mapping can access it.

## 4. Broker behavior

For a model-proxy sandbox with:

```json
{
  "agentRuntime": {
    "kind": "opencode",
    "mode": "http",
    "containerPort": 4096,
    "healthPath": "/api/info"
  }
}
```

`SandboxView.agentRuntime` reports:

```json
{
  "transport": "unix",
  "endpoint": "unix:///.../agent-runtime/agent.sock",
  "socketPath": "/.../agent-runtime/agent.sock",
  "state": "running"
}
```

The sidecar image is now `she-model-proxy-sidecar:0.2.0`.

## 5. Repair and recreate

- Sandbox diagnostics includes `Agent HTTP tunnel`, checking sidecar state and
  that the host path is a Unix socket.
- `repair` recreates a sidecar when the tunnel socket is missing, using the
  current bridge image and preserving the capability token.
- `recreate` always refreshes the sidecar tunnel while preserving the
  model-proxy capability and token.
- If `/home/agent` is mounted over the image, the Agent binary must still be in
  rootfs (`/opt/she/agents/...` + `/usr/local/bin/...`).

## 6. Agent enabled-state semantics

`AgentInstanceView.enabled` remains the effective routable state. It can be
false either because the Agent is unhealthy or because the user disabled it.
The new optional `disabledByUser` field distinguishes the two:

- `disabledByUser: true` -> user disabled the Agent; show an Enable action;
- `enabled: false` without `disabledByUser` -> health/routing failure, not a user
  setting. Diagnostics now says “agent is not routable because health is
  unhealthy” instead of “agent is disabled by user”.

## 7. Verification

- bridge test forwards an authenticated Agent HTTP request over UDS;
- control-plane test uses a real Unix-socket HTTP server for health and
  diagnostics;
- real rootless Docker E2E:
  - starts an HTTP Agent on internal port 4096;
  - checks broker `transport: unix`;
  - calls `/api/info` over the host UDS;
  - stops/recreates the container and verifies the tunnel and token survive.
