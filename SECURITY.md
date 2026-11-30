# Security Policy

SHE is a local-first agent control plane that can orchestrate sandboxed agents and may eventually hold access to models, workspaces, and local services. Please treat security reports with care.

## Supported versions

The project is currently in an early `0.1.x` development phase. Only the latest `main` branch and latest published `0.1.x` packages are supported for security fixes.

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

Current sandbox OpenCode `auth.json` storage is an interim configuration and is not the
final credential boundary. See [`docs/ADR-0006-model-credential-boundary.md`](docs/ADR-0006-model-credential-boundary.md).

## Credential operations

Credential and repository-access changes are security-sensitive. Creating or modifying SSH keys,
repository deploy keys, OAuth scopes, repository/environment secrets, webhooks, branch protection,
rulesets, collaborators, or other access-control settings requires the repository owner's explicit
approval before the action is taken.

See [`docs/CREDENTIAL-OPERATIONS-LOG.md`](docs/CREDENTIAL-OPERATIONS-LOG.md) for the incident record,
credential capability boundaries, required approval process, and audit commands.

Temporary credentials, when explicitly approved, must use least privilege, be removed immediately
after use, and be recorded in that log.
