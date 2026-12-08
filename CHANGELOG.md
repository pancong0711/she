# Changelog

All notable changes to SHE are documented here.

## [Unreleased]

### Added

- Completed Agent Runtime WebService Phase 3 and 3.1 for Qwen Code 0: added `QwenCode0DaemonBackend` over `qwen serve` HTTP+SSE, `QwenCode0RuntimeSidecar`/`she-qwen-code0-sidecar`, local Team MCP HTTP server registered through `POST /workspace/mcp/servers`, host-mediated `team_*` tool routing, a `qwen-code-0` control-plane driver, `qwen0` sandbox recipe, a locally built and smoke-tested `she-qwen-code0-worker:0.1.0` image, and conformance tests. Integrated the separate Qwen Code 1.0 Preview research as `qwen-code-1` PoC-only runtime identity; existing 0.29.x command adapter remains the compatibility fallback.
- Completed Agent Runtime WebService Phase 2 for OpenCode: `OpenCodeHttpBackend`, `OpenCodeRuntimeSidecar`, client-MCP tool bridge, TCP/Unix-socket WebSocket transport, Flat Team MCP tools in the production `OpenCodeAgentAdapter`, and sidecar/client-MCP/conformance tests. The direct adapter path is active today; sandbox image packaging can switch to the unified sidecar later.
- Completed Agent Runtime WebService Phase 1: Qoder production entrypoint now uses `QoderSdkBackend` exposed through the shared `RuntimeSidecarServer` and `she-agent-runtime.v1`, control-plane Qoder routing now uses `RuntimeHttpAdapter`/`RuntimeHttpClient`, and team MCP tool/permission/cancel round-trips are covered by sidecar conformance tests. Legacy Qoder bridge exports remain temporarily for migration compatibility.
- Added Phase 0 of the unified SHE Agent Runtime WebService: `@she/agent-runtime` protocol/client/sidecar/conformance modules, capability negotiation, NDJSON prompt streams, host-mediated tool request/reply, interaction routing, optional event subscriptions, and a fake-backend conformance test suite. Qwen Code runtime identities are clarified as `qwen-code-0` (0.29.x) and `qwen-code-1` (1.0 preview).
- Added Qoder-host-mediated Flat Team MCP tools (`team_context`, `team_list_members`, `team_send_message`, `team_list_messages`, `team_delegate_task`, `team_get_task`, `team_read_result`, `team_cancel_child_task`) over the NDJSON bridge tool-request channel, plus depth/fanout/capability guards and persisted team messages. OpenCode/dsh remain task workers without team MCP injection.
- Added Flat Team MVP: SQLite-persisted teams/team members, topic-level active lead selection, team-bound task routing guards against non-members/non-executable agents, delegate-target referential integrity, REST endpoints for teams/members/leaders/active-agent, and PWA team/member/lead management. Model policies are persisted and validated but budget enforcement and A2A MCP delegation remain future work.
- Added per-session and per-topic Chat history clearing via transcript clear boundaries (`historyClearedAt`), preserving immutable Task/Event/Artifact audit history; Chat now opens at the latest message, follows live updates while near the bottom, and offers a jump-to-latest control when the user scrolls up to read history.
- Added topic-centric multi-AgentSession Chat: color-coded session switcher, isolated server-side session transcripts, per-session concurrency guidance, durable `task.user_message` events, unread routing for background sessions, Tasks/Events merged into a History workspace, and OpenCode interactive question/form forwarding with `interaction.requested` events plus reply API. Also fixed stale reused-session outcomes that prematurely completed OpenCode turns before the new prompt or question appeared.
- Added Unix socket path-budget hardening and deterministic short-path fallbacks for Agent HTTP tunnels and control/broker/model-proxy runtime sockets, with real-Docker long-dataRoot verification; hardened model-proxy path-prefix matching so `/v1` cannot authorize `/v1evil`. Global audit recorded in `docs/CODE-AUDIT-2026-12-02.md`.
- Added dsh headless model-proxy support: comment-preserving YAML merge of `llm-pi-ai.providers.she-proxy` and a managed default model without replacing user providers, dsh diagnostics for the profile patch, a real-Docker `dsh --profile headless` smoke through the sidecar, and main-container `/tmp` exec support required by dsh's native-addon loader.
- Added prebuilt Agent image identity pinning: content-addressed `expectedImageId`, optional repository `expectedImageDigest`, recipe/version label validation, broker `agentImage.compatible/issues` results, sandbox-level image version binding in `SandboxView`, and PWA creation/recreate pinning windows.
- Added sandbox diagnostics and safe repair APIs: container/image/home/network/sidecar/capability/token drift checks, one-click repair for stopped containers, missing sidecars and missing capability tokens, plus a PWA diagnostics panel.
- Added explicit sandbox container-log diagnostics through broker `GET /v1/sandboxes/:name/logs`, client/PWA APIs, and a Sandbox card log panel; logs are displayed locally only and are not persisted to events/artifacts/audit.
- The agent-image builder now verifies the built image with a no-network throwaway container and logs the image ID; the Sandboxes form also exposes a direct “check current image Agent” diagnostic.
- The Sandboxes create flow now auto-builds the local preinstalled-Agent image when the user checks “preinstalled Agent” but the selected image is still the recipe base, then re-runs the broker binary check before creation.
- Added companion `agent-image-build` action for both egress and model-proxy recipe sandboxes, allowing bootstrap-independent local preinstalled-Agent images.
- Added companion `agent-image-build` job and a Sandboxes UI action that builds a local preinstalled-Agent image from the selected recipe/base image, with streamed build logs and automatic switch to preinstalled-Agent mode.
- Derived agent registry now deletes persisted sandbox agent registrations once the corresponding sandbox disappears from a successful broker listing, while retaining them when the broker is unavailable; Agents page refreshes the registry every 30 seconds.
- Added preflight agent-binary checks for model-proxy preinstalled-Agent images, preventing auto-stop from missing executables, and surfaced container `lastError` on sandbox cards.
- Added model-proxy detach/reattach and safe API-key deletion: stopped sandboxes can be unassigned before key removal, while running sandboxes block deletion.
- Fixed OpenCode Go preset to the OpenAI Chat Completions base path `https://opencode.ai/inference/go/openai/v1`.
- Added project-wide engineering roadmap and operational readiness dashboard covering companion, control plane, broker, model proxy, credentials, capabilities, sandboxes, agents, and tasks with actionable deep links.
- Added OpenCode Go Base URL preset with safe upstream request headers (`x-opencode-session`), generic capability `upstreamHeaders`, PWA header editor, and real-Docker verification.
- Added model-proxy start self-repair: a missing sidecar token file is re-created by rotating the existing capability, with sidecar rollback if sandbox start fails.
- Added image-cache and lifecycle records clarifying that Docker images are reused globally across sandboxes.
- Added provider Base URL presets (OpenCode Zen, DeepSeek, Aliyun DashScope, Zhipu GLM, Kimi/Moonshot, OpenAI) with manual override, plus path-aware sidecar endpoints so provider path prefixes such as `/compatible-mode/v1` and `/api/paas/v4` are preserved end-to-end.
- Added on-demand model-proxy sidecar image builds from a locally available Node-capable base image, avoiding Docker Hub pulls of local-only sidecar tags in restricted mirror setups.
- Added model-proxy support in the Agent recipe creation path with explicit preinstalled-agent mode, provider Base URL guidance, `maxRequests = 0` unlimited semantics, and clearer credential/key reuse instructions.
- Hidden the sandbox “Install Agent” action once the sandbox already has a verified agent installation.
- Added centralized model-proxy activity feed: broker `GET /v1/model-proxy/audit`, client `modelProxyAuditAll()`, and a PWA Model Access activity table across all current model-proxy sandboxes, plus real-Docker E2E coverage.
- Added model-proxy lifecycle audit history and UI: broker `GET /v1/sandboxes/:name/model-proxy/audit`, safe metadata-only created/rotated/rotate-failed/credential-assigned records, PWA audit panel, automatic 30s sidecar health refresh, and real-Docker E2E assertions.
- Added comment-preserving JSONC merging for OpenCode provider configuration: line/block comments and trailing commas are parsed safely, only `providers.she-proxy` and SHE-managed default model are edited, unknown fields and user comments are preserved, and unsafe duplicates/malformed files remain untouched.
- Added model proxy estimated-cost accounting: provider/model price table via `SHE_MODEL_PROXY_PRICES`, per-capability `maxEstimatedCostUsd` soft budgets, persisted `estimatedCostUsd`/`lastCostUsd`, admin/PWA cost display, CLI `--max-estimated-cost-usd`, and real-Docker E2E assertions.
- Added structured SandboxSpec.workspaceGrant references for auditable Workspace Grant → Sandbox usage.
- Added OpenCode effort→variant fallback so selected thinking intensity is applied to new sessions.
- Added PWA sandbox lifecycle/destroy controls with preserve-data confirmation, workspace grant usage visibility, and per-agent model/variant/effort configuration.
- Added savepoint-backed nested transactions, backup retention/offline restore, event inspector, task lease/lane visualization, agent/event deep links, and further PWA API/page modularization.
- Extended UnitOfWork through worker/TopicQueue/TaskLifecycle/TaskRunner, added v6 aggregate relationship triggers, slow transaction stats, VACUUM INTO backups, v5→v6 migration tests, artifact/admin/gateway routes, and PWA jobs/updates/Packages modules.
- Implemented SqliteDatabaseExecutor and UnitOfWork with transaction-aware repository access, nested transaction support, rollback tests, and application-service integration.
- Added SQLite integrity diagnostics, `GET /v1/admin/store-integrity`, CLI `she store integrity`, ADR-0003 unit-of-work design, and PWA broker API domain split.
- Split control-plane HTTP routes into topics/tasks/agents/schedules modules, reducing server.ts to ~679 lines and adding route-boundary architecture tests.
- Added credential-operations policy and incident record after a temporary GitHub deploy key was created without prior approval; the key was removed and all repository deploy keys verified empty.
- Added global optimization Wave 3 foundation: aggregate SQLite repository modules, SQL-level task/schedule pagination, topic count aggregations, PWA API http/core domains, and additional architecture boundary tests.
- Added global optimization Wave 2 foundation: PWA page modules for Dashboard/Topics/Tasks/Agents, shared route/format helpers, architecture import-boundary tests, and control-plane HTTP validation/error/response modules.
- Added global optimization Wave 1: topic status guards, schedule auto-pause, agent capability checks, schedule run task-status aggregation, grouped PWA navigation with hash deep links, page-aware polling, unsaved-form protection, bounded task/schedule lists, and Topic list N+1 removal.
- Added WP6 Schedule → Task: SQLite v5 schedules/schedule_runs/scheduler_leases, once/interval/cron triggers with IANA timezones, missedRunPolicy, scheduler leader lease, occurrence idempotency, run history, standard Task dispatch with `scheduleId`, PWA Schedules page, and CLI `she schedule ...` commands.

### Fixed

- Fixed the runtime P0 findings from the 2026-12-13 review: long prompt streams no longer inherit the 60-second control-request timeout; OpenCode's production Unix-socket transport now streams NDJSON instead of buffering the entire response (which deadlocked Team MCP tool round-trips); Qwen only advertises `tools.host-mediated` after workspace MCP registration succeeds; OpenCode/Qwen/dsh apply model overrides before each prompt turn; dsh persists non-secret session metadata and explicitly resumes after ACP process/sidecar restarts; Qwen/dsh local Team MCP endpoints require a per-sidecar bearer token; and dsh now advertises `models.prompt-override` consistently. See `docs/20261213-修复-运行时P0与FlatTeam可靠性.md`.
- Fixed Flat Team mailbox reliability further: `team_send_message` accepts an idempotency key, `team_list_messages` supports stable cursor pagination and inbox-only unread semantics, and child-result reconciliation now runs periodically as well as at startup.
- Fixed real-Docker runtime defects found by local E2E: OpenCode now registers SHE Team tools as a location-scoped remote MCP server before session creation (`codemode:false`) so tools are visible to the model and session-id-routed; Qwen runtime MCP registration now supplies the daemon client id, uses Streamable HTTP `httpUrl`, creates/cleans a warm ACP child, and handles Qwen's deferred `tool_search`/`tool_call` bridge; all local MCP servers answer prompts/resources list probes; Qwen dispose retries transient archive conflicts. Added real Docker prompt, Team MCP, cancel, restart+resume and post-restart Team MCP probes to `scripts/e2e-runtime-sidecars.mjs`.
- Added ADR-0009 documenting why PWA is an administration/approval UI rather than the authority source, and why remote gateway users require scoped principals/topic grants instead of a single coarse user permission.
- Fixed runtime concurrency/reliability audit findings: Qwen Code 0 now applies the selected model through the daemon session model endpoint, dsh/Qwen sidecars serialize prompts so host-mediated Team MCP calls cannot be attributed to the wrong Agent/Topic/Task, Sidecar pending tool requests are session-scoped and validate replies, and OpenCode/Qwen persist non-secret sidecar session metadata so container/sidecar restarts can resume existing SHE sessions.
- Fixed Flat Team wake/mailbox reliability: message event plus wake task are committed in one unit of work, child-result wakes are no longer incorrectly coalesced, `team_ack_messages` and `unreadOnly` mailbox reads prevent repeated processing, and cross-team messages must match the current Topic's team.
- Fixed task cancellation/shutdown: `TaskRunner` now forwards abort signals to Agent adapters and calls `agent.cancel` on cancellation; `TaskWorker.stop()` cancels active tasks before waiting, preventing shutdown from blocking for the full agent timeout.
- Fixed Core `0.3.53`/`0.3.54` update failure: bundled CJS `yaml` produced `Dynamic require of "process" is not supported` in the ESM broker bundle. Core ESM bundles now install a `createRequire` banner, and `build:core` runs a real control-plane + broker Unix-socket health smoke before producing release manifests.
- Fixed long-running Chat/Task failures with `invalid or expired proxy capability`: model-proxy capabilities now default to a 30-day TTL, rotation renews the lifetime, expired/near-expiry grants are automatically reissued at sandbox start/health/repair and Agent resolution, the sidecar token is atomically replaced, old grants are revoked, and `SandboxView.modelProxy.expiresAt` is surfaced in the PWA.
- Fixed companion 0.7.47 upgrade failure: the release bundle omitted `apps/companion/credentials.mjs`, so the new process crashed on startup and the stable supervisor rolled back to 0.7.44. The bundle now copies every runtime module and runs a recursive import-resolution verifier before publishing; companion bumped to 0.7.48.
- Introduced the unified `SHE_HOME` app layout (app/core/config/state/run/bin/workspaces), with legacy-layout detection and a safe copy migration API/CLI.
- Start scripts now use an installed launcher immediately and only bootstrap from the network on first install or explicit launcher repair.
- New installs use `SHE_HOME/bin` and write both `she` and `she-companion` commands; legacy installs keep their old command location.
- Core update channel is Pages-first with GitHub Release fallback, and Pages hosts the matching core bundle.
- Marked the built-in Feishu gateway as legacy; new deployments should use feishu4dsh standalone gateway.
- Added unified App/Core update status and PWA Settings controls for version checks and SHE_HOME migration.

- Companion page updates now honor the manifest's absolute `bundle.url` instead of resolving it against the GitHub Pages channel directory, which previously downloaded an HTML 404 page.
- `start.sh` / `start.ps1` now fall back from curl to Node fetch, then to a Pages-hosted launcher mirror, and finally to an already installed launcher when GitHub release downloads fail.
- PWA builds now emit `she-launcher.mjs` beside the Pages channel manifest so first installs have a second bootstrap host.
- Companion 0.7.9 and core 0.3.2 releases include the gateway.v1 `POST /v1/messages` direct-message endpoint; companion bundle/launcher also have checksum-verified GitHub Pages fallback mirrors for unreliable release downloads.

### Added

- Added Sandbox creation form and detailed Agent Migration mount/network/runtime guidance.
- Added headless persistence checks (systemd --user, linger, companion autostart, OpenCode/Feishu health) to environment preflight.
- Expanded Docker rootless steps 12–17 with systemd --user, Docker context, rootless verification, linger, and headless deployment guidance.
- Fixed Docker install guide API to include mirror alternatives, enabling the Packages install-source dropdown.
- Fixed service worker caching live /api responses; companion shutdown now shows offline and environment/package data refreshes correctly.
- Added Docker install-source dropdown, direct environment recheck/result refresh, and clearer Core action wait states.
- Added Packages sandbox image presets/default resources, local image detection, Agent Migration defaults, equal-height scrollable package cards, and explicit single-worker Chat notice.
- Added Linux /proc socket-owner fallback to terminate orphaned cores that predate /v1/admin/shutdown.
- Added China Docker CE apt mirror alternatives (Aliyun/TUNA/USTC) with official signing-key fingerprint verification.
- Docker rootless guide now uses Docker's official apt packages (`docker-ce-rootless-extras` + uidmap/slirp4netns/fuse-overlayfs) instead of requiring the rootless curl script.
- Clarified subordinate UID/GID: Ubuntu users often already have ranges; only add them when the explicit check is empty.
- Fixed core startup SQLite parent-directory creation and DB file permissions; companion now pre-creates the default DB directory before launching core.
- Fixed core updates to force-reinstall an existing target version and roll back on installer failure.
- Added authenticated control-plane admin shutdown so companion can recover external/orphaned core processes.
- Docker installation guidance is now rootless-first and provides per-command explanations; do not add the user to the root docker group by default.
- Added separate PWA build / companion API version display and a one-click local service-worker/cache reset for version-mismatch diagnosis.
- Added task report artifacts: successful tasks persist Markdown reports, emit artifact events, and expose list/download APIs with Chat download links.
- Audit fixes: reset supervisor restart budget after stable uptime, launch supervisor from Windows installer, and quote Windows/XDG autostart paths.
- Gateway page with loopback-only feishu4dsh health probing and explicit external secret boundary.
- Added Gateway configuration/status page with loopback-only feishu4dsh health probing and explicit external secret boundary.
- Added user-level companion login autostart, installed-bundle source-job guards, and distro-specific Docker installation commands.
- Companion 0.3.1 binds Agent Migration workspace mounts to explicit authorization IDs and publishes the new release tag.
- Agent Migration now binds reused/legacy workspace mounts to explicit Workspaces authorization IDs; read-only authorizations can only be legacy read-only mounts.
- Added supervisor-managed companion restart/shutdown/update from the PWA, with version display, SHA-256 verification, and startup-failure rollback.
- Companion 0.2.1 adds no-cache headers for start scripts/manifest and network-first service worker updates, plus reliable launcher version checks and stale-process detection.
- Companion release tag moved to `v0.2.0-companion.2` to avoid stale GitHub release manifest CDN content; release assets are treated as immutable.
- Fixed launcher update detection (`-x` check on non-executable server.mjs) and added explicit stale-companion process detection to avoid silent EADDRINUSE failures.
- Companion version is now decoupled from the root/core package version; new companion release `v0.2.0-companion.1` fixes stale launcher update detection.
- Added a workspace authorization registry and PWA Workspaces page with leaf-directory validation, read-only/read-write intent, realpath checks, and 0600 persistence.
- Added `/api/platform` and an Install & Doctor platform support matrix with explicit verified / implemented-unverified / design-only / unsupported statuses.
- Added read-only Agents page and `GET /v1/agents` with OpenCode health, worker configuration, credential-file path only, and workspace authorization details.
- Added explicit first-run Core install actions and moved source-only dependency/build/test actions into a clearly labelled developer-tools section.
- Expanded Packages into a dependency catalog with requirement/usage metadata, platform-specific install commands, copy buttons, official docs links, and entries for git/bash/curl/tar/SHA-256/OpenCode alongside Docker/Node/pnpm/companion/core.
- Improved preflight diagnostics: required vs optional/sandbox capabilities, Docker ENOENT/permission/daemon guidance, remediation text, and explicit `succeeded-with-warnings` messaging in Install & Doctor.
- Local AI agent discovery and containerization migration assistant: process/port/cwd scan, dry-run plans, explicit credential-directory read-only mounts, broker-validated host mounts, one-click sandbox migration jobs, rollback on partial failure, and PWA Agent Migration page.
- Core SHE protocol v1 for gateway, agent, and sandbox boundaries.
- Task/Topic state machines, event cursor model, serial topic queue, leases, and recovery.
- SQLite persistence with schema migrations and ephemeral request spool.
- TaskRunner and OpenCode agent adapter.
- Control-plane gateway.v1 Unix-socket server.
- Sandbox broker with fixed path template, Docker runtime abstraction, inbox/outbox routing, registry, and audit log.
- Public `@she/protocol` / `@she/client` packaging and gateway golden fixtures.
- Reference gateway bridge and feishu4dsh integration/migration docs.
- CI workflow and public repository hygiene files.
- Vue 3/Vite PWA shell, local loopback host, control-plane/broker API proxy, manifest, service worker, read-only Dashboard/Tasks/Sandboxes pages, onboarding/companion connection, PNG install icons, and GitHub Pages deployment.
- PWA Install & Doctor page with allowlisted local jobs, environment checks, dependency/build/test actions, and live NDJSON logs.
- Public package release `v0.1.0-packages.1` with protocol/client/gateway-sdk tarballs and pnpm override consumption guidance.
- ADR-0001 defining a stable companion layer, replaceable core bundles, `companion-api.v1`, and a stable `run-core` entrypoint with staged updates and rollback.
- Extracted `apps/companion`, added companion v1 status/capability APIs, `run-core` supervisor entrypoints, and a deterministic release manifest generator.
- Added mandatory environment preflight before dependency installation, live check results in PWA, and `/api/preflight`.
- Added ADR-0002: SHE never executes or requests root; preflight checks non-root UID and warns when Docker access is root-equivalent rather than rootless.
- Added user-level bootstrap scripts and a companion `bootstrap` job for installing pnpm without sudo; PWA reruns preflight after bootstrap.
- Added esbuild core bundles, stable `run-core` entrypoint resolution, user-level versioned core installation, and SHA-256 release manifest generation.
- Added companion core supervisor and two-phase update flow with staged download, SHA verification, stop/switch/start, health checks, automatic rollback, and PWA update UI.
- Published core bundle `v0.1.0-core.1` with release manifest and SHA-256-verifiable bundle.
- Added checksum-verified companion bundle/installer, PWA download links, and an explicit no-online-self-update boundary for companion.
- Added assignment-assistant-style one-click launchers (`start.bat`, `start.ps1`, `start.command`, `start.sh`) that download, verify, install, start companion, and open the PWA without root.
- Added companion package inventory API and PWA Packages page for companion/core/runtime status, launcher downloads, core updates, and user-level pnpm bootstrap.
- Added control-plane OpenCode worker, persisted agent events, gateway agent.delta mapping, and PWA Chat for task submission and live agent output.
- Added PWA settings for worker/OpenCode/workspace/model configuration with a 0600 companion config file and core restart application.
