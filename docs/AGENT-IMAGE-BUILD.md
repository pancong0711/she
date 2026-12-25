# Preinstalled Agent Image Build

> Status: companion `sandbox-agent-image-build` v1; identity pinning and real-Docker smoke covered by `pnpm e2e:agent-images`.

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
| dsh headless / dsh ACP / dsh ACP minimal | `@deepseek-ai/dsh@0.3.0-rc.2` | `dsh --version` | Node.js `^24.22.3 \|\| >=26.13.1`; managed YAML merge of `llm-pi-ai.providers.she-proxy` in headless/acp profiles; `dsh-acp-minimal` ships the acp-minimal overlay + dedicated launcher; dsh-web recipe removed |
| Hermes | `hermes-agent@0.23.4` | `hermes --version` | not managed; build needs GitHub/uv/upstream network |
| Pi | `@mariozechner/pi-coding-agent@0.73.1` | `pi --version` | managed `~/.pi/agent/models.json` |
| Kimi Code ACP（no-subagent） | `@moonshot-ai/kimi-code@2.10.1` | `kimi --version` | Node.js `>=24.15.0`; runtime-worker `she-kimi-acp-worker:0.1.0`; managed merge of `~/.kimi-code/config.toml` (`providers.she-proxy*`, `api_key_env=SHE_MODEL_PROXY_API_KEY`, official `[tools] disabled=["Agent","AgentSwarm"]`) |
| MiniMax Code (MCode) ACP | `@minimax-ai/code@0.8.8` | `mcode --version` | Node.js `>=22.19 <23 \|\| >=24 <27`; runtime-worker `she-mcode-acp-worker:0.1.0`; allow `@minimax-ai/code` + `better-sqlite3` install scripts; managed `~/.minimax/config.yaml` `custom_provider.she-model-proxy` with `${SHE_MODEL_PROXY_API_KEY}` |
| MiniMax Code (MCode) ACP no-subagent | `@minimax-ai/code@0.8.8` | `mcode --version` | Node.js `>=22.19 <23 \|\| >=24 <27`; runtime-worker `she-mcode-acp-no-subagent-worker:0.1.0`; launcher `she-mcode-no-subagent-sidecar-start`; `SHE_MCODE_WORKER_POLICY=no-subagent` merges verified `agents.default.features.delegation:false`; same install-script allowlist / custom_provider writer |
| Claude Code ACP（GLM / Anthropic Messages） | `@agentclientprotocol/claude-agent-acp@0.118.1` | `claude-agent-acp --version` | Node.js `>=22`; runtime-worker `she-claude-code-acp-worker:0.1.0`; 安装 adapter 与官方 Claude Agent SDK/内置 native Claude CLI；`~/.claude/settings.json` 写入 Anthropic Messages env；镜像体积明显较大 |
| OpenAI Codex ACP（Responses API） | `@agentclientprotocol/codex-acp@2.16.1` | `codex-acp --version` | Node.js `>=22`; runtime-worker `she-codex-acp-worker:0.1.0`; 安装 adapter 与 `@openai/codex` 平台二进制；`~/.codex/config.toml` 写入 `model_providers.she-proxy`（`wire_api="responses"`、`env_key="SHE_MODEL_PROXY_API_KEY"`）；镜像体积明显较大 |
| Qwen Code | `@qwen-code/qwen-code@0.29.1` | `qwen --version` | managed `~/.qwen/settings.json` |
| ZCode ACP bridge | `zcode-acp-server@0.98.0` | `zcode-acp --version` | bridge-only; external ZCode runtime required |

> **2026-12-17 复核更新**：Kimi SHE 自造 minimal 已删除；`kimi-acp-no-subagent` 通过官方 `config.toml [tools] disabled` 禁 `Agent`/`AgentSwarm`，镜像 ENV 固化 `SHE_KIMI_WORKER_POLICY=no-subagent`。MCode `features.delegation:false` 探针已通过并落地为锁版本 0.8.8 的 `mcode-acp-no-subagent` recipe / `she-mcode-acp-no-subagent-worker:0.1.0` 镜像，sidecar 启动时幂等合并并保留用户配置。Kimi/MCode standard/MCode no-subagent/Qwen/dsh worker 镜像均已在真实 Docker 环境构建并通过 runtime sidecar E2E。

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
bridge and requires an external ZCode runtime plus ZCode credentials. Kimi Code
and MCode in contrast ship official ACP stdio entrypoints (`kimi acp` /
`mcode acp`), so their worker images bundle the SHE sidecar only and call the
official binary directly.

## 5.1 Image identity, digest pinning and sandbox version binding

Prebuilt Agent images are content-addressed by Docker. The broker can now bind
and verify that identity instead of trusting a mutable tag alone:

```json
{
  "agentImage": {
    "expectedImageId": "sha256:<64 lowercase hex>",
    "expectedImageDigest": "she-agent-opencode@sha256:<64 lowercase hex>",
    "expectedAgentId": "opencode",
    "expectedVersion": "2.4.2",
    "requireMetadata": true
  }
}
```

Fields are optional but fail closed when supplied:

- `expectedImageId` compares the immutable local Docker image ID;
- `expectedImageDigest` accepts a repository digest or a bare
  `sha256:<64 hex>` digest;
- `expectedAgentId` and `expectedVersion` compare the non-secret
  `she.agent.id` / `she.agent.version` labels;
- `requireMetadata` rejects unlabeled hand-built images before sandbox
  creation.

The same checks are available without creating a sandbox:

```http
POST /v1/images/agent-check
content-type: application/json

{
  "image": "she-agent-opencode:2.4.2",
  "binary": "opencode",
  "expectedImageId": "sha256:<64 lowercase hex>",
  "expectedAgentId": "opencode",
  "expectedVersion": "2.4.2",
  "requireMetadata": true
}
```

The response includes `available`, `compatible`, a metadata-only `issues`
array, and safe `metadata` such as image ID/digest, recipe ID, Agent version,
binary, build schema, base image and install prefix. It never contains provider
keys, capability tokens or other secrets.

When a sandbox is created or recreated, the broker records the resolved
`agentImage` metadata in the registry and exposes it in `SandboxView`:

```json
{
  "image": "she-agent-opencode:2.4.2",
  "imageDigest": "she-agent-opencode@sha256:...",
  "agentImage": {
    "imageId": "sha256:...",
    "agentId": "opencode",
    "agentVersion": "2.4.2",
    "binary": "opencode",
    "buildSchema": 1,
    "pinned": true
  }
}
```

PWA creation automatically pins the local image ID and recipe labels after a
successful Agent check. The Sandboxes card shows the bound image ID/version;
“用当前镜像重建容器” accepts an optional explicit image ID pin. Replacing an
image without an explicit pin is treated as a deliberate re-bind, not as a
silent match for the old image.

Local `docker build` images normally have no `RepoDigests` until pushed, so
`expectedImageId` is the portable pin primitive. Registry-delivered images can
additionally use `expectedImageDigest`.

## 6. Commands

Build a Dockerfile from the exact production module:

```sh
SHE_E2E_AGENT_IDS=opencode \
SHE_E2E_AGENT_BASE_IMAGE=node:24-bookworm \
node scripts/e2e-agent-images.mjs
```

Multiple recipes:

```sh
SHE_E2E_AGENT_IDS=opencode,dsh,pi,mcode-acp,qwen,zcode \
SHE_E2E_AGENT_BASE_IMAGE=node:24-bookworm \
node scripts/e2e-agent-images.mjs
```

The script verifies the built image via the same no-network smoke path as the
companion builder and prints image IDs plus non-secret labels.

Runtime-worker images have dedicated builders:

```sh
pnpm kimi:worker-image
pnpm mcode:worker-image
```

Each builder invokes `scripts/build-runtime-worker-image.mjs` with the matching
recipe and bundles `kimi-acp-sidecar.mjs` / `mcode-acp-sidecar.mjs` from the
adapter packages. `pnpm runtime:assets` now regenerates both sidecar bundles
alongside the Qwen/dsh assets.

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
2. open the sandbox's **应用设置 / 重建** panel;
3. use **构建新镜像并选用** (or rebuild the image externally, then select it
   from **从本地镜像选择**);
4. confirm the auto-discovered image ID and `she.agent.asset-revision`;
5. click **应用设置并重建** — persistent `home/cache/workspace`, capability and
   credential assignment are preserved, and the container is recreated with
   the new image.

Do not delete the persistent data directory unless you intentionally want to
discard the Agent configuration and sessions.
