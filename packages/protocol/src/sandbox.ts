/** sandbox protocol v1: SHE control plane <-> sandbox providers/broker. */

import type {
  ArtifactRef,
  CapabilitySet,
  ExtensionBag,
  ProtocolHello,
  ProtocolVersion,
  ProtocolWelcome,
  SheError,
} from './common.js'
import { SANDBOX_PROTOCOL_VERSION } from './common.js'

export type SandboxProtocolVersion = typeof SANDBOX_PROTOCOL_VERSION

export type KnownSandboxCapability =
  | 'sandbox.create'
  | 'sandbox.start'
  | 'sandbox.stop'
  | 'sandbox.restart'
  | 'sandbox.destroy'
  | 'sandbox.inspect'
  | 'sandbox.stats'
  | 'sandbox.message'
  | 'sandbox.inbox_file'
  | 'sandbox.registry'
  | 'sandbox.audit'
  | 'sandbox.host-mount'
  | 'sandbox.shared-mount'
  | 'sandbox.command'
  | 'sandbox.exec'
  | 'sandbox.apply-settings'
  | 'sandbox.network-migrate'
  | 'image.pull'
  | 'image.inspect'

export type SandboxCapability = KnownSandboxCapability | (string & {})

export interface SandboxHello extends ProtocolHello {
  readonly protocolVersions: readonly [SandboxProtocolVersion, ...ProtocolVersion[]]
}

export interface SandboxWelcome extends ProtocolWelcome {
  readonly protocolVersion: SandboxProtocolVersion
  readonly capabilities: CapabilitySet
}

/**
 * @deprecated Legacy metadata only. It does not participate in sandbox
 * routing, lifecycle, or capability checks. New clients should not ask users
 * to choose it; the PWA sends `utility` until protocol v2 removes the field.
 */
export type SandboxRole = 'standalone' | 'main' | 'worker' | 'observer' | 'utility'
export type SandboxAgentRole = 'secretary' | 'worker' | 'custom'
export type SandboxNetworkMode = 'none' | 'egress' | 'egress-proxy' | 'model-proxy'
export type SandboxStatus = 'pending' | 'running' | 'stopped' | 'failed' | 'destroyed' | 'unknown'

export interface SandboxResources {
  readonly cpus?: number
  readonly memoryMb?: number
  readonly pids?: number
}

/**
 * A host directory explicitly mounted into a sandbox.
 *
 * Host mounts are intentionally coarse and target-constrained: users can
 * replace the sandbox workspace, expose one legacy directory read-only, or
 * mirror a directory under the sandbox agent home. The broker resolves and
 * validates every source with realpath before Docker sees it.
 */
export type SandboxHostMountTarget =
  | { readonly kind: 'workspace' }
  | { readonly kind: 'legacy' }
  | { readonly kind: 'home'; readonly path: string }

export interface SandboxHostMount {
  /** Absolute host path. Root, critical system directories and home itself are rejected. */
  readonly source: string
  readonly target: SandboxHostMountTarget
  /** Defaults to true. Workspace mounts are normally read-write. */
  readonly readOnly?: boolean
}

/**
 * A broker-managed shared directory mounted into a sandbox.
 *
 * Shared resources are created through the broker API and live under a
 * broker-owned host root, never inside another sandbox's private data tree.
 * At most one sandbox may mount a resource read-write; other authorized
 * sandboxes mount it read-only. The broker derives the container path
 * (`/shared/<resourceId>`) and does not accept host paths here.
 */
export interface SandboxSharedMount {
  /** Shared resource id previously created through the broker. */
  readonly resourceId: string
  /** Defaults to true (read-only). Only the resource owner may request rw. */
  readonly readOnly?: boolean
}

export interface CreateSandboxSharedResourceRequest {
  /** Optional stable id; generated when omitted. */
  readonly id?: string
  /** Human-readable resource name. */
  readonly name?: string
  /** When set, only a sandbox carrying this agentId may mount the resource read-write. */
  readonly ownerAgentId?: string
  /** Optional absolute epoch milliseconds after which the broker may purge an unmounted resource. */
  readonly expiresAt?: number
}

export interface SandboxSharedMountBindingView {
  readonly sandboxName: string
  readonly agentId: string
  readonly readOnly: boolean
}

export interface SandboxSharedResourceFileWriteRequest {
  /** Path relative to the shared resource root, e.g. downloads/spec.pdf. */
  readonly relativePath: string
  readonly bytesBase64: string
  readonly sha256?: string
}

export interface SandboxSharedResourceFileWriteReceipt {
  readonly resourceId: string
  readonly relativePath: string
  readonly bytes: number
  readonly sha256: string
}

/** Host-mediated publish of one sandbox /outbox file into a shared resource. */
export interface SandboxSharedResourcePublishRequest {
  readonly resourceId: string
  readonly fromOutbox: string
  readonly toResourcePath: string
  readonly expectedSha256?: string
}

export interface SandboxSharedResourcePublishReceipt {
  readonly resourceId: string
  readonly fromOutbox: string
  readonly resourcePath: string
  readonly containerPath: string
  readonly bytes: number
  readonly sha256: string
}

export interface SandboxSharedResourceView {
  readonly id: string
  readonly name: string
  readonly ownerAgentId?: string
  /** Container-visible mount path used when the resource is bound. */
  readonly mountPath: string
  readonly createdAt: number
  readonly updatedAt: number
  /** Absolute epoch milliseconds when an unmounted resource becomes eligible for broker cleanup. */
  readonly expiresAt?: number
  /** Sandboxes currently mounting this resource. */
  readonly mounts: readonly SandboxSharedMountBindingView[]
}

/** Container-visible shared mount on one sandbox. */
export interface SandboxSharedMountView {
  readonly resourceId: string
  readonly mountPath: string
  readonly readOnly: boolean
}

/** Policy-only detach request for one stopped sandbox. Never starts a container. */
export interface SandboxSharedMountDetachRequest {
  /** Shared resource ids to remove. Omit when `all` is true. */
  readonly resourceIds?: readonly string[]
  /** Remove every shared mount from the sandbox policy. */
  readonly all?: boolean
  /** Optional non-secret operator reason retained in the audit log. */
  readonly reason?: string
}

/** One mounted sandbox preventing direct shared-resource deletion. */
export interface SandboxSharedResourceDeleteBlocker {
  readonly sandboxName: string
  readonly agentId: string
  readonly readOnly: boolean
  readonly sandboxStatus: SandboxStatus
  /** True when the sandbox is already non-running and can be policy-detached immediately. */
  readonly canPolicyDetach: boolean
  /** True when the sandbox must be stopped before a policy-only detach can run. */
  readonly requiresStop: boolean
  readonly pendingRecreate: boolean
  readonly suggestedAction: 'policy_detach' | 'stop_then_detach' | 'unbind'
  readonly detail: string
}

/** Structured result of checking whether a shared resource can be removed. */
export interface SandboxSharedResourceDeletionView {
  readonly resourceId: string
  readonly deletable: boolean
  readonly blockers: readonly SandboxSharedResourceDeleteBlocker[]
}

/** API protocol a model-proxy Provider Route is known to speak. */
export const MODEL_PROXY_API_PROTOCOLS = ['openai-chat', 'openai-responses', 'anthropic-messages'] as const
export type ModelProxyApiProtocol = typeof MODEL_PROXY_API_PROTOCOLS[number]

/** How the host model proxy authenticates to the upstream provider. */
export const MODEL_PROXY_AUTH_MODES = ['bearer', 'x-api-key'] as const
export type ModelProxyAuthMode = typeof MODEL_PROXY_AUTH_MODES[number]

/** Non-secret model metadata attached to one Provider Route. */
export interface SandboxModelProxyRouteModelSpec {
  readonly id: string
  readonly name?: string
  readonly efforts?: readonly string[]
}

/** One credential-backed provider route exposed to a sandbox through the model proxy. */
export interface SandboxModelProxyRouteSpec {
  /** Stable URL-safe route id, unique within the sandbox. */
  readonly id: string
  readonly provider: string
  readonly credentialId: string
  readonly upstreamBaseUrl: string
  /** Optional upstream API protocols enabled for this route (multi-select for gateways). */
  readonly apiProtocols?: readonly ModelProxyApiProtocol[]
  /** Optional host-credential header mode; defaults to bearer. */
  readonly authMode?: ModelProxyAuthMode
  /** Absolute path prefixes the sandbox may call through this credential route. */
  readonly allowedPathPrefixes?: readonly string[]
  readonly allowedModels?: readonly string[]
  /** Optional names/efforts for models in `allowedModels`. */
  readonly models?: readonly SandboxModelProxyRouteModelSpec[]
  /** Non-secret headers injected into upstream provider requests. */
  readonly upstreamHeaders?: Readonly<Record<string, string>>
  readonly ttlMs?: number
  readonly maxRequests?: number
  readonly maxRequestBytes?: number
  readonly maxTotalTokens?: number
  /** Optional soft estimated-cost budget in USD using the host price table. */
  readonly maxEstimatedCostUsd?: number
}

/** Non-secret model proxy provisioning intent. Capability tokens are never stored in this object. */
export interface SandboxModelProxySpec {
  /**
   * Legacy single-route fields. New clients should provide `routes`.
   * They remain required so old protocol consumers keep compiling.
   */
  readonly provider: string
  readonly credentialId: string
  readonly upstreamBaseUrl: string
  /** Optional legacy single-route protocol list; `routes` supersedes it when present. */
  readonly apiProtocols?: readonly ModelProxyApiProtocol[]
  /** Optional legacy single-route auth mode; defaults to bearer. */
  readonly authMode?: ModelProxyAuthMode
  /** Absolute path prefixes the sandbox may call through the credential proxy. */
  readonly allowedPathPrefixes?: readonly string[]
  readonly allowedModels?: readonly string[]
  /** Non-secret headers injected into upstream provider requests. */
  readonly upstreamHeaders?: Readonly<Record<string, string>>
  readonly ttlMs?: number
  readonly maxRequests?: number
  readonly maxRequestBytes?: number
  readonly maxTotalTokens?: number
  /** Optional soft estimated-cost budget in USD using the host price table. */
  readonly maxEstimatedCostUsd?: number
  /** Multiple credential-backed provider routes. When present, supersedes the legacy single-route fields. */
  readonly routes?: readonly SandboxModelProxyRouteSpec[]
  /** Preferred route for the initial managed default model. Defaults to the first route. */
  readonly defaultRouteId?: string
  /** Preferred model for the initial managed default model. Defaults to the first allowed model. */
  readonly defaultModelId?: string
  /** Defaults to true. Writes a non-secret provider config for known agent kinds when possible. */
  readonly autoConfigureAgent?: boolean
}

/** Reassigns an existing sandbox capability to another host credential without exposing secrets. */
/** Converts an existing stopped egress sandbox into a model-proxy sandbox while preserving its home/cache/workspace. */
export interface SandboxModelProxyConversionRequest {
  /** Credential/provider intent for the replacement sidecar. */
  readonly modelProxy: SandboxModelProxySpec
  /** Optional replacement image. Defaults to the stopped sandbox's current image. */
  readonly image?: string
  /** Optional agent binary expected in the preserved home/PATH; checked before conversion commits. */
  readonly expectedBinary?: string
  /** Optional replacement image identity pin. Defaults to the existing pin when the image is unchanged. */
  readonly agentImage?: SandboxAgentImagePin
}

export interface SandboxModelProxyAssignmentRequest {
  readonly provider: string
  readonly credentialId: string
  /** Defaults to the existing capability upstream when omitted. */
  readonly upstreamBaseUrl?: string
  /** Defaults to the existing capability model allowlist when omitted; null clears it. */
  readonly allowedModels?: readonly string[] | null
  /** Optional model display/effort metadata mirroring the host credential route; null clears stale metadata. */
  readonly models?: readonly SandboxModelProxyRouteModelSpec[] | null
  /** Non-secret headers injected into upstream provider requests; null clears old headers. */
  readonly upstreamHeaders?: Readonly<Record<string, string>> | null
  readonly apiProtocols?: readonly ModelProxyApiProtocol[] | null
  readonly authMode?: ModelProxyAuthMode | null
  readonly maxRequests?: number
  readonly maxRequestBytes?: number
  readonly maxTotalTokens?: number
  readonly maxEstimatedCostUsd?: number
}

export interface SandboxModelProxyAgentConfigView {
  readonly status: 'configured' | 'merged' | 'skipped' | 'unsupported' | 'preserved' | 'failed'
  readonly agentKind: string
  readonly path?: string
  readonly detail?: string
}

/** Optional agent runtime metadata. HTTP runtimes publish one loopback-only port; command runtimes use broker exec. */
export interface SandboxAgentRuntimeSpec {
  /** Adapter/agent kind, for example `opencode` or `qwen-code`. */
  readonly kind: string
  /**
   * `http` exposes a long-running service; `command` invokes the agent CLI per
   * session/prompt through the broker. Defaults to `http` for compatibility.
   */
  readonly mode?: 'http' | 'command'
  /** Container-internal HTTP port. Required for `http` mode and published only on 127.0.0.1. */
  readonly containerPort?: number
  /** Health endpoint path for `http` mode, defaults to `/api/info`. */
  readonly healthPath?: string
  /**
   * Host-mediated Team MCP policy — the single Team capability input on a
   * Sandbox. `none` disables Team MCP, `worker` exposes the readonly worker
   * surface, and `coordinator` exposes the full surface and makes the Agent
   * eligible to be selected as a Team's current Coordinator. It does not make
   * the Agent an active Coordinator by itself.
   */
  readonly teamToolsPolicy?: 'none' | 'worker' | 'coordinator'
}

export interface SandboxAgentRuntimeView {
  readonly kind: string
  readonly mode: 'http' | 'command'
  readonly containerPort?: number
  readonly healthPath?: string
  readonly teamToolsPolicy?: 'none' | 'worker' | 'coordinator'
  /**
   * `tcp` uses a loopback-published port; `unix` uses a host Unix socket
   * forwarded by the trusted per-sandbox sidecar on internal networks.
   */
  readonly transport?: 'tcp' | 'unix'
  /** Loopback URL for TCP or a display-only unix:// URL for Unix transport. */
  readonly endpoint?: string
  /** Host Unix socket path for `transport: 'unix'`. */
  readonly socketPath?: string
  readonly state: 'starting' | 'running' | 'stopped' | 'unreachable'
}

export interface SandboxSpec {
  readonly name: string
  /** @deprecated Legacy protocol v1 compatibility field; defaults to `utility` in SHE-managed clients. */
  readonly role: SandboxRole
    /**
   * @deprecated Legacy metadata only; new clients must omit it. Team roles are
   * derived from TeamGroup.coordinatorAgentId and the effective capability
   * profile, never from this field.
   */
  /** @deprecated Legacy metadata; omit on new Sandboxes. */
  readonly agentRole?: SandboxAgentRole
  readonly agentId: string
  readonly image: string
  readonly networkMode: SandboxNetworkMode
  readonly resources?: SandboxResources
  readonly allowedCallers?: readonly string[]
  readonly allowedTargets?: readonly string[]
  readonly maxDelegationDepth?: number
  readonly labels?: Readonly<Record<string, string>>
  readonly extensions?: ExtensionBag
  /** Optional command executed inside the container after the image. */
  readonly command?: readonly string[]
  /** Optional agent server runtime metadata. The broker publishes only the declared port. */
  readonly agentRuntime?: SandboxAgentRuntimeSpec
  /**
   * Explicit host directory mounts, validated by the broker. When no
   * workspace mount is supplied, `/workspace` is a sandbox-local scratch
   * directory; it is not a user project workspace.
   */
  readonly hostMounts?: readonly SandboxHostMount[]
  /**
   * Broker-managed shared directories mounted at `/shared/<resourceId>`.
   * The resource must already exist; at most one sandbox may mount it rw.
   */
  readonly sharedMounts?: readonly SandboxSharedMount[]
  /**
   * Optional automatic model-proxy capability provisioning. Requires
   * `networkMode: 'model-proxy'`; the broker issues/revokes the opaque token
   * and injects it into the sidecar without writing it to the registry.
   */
  readonly modelProxy?: SandboxModelProxySpec
  /** Optional reference to the companion Workspace Grant used for the workspace mount. */
  readonly workspaceGrant?: {
    readonly id: string
    readonly label?: string
  }
  /**
   * Optional content-addressed identity pin for a prebuilt Agent image.
   *
   * The broker validates this metadata before creating or recreating a
   * container. `expectedImageId` is the local Docker image ID (`sha256:...`);
   * recipe images additionally expose non-secret `she.agent.*` labels.
   */
  readonly agentImage?: SandboxAgentImagePin
}

export interface SandboxExecRequest {
  /** argv passed to `docker exec`; never interpreted by the host shell. */
  readonly command: readonly string[]
  /** Optional bounded stdin written to the command. Never included in audit metadata. */
  readonly stdin?: string
  /** Absolute container path under an allowed writable/read-only root. Defaults to /workspace (scratch unless a workspace host mount is configured). */
  readonly cwd?: string
  /** Hard timeout; defaults to 30s and is capped by the broker. */
  readonly timeoutMs?: number
}

export interface SandboxExecResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly truncated: boolean
  readonly timedOut: boolean
  readonly startedAt: number
  readonly finishedAt: number
}

/** Streaming progress for an explicit sandbox image pull. */
export type SandboxImagePullEvent =
  | { readonly type: 'status'; readonly image: string; readonly stage: 'inspect' | 'pull'; readonly message: string }
  | { readonly type: 'progress'; readonly image: string; readonly line: string }
  | { readonly type: 'done'; readonly image: string; readonly cached: boolean }
  | { readonly type: 'error'; readonly error: SheError }

export interface SandboxView {
  readonly name: string
  /** @deprecated Legacy metadata retained for registry compatibility; not shown in the PWA. */
  readonly role: SandboxRole
    /**
   * @deprecated Legacy metadata only; new clients must omit it. Team roles are
   * derived from TeamGroup.coordinatorAgentId and the effective capability
   * profile, never from this field.
   */
  /** @deprecated Legacy metadata; omit on new Sandboxes. */
  readonly agentRole?: SandboxAgentRole
  readonly agentId: string
  readonly status: SandboxStatus
  /** Declared network boundary of the sandbox. */
  readonly networkMode: SandboxNetworkMode
  readonly image?: string
  readonly imageDigest?: string
  /** Resolved non-secret identity/metadata of the container image. */
  readonly agentImage?: SandboxAgentImageMetadataView
  /**
   * The previous container was removed by a policy-only shared-mount detach.
   * The sandbox record and persistent data remain, but `start()` must fail
   * until the sandbox is recreated through the normal recreate/apply path.
   */
  readonly pendingRecreate?: boolean
  /** Non-secret reason recorded when `pendingRecreate` was set. */
  readonly pendingRecreateReason?: string
  readonly createdAt?: number
  readonly startedAt?: number
  readonly health?: 'ok' | 'degraded' | 'unknown'
  /** Last container-level failure, metadata only. */
  readonly lastError?: string
  readonly labels?: Readonly<Record<string, string>>
  readonly agentRuntime?: SandboxAgentRuntimeView
  readonly workspaceMount?: {
    readonly source: string
    readonly readOnly: boolean
    readonly authorizationId?: string
    readonly label?: string
  }
  /** Broker-managed shared directories currently mounted in the container. */
  readonly sharedMounts?: readonly SandboxSharedMountView[]
  /** Present when the sandbox is attached only to an internal model-proxy network. */
  readonly modelProxy?: {
    readonly endpoint: string
    readonly sidecarName: string
    readonly state: 'running' | 'stopped' | 'unreachable'
    readonly capabilityId?: string
    /** Absolute epoch milliseconds when the current capability expires. */
    readonly expiresAt?: number
    readonly provider?: string
    readonly credentialId?: string
    /** True when the sandbox has a sidecar but no active credential/capability. */
    readonly detached?: boolean
    readonly agentConfig?: SandboxModelProxyAgentConfigView
    /** All credential-backed routes exposed to the agent. */
    readonly routes?: readonly SandboxModelProxyRouteView[]
  }
}

/** Safe metadata-only model-proxy lifecycle history for one sandbox. */
export interface SandboxModelProxyAuditEventView {
  readonly at: number
  readonly type: string
  readonly sandboxName: string
  readonly capabilityId?: string
  readonly provider?: string
  readonly credentialId?: string
  readonly detail?: string
}

export interface SandboxModelProxyRouteView {
  readonly id: string
  readonly provider: string
  readonly credentialId: string
  readonly endpoint: string
  readonly capabilityId?: string
  readonly expiresAt?: number
  readonly allowedModels?: readonly string[]
  readonly models?: readonly SandboxModelProxyRouteModelSpec[]
  readonly apiProtocols?: readonly ModelProxyApiProtocol[]
  readonly authMode?: ModelProxyAuthMode
}

export interface SandboxModelProxyHealthView {
  readonly ok: boolean
  readonly sidecarName: string
  readonly checkedAt: number
  readonly detail?: string
}

/** Optional expectation used to pin and validate a prebuilt Agent image. */
export interface SandboxAgentImagePin {
  /** Exact local Docker content ID, for example `sha256:<64 hex chars>`. */
  readonly expectedImageId?: string
  /** Expected repository digest (`repo@sha256:...`) or bare `sha256:<64 hex>` digest. */
  readonly expectedImageDigest?: string
  /** Expected `she.agent.id` recipe label. */
  readonly expectedAgentId?: string
  /** Expected `she.agent.version` package version label. */
  readonly expectedVersion?: string
  /**
   * Expected `she.agent.asset-revision` label. Runtime-worker images hash
   * their sidecar, overlays and launcher into this revision so a fixed tag
   * cannot silently reuse stale runtime content.
   */
  readonly expectedAssetRevision?: string
  /** When true, the image must expose SHE Agent recipe metadata labels. */
  readonly requireMetadata?: boolean
}

export interface SandboxAgentImageCheckRequest extends SandboxAgentImagePin {
  readonly image: string
  /** Agent binary name, for example `opencode` or `qwen`. */
  readonly binary: string
}

/** Non-secret provenance declared by SHE's prebuilt Agent image builder. */
export interface SandboxAgentImageMetadataView {
  /** Immutable local Docker image content ID. */
  readonly imageId?: string
  /** First repository digest when the image was pulled/pushed by digest (if any). */
  readonly imageDigest?: string
  readonly agentId?: string
  readonly agentVersion?: string
  readonly packageName?: string
  readonly binary?: string
  readonly runtimeKind?: string
  readonly modelProxyMode?: string
  readonly modelProxyCompatible?: boolean
  readonly buildSchema?: number
  readonly baseImage?: string
  readonly installPrefix?: string
  /** Content revision of the embedded runtime sidecar/overlays/launcher. */
  readonly assetRevision?: string
  /** True when the sandbox was created/recreated with an explicit identity pin. */
  readonly pinned?: boolean
}

export interface SandboxAgentImageCheckResult {
  readonly image: string
  readonly binary: string
  /** The binary probe succeeded in a no-network container with an empty /home/agent. */
  readonly available: boolean
  /** Binary availability plus every requested identity/recipe expectation matched. */
  readonly compatible: boolean
  /** Metadata-only explanation for a failed compatibility expectation. Never contains secrets. */
  readonly issues: readonly string[]
  readonly detail?: string
  /** Present when the local image exposes SHE Agent build labels or an image ID. */
  readonly metadata?: SandboxAgentImageMetadataView
  readonly checkedAt: number
}

/**
 * Reads a local image's immutable identity and non-secret SHE Agent metadata
 * without running a probe container. Used by the PWA to discover a rebuilt
 * image ID before an explicit recreate/apply-settings confirmation.
 */
export interface SandboxImageInspectRequest {
  readonly image: string
}

export interface SandboxImageInspectResult {
  readonly image: string
  readonly available: boolean
  /** Present when the image exists locally. Contains no secrets. */
  readonly metadata?: SandboxAgentImageMetadataView
  readonly detail?: string
  readonly checkedAt: number
}

export interface SandboxDiagnosticCheckView {
  readonly id: string
  readonly label: string
  readonly status: 'ok' | 'warn' | 'fail'
  readonly detail: string
  readonly repairable: boolean
}

/** Narrow runtime policy patch accepted by container-level apply/recreate. */
export interface SandboxAgentRuntimePolicyPatch {
  readonly teamToolsPolicy?: 'none' | 'worker' | 'coordinator'
}

/** Recreates a stopped sandbox container from the current image while preserving its persistent data. */
export interface SandboxRecreateRequest {
  /** Optional replacement image reference; defaults to the sandbox's recorded image. */
  readonly image?: string
  /** Optional Agent executable expected in the recreated container after home mounts are applied. */
  readonly expectedBinary?: string
  /**
   * Optional image identity pin for the replacement image. `null` explicitly
   * clears the pin (used by transactional rollback); omitted preserves the
   * current rule.
   */
  readonly agentImage?: SandboxAgentImagePin | null
  /**
   * Optional replacement shared-mount bindings. Omit to preserve the current
   * bindings; pass `[]` to detach all shared mounts. The sandbox container
   * must be stopped before recreating, and active work must be drained by the
   * caller.
   */
  readonly sharedMounts?: readonly SandboxSharedMount[]
  /** Optional replacement container resource limits; `{}` clears limits. */
  readonly resources?: SandboxResources
  /** Optional runtime policy patch; omitted preserves the current runtime. */
  readonly agentRuntime?: SandboxAgentRuntimePolicyPatch
}

/** Batch lifecycle mode for control-plane sandbox operations. */
export type SandboxBatchLifecycleMode = 'restart' | 'recreate' | 'stop' | 'apply'

/** How a batch lifecycle operation treats an Agent with active work. */
export type SandboxBatchBusyPolicy = 'skip' | 'wait' | 'force'

/** Target selection for one batch sandbox lifecycle operation. */
export type SandboxBatchLifecycleScope =
  | { readonly kind: 'all' }
  | { readonly kind: 'team'; readonly teamGroupId: string }
  | { readonly kind: 'agents'; readonly agentIds: readonly string[] }

export interface SandboxBatchLifecycleRequest {
  readonly mode: SandboxBatchLifecycleMode
  readonly scope: SandboxBatchLifecycleScope
  /** Defaults to `skip`. `force` requires `confirmForce: true`. */
  readonly busyPolicy?: SandboxBatchBusyPolicy
  /** Recreate only: recompute per-Agent shared mounts before recreating. */
  readonly refreshSharedMounts?: boolean
  /** Recreate only: start an originally stopped sandbox after recreation. Defaults to true. */
  readonly startAfterRecreate?: boolean
  /** Apply mode: container-level settings applied to every selected sandbox. */
  readonly settings?: SandboxApplySettingsPatch
  /** Apply mode: start the sandbox after a successful apply. Defaults to true. */
  readonly startAfterApply?: boolean
  /** Explicit second confirmation required for busyPolicy=force. */
  readonly confirmForce?: boolean
  /** Maximum time busyPolicy=wait waits per sandbox. Defaults to 5 minutes. */
  readonly waitTimeoutMs?: number
  /** Bounded serial/parallel execution; defaults to 1. */
  readonly concurrency?: number
}

export interface SandboxBatchLifecycleItemResult {
  readonly sandboxName: string
  readonly agentId?: string
  readonly status: 'ok' | 'skipped' | 'failed'
  readonly action?: 'restart' | 'recreate' | 'stop' | 'apply'
  readonly reason?: string
  readonly busy?: boolean
  readonly forced?: boolean
  readonly sharedMountsRefreshed?: boolean
  /** True when a recreated sandbox was started afterwards. */
  readonly startedAfterRecreate?: boolean
  /** Apply mode changes and rollback outcome for this sandbox. */
  readonly appliedChanges?: readonly string[]
  readonly sessionsInvalidated?: boolean
  readonly rollbackPerformed?: boolean
}

export interface SandboxBatchLifecycleResult {
  readonly batchId: string
  readonly mode: SandboxBatchLifecycleMode
  readonly busyPolicy: SandboxBatchBusyPolicy
  readonly scope: SandboxBatchLifecycleScope
  readonly refreshSharedMounts: boolean
  readonly startAfterRecreate: boolean
  readonly startAfterApply?: boolean
  readonly startedAt: number
  readonly finishedAt: number
  readonly results: readonly SandboxBatchLifecycleItemResult[]
}

/** Container-level settings that can be applied without switching network family. */
export interface SandboxApplySettingsPatch {
  readonly image?: string
  readonly expectedBinary?: string
  readonly agentImage?: SandboxAgentImagePin
  readonly sharedMounts?: readonly SandboxSharedMount[]
  readonly resources?: SandboxResources
  readonly agentRuntime?: SandboxAgentRuntimePolicyPatch
  /**
   * Same-family model-proxy provider/route update. Only accepted when the
   * sandbox already uses `model-proxy` or `egress-proxy`; switching
   * `networkMode` requires the reversible network-migration path.
   */
  readonly modelProxy?: SandboxModelProxySpec
}

/** Metadata-only summary of proxy/sidecar work performed by apply-settings. */
export interface SandboxApplySettingsProxyResult {
  readonly modeBefore: SandboxNetworkMode
  readonly modeAfter: SandboxNetworkMode
  readonly changed: boolean
  readonly routeCountBefore: number
  readonly routeCountAfter: number
  readonly capabilityReissued: boolean
  readonly sidecarRecreated: boolean
  readonly agentConfigStatus?: SandboxModelProxyAgentConfigView['status']
}

export interface SandboxApplySettingsRequest {
  readonly settings: SandboxApplySettingsPatch
  /** Defaults to `skip`. `force` requires `confirmForce: true`. */
  readonly busyPolicy?: SandboxBatchBusyPolicy
  readonly confirmForce?: boolean
  /** Maximum time busyPolicy=wait waits. Defaults to 5 minutes. */
  readonly waitTimeoutMs?: number
  /** Recompute per-Agent shared mounts before applying (mutually exclusive with settings.sharedMounts). */
  readonly refreshSharedMounts?: boolean
  /** Start the sandbox after a successful apply. Defaults to true. */
  readonly startAfterApply?: boolean
  /**
   * Recreate the main container even when image/settings are unchanged.
   * Used by the explicit “应用设置并重建” action so a stale container can be
   * replaced without requiring a dummy setting change.
   */
  readonly forceRecreate?: boolean
}

export interface SandboxApplySettingsResult {
  readonly status: 'applied' | 'skipped'
  readonly sandbox: SandboxView
  readonly appliedChanges: readonly string[]
  readonly preservedData: readonly string[]
  readonly recreated: readonly string[]
  readonly image?: SandboxAgentImageMetadataView
  readonly sharedMounts: {
    readonly before: readonly SandboxSharedMount[]
    readonly after: readonly SandboxSharedMount[]
    readonly refreshed: boolean
  }
  /** Present for credential-proxy sandboxes; same-family proxy updates never switch network mode. */
  readonly proxy?: SandboxApplySettingsProxyResult
  /** True when image/harness changes make old runtime sessions stale. */
  readonly sessionsInvalidated: boolean
  readonly warnings: readonly string[]
  readonly rollbackPerformed: boolean
  readonly busy?: boolean
  readonly forced?: boolean
  readonly reason?: string
}

/** Target of a reversible sandbox network-family migration. */
export type SandboxNetworkMigrationTarget = SandboxNetworkMode

/**
 * Transactional network-family migration request.
 *
 * Unlike apply-settings, this request explicitly switches `networkMode` between
 * `none`, `egress`, `egress-proxy` and `model-proxy`. The broker rebuilds the
 * network, sidecar, capability files and managed Agent provider config while
 * preserving persistent data, and rolls the whole cutover back on failure.
 */
export interface SandboxNetworkMigrationRequest {
  readonly networkMode: SandboxNetworkMigrationTarget
  /**
   * Target model-proxy configuration. Required when entering credential-proxy
   * networking; optional when moving between `model-proxy` and `egress-proxy`
   * (the current proxy spec is preserved when omitted). Must be omitted for
   * `none` and `egress`.
   */
  readonly modelProxy?: SandboxModelProxySpec
  readonly image?: string
  readonly expectedBinary?: string
  readonly agentImage?: SandboxAgentImagePin
  readonly sharedMounts?: readonly SandboxSharedMount[]
  readonly resources?: SandboxResources
  readonly agentRuntime?: SandboxAgentRuntimePolicyPatch
  /** Start the migrated sandbox after the cutover commits. Defaults to true. */
  readonly startAfterMigration?: boolean
  /** Defaults to `skip`. `force` requires `confirmForce: true`. */
  readonly busyPolicy?: SandboxBatchBusyPolicy
  readonly confirmForce?: boolean
  /** Maximum time busyPolicy=wait waits. Defaults to 5 minutes. */
  readonly waitTimeoutMs?: number
  /** Recompute per-Agent shared mounts before migrating (mutually exclusive with sharedMounts). */
  readonly refreshSharedMounts?: boolean
}

/** Metadata-only summary of a transactional network-family migration. */
export interface SandboxNetworkMigrationResult {
  readonly status: 'migrated' | 'skipped'
  readonly sandbox: SandboxView
  readonly modeBefore: SandboxNetworkMode
  readonly modeAfter: SandboxNetworkMode
  readonly appliedChanges: readonly string[]
  readonly preservedData: readonly string[]
  readonly recreated: readonly string[]
  readonly image?: SandboxAgentImageMetadataView
  readonly sharedMounts: {
    readonly before: readonly SandboxSharedMount[]
    readonly after: readonly SandboxSharedMount[]
    readonly refreshed: boolean
  }
  readonly proxy?: SandboxApplySettingsProxyResult
  readonly sessionsInvalidated: boolean
  readonly warnings: readonly string[]
  readonly rollbackPerformed: boolean
  readonly busy?: boolean
  readonly forced?: boolean
  readonly reason?: string
}

export interface SandboxDiagnosticsView {
  readonly name: string
  readonly checkedAt: number
  readonly ok: boolean
  readonly checks: readonly SandboxDiagnosticCheckView[]
}

export interface SandboxRepairResultView {
  readonly before: SandboxDiagnosticsView
  readonly after: SandboxDiagnosticsView
  readonly actions: readonly string[]
  readonly sandbox: SandboxView
}

export interface SandboxLogView {
  readonly name: string
  readonly lines: readonly string[]
  readonly truncated: boolean
  readonly collectedAt: number
}

export interface SandboxStats {
  readonly name: string
  readonly cpuPercent?: number
  readonly memoryBytes?: number
  readonly memoryLimitBytes?: number
  readonly pids?: number
  readonly networkRxBytes?: number
  readonly networkTxBytes?: number
  readonly collectedAt: number
}

export interface SandboxArtifactInput {
  readonly fromSandbox: string
  /** Relative path inside the sender's outbox. */
  readonly fromOutbox: string
  readonly as: string
}

export interface SandboxMessageRequest {
  readonly messageId: string
  readonly from: string
  readonly to: string
  readonly rootTaskId: string
  readonly parentTaskId?: string
  readonly handoffDepth?: number
  readonly text?: string
  readonly artifacts?: readonly SandboxArtifactInput[]
  readonly createdAt: number
  readonly expiresAt?: number
  readonly extensions?: ExtensionBag
}

export interface SandboxMessageReceipt {
  readonly messageId: string
  readonly accepted: boolean
  readonly manifestPath?: string
  readonly artifacts: readonly ArtifactRef[]
}

/**
 * Host-controlled inbound file staged into one sandbox's read-only `/inbox`.
 * The control plane is the only caller; the bytes are carried base64-encoded
 * over the trusted broker Unix socket and verified by SHA-256.
 */
export interface SandboxInboxFileRequest {
  readonly taskId: string
  readonly attachmentId: string
  readonly fileName: string
  readonly mediaType?: string
  readonly bytesBase64: string
  readonly sha256?: string
}

export interface SandboxInboxFileReceipt {
  readonly attachmentId: string
  /** Container-visible path, e.g. `/inbox/attachments/<taskId>/<storedName>`. */
  readonly containerPath: string
  /** Host path relative to the sandbox inbox root. */
  readonly hostRelativePath: string
  readonly bytes: number
  readonly sha256: string
}

/**
 * Host-mediated copy from one Sandbox's writable `/outbox` into another
 * Sandbox's read-only `/inbox`. Used by Team file handoff so binary content
 * never has to be chunked through text communications. The broker validates
 * both sandboxes, source containment (including symlink resolution) and size.
 */
export interface SandboxOutboxFileTransferRequest {
  readonly fromSandbox: string
  /** Relative path inside the source Sandbox's outbox. */
  readonly fromOutbox: string
  /** Relative destination path inside the target Sandbox's inbox. */
  readonly toInbox: string
  /** Optional expected SHA-256 of the source bytes. */
  readonly expectedSha256?: string
}

export interface SandboxOutboxFileTransferReceipt {
  readonly fromSandbox: string
  readonly fromOutbox: string
  readonly toInbox: string
  /** Container-visible target path, e.g. `/inbox/team-files/<id>/report.md`. */
  readonly containerPath: string
  /** Host path relative to the target Sandbox's inbox root. */
  readonly hostRelativePath: string
  readonly fileName: string
  readonly bytes: number
  readonly sha256: string
}

/**
 * Host-mediated read of one regular file from a sandbox `/outbox` for durable
 * host artifact registration. The control plane is the only caller; broker
 * validates containment, size and SHA-256 before returning base64 bytes.
 */
export interface SandboxOutboxFileExportRequest {
  /** Relative path inside the source Sandbox's outbox. */
  readonly fromOutbox: string
  /** Optional expected SHA-256 of the source bytes. */
  readonly expectedSha256?: string
}

export interface SandboxOutboxFileExportReceipt {
  readonly fromSandbox: string
  readonly fromOutbox: string
  readonly fileName: string
  readonly bytes: number
  readonly sha256: string
  readonly dataBase64: string
}

export interface SandboxProviderHealth {
  readonly providerId: string
  readonly ok: boolean
  readonly detail?: string
  readonly checkedAt: number
}

export interface SandboxEventBase {
  readonly eventId: string
  readonly sandboxName: string
  readonly emittedAt: number
  readonly extensions?: ExtensionBag
}

export type SandboxEvent =
  | (SandboxEventBase & { readonly type: 'sandbox.created' })
  | (SandboxEventBase & { readonly type: 'sandbox.started' })
  | (SandboxEventBase & { readonly type: 'sandbox.stopped' })
  | (SandboxEventBase & { readonly type: 'sandbox.failed'; readonly error: string })
  | (SandboxEventBase & { readonly type: 'sandbox.destroyed' })
  | (SandboxEventBase & { readonly type: 'message.delivered'; readonly messageId: string })

export interface SandboxApi {
  hello(hello: SandboxHello): Promise<SandboxWelcome>
  health(): Promise<SandboxProviderHealth>
  list(): Promise<readonly SandboxView[]>
  inspect(name: string): Promise<SandboxView | undefined>
  create(spec: SandboxSpec): Promise<SandboxView>
  listSharedResources(): Promise<readonly SandboxSharedResourceView[]>
  inspectSharedResource(id: string): Promise<SandboxSharedResourceView | undefined>
  createSharedResource(input: CreateSandboxSharedResourceRequest): Promise<SandboxSharedResourceView>
  writeSharedResourceFile(id: string, input: SandboxSharedResourceFileWriteRequest): Promise<SandboxSharedResourceFileWriteReceipt>
  publishOutboxFileToSharedResource(sourceName: string, input: SandboxSharedResourcePublishRequest): Promise<SandboxSharedResourcePublishReceipt>
  deleteSharedResource(id: string, options?: { readonly purge?: boolean }): Promise<void>
  /** Structured preflight for shared-resource deletion blockers. */
  inspectSharedResourceDeletion(id: string): Promise<SandboxSharedResourceDeletionView>
  /** Remove shared mounts from a stopped sandbox policy, delete its old container, and mark pendingRecreate. */
  detachSharedMountsPolicyOnly(name: string, input: SandboxSharedMountDetachRequest): Promise<SandboxView>
  start(name: string): Promise<SandboxView>
  stop(name: string): Promise<SandboxView>
  restart(name: string): Promise<SandboxView>
  destroy(name: string, options: { readonly preserveData: boolean }): Promise<void>
  stats(name: string): Promise<SandboxStats | undefined>
  exec(name: string, request: SandboxExecRequest): Promise<SandboxExecResult>
  sendMessage(message: SandboxMessageRequest): Promise<SandboxMessageReceipt>
  subscribe(input: { readonly cursor?: string; readonly signal?: AbortSignal }): AsyncIterable<SandboxEvent>
}

export interface SandboxBrokerHealth {
  readonly status: 'ok' | 'degraded'
  readonly provider: 'she-broker'
  readonly version: string
  readonly protocolVersion: SandboxProtocolVersion
  readonly capabilities: CapabilitySet
  readonly checkedAt: number
}
