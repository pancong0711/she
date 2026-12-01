# Preinstalled Agent Image Build

> Status: companion `sandbox-agent-image-build` v1; real-Docker smoke covered by `pnpm e2e:agent-images`.

## 1. What the builder does

The PWA/companion job `agent-image-build` creates a local image:

```text
she-agent-<agent-id>:<version>
```

It does not use a public `she-agent-*` registry image. The image is built by the
local Docker daemon from a reviewed recipe and a fixed npm package version.

For each recipe:

1. generate a Dockerfile and the exact reviewed install script;
2. `npm install --global --prefix /home/agent/.agents/<id>/<version> <pkg>@<version>`;
3. create `/home/agent/.local/bin/<binary>`;
4. verify `command -v <binary>` during build;
5. after build, start a throwaway no-network container with writable `/tmp`
   **and an empty `/home/agent` tmpfs that simulates the real sandbox home mount**;
6. re-check the binary with an explicit rootfs `/usr/local/bin` PATH;
7. execute the recipe smoke command such as `opencode --version`;
8. only then print `agent image ready` and return the image ID.

The resulting image contains no host API key, opaque capability token, provider
secret, or model-proxy token. It is safe to use inside a model-proxy sandbox.

## 1.1 Rootfs layout and the persistent-home mount

Prebuilt Agent binaries **must not live under `/home/agent` in the image**. At
sandbox creation the broker bind-mounts the persistent sandbox home over
`/home/agent`; that mount hides the image layer's `/home/agent` contents.

The image builder therefore installs to:

```text
/opt/she/agents/<agent-id>/<version>
/usr/local/bin/<binary>  ->  /opt/she/agents/<agent-id>/<version>/bin/<binary>
```

Egress bootstrap and runtime installation still use `/home/agent/.agents`,
which is correct because that path is backed by the persistent home. The two
layouts are intentionally different:

| Flow | Install root | Visible after home mount |
|---|---|---|
| egress bootstrap in running sandbox | `/home/agent/.agents/...` | yes |
| prebuilt image | `/opt/she/agents/...` + `/usr/local/bin` | yes |
| old/broken prebuilt image | `/home/agent/.local/...` | no |

## 2. Root cause of the reported failure

The previous verification ran:

```sh
docker run ... --entrypoint sh <image> -lc 'command -v opencode'
```

On official Debian/Node images, `/bin/sh -lc` is a login shell and
`/etc/profile` overwrites `PATH` with:

```text
/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
```

That drops `/home/agent/.local/bin`. The binary was actually installed correctly,
but the probe reported “not found”. The same bug affected broker
`POST /v1/images/agent-check`.

The fix is to always re-export the Agent install path in the probe:

```sh
export PATH=/home/agent/.local/bin:$PATH
command -v opencode
```

The verification now also runs the real binary with a writable `HOME=/tmp`, so a
symlink that points to a missing/corrupt executable is no longer accepted.

## 2.1 Symptom: `Cannot find module '/opencode'`

If the image contains `opencode` only under `/home/agent/.local/bin`, the
container can start with this Docker/Node entrypoint error:

```text
Error: Cannot find module '/opencode'
```

The Node base image's `docker-entrypoint.sh` tries to resolve the first command;
when it cannot find `opencode`, it falls back to `node opencode`. This is not an
OpenCode crash: the binary was hidden by the persistent home bind mount.

The fix is the `/opt/she/agents` layout above. The image check and post-build
smoke now mount an empty tmpfs at `/home/agent`, so this class of image fails
verification instead of reaching sandbox creation.

## 3. npm postinstall scripts

Current npm versions may block package lifecycle scripts by default and print:

```text
npm warn install-scripts ... not yet covered by allowScripts
```

The reviewed install script feature-detects support and adds:

```text
--allow-scripts=<reviewed-package>
```

Only the pinned recipe package is allowed. If npm does not support the flag, the
builder falls back to normal npm behavior instead of failing the build.

## 4. Agent matrix

| Recipe | Install source | Smoke | Model-proxy status |
|---|---|---|---|
| OpenCode | `@opencode/cli@2.4.2` | `opencode --version` | managed OpenCode provider config |
| dsh | `@deepseek-ai/dsh@0.2.2-rc.5` | `dsh --version` | env aliases; default headless may use `/v1/messages`, profile patch may be needed |
| Hermes | `hermes-agent@0.23.4` | `hermes --version` | not managed; build needs GitHub/uv/upstream network |
| Pi | `@mariozechner/pi-coding-agent@0.73.1` | `pi --version` | managed `~/.pi/agent/models.json` |
| Kimi Code | `@moonshot-ai/kimi-code@2.8.1` | `kimi --version` | managed new `~/.kimi-code/config.toml` |
| Qwen Code | `@qwen-code/qwen-code@0.29.1` | `qwen --version` | managed `~/.qwen/settings.json` |
| ZCode ACP bridge | `zcode-acp-server@0.98.0` | `zcode-acp --version` | bridge-only; external ZCode runtime required |

## 5. Hermes special case

The `hermes-agent` npm postinstall is not a normal npm-only install. It:

- downloads a pinned `uv` binary from GitHub Releases;
- clones `NousResearch/hermes-agent` at a pinned commit;
- creates a managed Python venv and runs `uv sync`.

It therefore cannot be treated like OpenCode/Kimi/Qwen. If the build host cannot
reach GitHub, the image build fails by design rather than producing a broken
image. Two supported paths are:

1. build on a host with reliable GitHub and uv/Git access; or
2. create an **egress** sandbox, let Hermes complete its first-run provisioning,
   stop it, and use **转换为 model-proxy** to preserve the provisioned home while
   removing direct egress.

Hermes provider routing remains upstream-specific; SHE sets only non-secret
`OPENAI_*`/`DEEPSEEK_*` proxy aliases and the model-proxy binding.

ZCode ACP is likewise not a complete agent runtime. The npm package is only a
bridge and requires an external ZCode runtime plus ZCode credentials.

## 6. Commands

Build a Dockerfile from the exact production module:

```sh
SHE_E2E_AGENT_IDS=opencode \
SHE_E2E_AGENT_BASE_IMAGE=docker.1panel.live/library/node:24-bookworm \
node scripts/e2e-agent-images.mjs
```

Multiple recipes:

```sh
SHE_E2E_AGENT_IDS=opencode,dsh,pi,kimi,qwen,zcode \
SHE_E2E_AGENT_BASE_IMAGE=docker.1panel.live/library/node:24-bookworm \
node scripts/e2e-agent-images.mjs
```

The script verifies the built image via the same no-network smoke path as the
companion builder and prints image IDs plus non-secret labels.

## 7. Security invariants

- no provider API key is read by the builder;
- no capability token is present in the image;
- model-proxy credential stays in the host credential store;
- the sandbox receives only non-secret placeholder environment variables;
- agents read `SHE_MODEL_PROXY_API_KEY` (dummy value) or provider-specific env
  names, never a real secret;
- model-proxy sidecar is the only network egress path.

## 8. Recovering an already-created sandbox

Rebuilding an image tag does **not** update the root filesystem of an existing
Docker container. A sandbox created from the old home-only image remains broken
even after `she-agent-opencode:<version>` is rebuilt.

Recovery steps:

1. update Companion/Core to the release containing this fix;
2. rebuild the Agent image;
3. use **诊断 / 修复** to confirm `agent-check` now passes;
4. delete the stopped sandbox **with “保留数据/Save data”**;
5. create a new sandbox with the same name and image tag so it reuses the
   existing `home/cache/workspace`;
6. a new model-proxy capability is issued and the sidecar token is recreated.

Do not delete the persistent data directory unless you intentionally want to
discard the Agent configuration and sessions.
