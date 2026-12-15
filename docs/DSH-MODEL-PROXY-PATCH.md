# dsh headless model-proxy profile patch

> Status: implemented; dsh `0.3.0-rc.2` headless smoke covered by
> `pnpm e2e:dsh-model-proxy`; ACP sidecar is the recommended dsh runtime.
> Related: `docs/SANDBOX-AGENT-CONFIG.md`, `docs/AGENT-RUNTIME-RECIPES.md`,
> `docs/ADR-0008-model-proxy-sidecar-network.md`.

## 1. Why a profile patch

dsh models and providers live in its profile overlay layers, not in a simple
environment variable:

```text
$DSH_HOME/profiles/<profile>/cordis.patch.yml
```

For the one-shot command runtime the profile is `headless`; for the ACP
sidecar it is `acp`. The minimal-face ACP variant is the same `acp` profile
plus the `acp-minimal` `--patch` overlay, so it reads the same profile
patch. SHE writes the same managed provider patch to both profiles. The retired `dsh-web` runtime's `web` profile is intentionally no
longer managed. A model-proxy sandbox must route dsh's `llm-pi-ai` provider
through the per-sandbox sidecar endpoint and a non-secret placeholder
credential reference.

The dsh overlay format is an ordered YAML list. A later entry with the same
plugin `id` replaces the earlier entry's complete config, so SHE cannot safely
emit a second independent `llm-pi-ai` layer: doing so would erase the user's
other providers.

## 2. Managed merge

When a model-proxy sandbox is created with `agentKind: dsh`,
`autoConfigureAgent: true` and at least one `allowedModels` entry, the broker
reads or creates:

```text
/home/agent/.dsh/profiles/headless/cordis.patch.yml
```

It modifies only SHE-owned state:

```yaml
- id: llm-pi-ai
  config:
    providers:
      she-proxy:
        displayName: SHE model proxy
        apiKeyEnv: SHE_MODEL_PROXY_API_KEY
        api: openai-completions
        baseURL: http://she-<sandbox>-model-proxy:8080/v1
        compat:
          supportsDeveloperRole: false
          maxTokensField: max_tokens
        models:
          - id: <allowed model>
            name: <allowed model>
- id: agent-default-model
  config:
    provider: she-proxy
    model: <first allowed model>
```

Guarantees:

- existing `llm-pi-ai` providers and arbitrary plugin entries are preserved;
- YAML comments attached to existing nodes are preserved by the YAML document
  edit;
- an existing user `agent-default-model` entry is never replaced;
- an existing `she-proxy` default model is updated when `allowedModels` changes;
- repeated calls are idempotent and do not duplicate entries;
- malformed YAML, duplicate managed plugin ids or unexpected node types are
  left untouched and reported as `preserved`;
- the file is written atomically with mode `0600`.

The resulting status is exposed through
`SandboxView.modelProxy.agentConfig` as `configured`, `merged` or `preserved`.

## 3. Security boundary

The generated file contains only:

- the internal sidecar endpoint;
- the literal placeholder `SHE_MODEL_PROXY_API_KEY`;
- provider/model metadata.

It never contains the provider API key or the opaque capability token. The
sidecar owns the capability token file and injects the real provider
Authorization header on the host side.

The legacy dsh headless command adapter still does not support SHE model
discovery or per-agent model override. The dsh ACP sidecar can discover models
through ACP. The managed profiles select the first allowed model as the dsh
default; changing the model list on a new sandbox/reconfiguration updates that
default.

## 4. Runtime correction discovered by real smoke

dsh's native addon loader materializes a helper binary under `os.tmpdir()` and
`dlopen`s it. The main sandbox container previously mounted `/tmp` with
`noexec`, producing:

```text
No usable native binding found for node-addon-require-builtin-linux-x64-gnu
```

The main-container `/tmp` is now:

```text
rw,exec,nosuid,size=256m
```

This does not change the sandbox security boundary: the main container is the
untrusted workload and may already execute arbitrary agent/tool code from
`/home/agent` and `/workspace`. `/tmp` remains an isolated, size-bounded tmpfs
with `nosuid`, read-only rootfs, `cap-drop ALL` and `no-new-privileges`. The
model-proxy sidecar keeps its smaller `noexec` `/tmp`.

## 5. Verification

```sh
pnpm build
bash scripts/build-model-proxy-sidecar.sh
SHE_E2E_AGENT_IDS=dsh \
SHE_E2E_AGENT_BASE_IMAGE=node:24-bookworm \
SHE_E2E_KEEP=1 node scripts/e2e-agent-images.mjs
SHE_E2E_DSH_IMAGE=she-agent-dsh:e2e-latest pnpm e2e:dsh-model-proxy
```

The real-Docker smoke asserts:

- dsh image version and recipe identity;
- generated YAML contains only the managed provider/default model;
- `dsh --profile headless --dump-config` composes `she-proxy` and the expected
  model;
- `dsh --profile headless "<prompt>"` exits 0 and prints the fake upstream
  response;
- the upstream receives the host provider key from the sidecar;
- the sandbox environment contains neither the provider key nor a capability
  token.
