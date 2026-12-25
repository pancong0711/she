# Security Policy

SHE is a local-first agent control plane that can orchestrate sandboxed agents and may eventually hold access to models, workspaces, and local services. Please treat security reports with care.

## Supported versions

SHE is under active development. Security fixes are applied to the latest `main` branch and the
latest published dev/stable artifacts on the supported release channels:

- Companion dev channel (`0.8.x-dev.N`) and Core dev channel (`0.4.x-dev.N`);
- latest stable Companion/Core release, when published;
- public `@she/*` packages from the most recent supported release line.

Older dev builds and superseded package versions are not supported. Security fixes are released
as soon as practical through the dev channel; promotion to stable follows the release checklist.

## Reporting a vulnerability

Please do **not** open a public issue for a suspected vulnerability.

Preferred reporting channels:

1. Use GitHub's private vulnerability reporting / security advisory flow for this repository.
2. If that is unavailable, contact the repository owner privately and include:
   - affected version/commit;
   - reproduction steps;
   - impact;
   - whether credentials, sandbox isolation, or broker policy are involved.

## Security boundaries

The project explicitly documents these boundaries:

- the broker is the only component intended to hold Docker control;
- agents must not receive Docker or broker sockets;
- channel adapters hold platform secrets, not SHE core;
- static bearer tokens are an early local-development mechanism and are not a substitute for OS peer credentials;
- OpenCode permission rules are defense-in-depth, not an OS sandbox;
- local control-plane sockets must remain local-only until authenticated remote transport is designed;
- SHE never executes `sudo`/`su`/`pkexec`, never asks for root credentials, and never silently installs system-level components;
- the companion must run as a normal user; root-owned Docker access is detected and reported as a risk, not treated as rootless isolation.

Do not include real credentials, private keys, customer data, or unredacted logs in reports or test fixtures.

## Model credential boundary

Long-lived model provider credentials belong on the host side, not inside an untrusted
sandbox. Passing a raw API key into a sandbox on every call via an environment variable,
argv, stdin or a temporary file is not a security boundary: an agent with tool/shell
access can read it, and prompt injection can exfiltrate it.

The target design is a host-side model credential broker / egress proxy. The sandbox
receives only an opaque, revocable, per-sandbox capability token and a restricted
provider endpoint; the proxy validates the token and destination, injects the real
provider credential out-of-band, redacts logs, and enforces model/quota policy. Direct
sandbox egress must be blocked so the proxy cannot be bypassed.

The host-side implementation now includes a file-backed credential store, opaque per-sandbox
capabilities with TTL/revocation, path/model allowlists, request/byte/token/cost budgets,
metadata-only audit and a model-proxy sidecar on an internal-only Docker network. The proxy
re-validates the upstream host policy and resolves/pins the destination address at connection
time (no redirects) so DNS rebinding cannot bypass issue-time checks. File-backed credentials
remain the current production backend; OS keychain migration and real Windows/macOS Docker
Desktop acceptance are still pending. See
[`docs/ADR-0006-model-credential-boundary.md`](docs/ADR-0006-model-credential-boundary.md) and
[`docs/ADR-0008-model-proxy-sidecar-network.md`](docs/ADR-0008-model-proxy-sidecar-network.md).

## Host mount boundary

Host mounts are owner-authorized capability grants, not a sandbox-controlled filesystem view.
The broker fails closed when a mount source is a filesystem root, the user home itself, a
protected system path (for example `/etc`, `/usr`, `/proc`, `/sys`, `/var/run`, `/var/lib/docker`),
a protected credential/config path (for example `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.docker`,
`~/.config/gcloud`, `~/.config/gh`, `~/.config/she`, `~/.config/opencode`, `~/.local/share/she`,
`~/.local/state/she`, `~/.npmrc`, `~/.netrc`, `~/.git-credentials`), a descendant of one of those
paths, or an **ancestor** that contains one of them. The ancestor check applies uniformly to
`workspace`, `legacy` and `home` mount targets and runs after `realpath`, so symlink aliases are
covered. Credential `home` mounts are read-only and must resolve inside the user home.

Selecting a parent directory such as `~/.config`, `~/.local` or the home directory is therefore
rejected: a read-only bind of a parent would expose every protected child below it. The companion
applies the same preflight before producing a migration plan and warns that a selected directory
exposes all of its descendants. See `apps/broker/src/host-mounts.ts` and
`apps/companion/local-agents.mjs`.

## Attachment store quotas and lifecycle

Inbound gateway attachments are host-side durable data and are bounded independently of the
single-request body limit:

- per-file maximum (`SHE_ATTACHMENT_MAX_BYTES`, default 10 MiB);
- cumulative store byte and file quotas (`SHE_ATTACHMENT_MAX_TOTAL_BYTES`, default 1 GiB;
  `SHE_ATTACHMENT_MAX_FILES`, default 10,000);
- cumulative per-connector byte and file quotas (`SHE_ATTACHMENT_MAX_CONNECTOR_BYTES`, default
  512 MiB; `SHE_ATTACHMENT_MAX_CONNECTOR_FILES`, default 5,000). Owner uploads count against the
  global quota only.

Quota checks and reservation are serialized under a per-store lock, so concurrent uploads cannot
overshoot limits; a failed write leaves no metadata or byte file behind. Unreferenced uploads
expire after `SHE_ATTACHMENT_TTL_MS` (default 7 days). A periodic sweep
(`SHE_ATTACHMENT_CLEANUP_INTERVAL_MS`, default 1 hour) removes expired unreferenced files,
refreshes expiry for attachments still referenced by durable tasks, and removes crash-orphaned
`.bin`/metadata/temp files idempotently. Owner-only diagnostics are exposed at
`GET /v1/admin/attachments`. The full-state backup bundle currently copies SQLite databases,
selected config files and the credential store; it does **not** copy attachment blobs. Back up
`SHE_ATTACHMENTS_ROOT` separately if attachment history is required, and monitor both that
partition and the configured quotas.

## Event-stream resource bounds

Long-lived `/v1/events` connections enforce explicit memory and backpressure limits:

- per-connection live queue count/byte caps (`eventStreamMaxQueueEvents`, default 1024;
  `eventStreamMaxQueueBytes`, default 4 MiB);
- a bounded per-connection dedup window (`eventStreamDedupWindow`, default 4096) that is consumed
  only by authorized, deliverable events;
- `response.write()` backpressure with a drain timeout (`eventStreamWriteTimeoutMs`, default
  15 seconds);
- slow or stalled consumers are disconnected without blocking the shared poller or healthy
  streams.

Owner-only diagnostics at `GET /v1/admin/event-streams` report active/total connections, queue
depth, dedup window use, slow-consumer disconnects and write timeouts. Streams are read-only
replay+live views and never accept client-supplied event data.

## Model proxy upstream resolution

The model proxy enforces an upstream policy at capability issue/rebind time and again on every
connection. Private, loopback, link-local and metadata addresses are blocked when
`allowPrivateHosts` is disabled (the control-plane default); host allowlists are rechecked.
Node's HTTP(S) client receives a validated, connection-time DNS lookup and connects to the exact
resolved address while preserving TLS SNI and the original `Host` header. Redirects are rejected
rather than followed. This closes the DNS-rebinding/TOCTOU gap between capability issuance and
later requests.

## Credential operations

Credential and repository-access changes are security-sensitive. Creating or modifying SSH keys,
repository deploy keys, OAuth scopes, repository/environment secrets, webhooks, branch protection,
rulesets, collaborators, or other access-control settings requires the repository owner's explicit
approval before the action is taken.

See [`docs/CREDENTIAL-OPERATIONS-LOG.md`](docs/CREDENTIAL-OPERATIONS-LOG.md) for the incident record,
credential capability boundaries, required approval process, and audit commands.

Temporary credentials, when explicitly approved, must use least privilege, be removed immediately
after use, and be recorded in that log.
