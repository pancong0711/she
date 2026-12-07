# Sandbox Container Recreate

> Status: broker `POST /v1/sandboxes/:name/recreate`, client API and PWA action.

## 1. Why

Rebuilding a Docker image tag does not update the root filesystem of an existing
container. A stopped sandbox created before an Agent image rebuild keeps using
the old rootfs, even if:

```text
she-agent-opencode:2.4.3
```

now points at a new image.

The recreate operation replaces only the main container while preserving the
sandbox record, persistent home/cache/workspace and model-proxy capability.

## 2. API

```http
POST /v1/sandboxes/:name/recreate
content-type: application/json

{
  "image": "she-agent-opencode:2.4.3",
  "expectedBinary": "opencode"
}
```

Both fields are optional:

- `image` defaults to the sandbox's recorded image;
- `expectedBinary` is checked with `command -v` **after real home/workspace
  mounts are applied**, so a binary hidden by the persistent-home mount is not
  accepted.

The sandbox must be stopped. A running sandbox returns `conflict`.

## 3. Safety sequence

1. validate image and expected binary;
2. ensure model-proxy network/token/sidecar inputs are usable;
3. create a temporary replacement container with the same home/cache/inbox/outbox/
   workspace mounts and environment;
4. verify it stays running;
5. run `command -v <binary>` when requested;
6. stop the replacement;
7. rename the old container aside;
8. rename the replacement to the stable `she-<name>` name;
9. remove the old container after the swap;
10. persist the new image/spec and audit event;
11. leave the sandbox stopped.

On failure before the swap, the old container is untouched. On failure during
the swap, the broker renames the replacement aside and restores the old
container. Persistent data is never deleted.

## 4. What is preserved

- `home/cache/inbox/outbox`
- host workspace mount and authorization metadata
- model-proxy capability id and sidecar token
- credential/provider assignment
- Agent config in persistent home
- sandbox name

## 5. What is replaced

- main container rootfs/image
- public host port binding for HTTP agents
- container environment derived from the current sandbox spec

The model-proxy sidecar is not reissued and the capability token is not rotated.
If the sidecar is missing, recreate may create it using the existing token path.

## 6. PWA

For a stopped sandbox, click:

```text
用当前镜像重建容器
```

The form defaults to the recorded image and the recipe Agent binary. Use this
after rebuilding an Agent image tag instead of deleting and recreating the whole
sandbox.

Deleting a sandbox and recreating it is still appropriate when changing
workspace, network mode or resource policy; use **转换为 model-proxy** for the
egress-to-internal-network transition. Legacy `role` is deprecated metadata and
is not a reason to recreate a sandbox.

## 7. Tests

- fake-Docker tests for normal recreate, model-proxy capability/token preservation,
  running rejection and rename-failure rollback;
- real-Docker model-proxy E2E:
  - stop sandbox;
  - recreate with `expectedBinary: node`;
  - verify status stopped, image unchanged, token/capability unchanged;
  - verify `sandbox.container_recreated` audit;
  - start and verify running.
