/** Control-plane environment and path configuration. */

import { existsSync } from 'node:fs'
import { homedir, availableParallelism } from 'node:os'
import { dirname, join } from 'node:path'
import type { AgentModelRef } from '@she/protocol'

export interface ControlPlaneConfig {
  readonly socketPath: string
  readonly databasePath: string
  readonly tokenFile: string
  readonly serverVersion: string
  readonly workerEnabled: boolean
  readonly opencodeUrl: string
  readonly opencodeUsername: string
  readonly opencodePasswordFile: string
  readonly brokerSocketPath: string
  readonly brokerTokenFile: string
  readonly workspacePath: string
  readonly sandboxRoot: string
  /** Host-side store for inbound connector attachments before sandbox staging. */
  readonly attachmentsRoot: string
  readonly attachmentMaxBytes: number
  /** Cumulative byte quota across all attachments in the upload store. */
  readonly attachmentMaxTotalBytes: number
  /** Cumulative file quota across all attachments in the upload store. */
  readonly attachmentMaxFiles: number
  /** Per-connector cumulative byte quota. Owner uploads count only globally. */
  readonly attachmentMaxConnectorBytes: number
  /** Per-connector cumulative file quota. */
  readonly attachmentMaxConnectorFiles: number
  /** TTL for unreferenced uploads; referenced attachments are retained and refreshed. */
  readonly attachmentTtlMs: number
  /** Periodic sweep interval for expired/unreferenced attachments and crash orphans. */
  readonly attachmentCleanupIntervalMs: number
  /** Durable host store for sandbox-published outbox artifacts. */
  readonly artifactFilesRoot: string
  readonly groupBackupDatabasePath: string
  readonly groupBackupWorkRoot: string
  readonly secretaryRoutesPath: string
  readonly workspaceRegistryPath: string
  readonly connectorsPath: string
  readonly connectorTokensPath: string
  readonly approvalDatabasePath: string
  readonly approvalPrincipalId?: string
  /** Optional shared secret file used to authenticate connector actor assertions. */
  readonly approvalActorSecretFile?: string
  readonly approvalActorMaxSkewMs: number
  readonly approvalExpiryPollMs: number
  readonly approvalGrantsPath: string
  readonly taskExecutionGrantsPath: string
  readonly proposalStorePath: string
  readonly workTaskStorePath: string
  readonly materializationReconcileMs: number
  readonly materializationMaxAttempts: number
  readonly materializationRetryDelayMs: number
  readonly materializationPendingStaleMs: number
  readonly workerPollIntervalMs: number
  readonly workerLeaseTtlMs: number
  readonly workerConcurrency: number
  /** Serialize active non-read-only tasks that share a WorkspaceId. */
  readonly workerWorkspaceWriteLock: boolean
  /** Poll interval for expired task-lease recovery; 0 disables the sweep. */
  readonly workerRecoveryIntervalMs: number
  /** Hard per-turn timeout for task execution; 0 disables. */
  readonly taskTurnTimeoutMs: number
  /** No-event watchdog for task execution; 0 disables. */
  readonly taskNoEventTimeoutMs: number
  /** Max auto-continuation prompts for sandbox turns that stop on a progress message; 0 disables. */
  readonly taskAutoContinuationMax: number
  /**
   * Host grace period after a durable cancellation before releasing a stuck
   * AgentSession turn lock and marking the session recoverable; 0 disables.
   */
  readonly taskCancelGraceMs: number
  /** Loopback companion HTTP API used only for owner-triggered SHE updates. */
  readonly companionApiUrl?: string
  readonly agentDefaultConcurrency: number
  /** Per-Agent queued-task cap (0 = unlimited). */
  readonly agentMaxQueuedTasks: number
  /** Per-Agent active wait-registration soft cap. */
  readonly agentMaxWaitingTasks: number
  /** Poll interval for durable non-approval wait expiry. */
  readonly taskWaitPollMs: number
  /** Default reply wait timeout in milliseconds. */
  readonly taskWaitReplyTimeoutMs: number
  readonly schedulerEnabled: boolean
  readonly schedulerPollIntervalMs: number
  readonly schedulerLeaseTtlMs: number
  readonly slowTransactionMs: number
  readonly backupRetention: number
  readonly shutdownTimeoutMs: number
  readonly eventRetentionMs: number
  readonly eventRetentionSweepMs: number
  /** Maximum retained events; 0 disables the count cap. */
  readonly eventMaxCount: number
  readonly modelProxyEnabled: boolean
  readonly modelProxySocketPath: string
  readonly modelProxyCapabilitiesPath: string
  readonly modelProxyAuditPath: string
  readonly modelProxyPriceTablePath: string
  /** Max wait for upstream model-provider response headers (first byte). 0 disables. */
  readonly modelProxyFirstByteTimeoutMs: number
  /** Max idle gap between upstream model-provider response chunks. 0 disables. */
  readonly modelProxyStreamIdleTimeoutMs: number
  readonly model?: AgentModelRef
}

export function expandHome(path: string): string {
  if (path === '~') return homedir()
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : path
}

const UNIX_SOCKET_PATH_MAX_BYTES = 100

function runtimeDirectoryFits(directory: string): boolean {
  return [
    join(directory, 'control.sock'),
    join(directory, 'broker.sock'),
    join(directory, 'model-proxy.sock'),
    join(directory, 'agent-sockets', `${'x'.repeat(20)}.sock`),
  ].every(path => Buffer.byteLength(path, 'utf8') <= UNIX_SOCKET_PATH_MAX_BYTES)
}

function chooseRuntimeDirectory(candidate: string): string {
  if (process.platform === 'win32' || runtimeDirectoryFits(candidate)) return candidate
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined
  const fallbacks = [
    uid === undefined ? undefined : join(`/run/user/${uid}`, 'she'),
    join(homedir(), '.she-runtime'),
  ].filter((value): value is string => value !== undefined)
  for (const fallback of fallbacks) {
    if (runtimeDirectoryFits(fallback) && (existsSync(fallback) || existsSync(dirname(fallback)))) return fallback
  }
  return candidate
}

/** Resolve the canonical SHE_HOME without importing app-shell code into core. */
export function resolveSheHome(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.SHE_HOME?.trim()
  if (explicit !== undefined && explicit !== '') return expandHome(explicit)
  if (process.platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim() || expandHome('~/AppData/Local')
    return join(localAppData, 'SHE')
  }
  const dataHome = env.XDG_DATA_HOME?.trim() || expandHome('~/.local/share')
  return join(dataHome, 'she')
}

export function resolveControlPlaneConfig(env: NodeJS.ProcessEnv = process.env): ControlPlaneConfig {
  const sheHome = resolveSheHome(env)
  const runtimeDir = chooseRuntimeDirectory(env.SHE_RUNTIME_DIR?.trim()
    || (env.XDG_RUNTIME_DIR?.trim() ? join(env.XDG_RUNTIME_DIR.trim(), 'she') : join(sheHome, 'run')))
  const stateHome = env.SHE_STATE_HOME?.trim() || join(sheHome, 'state')
  const configHome = env.SHE_CONFIG_HOME?.trim() || join(sheHome, 'config')
  const tokenFile = env.SHE_TOKEN_FILE?.trim() || join(configHome, 'token')
  const approvalActorMaxSkewMs = Number(env.SHE_APPROVAL_ACTOR_MAX_SKEW_MS ?? 5 * 60_000)
  const approvalExpiryPollMs = Number(env.SHE_APPROVAL_EXPIRY_POLL_MS ?? 5_000)
  const materializationReconcileMs = Number(env.SHE_MATERIALIZATION_RECONCILE_MS ?? 30_000)
  const materializationMaxAttempts = Number(env.SHE_MATERIALIZATION_MAX_ATTEMPTS ?? 5)
  const materializationRetryDelayMs = Number(env.SHE_MATERIALIZATION_RETRY_DELAY_MS ?? 5_000)
  const materializationPendingStaleMs = Number(env.SHE_MATERIALIZATION_PENDING_STALE_MS ?? 60_000)
  const workerPollIntervalMs = Number(env.SHE_WORKER_POLL_MS ?? 1_000)
  const workerLeaseTtlMs = Number(env.SHE_WORKER_LEASE_TTL_MS ?? 5 * 60_000)
  const workerConcurrency = Number(env.SHE_WORKER_CONCURRENCY ?? 2)
  const workerWorkspaceWriteLock = env.SHE_QUEUE_WORKSPACE_LOCK !== '0'
  const workerRecoveryIntervalMs = Number(env.SHE_WORKER_RECOVERY_POLL_MS ?? 60_000)
  const taskTurnTimeoutMs = Number(env.SHE_TASK_TURN_TIMEOUT_MS ?? 30 * 60_000)
  const taskNoEventTimeoutMs = Number(env.SHE_TASK_NO_EVENT_TIMEOUT_MS ?? 10 * 60_000)
  const taskAutoContinuationMax = Number(env.SHE_TASK_AUTO_CONTINUATION_MAX ?? 1)
  const taskCancelGraceMs = Number(env.SHE_TASK_CANCEL_GRACE_MS ?? 10_000)
  const agentDefaultConcurrency = Number(env.SHE_AGENT_DEFAULT_CONCURRENCY ?? availableParallelism())
  const agentMaxQueuedTasks = Number(env.SHE_AGENT_MAX_QUEUED_TASKS ?? 5)
  const agentMaxWaitingTasks = Number(env.SHE_AGENT_MAX_WAITING_TASKS ?? 50)
  const taskWaitPollMs = Number(env.SHE_TASK_WAIT_POLL_MS ?? 5_000)
  const taskWaitReplyTimeoutMs = Number(env.SHE_TASK_WAIT_REPLY_TIMEOUT_MS ?? 5 * 60_000)
  const schedulerPollIntervalMs = Number(env.SHE_SCHEDULER_POLL_MS ?? 5_000)
  const schedulerLeaseTtlMs = Number(env.SHE_SCHEDULER_LEASE_TTL_MS ?? 30_000)
  const slowTransactionMs = Number(env.SHE_SLOW_TRANSACTION_MS ?? 1_000)
  const backupRetention = Number(env.SHE_BACKUP_RETENTION ?? 10)
  const attachmentMaxBytes = Number(env.SHE_ATTACHMENT_MAX_BYTES ?? 10 * 1024 * 1024)
  const attachmentMaxTotalBytes = Number(env.SHE_ATTACHMENT_MAX_TOTAL_BYTES ?? 1024 * 1024 * 1024)
  const attachmentMaxFiles = Number(env.SHE_ATTACHMENT_MAX_FILES ?? 10_000)
  const attachmentMaxConnectorBytes = Number(env.SHE_ATTACHMENT_MAX_CONNECTOR_BYTES ?? 512 * 1024 * 1024)
  const attachmentMaxConnectorFiles = Number(env.SHE_ATTACHMENT_MAX_CONNECTOR_FILES ?? 5_000)
  const attachmentTtlMs = Number(env.SHE_ATTACHMENT_TTL_MS ?? 7 * 24 * 60 * 60_000)
  const attachmentCleanupIntervalMs = Number(env.SHE_ATTACHMENT_CLEANUP_INTERVAL_MS ?? 60 * 60_000)
  const shutdownTimeoutMs = Number(env.SHE_SHUTDOWN_TIMEOUT_MS ?? 30_000)
  const eventRetentionMs = Number(env.SHE_EVENT_RETENTION_MS ?? 7 * 24 * 60 * 60_000)
  const eventRetentionSweepMs = Number(env.SHE_EVENT_RETENTION_SWEEP_MS ?? 60 * 60_000)
  const eventMaxCount = Number(env.SHE_EVENT_MAX_COUNT ?? 100_000)
  const modelProxyFirstByteTimeoutMs = Number(env.SHE_MODEL_PROXY_FIRST_BYTE_TIMEOUT_MS ?? 600_000)
  const modelProxyStreamIdleTimeoutMs = Number(env.SHE_MODEL_PROXY_STREAM_IDLE_TIMEOUT_MS ?? 600_000)
  const providerId = env.SHE_AGENT_MODEL_PROVIDER?.trim()
  const modelId = env.SHE_AGENT_MODEL_ID?.trim()
  const variant = env.SHE_AGENT_MODEL_VARIANT?.trim()
  const effort = env.SHE_AGENT_MODEL_EFFORT?.trim()
  const safeAttachmentMaxTotalBytes = Number.isInteger(attachmentMaxTotalBytes)
    && attachmentMaxTotalBytes > 0
    && attachmentMaxTotalBytes <= 1024 * 1024 * 1024 * 1024
    ? attachmentMaxTotalBytes
    : 1024 * 1024 * 1024
  const safeAttachmentMaxFiles = Number.isInteger(attachmentMaxFiles)
    && attachmentMaxFiles > 0
    && attachmentMaxFiles <= 1_000_000
    ? attachmentMaxFiles
    : 10_000
  const safeAttachmentMaxConnectorBytes = Number.isInteger(attachmentMaxConnectorBytes)
    && attachmentMaxConnectorBytes > 0
    ? Math.min(attachmentMaxConnectorBytes, safeAttachmentMaxTotalBytes)
    : Math.min(512 * 1024 * 1024, safeAttachmentMaxTotalBytes)
  const safeAttachmentMaxConnectorFiles = Number.isInteger(attachmentMaxConnectorFiles)
    && attachmentMaxConnectorFiles > 0
    ? Math.min(attachmentMaxConnectorFiles, safeAttachmentMaxFiles)
    : Math.min(5_000, safeAttachmentMaxFiles)
  const safeAttachmentTtlMs = Number.isInteger(attachmentTtlMs)
    && attachmentTtlMs > 0
    && attachmentTtlMs <= 365 * 24 * 60 * 60_000
    ? attachmentTtlMs
    : 7 * 24 * 60 * 60_000
  const safeAttachmentCleanupIntervalMs = Number.isInteger(attachmentCleanupIntervalMs)
    && attachmentCleanupIntervalMs >= 1_000
    && attachmentCleanupIntervalMs <= 24 * 60 * 60_000
    ? attachmentCleanupIntervalMs
    : 60 * 60_000
  return {
    socketPath: env.SHE_CONTROL_SOCKET?.trim() || join(runtimeDir, 'control.sock'),
    databasePath: env.SHE_DB_PATH?.trim() || join(stateHome, 'she.db'),
    tokenFile,
    serverVersion: env.SHE_VERSION?.trim() || '0.1.0',
    workerEnabled: env.SHE_WORKER_ENABLED !== '0',
    opencodeUrl: env.SHE_OPENCODE_URL?.trim() || 'http://127.0.0.1:49375',
    opencodeUsername: env.SHE_OPENCODE_USERNAME?.trim() || 'opencode',
    opencodePasswordFile: env.SHE_OPENCODE_PASSWORD_FILE?.trim() || join(configHome, 'opencode', 'service.json'),
    brokerSocketPath: env.SHE_BROKER_SOCKET?.trim() || join(runtimeDir, 'broker.sock'),
    brokerTokenFile: env.SHE_BROKER_TOKEN_FILE?.trim() || join(configHome, 'broker-token'),
    workspacePath: env.SHE_WORKSPACE_PATH?.trim()
      || join(env.SHE_WORKSPACE_ROOT?.trim() || join(sheHome, 'workspaces'), 'default'),
    sandboxRoot: env.SHE_SANDBOX_ROOT?.trim() || join(sheHome, 'sandboxes'),
    attachmentsRoot: env.SHE_ATTACHMENTS_ROOT?.trim() || join(stateHome, 'attachments'),
    artifactFilesRoot: env.SHE_ARTIFACT_FILES_ROOT?.trim() || join(stateHome, 'artifacts'),
    attachmentMaxBytes: Number.isInteger(attachmentMaxBytes) && attachmentMaxBytes > 0 && attachmentMaxBytes <= 64 * 1024 * 1024
      ? attachmentMaxBytes
      : 10 * 1024 * 1024,
    attachmentMaxTotalBytes: safeAttachmentMaxTotalBytes,
    attachmentMaxFiles: safeAttachmentMaxFiles,
    attachmentMaxConnectorBytes: safeAttachmentMaxConnectorBytes,
    attachmentMaxConnectorFiles: safeAttachmentMaxConnectorFiles,
    attachmentTtlMs: safeAttachmentTtlMs,
    attachmentCleanupIntervalMs: safeAttachmentCleanupIntervalMs,
    groupBackupDatabasePath: env.SHE_GROUP_BACKUP_DB_PATH?.trim() || join(stateHome, 'group-backups.db'),
    groupBackupWorkRoot: env.SHE_GROUP_BACKUP_WORK_ROOT?.trim() || join(stateHome, 'group-backup-staging'),
    secretaryRoutesPath: env.SHE_SECRETARY_ROUTES_FILE?.trim() || join(configHome, 'secretary-routes.json'),
    workspaceRegistryPath: env.SHE_WORKSPACE_REGISTRY?.trim() || join(configHome, 'workspaces.json'),
    connectorsPath: env.SHE_CONNECTORS_FILE?.trim() || join(configHome, 'connectors.json'),
    connectorTokensPath: env.SHE_CONNECTOR_TOKENS_FILE?.trim() || join(configHome, 'connector-tokens.json'),
    approvalDatabasePath: env.SHE_APPROVAL_DB_PATH?.trim() || join(stateHome, 'approvals.db'),
    ...(env.SHE_APPROVAL_PRINCIPAL_ID?.trim() ? { approvalPrincipalId: env.SHE_APPROVAL_PRINCIPAL_ID.trim() } : {}),
    ...(env.SHE_APPROVAL_ACTOR_SECRET_FILE?.trim() ? { approvalActorSecretFile: expandHome(env.SHE_APPROVAL_ACTOR_SECRET_FILE.trim()) } : {}),
    approvalActorMaxSkewMs: Number.isInteger(approvalActorMaxSkewMs) && approvalActorMaxSkewMs >= 0 ? approvalActorMaxSkewMs : 5 * 60_000,
    approvalExpiryPollMs: Number.isInteger(approvalExpiryPollMs) && approvalExpiryPollMs >= 0 ? approvalExpiryPollMs : 5_000,
    approvalGrantsPath: env.SHE_APPROVAL_GRANTS_FILE?.trim() || join(stateHome, 'approval-grants.json'),
    taskExecutionGrantsPath: env.SHE_TASK_EXECUTION_GRANTS_FILE?.trim() || join(stateHome, 'task-execution-grants.json'),
    proposalStorePath: env.SHE_PROPOSAL_STORE_FILE?.trim() || join(stateHome, 'proposals.json'),
    workTaskStorePath: env.SHE_WORK_TASK_STORE_FILE?.trim() || join(stateHome, 'work-tasks.json'),
    materializationReconcileMs: Number.isInteger(materializationReconcileMs) && materializationReconcileMs >= 0 ? materializationReconcileMs : 30_000,
    materializationMaxAttempts: Number.isInteger(materializationMaxAttempts) && materializationMaxAttempts > 0 ? materializationMaxAttempts : 5,
    materializationRetryDelayMs: Number.isInteger(materializationRetryDelayMs) && materializationRetryDelayMs >= 0 ? materializationRetryDelayMs : 5_000,
    materializationPendingStaleMs: Number.isInteger(materializationPendingStaleMs) && materializationPendingStaleMs >= 0 ? materializationPendingStaleMs : 60_000,
    workerPollIntervalMs: Number.isInteger(workerPollIntervalMs) && workerPollIntervalMs > 0 ? workerPollIntervalMs : 1_000,
    workerLeaseTtlMs: Number.isInteger(workerLeaseTtlMs) && workerLeaseTtlMs > 0 ? workerLeaseTtlMs : 5 * 60_000,
    workerConcurrency: Number.isInteger(workerConcurrency) && workerConcurrency > 0 && workerConcurrency <= 32 ? workerConcurrency : 2,
    workerWorkspaceWriteLock,
    workerRecoveryIntervalMs: Number.isInteger(workerRecoveryIntervalMs) && workerRecoveryIntervalMs >= 0 ? workerRecoveryIntervalMs : 60_000,
    taskTurnTimeoutMs: Number.isFinite(taskTurnTimeoutMs) && taskTurnTimeoutMs >= 0 ? Math.floor(taskTurnTimeoutMs) : 30 * 60_000,
    taskNoEventTimeoutMs: Number.isFinite(taskNoEventTimeoutMs) && taskNoEventTimeoutMs >= 0 ? Math.floor(taskNoEventTimeoutMs) : 10 * 60_000,
    taskAutoContinuationMax: Number.isInteger(taskAutoContinuationMax) && taskAutoContinuationMax >= 0
      ? Math.min(taskAutoContinuationMax, 3)
      : 1,
    taskCancelGraceMs: Number.isFinite(taskCancelGraceMs) && taskCancelGraceMs >= 0 ? Math.floor(taskCancelGraceMs) : 10_000,
    ...(env.SHE_COMPANION_API_URL?.trim() ? { companionApiUrl: env.SHE_COMPANION_API_URL.trim().replace(/\/+$/, '') } : {}),
    agentDefaultConcurrency: Number.isInteger(agentDefaultConcurrency) && agentDefaultConcurrency > 0
      ? Math.min(agentDefaultConcurrency, 64)
      : Math.min(availableParallelism(), 64),
    agentMaxQueuedTasks: Number.isInteger(agentMaxQueuedTasks) && agentMaxQueuedTasks >= 0 ? agentMaxQueuedTasks : 5,
    agentMaxWaitingTasks: Number.isInteger(agentMaxWaitingTasks) && agentMaxWaitingTasks > 0 ? agentMaxWaitingTasks : 50,
    taskWaitPollMs: Number.isInteger(taskWaitPollMs) && taskWaitPollMs >= 1_000 ? taskWaitPollMs : 5_000,
    taskWaitReplyTimeoutMs: Number.isInteger(taskWaitReplyTimeoutMs) && taskWaitReplyTimeoutMs >= 1_000 ? taskWaitReplyTimeoutMs : 5 * 60_000,
    schedulerEnabled: env.SHE_SCHEDULER_ENABLED !== '0',
    schedulerPollIntervalMs: Number.isInteger(schedulerPollIntervalMs) && schedulerPollIntervalMs > 0 ? schedulerPollIntervalMs : 5_000,
    schedulerLeaseTtlMs: Number.isInteger(schedulerLeaseTtlMs) && schedulerLeaseTtlMs >= 1_000 ? schedulerLeaseTtlMs : 30_000,
    slowTransactionMs: Number.isInteger(slowTransactionMs) && slowTransactionMs >= 0 ? slowTransactionMs : 1_000,
    backupRetention: Number.isInteger(backupRetention) && backupRetention >= 1 ? backupRetention : 10,
    shutdownTimeoutMs: Number.isInteger(shutdownTimeoutMs) && shutdownTimeoutMs >= 1_000 ? shutdownTimeoutMs : 30_000,
    eventRetentionMs: Number.isInteger(eventRetentionMs) && eventRetentionMs >= 60_000 ? eventRetentionMs : 7 * 24 * 60 * 60_000,
    eventRetentionSweepMs: Number.isInteger(eventRetentionSweepMs) && eventRetentionSweepMs >= 60_000 ? eventRetentionSweepMs : 60 * 60_000,
    eventMaxCount: Number.isInteger(eventMaxCount) && eventMaxCount >= 0 ? eventMaxCount : 100_000,
    modelProxyEnabled: env.SHE_MODEL_PROXY_ENABLED !== '0',
    modelProxySocketPath: env.SHE_MODEL_PROXY_SOCKET?.trim() || join(runtimeDir, 'model-proxy.sock'),
    modelProxyCapabilitiesPath: env.SHE_MODEL_PROXY_CAPABILITIES?.trim() || join(stateHome, 'model-proxy', 'capabilities.json'),
    modelProxyAuditPath: env.SHE_MODEL_PROXY_AUDIT?.trim() || join(stateHome, 'model-proxy', 'audit.jsonl'),
    modelProxyPriceTablePath: env.SHE_MODEL_PROXY_PRICES?.trim() || join(stateHome, 'model-proxy', 'prices.json'),
    modelProxyFirstByteTimeoutMs: Number.isFinite(modelProxyFirstByteTimeoutMs) && modelProxyFirstByteTimeoutMs >= 0
      ? Math.floor(modelProxyFirstByteTimeoutMs)
      : 600_000,
    modelProxyStreamIdleTimeoutMs: Number.isFinite(modelProxyStreamIdleTimeoutMs) && modelProxyStreamIdleTimeoutMs >= 0
      ? Math.floor(modelProxyStreamIdleTimeoutMs)
      : 600_000,
    ...(providerId !== undefined && providerId !== '' && modelId !== undefined && modelId !== ''
      ? { model: {
          providerId,
          modelId,
          ...(variant === undefined || variant === '' ? {} : { variant }),
          ...(effort === undefined || effort === '' ? {} : { effort }),
        } }
      : {}),
  }
}
