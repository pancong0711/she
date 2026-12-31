#!/usr/bin/env node
/** Executable entrypoint for the local SHE control-plane daemon. */

import { constants as fsConstants, existsSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { homedir, hostname } from 'node:os'
import { join, parse } from 'node:path'
import { access, mkdir, readFile, realpath, stat } from 'node:fs/promises'
import { ApprovalDecisionAuthorizer, ApprovalError, ApprovalGrantService, ApprovalKernel, ApprovalService, FileApprovalGrantStore, SqliteApprovalStore, PermissionPolicy, callbackPermissionApprovalRuntime, routePermissionApproval } from '@she/approval'
import {
  ScheduleService,
  SchedulerLoop,
  SystemClock,
  TimeOrderedIdGenerator,
  TopicManagementError,
  TopicManagementService,
  TaskService,
  TaskQueue,
  FileTaskExecutionGrantStore,
  FileTaskProposalRepository,
  FileWorkTaskStore,
  TaskProposalService,
  TaskProposalApprovalService,
  TaskExecutionGrantService,
  ProposalQueryService,
  PermissionApprovalService,
  WorkTaskService,
  WorkTaskMaterializationReconciler,
  ApprovalExpiryWorker,
  approvalGrantView,
  approvalRecordToView,
  taskExecutionGrantView,
  proposalListItemView,
  proposalTaskLinkView,
  taskProposalView,
  workTaskView,
} from '@she/control'
import { SandboxBrokerClient } from '@she/client'
import { isAgentCoordinatorCapable, isAgentEntryCapable, isAgentWorkerOnly, type AgentModelRef, type AgentRuntimeStatus, type AttachmentRef, type CancelTaskRequest, type CreateAgentSessionRequest, type CreateConversationBindingRequest, type CreateScheduleRequest, type CreateTopicRequest, type GatewayCommandInvocation, type GatewayWorkerHealth, type ModelProxyStatusView, type RetryTaskRequest, type RuntimeActivityView, type ScheduleDetailView, type ScheduleRunView, type ScheduleView, type SharedWorkspaceView, type SubmitTaskRequest, type SubmitTaskResponse, type UpdateAgentRegistrationRequest, type UpdateScheduleRequest, type UpdateTopicRequest, type WorkspaceAccessView } from '@she/protocol'
import { SqliteStore, pruneBackups } from '@she/store-sqlite'
import { ControlPlaneServer } from './server.js'
import { SheCommandService, type GatewayAgentModeView, type GatewayAgentSessionList, type GatewayAgentSessionView, type GatewaySystemUpdateStartResult, type GatewaySystemUpdateStatus, type GatewayTeamAgentGroupView } from './command-service.js'
import { TopicQueryService, topicBindingView, topicSessionView, topicTaskView } from './topic-query-service.js'
import { AgentRuntimeManager, HOST_OPENCODE_AGENT_ID } from './agent-runtime-manager.js'
import { isDshAcpAgent, normalizeDshAgentPreset, resolveNewSessionAgentPreset } from './agent-preset.js'
import { AgentGroupService } from './agent-group-service.js'
import { TeamAgentProvisioningService } from './team-agent-provisioning-service.js'
import { ConversationRouteService } from './conversation-route-service.js'
import { normalizeTopicTagRef } from './topic-tag-ref.js'
import { ConversationEntryRouteService } from './conversation-entry-route-service.js'
import { TeamAuthorizationQueryService } from './team-authorization-query-service.js'
import { UserAgentGrantService } from './user-agent-grant-service.js'
import { GatewayPrincipalResolver, type GatewayAccessContext } from './gateway-principal-resolver.js'
import { connectorConversationKey, isGroupSharedConversation } from './connector-access.js'
import { ContextCompactionService, consumeSessionCompactHandover } from './context-compaction-service.js'
import { resolveConnectorWorkspace } from './connector-workspace-routing.js'
import { WorkerGroupRouter } from './worker-group-router.js'
import { WorkerDataLifecycleService } from './worker-data-lifecycle-service.js'
import { CoordinationService } from './coordination-service.js'
import { TeamToolService } from './team-tool-service.js'
import { resolveAgentTeamToolSurface } from './team-tool-surface.js'
import { GatewaySessionCommandService } from './gateway-session-commands.js'
import { FederationService } from './federation-service.js'
import { TaskSubmissionService } from './task-submission-service.js'
import { TaskLifecycleService } from './task-lifecycle-service.js'
import { TaskTerminalResultService } from './task-result-wait-service.js'
import { TaskCancellationRegistry } from './task-cancellation.js'
import { TaskWorker } from './worker.js'
import { SessionTranscriptService } from './session-transcript-service.js'
import { loadSecretaryRouter, writeSecretaryRoutesConfig } from './secretary-routing.js'
import { loadConnectorRegistry, parseConnectorRegistry, writeConnectorRegistry } from './connector-registry.js'
import { assertConnectorOwnerAllowed, resolveConnectorAgentRoute, resolveOwnerEntryAgentFallback } from './connector-routing.js'
import { TeamLeadGrantService, type TeamCoordinatorChangeInfo } from './team-lead-grant-service.js'
import { TeamMutationLock } from './team-mutation-lock.js'
import { isSessionStaleForTeam, markSessionStaleForTeam, teamSessionEpochMetadata } from './team-session-rotation.js'
import { pickTeamSession, teamSessionGroupId } from './team-session-scope.js'
import { AgentWorkScheduler } from './agent-work-scheduler.js'
import { ModelControlService } from './model-control-service.js'
import { migrateLegacyTeamLeadGrants } from './legacy-flat-team-migration.js'
import { CommunicationService } from './communication-service.js'
import { replyPermissionCancellationToRuntime, replyPermissionToRuntime } from './permission-runtime-reply.js'
import { queueCoordinatorApprovalNotice as queueCoordinatorApprovalNoticeMessage } from './approval-routing-notifier.js'
import { createApprovalEventSink } from './approval-event-sink.js'
import { resolveRequestApprovalPrincipal } from './approval-principal.js'
import { communicationDetailView, communicationView } from './communication-view.js'
import { AgentTurnCoordinator } from './agent-turn-coordinator.js'
import { RuntimeMetrics } from './runtime-metrics.js'
import { createGroupBackupRuntime } from './group-backup-runtime.js'
import { WorkTaskExecutionService } from './work-task-execution-service.js'
import { CommunicationDeliveryWorker } from './communication-delivery-worker.js'
import { CommunicationMetricsService } from './communication-metrics-service.js'
import { buildMailboxTeamPromptContext, buildTaskFileDeliveryPromptContext, buildTaskTeamPromptContext } from './team-prompt-context.js'
import { TaskArtifactService } from './task-artifact-service.js'
import { DeferredCommunicationWorker } from './deferred-communication-worker.js'
import { TaskWaitService } from './task-wait-service.js'
import { FileCredentialStore, defaultCredentialRoot } from '@she/credential-store'
import { HostModelProxy, JsonlModelProxyAuditLog, ModelProxyCapabilityManager, ModelProxyPriceTable, assertModelProxyUpstreamResolvable } from '@she/model-proxy'
import { expandHome, resolveControlPlaneConfig, resolveSheHome, type ControlPlaneConfig } from './config.js'
import { createFullStateBackup, loadScopedConnectorTokens, migrateLegacyTaskStores } from './state-maintenance.js'
import { createEventStreamAccess } from './event-access.js'
import { AttachmentStore, AttachmentStoreError, attachmentConnectorScope } from './attachment-store.js'
import { createTaskAttachmentMaterializer } from './task-attachment-materializer.js'
import { AgentSharedFolderService, personalSharedMountPath, personalSharedResourceId, personalTaskDirAtMountPath, resolveAgentSharedMount } from './agent-shared-folder-service.js'
import { SandboxBatchLifecycleService } from './sandbox-batch-lifecycle-service.js'
import { SandboxSettingsService } from './sandbox-settings-service.js'
import { KeyedAsyncLock } from './keyed-async-lock.js'
import { SharedWorkspaceService } from './shared-workspace-service.js'
import { SharedTopologyService } from './shared-topology-service.js'
import { loadSharedTopologyCollaboration } from './shared-topology-collaboration.js'
import { CrossTeamShareService } from './cross-team-share-service.js'
import { SharedTopologyApplyService } from './shared-topology-apply-service.js'
import { MigrationDiagnostics } from './migration-diagnostics.js'
import { TopicMigrationDryRunService } from './topic-migration-dry-run-service.js'
import { createWorkspaceRuntime } from './workspace-runtime.js'

export { resolveControlPlaneConfig, resolveSheHome, type ControlPlaneConfig } from './config.js'


async function readOptionalToken(path: string): Promise<string | undefined> {
  try {
    const value = (await readFile(path, 'utf8')).trim()
    return value === '' ? undefined : value
  } catch {
    return undefined
  }
}

async function readRequiredSecretFile(path: string): Promise<string> {
  let value: string
  try {
    const info = await stat(path)
    if (!info.isFile()) throw new Error('not a regular file')
    if ((info.mode & 0o077) !== 0) {
      throw new Error('file must not be readable or writable by group/others')
    }
    value = (await readFile(path, 'utf8')).trim()
  } catch (cause) {
    throw new Error(`cannot read approval actor secret file ${path}: ${cause instanceof Error ? cause.message : String(cause)}`)
  }
  if (value === '') throw new Error(`approval actor secret file is empty: ${path}`)
  return value
}

async function inspectWorkspace(path: string): Promise<WorkspaceAccessView> {
  const home = await realpath(homedir()).catch(() => homedir())
  const view: WorkspaceAccessView = {
    key: 'worker-default',
    path,
    source: 'SHE_WORKSPACE_PATH',
    exists: false,
    isDirectory: false,
    readable: false,
    writable: false,
    executable: false,
    readOnly: false,
    leafAuthorized: false,
    warnings: [],
  }
  try {
    const info = await stat(path)
    const realPath = await realpath(path)
    const [readable, writable, executable] = await Promise.all([
      access(path, fsConstants.R_OK).then(() => true).catch(() => false),
      access(path, fsConstants.W_OK).then(() => true).catch(() => false),
      access(path, fsConstants.X_OK).then(() => true).catch(() => false),
    ])
    const warnings: string[] = []
    const leafAuthorized = realPath !== parse(realPath).root && realPath !== home
    if (!info.isDirectory()) warnings.push('已配置的 workspace 不是目录。')
    if (!leafAuthorized) warnings.push('workspace 不能是文件系统根目录或用户主目录本身。')
    if (!writable) warnings.push('当前用户对 workspace 不可写；worker 任务可能失败。')
    return {
      ...view,
      realPath,
      exists: true,
      isDirectory: info.isDirectory(),
      readable,
      writable,
      executable,
      readOnly: !writable,
      leafAuthorized,
      warnings,
    }
  } catch {
    return { ...view, warnings: ['workspace 尚不存在；worker 启用时 control-plane 会尝试创建它。'] }
  }
}



async function main(): Promise<void> {
  const config = resolveControlPlaneConfig()
  const store = SqliteStore.open(config.databasePath, {
    slowTransactionMs: config.slowTransactionMs,
    onSlowTransaction: observation => {
      process.stderr.write(`she-control-plane slow sqlite transaction: ${observation.durationMs}ms (${observation.outcome})\n`)
    },
  })
  const clock = new SystemClock()
  const ids = new TimeOrderedIdGenerator()
  const migrationDiagnostics = new MigrationDiagnostics()
  const migratedTaskRecords = await migrateLegacyTaskStores(store, config, () => clock.now())
  if (migratedTaskRecords > 0) {
    process.stdout.write(`she-control-plane migrated ${String(migratedTaskRecords)} legacy proposal/work-task/grant records into SQLite\n`)
  }
  // Wired after SharedWorkspaceService construction; validation is only used
  // by workspace routes, which are not served until startup has completed.
  let resolveSharedFolderResource: ((resourceId: string) => Promise<{ readonly mountPath?: string } | undefined>) | undefined
  // Wired after SharedWorkspaceService construction; Team prompt context is
  // only built after startup, so it always observes the live mount list.
  let listSharedWorkspaceViews: (() => Promise<readonly SharedWorkspaceView[]>) | undefined
  const workspaceRuntime = createWorkspaceRuntime({
    clock,
    ids,
    workspaces: store.workspaces,
    topics: store.topics,
    sessions: store.agentSessions,
    tasks: store.tasks,
    schedules: store.schedules,
    proposals: store.proposals,
    workTasks: store.workTasks,
    executionGrants: store.taskExecutionGrants,
    routes: store.conversationRoutes,
    resolveSharedFolder: async resourceId => {
      if (resolveSharedFolderResource === undefined) return undefined
      return await resolveSharedFolderResource(resourceId)
    },
  })
  const workspaceBackfill = await workspaceRuntime.backfill()
  const workspaceBackfillCount = workspaceBackfill.workspacesEnsured
    + workspaceBackfill.sessionsUpdated
    + workspaceBackfill.tasksUpdated
    + workspaceBackfill.schedulesUpdated
    + workspaceBackfill.proposalsUpdated
    + workspaceBackfill.workTasksUpdated
    + workspaceBackfill.executionGrantsUpdated
    + workspaceBackfill.conversationRoutesUpdated
  if (workspaceBackfillCount > 0) {
    process.stdout.write(`she-control-plane workspace backfill: workspaces=${String(workspaceBackfill.workspacesEnsured)} sessions=${String(workspaceBackfill.sessionsUpdated)} tasks=${String(workspaceBackfill.tasksUpdated)} schedules=${String(workspaceBackfill.schedulesUpdated)} proposals=${String(workspaceBackfill.proposalsUpdated)} workTasks=${String(workspaceBackfill.workTasksUpdated)} grants=${String(workspaceBackfill.executionGrantsUpdated)} routes=${String(workspaceBackfill.conversationRoutesUpdated)}\n`)
  }
  const proposalRepository = store.proposals
  const taskProposalService = new TaskProposalService({
    proposals: proposalRepository,
    clock,
    ids,
    resolveWorkspaceId: workspaceRuntime.resolveWorkspaceIdForTopicId,
  })
  const approvalStore = SqliteApprovalStore.open(config.approvalDatabasePath)
  const approvalGrantStore = approvalStore.grantRepository()
  if ((await approvalGrantStore.listAll()).length === 0 && existsSync(config.approvalGrantsPath)) {
    const legacyApprovalGrants = new FileApprovalGrantStore(config.approvalGrantsPath, { now: () => clock.now() })
    for (const grant of await legacyApprovalGrants.listAll()) await approvalGrantStore.save(grant)
  }
  const approvalDecisionAuthorizer = new ApprovalDecisionAuthorizer({ grants: approvalGrantStore, clock })
  const approvalGrantService = new ApprovalGrantService({
    grants: approvalGrantStore,
    clock,
    ids,
    onAudit: async ({ type, grant, at }) => {
      await store.events.append([{
        eventId: ids.next('event'),
        aggregateType: 'approval_grant',
        aggregateId: grant.grantId,
        type: `approval_grant.${type}`,
        occurredAt: at,
        idempotencyKey: `approval-grant:${grant.grantId}:${type}`,
        payload: { grantId: grant.grantId, grant },
      }])
    },
    validateGrant: async input => {
      const group = await store.agentGroups.get(input.teamGroupId)
      if (group === undefined) throw new ApprovalError('not_found', `team group not found: ${input.teamGroupId}`)
      const member = (await store.agentGroups.listMembers(group.id)).find(item => item.agentId === input.granteeAgentId && item.enabled)
      if (member === undefined) throw new ApprovalError('invalid_request', `grantee is not an enabled member of team group ${group.id}`)
      const agent = await agentRuntime.get(input.granteeAgentId)
      if (agent === undefined || !agent.enabled) throw new ApprovalError('conflict', `grantee agent is unavailable: ${input.granteeAgentId}`)
      if (!isAgentCoordinatorCapable(agent)) throw new ApprovalError('conflict', `grantee agent is not coordinator-capable: ${input.granteeAgentId}`)
    },
  })
  const taskExecutionGrantService = new TaskExecutionGrantService({
    grants: store.taskExecutionGrants,
    proposals: proposalRepository,
    clock,
    ids,
    resolveWorkspaceId: workspaceRuntime.resolveWorkspaceIdForTopicId,
    onAudit: async ({ type, grant, at }) => {
      await store.events.append([{
        eventId: ids.next('event'),
        aggregateType: 'task_execution_grant',
        aggregateId: grant.grantId,
        type: `task_execution_grant.${type}`,
        occurredAt: at,
        idempotencyKey: `task-execution-grant:${grant.grantId}:${type}`,
        payload: { grantId: grant.grantId, grant },
      }])
    },
    validateGrant: async input => {
      // Topic remains an optional legacy label; hard scopes are validated when present.
      if (input.topicId !== undefined && await store.topics.get(input.topicId) === undefined) {
        throw Object.assign(new Error(`topic not found: ${input.topicId}`), { code: 'not_found' })
      }
      if (input.workspaceId !== undefined && await workspaceRuntime.service.get(input.workspaceId) === undefined) {
        throw Object.assign(new Error(`workspace not found: ${input.workspaceId}`), { code: 'not_found' })
      }
      if (input.teamGroupId !== undefined && await store.agentGroups.get(input.teamGroupId) === undefined) {
        throw Object.assign(new Error(`team group not found: ${input.teamGroupId}`), { code: 'not_found' })
      }
      if (input.rootTaskId !== undefined && await store.tasks.get(input.rootTaskId) === undefined) {
        throw Object.assign(new Error(`task tree root not found: ${input.rootTaskId}`), { code: 'not_found' })
      }
      const agent = await agentRuntime.get(input.granteeAgentId)
      if (agent === undefined || !agent.enabled) throw Object.assign(new Error(`grantee agent is unavailable: ${input.granteeAgentId}`), { code: 'conflict' })
      if (!isAgentCoordinatorCapable(agent)) throw Object.assign(new Error(`grantee agent is not coordinator-capable: ${input.granteeAgentId}`), { code: 'conflict' })
    },
  })
  const approvalActorSecret = config.approvalActorSecretFile === undefined
    ? undefined
    : await readRequiredSecretFile(config.approvalActorSecretFile)
  const currentApprovalPrincipal = (request: IncomingMessage) => resolveRequestApprovalPrincipal({
    headers: request.headers,
    method: request.method ?? 'GET',
    pathname: new URL(request.url ?? '/', 'http://localhost').pathname,
  }, {
    ...(config.approvalPrincipalId === undefined ? {} : { approvalPrincipalId: config.approvalPrincipalId }),
    ...(approvalActorSecret === undefined ? {} : { actorSecret: approvalActorSecret }),
    actorMaxSkewMs: config.approvalActorMaxSkewMs,
    now: clock.now(),
  })
  const approvalEventSink = createApprovalEventSink({
    events: store.events,
    ids,
    getApproval: async approvalId => await approvalStore.get(approvalId),
  })
  const approvalKernel = new ApprovalKernel({
    clock: () => clock.now(),
    store: approvalStore,
    onEvent: approvalEventSink,
  })
  let approvalSettledObserver: ((record: import('@she/approval').ApprovalRecord, outcome: import('@she/approval').ApprovalSettlementOutcome) => Promise<void>) | undefined
  const approvalService = new ApprovalService({
    kernel: approvalKernel,
    onSettled: async (record, outcome) => {
      await approvalSettledObserver?.(record, outcome)
    },
  })
  const workTaskService = new WorkTaskService({
    workTasks: store.workTasks,
    links: store.proposalTaskLinks,
    clock,
    ids,
  })
  const taskProposalApprovalService = new TaskProposalApprovalService({
    approvals: approvalService,
    proposals: proposalRepository,
    clock,
    ids,
    onApproved: async ({ proposal, approval }) => {
      const payload = approval.request.payload as { readonly workTaskIds?: readonly string[] }
      if (payload.workTaskIds === undefined || payload.workTaskIds.length === 0) return
      await workTaskService.materializeFromProposal(proposal, { workTaskIds: payload.workTaskIds })
    },
    autoApprove: async ({ proposal, requestedBy, workTaskIds }) => {
      const decision = await taskExecutionGrantService.authorizeProposal({
        proposalId: proposal.proposalId,
        leader: requestedBy,
        ...(workTaskIds === undefined ? {} : { requestedWorkTaskIds: workTaskIds }),
      })
      if (!decision.allowed) return { allowed: false, reason: decision.reason }
      return {
        allowed: true,
        grantId: decision.grant.grantId,
        reason: decision.grant.grantId,
        consume: async () => { await taskExecutionGrantService.consume(decision.grant, proposal.proposalId) },
        release: async () => { await taskExecutionGrantService.releaseConsumption(decision.grant.grantId, proposal.proposalId) },
      }
    },
  })
  const proposalQueryService = new ProposalQueryService({
    // Scope filtering is performed by ProposalQueryService so API queries can
    // combine optional Topic label with Workspace/TeamGroup hard scopes.
    listProposals: async () => await proposalRepository.listAll(),
    listProposalLinks: async () => {
      const tasks = await store.workTasks.listAll()
      return (await Promise.all(tasks.map(task => store.proposalTaskLinks.listByTask(task.taskId)))).flat()
    },
    listWorkTasks: async () => await store.workTasks.listAll(),
    listAgentRuns: async taskId => await store.agentRuns.listByTask(taskId),
  })
  let taskSubmissionForWorkTask: TaskSubmissionService | undefined
  const workTaskExecutionService = new WorkTaskExecutionService({
    workTasks: store.workTasks,
    tasks: store.tasks,
    proposalTaskLinks: store.proposalTaskLinks,
    workTaskService,
    getSubmission: () => taskSubmissionForWorkTask,
  })
  const workTaskHandlers = {
    listWorkTaskResults: async (query: {
      readonly topicId?: string
      readonly workspaceId?: string
      readonly teamGroupId?: string
      readonly query?: string
      readonly statuses?: readonly import('@she/protocol').WorkTaskStatusView[]
      readonly includeChildTasks?: boolean
    }) => await proposalQueryService.listWorkTaskResults({
      ...(query.topicId === undefined ? {} : { topicId: query.topicId }),
      ...(query.workspaceId === undefined ? {} : { workspaceId: query.workspaceId }),
      ...(query.teamGroupId === undefined ? {} : { teamGroupId: query.teamGroupId }),
      ...(query.query === undefined ? {} : { query: query.query }),
      ...(query.statuses === undefined ? {} : { statuses: query.statuses }),
      includeChildTasks: query.includeChildTasks === true,
    }),
    updateResult: async (taskId: string, input: {
      readonly status?: import('@she/protocol').WorkTaskStatusView
      readonly resultSummary?: string
      readonly artifactCount?: number
    }) => {
      const task = await workTaskService.recordResult(taskId, input)
      return workTaskView(task, await store.proposalTaskLinks.listByTask(taskId))
    },
    execute: async (taskId: string, input: import('@she/protocol').ExecuteWorkTaskRequest) =>
      await workTaskExecutionService.execute(taskId, input),
  }
  const materializationReconciler = new WorkTaskMaterializationReconciler({
    proposals: proposalRepository,
    approvals: taskProposalApprovalService,
    clock,
    maxAttempts: config.materializationMaxAttempts,
    retryDelayMs: config.materializationRetryDelayMs,
    pendingStaleMs: config.materializationPendingStaleMs,
  })
  let materializationReconcileTimer: NodeJS.Timeout | undefined
  let workerRecoveryTimer: NodeJS.Timeout | undefined
  const reconcileMaterializations = async (): Promise<void> => {
    try {
      const result = await materializationReconciler.runOnce()
      if (result.attempted > 0 || result.failed > 0) {
        process.stdout.write(
          `she-control-plane materialization reconcile: scanned=${result.scanned} attempted=${result.attempted} succeeded=${result.succeeded} failed=${result.failed} deferred=${result.deferred} exhausted=${result.exhausted}\n`,
        )
      }
    } catch (cause) {
      process.stderr.write(`she-control-plane materialization reconcile failed: ${cause instanceof Error ? cause.message : String(cause)}\n`)
    }
  }
  const taskCancellations = new TaskCancellationRegistry()
  const commands = new TaskService({
    clock,
    ids,
    topics: store.topics,
    tasks: store.tasks,
    artifacts: store.artifacts,
    requests: store.requests,
    events: store.events,
    unitOfWork: store,
  })
  const communicationService = new CommunicationService({
    communications: store.communications,
    sessions: store.agentSessions,
    events: store.events,
    ids,
    clock,
  })
  const deferredCommunicationWorker = new DeferredCommunicationWorker({
    communications: store.communications,
    sessions: store.agentSessions,
    tasks: store.tasks,
    service: communicationService,
    clock,
    pollIntervalMs: config.workerPollIntervalMs,
  })
  const agentTurnCoordinator = new AgentTurnCoordinator()
  const runtimeMetrics = new RuntimeMetrics(() => clock.now())
  const forceReleaseTimers = new Map<string, NodeJS.Timeout>()
  const scheduleForcedTurnRelease = (taskId: string, reason: string): void => {
    const graceMs = config.taskCancelGraceMs
    if (!Number.isFinite(graceMs) || graceMs <= 0) return
    const existing = forceReleaseTimers.get(taskId)
    if (existing !== undefined) clearTimeout(existing)
    const timer = setTimeout(() => {
      forceReleaseTimers.delete(taskId)
      runtimeMetrics.recordCancellationGraceExpired()
      void (async () => {
        const released = agentTurnCoordinator.forceReleaseTask(taskId)
        if (!released) return
        runtimeMetrics.recordForcedTurnRelease()
        const task = await store.tasks.get(taskId).catch(() => undefined)
        const sessionId = task?.agentSessionId ?? undefined
        if (sessionId === undefined || sessionId === '') return
        const session = await store.agentSessions.get(sessionId).catch(() => undefined)
        if (session !== undefined && session.state !== 'closed') {
          await store.agentSessions.save({
            ...session,
            state: 'idle',
            updatedAt: clock.now(),
            metadata: {
              ...(session.metadata ?? {}),
              recovery: 'turn_force_released_after_cancel',
            },
          }).catch(() => undefined)
        }
        await store.events.append([{
          eventId: ids.next('event'),
          aggregateType: 'agent_work',
          aggregateId: sessionId,
          type: 'agent.turn.force_released',
          occurredAt: clock.now(),
          payload: {
            taskId,
            agentSessionId: sessionId,
            reason,
            graceMs,
          },
        }]).catch(() => undefined)
      })()
    }, graceMs)
    timer.unref?.()
    forceReleaseTimers.set(taskId, timer)
  }
  let worker: TaskWorker | undefined
  let communicationWorker: CommunicationDeliveryWorker | undefined
  let workerDisabledError: string | undefined
  const runtimeActivity = async (): Promise<RuntimeActivityView> => {
    const activeWaits = await store.taskWaits.list({ status: 'active', limit: 200 })
    const activeTurns = agentTurnCoordinator.activeTurns()
    return {
      schema: 1,
      generatedAt: clock.now(),
      activeTurns,
      metrics: runtimeMetrics.snapshot({
        activeSessionLocks: activeTurns.filter(turn => turn.sessionId !== undefined).length,
        activeAgentSlots: activeTurns.filter(turn => turn.holdingAgentSlot).length,
      }),
      activeWaits: activeWaits.map(wait => ({
        waitId: wait.id,
        taskId: wait.taskId,
        agentId: wait.agentId,
        ...(wait.agentSessionId === null ? {} : { agentSessionId: wait.agentSessionId }),
        kind: wait.kind,
        status: wait.status,
        sessionOccupied: wait.sessionOccupied,
        ...(wait.deadlineAt === undefined ? {} : { deadlineAt: wait.deadlineAt }),
        ...(wait.reason === undefined ? {} : { reason: wait.reason }),
      })),
      mailboxActiveSessionIds: communicationWorker?.activeTurnSessionIds() ?? [],
    }
  }
  const communicationDeliveryStatus = (): import('@she/protocol').CommunicationDeliveryStatusView =>
    communicationWorker?.status() ?? {
      state: 'disabled',
      maxBatchSize: 20,
      batchWindowMs: 25,
      batchesDelivered: 0,
      mailboxTurns: 0,
      messagesDelivered: 0,
      passiveMessagesStored: 0,
      duplicateReportsSuppressed: 0,
      controlMessagesDelivered: 0,
    }
  const communicationMetrics = new CommunicationMetricsService({
    communications: store.communications,
    events: store.events,
    clock,
    deliveryStatus: communicationDeliveryStatus,
    taskWaits: store.taskWaits,
    modelProxySummary: () => {
      const capabilities = modelProxyCapabilities.list()
      return {
        capabilities: capabilities.length,
        requests: capabilities.reduce((sum, item) => sum + item.requestCount, 0),
        totalTokens: capabilities.reduce((sum, item) => sum + item.totalTokens, 0),
        estimatedCostUsd: capabilities.reduce((sum, item) => sum + item.estimatedCostUsd, 0),
      }
    },
  })
  const workspacePath = join(expandHome(config.workspacePath))
  const brokerToken = await readOptionalToken(join(expandHome(config.brokerTokenFile)))
  const brokerClient = new SandboxBrokerClient({
    socketPath: join(expandHome(config.brokerSocketPath)),
    ...(brokerToken === undefined ? {} : { token: brokerToken }),
    timeoutMs: 15_000,
  })
  const attachmentStore = new AttachmentStore({
    root: config.attachmentsRoot,
    maxBytes: config.attachmentMaxBytes,
    maxTotalBytes: config.attachmentMaxTotalBytes,
    maxFiles: config.attachmentMaxFiles,
    maxConnectorBytes: config.attachmentMaxConnectorBytes,
    maxConnectorFiles: config.attachmentMaxConnectorFiles,
    ttlMs: config.attachmentTtlMs,
    now: () => clock.now(),
  })
  const taskAttachmentMaterializer = createTaskAttachmentMaterializer({
    attachments: attachmentStore,
    broker: brokerClient,
  })
  /**
   * Resolve attachment ownership from the authenticated principal, never from
   * the client-supplied message.connectorId (owner-authenticated requests may
   * act for any connector, including tokenless local installs).
   */
  const resolveTaskAttachments = async (
    refs: readonly AttachmentRef[] | undefined,
    connectorId?: string,
  ): Promise<readonly AttachmentRef[] | undefined> => {
    if (refs === undefined || refs.length === 0) return undefined
    try {
      return await attachmentStore.resolveRefs(refs, {
        ...(connectorId === undefined || connectorId.trim() === '' ? {} : { connectorId: connectorId.trim() }),
      })
    } catch (error) {
      if (error instanceof AttachmentStoreError) {
        throw new TopicManagementError(
          error.code === 'quota_exceeded'
            ? 'invalid_request'
            : error.code === 'conflict' ? 'conflict' : error.code,
          error.message,
        )
      }
      throw error
    }
  }
  const credentialStore = new FileCredentialStore(defaultCredentialRoot(process.env))
  let modelProxyPriceTable = ModelProxyPriceTable.fromJson({ schema: 1, prices: [] })
  let modelProxyPriceTableError: string | undefined
  try {
    modelProxyPriceTable = ModelProxyPriceTable.fromJson(JSON.parse(await readFile(config.modelProxyPriceTablePath, 'utf8')))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      modelProxyPriceTableError = error instanceof Error ? error.message : String(error)
      process.stderr.write(`she-control-plane model proxy price table ignored: ${modelProxyPriceTableError}\n`)
    }
  }
  const allowedModelProxyHosts = (process.env.SHE_MODEL_PROXY_ALLOWED_HOSTS ?? '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean)
  const modelProxyUpstreamPolicy = {
    allowPrivateHosts: process.env.SHE_MODEL_PROXY_ALLOW_PRIVATE_UPSTREAMS === '1',
    ...(allowedModelProxyHosts.length === 0 ? {} : { allowedHosts: allowedModelProxyHosts }),
  }
  const modelProxyCapabilities = new ModelProxyCapabilityManager({
    filePath: config.modelProxyCapabilitiesPath,
    priceTable: modelProxyPriceTable,
    usagePersistDelayMs: 250,
    upstreamPolicy: modelProxyUpstreamPolicy,
  })
  const modelProxyAudit = new JsonlModelProxyAuditLog(config.modelProxyAuditPath)
  let modelProxy: HostModelProxy | undefined
  let modelProxyState: ModelProxyStatusView['state'] = config.modelProxyEnabled ? 'starting' : 'disabled'
  let modelProxyEndpoint: string | undefined
  let modelProxyError: string | undefined
  if (config.modelProxyEnabled) {
    try {
      modelProxy = new HostModelProxy({
        manager: modelProxyCapabilities,
        credentials: credentialStore,
        socketPath: config.modelProxySocketPath,
        upstreamFirstByteTimeoutMs: config.modelProxyFirstByteTimeoutMs,
        upstreamStreamIdleTimeoutMs: config.modelProxyStreamIdleTimeoutMs,
        upstreamPolicy: modelProxyUpstreamPolicy,
        onAudit: event => modelProxyAudit.append(event),
        onAuditError: error => {
          process.stderr.write(`she-control-plane model proxy audit error: ${error instanceof Error ? error.message : String(error)}\n`)
        },
      })
      const started = await modelProxy.start()
      modelProxyEndpoint = started.endpoint
      modelProxyState = 'running'
      process.stdout.write(`she-control-plane model proxy listening on ${started.endpoint}\n`)
    } catch (error) {
      modelProxyState = 'error'
      modelProxyError = error instanceof Error ? error.message : String(error)
      process.stderr.write(`she-control-plane model proxy disabled: ${modelProxyError}\n`)
    }
  } else {
    process.stdout.write('she-control-plane model proxy disabled (SHE_MODEL_PROXY_ENABLED=0)\n')
  }
  const modelProxyStatus = (): ModelProxyStatusView => ({
    enabled: config.modelProxyEnabled,
    state: modelProxyState,
    ...(modelProxyEndpoint === undefined ? {} : { endpoint: modelProxyEndpoint }),
    activeCapabilities: modelProxyCapabilities.list().length,
    capabilitiesPath: config.modelProxyCapabilitiesPath,
    auditPath: config.modelProxyAuditPath,
    priceTablePath: config.modelProxyPriceTablePath,
    priceTableEntries: modelProxyPriceTable.size,
    ...(modelProxyPriceTableError === undefined ? {} : { priceTableError: modelProxyPriceTableError }),
    ...(modelProxyError === undefined ? {} : { lastError: modelProxyError }),
    updatedAt: clock.now(),
  })

  const agentRuntime = new AgentRuntimeManager({
    endpoint: config.opencodeUrl,
    username: config.opencodeUsername,
    credentialFile: join(expandHome(config.opencodePasswordFile)),
    workspacePath,
    ...(config.model === undefined ? {} : { model: config.model }),
  }, brokerClient, store.agentRegistrations, () => clock.now())
  const modelControlService = new ModelControlService({
    groups: store.agentGroups,
    sessions: store.agentSessions,
    getAgent: agentId => agentRuntime.get(agentId),
    diagnostics: agentId => agentRuntime.diagnostics(agentId),
    updateAgent: (agentId, input) => agentRuntime.update(agentId, input),
    selectRuntimeSessionModel: (agentId, externalSessionId, model) =>
      agentRuntime.selectSessionModel(agentId, externalSessionId, model),
    clock,
  })
  const topicManagement = new TopicManagementService({
    clock,
    ids,
    topics: store.topics,
    tasks: store.tasks,
    bindings: store.conversationBindings,
    sessions: store.agentSessions,
    topicSessionPreferences: store.topicSessionPreferences,
    events: store.events,
    schedules: store.schedules,
    unitOfWork: store,
    workspaceIdForTopic: workspaceRuntime.workspaceIdForTopic,
  })
  const resolveTeamSessionForGroup = async (teamGroupId: string, agentId: string): Promise<string | undefined> => {
    const group = await store.agentGroups.get(teamGroupId)
    if (group === undefined || group.kind !== 'team') return undefined
    return pickTeamSession(await store.agentSessions.listByAgent(agentId), group, agentId)?.id
  }
  const teamSessionGroupsFor = async (session: import('@she/core').AgentSession): Promise<readonly import('@she/core').AgentGroup[]> => {
    const groups = await store.agentGroups.listGroupsForAgent(session.agentId)
    const stamped = teamSessionGroupId(session)
    return groups.filter(group => group.kind === 'team' && (
      stamped !== undefined
        ? group.id === stamped
        : group.topicId !== undefined && group.topicId === session.topicId
    ))
  }
  const isTeamSessionReusable = async (session: import('@she/core').AgentSession): Promise<boolean> => {
    const groups = await teamSessionGroupsFor(session)
    return groups.every(group => !isSessionStaleForTeam(session, group))
  }
  const teamSessionMetadataFor = async (input: {
    readonly topicId?: string
    readonly teamGroupId?: string
    readonly agentId: string
  }): Promise<Readonly<Record<string, string>>> => {
    const groups = (await store.agentGroups.listGroupsForAgent(input.agentId))
      .filter(group => group.kind === 'team' && (
        group.id === input.teamGroupId
        || (input.teamGroupId === undefined && input.topicId !== undefined && group.topicId === input.topicId)
      ))
    return {
      ...teamSessionEpochMetadata(groups),
      ...(input.teamGroupId === undefined ? {} : { teamGroupId: input.teamGroupId }),
    }
  }
  const markTeamSessionsStale = async (info: TeamCoordinatorChangeInfo): Promise<void> => {
    const memberAgentIds = new Set(info.memberAgentIds)
    const now = clock.now()
    for (const agentId of memberAgentIds) {
      for (const session of await store.agentSessions.listByAgent(agentId)) {
        if (session.state === 'closed') continue
        const stamped = teamSessionGroupId(session)
        const matches = stamped !== undefined
          ? stamped === info.teamGroupId
          : info.topicId !== undefined && session.topicId === info.topicId
        if (!matches) continue
        const marked = markSessionStaleForTeam(session, info.teamGroupId, now)
        if (marked !== session) await store.agentSessions.save(marked)
      }
    }
  }
  const hasActiveTeamWork = async (input: {
    readonly teamGroupId: string
    readonly topicId?: string
    readonly memberAgentIds: readonly string[]
  }): Promise<{ readonly active: boolean; readonly detail?: string }> => {
    const memberAgentIds = new Set(input.memberAgentIds)
    const activeTurnAgentId = agentTurnCoordinator.activeAgentIds().find(agentId => memberAgentIds.has(agentId))
    if (activeTurnAgentId !== undefined) {
      return { active: true, detail: `active turn for agent ${activeTurnAgentId}` }
    }
    for (const agentId of memberAgentIds) {
      for (const session of await store.agentSessions.listByAgent(agentId)) {
        if (session.state !== 'busy') continue
        const stamped = teamSessionGroupId(session)
        const matches = stamped !== undefined
          ? stamped === input.teamGroupId
          : input.topicId !== undefined && session.topicId === input.topicId
        if (matches) {
          return { active: true, detail: `active session ${session.id} for agent ${session.agentId}` }
        }
      }
    }
    return { active: false }
  }
  const agentWorkScheduler = new AgentWorkScheduler({
    tasks: store.tasks,
    getAgent: agentId => agentRuntime.get(agentId),
    clock,
    ids,
    events: store.events,
    taskWaits: store.taskWaits,
    defaultConcurrency: config.agentDefaultConcurrency,
    maxQueuedTasks: config.agentMaxQueuedTasks,
  })
  const taskWaitService = new TaskWaitService({
    waits: store.taskWaits,
    tasks: store.tasks,
    commands,
    events: store.events,
    ids,
    clock,
    maxWaitingPerAgent: config.agentMaxWaitingTasks,
    defaultReplyTimeoutMs: config.taskWaitReplyTimeoutMs,
    onWaitExpired: () => { runtimeMetrics.recordWaitTimeout() },
    onEnterWaiting: async task => {
      // Waiting releases the per-Agent execution slot while the AgentSession
      // stays reserved by the task's wait registration and per-session lock.
      if (task.agentSessionId !== null) agentTurnCoordinator.releaseAgentSlotForSession(task.agentSessionId)
      await agentWorkScheduler.release(task)
    },
    onLeaveWaiting: async task => {
      // Reacquire the real turn slot before the approval reply resumes the
      // original prompt; the session lock remains held throughout.
      if (task.agentSessionId !== null) {
        await agentTurnCoordinator.reacquireAgentSlotForSession(
          task.agentSessionId,
          () => agentWorkScheduler.effectiveConcurrency(task.agentId ?? ''),
        )
      }
      // Best-effort scheduler reservation; TaskQueue still checks persisted running counts.
      await agentWorkScheduler.reserve(task).catch(() => false)
    },
  })
  approvalSettledObserver = async (record, outcome) => {
    if (record.request.kind !== 'permission') return
    await taskWaitService.resolveApproval(record.request.approvalId, outcome).catch(error => {
      process.stderr.write(`she-control-plane permission wait settle failed: ${error instanceof Error ? error.message : String(error)}\n`)
    })
  }
  const teamMutationLock = new TeamMutationLock()
  const teamLeadGrantService = new TeamLeadGrantService({
    grants: store.teamLeadGrants,
    groups: store.agentGroups,
    tasks: store.tasks,
    getAgent: agentId => agentRuntime.get(agentId),
    clock,
    ids,
    events: store.events,
    onCoordinatorChanged: markTeamSessionsStale,
    hasActiveWork: hasActiveTeamWork,
    teamLock: teamMutationLock,
  })
  const permissionApprovalService = new PermissionApprovalService({
    approvals: approvalService,
    clock,
    ids,
    policy: new PermissionPolicy(),
    resolveRouting: async ({ request }) => {
      const teamGroupId = request.context?.teamGroupId
      const coordinatorAgentId = teamGroupId === undefined
        ? undefined
        : await teamLeadGrantService.coordinatorAgentId(teamGroupId)
      return routePermissionApproval({
        request,
        grants: await approvalGrantStore.listAll(),
        ...(coordinatorAgentId === undefined ? {} : { coordinatorAgentId }),
        now: clock.now(),
      })
    },
  })
  const teamToolSurfaceForAgent = async (agentId: string) =>
    await resolveAgentTeamToolSurface(agentId, {
      groups: store.agentGroups,
      getAgent: id => agentRuntime.get(id),
      coordinatorAgentId: groupId => teamLeadGrantService.coordinatorAgentId(groupId),
    })
  const coordinationService = new CoordinationService({
    clock,
    ids,
    groups: store.agentGroups,
    sessions: store.agentSessions,
    communications: store.communications,
    events: store.events,
    getAgent: agentId => agentRuntime.get(agentId),
    resolveCoordinator: groupId => teamLeadGrantService.coordinatorAgentId(groupId),
    resolveTeamSession: input => resolveTeamSessionForGroup(input.teamGroupId, input.agentId),
    hasActiveReplyWait: async input => await taskWaitService.hasActiveReplyWait(input),
    onReplyWaitStart: async input => {
      await taskWaitService.beginReply({
        taskId: input.taskId,
        messageId: input.messageId,
        threadId: input.threadId,
        reason: `reply from ${input.recipientAgentId}`,
      }).catch(error => {
        process.stderr.write(`she-control-plane reply wait start failed: ${error instanceof Error ? error.message : String(error)}\n`)
      })
    },
    onReplyReceived: async input => {
      await taskWaitService.resolveReply({
        parentMessageId: input.parentMessageId,
        threadId: input.threadId,
        responseText: input.responseText,
        ...(input.senderAgentId === undefined ? {} : { senderAgentId: input.senderAgentId }),
      }).catch(error => {
        process.stderr.write(`she-control-plane reply wait resolve failed: ${error instanceof Error ? error.message : String(error)}\n`)
      })
    },
  })
  const workerDataLifecycle = new WorkerDataLifecycleService({
    clock,
    ids,
    groups: store.agentGroups,
    leases: store.workerDataLeases,
    tasks: store.tasks,
    events: store.events,
    getAgent: agentId => agentRuntime.get(agentId),
    scrubData: async (sandboxName, policy) => {
      await brokerClient.scrubData(sandboxName, {
        scopes: policy.scrubScopes,
        restart: policy.restartAfterScrub,
        ...(policy.scrubScopes.includes('home') ? { confirmHomeClear: true } : {}),
      })
    },
    beforeScrub: async lease => {
      const task = await store.tasks.get(lease.taskId)
      const hold = (lease.sandboxName === undefined ? undefined : groupBackupRuntime.holds.findActive({ sandboxName: lease.sandboxName }))
        ?? (task?.teamGroupId === undefined ? undefined : groupBackupRuntime.holds.findActive({ groupId: task.teamGroupId, taskId: lease.taskId }))
      if (hold !== undefined) throw new Error(`group backup hold active: ${hold.jobId}`)
    },
    pollIntervalMs: 15_000,
  })
  // Startup/periodic orphan recovery is independent of the worker loop. A
  // previous control-plane process may have left dispatching/running tasks
  // and leases behind; those barriers block new work until reconciled.
  const taskQueueRecovery = new TaskQueue({
    clock,
    ids,
    topics: store.topics,
    tasks: store.tasks,
    artifacts: store.artifacts,
    requests: store.requests,
    events: store.events,
    leases: store.leases,
    unitOfWork: store,
  })
  const reconcileRecoveredLeases = async (startup: boolean): Promise<void> => {
    try {
      const recovered = startup
        ? await taskQueueRecovery.recoverOrphanedLeases()
        : await taskQueueRecovery.recoverExpiredLeases()
      for (const item of recovered) {
        const sessionId = item.task?.agentSessionId ?? undefined
        if (sessionId === undefined || sessionId === '') continue
        const session = await store.agentSessions.get(sessionId)
        if (session === undefined) continue
        if (session.state === 'busy' || session.state === 'starting' || session.state === 'failed') {
          await store.agentSessions.save({
            ...session,
            state: 'idle',
            updatedAt: clock.now(),
          })
        }
      }
      if (recovered.length > 0) {
        runtimeMetrics.recordLeaseRecovery(startup ? 'orphaned' : 'expired', recovered.length)
        process.stdout.write(
          `she-control-plane recovered ${String(recovered.length)} orphaned task lease${recovered.length === 1 ? '' : 's'} (${startup ? 'startup' : 'sweep'})\n`,
        )
      }
    } catch (error) {
      process.stderr.write(`she-control-plane task lease recovery failed: ${error instanceof Error ? error.message : String(error)}\n`)
    }
  }
  await reconcileRecoveredLeases(true)
  if (config.workerEnabled) {
    try {
      // Task workers can execute pure sandbox tasks without any host OpenCode
      // credential. Resolve host credentials lazily only when a task or health
      // probe actually targets host:opencode-default.
      await mkdir(workspacePath, { recursive: true, mode: 0o700 })
      worker = new TaskWorker({
        deps: {
          clock,
          ids,
          topics: store.topics,
          tasks: store.tasks,
          artifacts: store.artifacts,
          requests: store.requests,
          events: store.events,
          leases: store.leases,
          sessions: store.agentSessions,
          agentRuns: store.agentRuns,
          communications: store.communications,
          unitOfWork: store,
          turnTimeoutMs: config.taskTurnTimeoutMs,
          noEventTimeoutMs: config.taskNoEventTimeoutMs,
          cancelTask: (taskId: string, reason: string) => { taskCancellations.cancel(taskId, reason) },
        },
        resolveAgent: async task => await agentRuntime.resolve(task.agentId),
        workspacePath,
        pollIntervalMs: config.workerPollIntervalMs,
        leaseTtlMs: config.workerLeaseTtlMs,
        concurrency: config.workerConcurrency,
        workspaceWriteLock: config.workerWorkspaceWriteLock,
        cancellations: taskCancellations,
        diagnostics: migrationDiagnostics,
        runAgentTurn: async (agentId, fn, sessionId, context) => await agentTurnCoordinator.run(
          agentId,
          fn,
          () => agentWorkScheduler.effectiveConcurrency(agentId),
          {
            ...(sessionId === undefined ? {} : { sessionId }),
            ...(context?.taskId === undefined ? {} : { taskId: context.taskId }),
            ...(context?.source === undefined ? {} : { source: context.source }),
          },
        ),
        allowedTeamToolsForAgent: async agentId => (await teamToolSurfaceForAgent(agentId)).tools,
        resolveResumePrompt: async task => await taskWaitService.resumePromptForTask(task.id),
        activeWaitForTask: async taskId => await taskWaitService.activeForTask(taskId),
        beginChildCompletionWait: async ({ task, childTaskIds }) => await taskWaitService.beginDelegatedChildrenWait({
          taskId: task.id,
          childTaskIds,
          deadlineAt: clock.now() + (config.taskTurnTimeoutMs > 0 ? config.taskTurnTimeoutMs : 30 * 60_000),
        }),
        maxAutoContinuations: config.taskAutoContinuationMax,
        promptContextForTask,
        reportPointerForTask,
        materializeAttachments: async input => await taskAttachmentMaterializer.prepare(input),
        agentConcurrencyLimit: agentId => agentWorkScheduler.effectiveConcurrency(agentId),
        reserveAgentSlot: task => agentWorkScheduler.reserve(task),
        releaseAgentSlot: task => agentWorkScheduler.release(task),
        onPermissionRequest: async ({ task, agentId, agent, session, event }) => {
          if (task.agentSessionId === null || task.agentSessionId === '') {
            throw new Error('permission request task has no SHE agent session')
          }
          if (agent.replyInteraction === undefined) {
            throw new Error(`agent runtime does not support permission replies: ${agentId}`)
          }
          const reply = callbackPermissionApprovalRuntime(async input => {
            await agent.replyInteraction!(session.sessionId, input.permissionId, { optionId: input.optionId })
          })
          const permissionExpiresAt = clock.now() + 5 * 60_000
          const handled = await permissionApprovalService.handlePermissionRequest({
            event,
            context: {
              agentId,
              agentSessionId: task.agentSessionId,
              runtimeId: event.runtimeId ?? agent.descriptor.adapterId,
              taskId: task.id,
              ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
              ...(task.teamGroupId === undefined ? {} : { teamGroupId: task.teamGroupId }),
              ...(task.createdByAgentId === undefined ? {} : { delegatedByAgentId: task.createdByAgentId }),
            },
            reply,
            expiresAt: permissionExpiresAt,
            workspaceRoots: [workspacePath],
          })
          if (!handled.autoResolved) {
            await taskWaitService.beginApproval({
              taskId: task.id,
              approvalId: handled.approval.request.approvalId,
              deadlineAt: permissionExpiresAt,
              ...(handled.request.policy?.ruleId === undefined ? {} : { reason: handled.request.policy.ruleId }),
            }).catch(error => {
              process.stderr.write(`she-control-plane approval wait start failed: ${error instanceof Error ? error.message : String(error)}\n`)
            })
          }
          await queueCoordinatorApprovalNoticeMessage({
            communications: store.communications,
            sessions: store.agentSessions,
            events: store.events,
            ids,
            clock,
            resolveTeamSession: resolveTeamSessionForGroup,
          }, {
            task: {
              id: task.id,
              ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
              ...(task.createdByAgentSessionId === undefined ? {} : { createdByAgentSessionId: task.createdByAgentSessionId }),
            },
            approvalId: handled.approval.request.approvalId,
            request: handled.request,
            autoResolved: handled.autoResolved,
          }).catch(error => {
            process.stderr.write(`she-control-plane approval routing notice failed: ${error instanceof Error ? error.message : String(error)}\n`)
            return false
          })
        },
        onTaskTerminal: async task => {
          if (task.agentSessionId !== null && task.agentSessionId !== '') {
            if (task.error?.code === 'runtime_restarted') {
              runtimeMetrics.recordRuntimeRestart(task.agentSessionId)
            } else if (task.status === 'succeeded') {
              runtimeMetrics.recordTurnCompleted(task.agentSessionId)
            }
          }
          await taskWaitService.resolveChildWait(task.id, task.status).catch(() => undefined)
          await workerDataLifecycle.onTaskTerminal(task)
          if (task.workTaskId === undefined) return
          try {
            const artifacts = await store.artifacts.listByTask(task.id)
            const status = task.status === 'succeeded'
              ? 'succeeded' as const
              : task.status === 'cancelled'
                ? 'cancelled' as const
                : task.status === 'needs_attention'
                  ? 'needs_attention' as const
                  : 'failed' as const
            const resultSummary = task.error?.message?.trim() || task.requestExcerpt.trim()
            await workTaskService.recordResult(task.workTaskId, {
              status,
              artifactCount: artifacts.length,
              ...(resultSummary === '' ? {} : { resultSummary }),
            })
          } catch (cause) {
            process.stderr.write(`she-control-plane WorkTask result sync failed: ${cause instanceof Error ? cause.message : String(cause)}\n`)
          }
        },
        ...(config.model === undefined ? {} : { model: config.model }),
      })
      worker.start()
      process.stdout.write(`she-control-plane worker enabled -> ${config.opencodeUrl}\n`)
    } catch (error) {
      workerDisabledError = error instanceof Error ? error.message : String(error)
      process.stderr.write(`she-control-plane task worker disabled: ${workerDisabledError}\n`)
    }
    // Mailbox delivery is independent of host OpenCode credentials and of the
    // task worker's startup state.
    try {
      communicationWorker = new CommunicationDeliveryWorker({
        communications: store.communications,
        sessions: store.agentSessions,
        service: communicationService,
        events: store.events,
        ids,
        clock,
        resolveAgent: async agentId => {
          const resolved = await agentRuntime.resolve(agentId)
          return {
            agent: resolved.agent,
            ...(resolved.workspacePath === undefined ? {} : { workspacePath: resolved.workspacePath }),
            ...(resolved.sandboxName === undefined ? {} : { sandboxName: resolved.sandboxName }),
            ...(resolved.agentPreset === undefined ? {} : { agentPreset: resolved.agentPreset }),
            ...(resolved.model === undefined ? {} : { model: resolved.model }),
          }
        },
        runAgentTurn: async (agentId, fn, sessionId, context) => await agentTurnCoordinator.run(
          agentId,
          fn,
          () => agentWorkScheduler.effectiveConcurrency(agentId),
          {
            ...(sessionId === undefined ? {} : { sessionId }),
            ...(context?.taskId === undefined ? {} : { taskId: context.taskId }),
            ...(context?.source === undefined ? {} : { source: context.source }),
          },
        ),
        isSessionBlocked: async sessionId => await taskWaitService.isSessionOccupied(sessionId),
        onTurnSettled: ({ sessionId, completed, failureCode }) => {
          if (completed) runtimeMetrics.recordTurnCompleted(sessionId)
          else if (failureCode === 'runtime_restarted') runtimeMetrics.recordRuntimeRestart(sessionId)
        },
        turnTimeoutMs: config.taskTurnTimeoutMs,
        noEventTimeoutMs: config.taskNoEventTimeoutMs,
        resolveBlockedTaskReport: async message => {
          if (message.kind !== 'task.report' || message.payload.type !== 'task-report') return false
          const childTaskId = message.correlation.taskId
          if (childTaskId === undefined || childTaskId === '') return false
          const resolved = await taskWaitService.resolveReplyForTaskReport({
            childTaskId,
            summary: message.payload.summary,
            ...(message.sender.agentId === undefined ? {} : { senderAgentId: message.sender.agentId }),
            messageId: message.id,
          })
          return resolved?.status === 'resolved'
        },
        allowedTeamToolsForAgent: async agentId => (await teamToolSurfaceForAgent(agentId)).tools,
        // Background task completion must not reload the Coordinator's whole
        // interactive chat history into the model turn.
        freshSessionForMessage: message => message.kind === 'task.report',
        resolveDeliverySession: async ({ session }) => {
          if (await isTeamSessionReusable(session)) return undefined
          if (session.topicId === undefined && session.workspaceId === undefined) return undefined
          const stampedTeamGroupId = teamSessionGroupId(session)
          const metadata = await teamSessionMetadataFor({
            ...(session.topicId === undefined ? {} : { topicId: session.topicId }),
            ...(stampedTeamGroupId === undefined ? {} : { teamGroupId: stampedTeamGroupId }),
            agentId: session.agentId,
          })
          const agentPreset = session.metadata?.agentPreset?.trim()
          return await topicManagement.createSession(session.topicId, {
            agentId: session.agentId,
            ...(session.workspaceId === undefined ? {} : { workspaceId: session.workspaceId }),
            adapterId: session.adapterId,
            ...(session.sandboxName === undefined ? {} : { sandboxName: session.sandboxName }),
            workspaceKey: session.workspaceKey,
            state: 'idle',
            ...(agentPreset === undefined || agentPreset === '' ? {} : { agentPreset }),
            ...(Object.keys(metadata).length === 0 ? {} : { metadata }),
          })
        },
        promptContextForMessage: async ({ message }) => {
          const recipientAgentId = message.recipient.agentId
          if (recipientAgentId === undefined || recipientAgentId === '') return undefined
          return await promptContextForMailbox(recipientAgentId)
        },
        maxBatchSize: 20,
        batchWindowMs: 25,
        pollIntervalMs: config.workerPollIntervalMs,
      })
      communicationWorker.start()
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      process.stderr.write(`she-control-plane communication worker disabled: ${detail}\n`)
    }
  } else {
    process.stdout.write('she-control-plane worker disabled (SHE_WORKER_ENABLED=0)\n')
  }
  const workerStatus = (): GatewayWorkerHealth => worker?.status() ?? {
    enabled: config.workerEnabled,
    state: config.workerEnabled ? 'error' : 'disabled',
    ...(workerDisabledError === undefined ? {} : { lastError: workerDisabledError }),
    updatedAt: Date.now(),
  }
  const agentStatus = async (): Promise<AgentRuntimeStatus> => {
    let health: import('@she/protocol').AgentHealth
    if (!config.workerEnabled) {
      health = {
        adapterId: 'opencode',
        ok: false,
        detail: workerDisabledError ?? 'worker disabled (SHE_WORKER_ENABLED=0)',
        checkedAt: Date.now(),
      }
    } else {
      try {
        const resolved = await agentRuntime.resolve(HOST_OPENCODE_AGENT_ID)
        health = await resolved.agent.health()
      } catch (error) {
        health = {
          adapterId: 'opencode',
          ok: false,
          detail: workerDisabledError ?? (error instanceof Error ? error.message : String(error)),
          checkedAt: Date.now(),
        }
      }
    }
    return {
      configured: config.workerEnabled,
      adapterId: 'opencode',
      displayName: 'OpenCode',
      url: config.opencodeUrl,
      username: config.opencodeUsername,
      credentialFile: join(expandHome(config.opencodePasswordFile)),
      ...(config.model === undefined ? {} : { model: config.model }),
      health,
      workspace: await inspectWorkspace(workspacePath),
    }
  }
  const groupBackupRuntime = createGroupBackupRuntime({
    env: process.env,
    databasePath: config.groupBackupDatabasePath,
    workRoot: config.groupBackupWorkRoot,
    sandboxRoot: config.sandboxRoot,
    hostWorkspacePath: workspacePath,
    credentials: credentialStore,
    listMembers: groupId => store.agentGroups.listMembers(groupId),
    listTasks: () => store.tasks.listAll(),
    getAgent: agentId => agentRuntime.get(agentId),
    listSandboxes: () => brokerClient.list(),
    resolveCoordinator: groupId => teamLeadGrantService.coordinatorAgentId(groupId),
    groupExists: groupId => store.agentGroups.get(groupId).then(group => group !== undefined),
    resolveRestoreActor: request => {
      const principal = currentApprovalPrincipal(request)
      if (principal.kind !== 'user') {
        throw new TopicManagementError('forbidden', 'group restore approval requires an authenticated user principal')
      }
      return { kind: 'user', id: principal.id, channel: 'api' }
    },
  })
  const groupBackupRecovery = await groupBackupRuntime.recover()
  if (groupBackupRecovery.backups > 0 || groupBackupRecovery.restores > 0) {
    process.stdout.write(`she-control-plane recovered interrupted group work: backups=${groupBackupRecovery.backups} restores=${groupBackupRecovery.restores}\n`)
  }
  const topicQuery = new TopicQueryService({
    topics: store.topics,
    tasks: store.tasks,
    bindings: store.conversationBindings,
    sessions: store.agentSessions,
    topicSessionPreferences: store.topicSessionPreferences,
    diagnostics: migrationDiagnostics,
  })
  const topicMigrationDryRun = new TopicMigrationDryRunService({
    clock,
    topics: store.topics,
    bindings: store.conversationBindings,
    routes: store.conversationRoutes,
    sessions: store.agentSessions,
    tasks: store.tasks,
    schedules: store.schedules,
    proposals: store.proposals,
    workTasks: store.workTasks,
    executionGrants: store.taskExecutionGrants,
    groups: store.agentGroups,
    runtimeDiagnostics: () => migrationDiagnostics.snapshot(),
  })
  const sessionTranscript = new SessionTranscriptService({
    sessions: store.agentSessions,
    tasks: store.tasks,
    events: store.events,
    approvals: {
      listByTask: async taskId => await approvalService.list({ taskId }),
    },
  })
  const workerGroupRouter = new WorkerGroupRouter({
    groups: store.agentGroups,
    tasks: store.tasks,
    workerGrants: store.workerGrants,
    getAgent: agentId => agentRuntime.get(agentId),
    now: () => clock.now(),
  })
  const taskSubmission = new TaskSubmissionService({
    commands,
    topics: store.topics,
    tasks: store.tasks,
    sessions: store.agentSessions,
    preferences: store.topicSessionPreferences,
    topicManagement,
    getAgent: agentId => agentRuntime.get(agentId),
    workerGroupRouter,
    now: () => clock.now(),
    communications: store.communications,
    ids,
    events: store.events,
    unitOfWork: store,
    isSessionReusable: session => isTeamSessionReusable(session),
    teamSessionMetadata: input => teamSessionMetadataFor(input),
    modelReadiness: agentId => agentRuntime.modelReadiness(agentId),
    maxQueuedTasksPerAgent: config.agentMaxQueuedTasks,
    diagnostics: migrationDiagnostics,
    sessionPreferences: store.agentSessionPreferences,
    workspaceIdForTopic: workspaceRuntime.workspaceIdForTopic,
    workspaces: store.workspaces,
  })
  taskSubmissionForWorkTask = taskSubmission

  const conversationRouteService = new ConversationRouteService({
    routes: store.conversationRoutes,
    topics: store.topics,
    sessions: store.agentSessions,
    getAgent: agentId => agentRuntime.get(agentId),
    clock,
    ids,
    events: store.events,
    workspaceIdForTopicId: workspaceRuntime.resolveWorkspaceIdForTopicId,
  })
  const authorizeAgentModelManagement = async (connectorId: string | undefined, agentId: string): Promise<void> => {
    if (connectorId === undefined || connectorId.trim() === '') return
    const connector = connectorRegistry.connectors.find(item => item.id === connectorId.trim())
    if (connector === undefined) throw new TopicManagementError('not_found', `connector not found: ${connectorId}`)
    if (connector.groupId === undefined || connector.groupId.trim() === '') {
      throw new TopicManagementError('forbidden', 'Connector must belong to an Agent Group before other Agent models can be managed')
    }
    const members = await store.agentGroups.listMembers(connector.groupId.trim())
    if (!members.some(member => member.enabled && member.agentId === agentId)) {
      throw new TopicManagementError('conflict', `agent ${agentId} is not an enabled member of connector group ${connector.groupId}`)
    }
  }
  const legacyMigration = await migrateLegacyTeamLeadGrants({
    groups: store.agentGroups,
    teamLeadGrants: store.teamLeadGrants,
    getAgent: agentId => agentRuntime.get(agentId),
    clock,
    ids,
    events: store.events,
    log: message => process.stderr.write(`${message}\n`),
  })
  if (legacyMigration.created > 0) {
    process.stdout.write(`she-control-plane migrated ${String(legacyMigration.created)} legacy Team Secretary grant(s)\n`)
  }
  const secretaryRouter = await loadSecretaryRouter(config.secretaryRoutesPath)
  let connectorRegistry = await loadConnectorRegistry(config.connectorsPath)
  const unavailableEntryAgentMessage = (agentId: string): string =>
    `conversation entry Agent is unavailable: ${agentId}。请在 Feishu/钉钉发送 /connect <agent-id> 选择另一个可用 Agent，或在 SHE PWA 恢复该 Agent。`
  const connectorWorkspaceDeps = {
    getWorkspace: (workspaceId: string) => workspaceRuntime.service.get(workspaceId),
    ensureConnectorDefault: (input: {
      readonly connectorId: string
      readonly connectorLabel?: string
      readonly defaultAgentId?: string
      readonly scopeKey?: string
    }) => workspaceRuntime.service.ensureConnectorDefault(input),
    resolveWorkspaceIdForTopicId: workspaceRuntime.resolveWorkspaceIdForTopicId,
    getGroupTopicId: async (groupId: string) => (await store.agentGroups.get(groupId))?.topicId,
  }

  const conversationKeyForConversation = (input: {
    readonly connectorId: string
    readonly conversation: { readonly id: string; readonly kind?: import('@she/protocol').ConversationKind }
    readonly access: GatewayAccessContext
  }): string => {
    const connector = connectorRegistry.connectors.find(item => item.id === input.connectorId)
    return connectorConversationKey({
      connectorId: input.connectorId,
      conversationId: input.conversation.id,
      ...(input.conversation.kind === undefined ? {} : { conversationKind: input.conversation.kind }),
      ...(connector?.groupConversationMode === undefined ? {} : { groupConversationMode: connector.groupConversationMode }),
      access: input.access,
    })
  }
  const resolveBoundConnectorRoute = async (event: {
    readonly connectorId?: string
    readonly actor?: { readonly id: string }
    readonly conversation: { readonly id: string; readonly kind?: import('@she/protocol').ConversationKind }
  }, options: { readonly allowUnavailableAgent?: boolean } = {}) => {
    const connectorId = event.connectorId?.trim()
    if (connectorId === undefined || connectorId === '') return undefined
    const connector = connectorRegistry.connectors.find(item => item.id === connectorId)
    if (connector === undefined) throw new TopicManagementError('not_found', `connector not found: ${connectorId}`)
    const actorId = event.actor?.id?.trim() ?? ''
    const conversationId = event.conversation.id.trim()
    if (actorId === '' || conversationId === '') {
      const route = await resolveConnectorAgentRoute(connectorRegistry, connectorId, agentId => agentRuntime.get(agentId))
      const workspace = await resolveConnectorWorkspace({
        connector,
        agentId: route.agentId,
      }, connectorWorkspaceDeps)
      return { ...route, workspaceId: workspace.workspaceId }
    }

    const access = await gatewayPrincipalResolver.resolve({ connectorId, actorId })
    const entryRoute = await conversationEntryRouteService.find(connectorId, actorId, conversationId)
    let agentId: string | undefined
    if (access.kind === 'user') {
      if (entryRoute !== undefined) {
        if (entryRoute.mode !== 'direct') {
          throw new TopicManagementError('conflict', 'external user conversation entry route must be direct')
        }
        if (entryRoute.entryAgentId !== access.boundAgentId) {
          throw new TopicManagementError('conflict', 'conversation entry route does not match the user exclusive Agent binding')
        }
      }
      agentId = access.boundAgentId
    } else {
      agentId = entryRoute?.entryAgentId
      if (agentId === undefined) {
        agentId = connector.defaultAgentId?.trim() || connector.agentId?.trim()
      }
      if (agentId === undefined || agentId === '') {
        throw new TopicManagementError('conflict', `owner connector ${connectorId} has no default entry Agent and no conversation entry route`)
      }
    }
    if (agentId === undefined || agentId === '') {
      throw new TopicManagementError('conflict', 'conversation entry route has no entry Agent')
    }
    const requestedAgentId = agentId
    let agent = await agentRuntime.get(agentId)
    let usedFallback = false
    const agentUnavailable = agent === undefined || !agent.enabled
    if (agentUnavailable && access.kind === 'owner' && entryRoute !== undefined) {
      // A previously `/connect`-selected Agent can be deleted from the PWA.
      // For owner conversations, fall back to the connector's still-available
      // default entry Agent so the conversation does not deadlock. The owner
      // can still run `/connect` afterwards because command route resolution
      // allows an unavailable current entry Agent.
      const fallbackAgentId = connector.defaultAgentId?.trim() || connector.agentId?.trim() || ''
      if (fallbackAgentId !== '' && fallbackAgentId !== agentId) {
        const fallback = await agentRuntime.get(fallbackAgentId)
        const fallbackExclusive = fallback !== undefined
          && await userAgentGrantService.isAgentExclusive(fallbackAgentId, connectorId)
        const selectedFallback = resolveOwnerEntryAgentFallback({
          selectedAgentId: agentId,
          defaultAgentId: fallbackAgentId,
          teamCoordinatorMode: entryRoute.mode === 'team-coordinator',
          ...(fallback === undefined ? {} : { fallbackAgent: fallback }),
          fallbackExclusive,
        })
        if (selectedFallback !== undefined) {
          agentId = selectedFallback
          agent = fallback
          usedFallback = true
        }
      }
    }
    if ((agent === undefined || !agent.enabled) && options.allowUnavailableAgent !== true) {
      throw new TopicManagementError('conflict', unavailableEntryAgentMessage(requestedAgentId))
    }
    if (options.allowUnavailableAgent !== true && !usedFallback) {
      if (access.kind === 'owner' && await userAgentGrantService.isAgentExclusive(agentId, connectorId)) {
        throw new TopicManagementError('conflict', `owner cannot directly use Agent exclusively bound to an external user: ${agentId}`)
      }
      if (agent !== undefined && agent.capabilityProfile !== undefined) {
        if (!agent.capabilityProfile.canBeEntry) {
          throw new TopicManagementError('conflict', `conversation entry Agent is no longer entry-capable: ${agentId}`)
        }
        if (access.kind === 'owner' && entryRoute?.mode === 'team-coordinator' && !isAgentCoordinatorCapable(agent)) {
          throw new TopicManagementError('conflict', `conversation entry Agent is no longer coordinator-capable: ${agentId}`)
        }
      }
    }
    // ConversationRoute is authoritative for both owner and user connectors.
    // User routes are keyed by the principal-scoped conversation key, so two
    // humans sharing a platform chat still cannot leak context into each other.
    // Explicit group-shared user connectors opt group chats into the platform
    // conversation id so every member shares one route/AgentSession while each
    // message still records its sender (actor.id / TaskOrigin).
    const groupShared = access.kind === 'user' && isGroupSharedConversation({
      ...(event.conversation.kind === undefined ? {} : { conversationKind: event.conversation.kind }),
      ...(connector.groupConversationMode === undefined ? {} : { groupConversationMode: connector.groupConversationMode }),
    })
    const principalConversationKey = conversationKeyForConversation({
      connectorId,
      conversation: event.conversation,
      access,
    })
    const activeRoute = await conversationRouteService.get(
      connectorId,
      access.kind === 'owner' ? conversationId : principalConversationKey,
    )
    const activeRouteMatchesAgent = activeRoute !== undefined && activeRoute.activeAgentId === agentId
    const agentSessionId = activeRouteMatchesAgent
      ? activeRoute.activeAgentSessionId
      : undefined
    // ConversationRoute.workspaceId is the conversation's hard scope and must
    // survive Agent/session rotation. When no route exists yet, resolve an
    // explicit connector/Team Workspace or create/reuse the deterministic
    // per-connector virtual default so first messages can be submitted.
    const workspaceResolution = await resolveConnectorWorkspace({
      connector,
      agentId,
      ...(activeRoute === undefined ? {} : { route: activeRoute }),
      // User connectors are principal-isolated. Auto-created default
      // Workspaces must not collapse two external users into one session
      // preference scope when an explicit route Workspace is not yet present.
      // Group-shared conversations intentionally share one deterministic scope
      // for the whole group.
      ...(access.kind === 'user'
        ? { fallbackScopeKey: groupShared ? `conversation:${conversationId}` : `principal:${access.principalId}` }
        : {}),
    }, connectorWorkspaceDeps)
    return {
      agentId,
      connectorId,
      ...(agentSessionId === undefined ? {} : { agentSessionId }),
      ...(activeRouteMatchesAgent && activeRoute.topicId !== undefined ? { topicId: activeRoute.topicId } : {}),
      workspaceId: workspaceResolution.workspaceId,
      ...(connector.agentPreset === undefined ? {} : { agentPreset: connector.agentPreset }),
      conversationKey: principalConversationKey,
      routeId: entryRoute === undefined ? `connector:${connectorId}` : `conversation-entry-route:${entryRoute.id}`,
      ...(groupShared ? { groupShared: true } : {}),
      access,
    }
  }
  const validateConnectorRegistryBindings = async (registry: import('@she/protocol').ConnectorRegistryView) => {
    for (const connector of registry.connectors) {
      const agentId = connector.defaultAgentId?.trim() || connector.agentId?.trim() || ''
      if (agentId === '') {
        throw new TopicManagementError(
          'conflict',
          `connector ${connector.id} must define a default Agent before it can be saved or started。`,
        )
      }
      const agent = await agentRuntime.get(agentId)
      if (agent === undefined) {
        throw new TopicManagementError('not_found', `connector ${connector.id} references an unknown Agent: ${agentId}。`)
      }
      if (!agent.enabled) {
        throw new TopicManagementError('conflict', `connector ${connector.id} references an unavailable Agent: ${agentId}。请检查 sandbox/Agent 健康状态。`)
      }
      if (!isAgentEntryCapable(agent)) {
        throw new TopicManagementError('conflict', `connector ${connector.id} target Agent cannot be a conversation entry: ${agentId}`)
      }
      if (connector.accessRole === 'user' && !isAgentWorkerOnly(agent)) {
        throw new TopicManagementError('conflict', `user connector ${connector.id} requires a Worker Agent that cannot coordinate or delegate: ${agentId}`)
      }
      // Owner connectors only choose the bot entry Agent. Team coordination
      // authority lives on AgentGroup.coordinatorAgentId and is configured on
      // the Teams page, never inferred from a connector binding.
      if (!agent.capabilities.includes('agent.prompt')) {
        throw new TopicManagementError('conflict', `connector ${connector.id} default Agent lacks agent.prompt: ${agentId}`)
      }
      const defaultWorkspaceId = connector.defaultWorkspaceId?.trim()
      if (defaultWorkspaceId !== undefined && defaultWorkspaceId !== '') {
        const workspace = await workspaceRuntime.service.get(defaultWorkspaceId)
        if (workspace === undefined) {
          throw new TopicManagementError('not_found', `connector ${connector.id} references an unknown Workspace: ${defaultWorkspaceId}。`)
        }
        if (workspace.status !== 'active') {
          throw new TopicManagementError('conflict', `connector ${connector.id} default Workspace is not active: ${defaultWorkspaceId}。`)
        }
      }
      if (connector.agentPreset !== undefined && !isDshAcpAgent(agent)) {
        throw new TopicManagementError('conflict', `connector ${connector.id} agentPreset requires a long-lived dsh ACP Agent: ${agentId}`)
      }
      if (connector.accessRole === 'owner' && await userAgentGrantService.isAgentExclusive(agentId, connector.id)) {
        throw new TopicManagementError('conflict', `owner connector ${connector.id} cannot use an Agent exclusively bound to a user: ${agentId}`)
      }
      if (connector.accessRole === 'owner' && (connector.ownerPlatformUserId?.trim() ?? '') === '') {
        throw new TopicManagementError('conflict', `owner connector ${connector.id} requires ownerPlatformUserId`)
      }
      if (connector.accessRole === 'user' && connector.ownerPlatformUserId !== undefined) {
        throw new TopicManagementError('conflict', `user connector ${connector.id} must not define ownerPlatformUserId`)
      }
      if (connector.groupId !== undefined && connector.groupId.trim() !== '') {
        const groupId = connector.groupId.trim()
        const group = await store.agentGroups.get(groupId)
        if (group === undefined) {
          throw new TopicManagementError('not_found', `connector ${connector.id} references an unknown Group: ${groupId}`)
        }
        if (!group.enabled || group.archivedAt !== undefined) {
          throw new TopicManagementError('conflict', `connector ${connector.id} references an unavailable Group: ${groupId}`)
        }
        const members = await store.agentGroups.listMembers(groupId)
        if (!members.some(member => member.agentId === agentId && member.enabled)) {
          throw new TopicManagementError('conflict', `connector ${connector.id} default Agent ${agentId} is not an enabled member of Group ${groupId}`)
        }
      }
    }
  }
  const authorizeConnectorOwner = async (connectorId: string | undefined, actorId: string): Promise<void> => {
    if (connectorId === undefined || connectorId.trim() === '') return
    const connector = connectorRegistry.connectors.find(item => item.id === connectorId.trim())
    if (connector === undefined) throw new TopicManagementError('not_found', `connector not found: ${connectorId}`)
    assertConnectorOwnerAllowed(connector, actorId)
    if (connector.groupId !== undefined && connector.groupId.trim() !== '') {
      const group = await store.agentGroups.get(connector.groupId.trim())
      if (group === undefined) throw new TopicManagementError('not_found', `connector group not found: ${connector.groupId}`)
      if (!group.enabled || group.archivedAt !== undefined) {
        throw new TopicManagementError('conflict', `connector group is unavailable: ${connector.groupId}`)
      }
    }
  }
  const resolveTeamAgentGroupsForCommand = async (
    command: import('@she/protocol').GatewayCommandInvocation,
  ): Promise<readonly GatewayTeamAgentGroupView[]> => {
    const connectorId = command.connectorId?.trim() || undefined
    const connector = connectorId === undefined
      ? undefined
      : connectorRegistry.connectors.find(item => item.id === connectorId)
    const bound = await resolveBoundConnectorRoute(command)
    const agentId = bound?.agentId?.trim()
    let groups = connector?.groupId === undefined || connector.groupId.trim() === ''
      ? (agentId === undefined || agentId === ''
          ? []
          : (await store.agentGroups.listGroupsForAgent(agentId)).filter(group => group.kind === 'team' && group.enabled))
      : [await store.agentGroups.get(connector.groupId.trim())].filter((group): group is NonNullable<typeof group> => group !== undefined && group.enabled)
    groups = [...groups].sort((left, right) => left.name.localeCompare(right.name))
    const aliasMap = await agentRuntime.agentAliasMap()
    const result: GatewayTeamAgentGroupView[] = []
    for (const group of groups) {
      const memberships = await store.agentGroups.listMembers(group.id)
      const coordinatorAgentId = await teamLeadGrantService.coordinatorAgentId(group.id)
      const members = await Promise.all(memberships.map(async membership => {
        const agent = await agentRuntime.get(membership.agentId)
        const role = coordinatorAgentId === membership.agentId && agent !== undefined && isAgentCoordinatorCapable(agent)
          ? 'coordinator'
          : 'worker'
        const alias = aliasMap.get(membership.agentId)
        return {
          agentId: membership.agentId,
          ...(alias === undefined ? {} : { alias }),
          displayName: agent?.displayName ?? membership.agentId,
          role,
          enabled: membership.enabled && agent?.enabled === true,
          ...(agent?.model === undefined ? {} : { model: agent.model }),
        }
      }))
      result.push({
        groupId: group.id,
        name: group.name,
        ...(group.topicId === undefined ? {} : { topicId: group.topicId }),
        members: members.sort((left, right) =>
          (left.role === 'coordinator' ? 0 : 1) - (right.role === 'coordinator' ? 0 : 1)
          || left.displayName.localeCompare(right.displayName)),
      })
    }
    return result
  }
  const sessionCommands = new GatewaySessionCommandService({
    clock,
    ids,
    events: store.events,
    topics: store.topics,
    sessions: store.agentSessions,
    sessionPreferences: store.agentSessionPreferences,
    preferences: store.topicSessionPreferences,
    routes: conversationRouteService,
    topicManagement,
    connectors: () => connectorRegistry.connectors,
    resolveBoundRoute: command => resolveBoundConnectorRoute(command),
    authorizeOwner: authorizeConnectorOwner,
    getAgent: agentId => agentRuntime.get(agentId),
    diagnostics: migrationDiagnostics,
    workspaceIdForTopicId: workspaceRuntime.resolveWorkspaceIdForTopicId,
  })
  async function promptContextForAgent(actorAgentId: string, taskId?: string, workspaceId?: string, title?: string, resultPath?: string): Promise<string | undefined> {
    const aliases = await agentRuntime.agentAliasMap()
    const teamContext = await buildTaskTeamPromptContext({
      actorAgentId,
      ...(taskId === undefined || taskId === '' ? {} : { taskId }),
      ...(title === undefined || title.trim() === '' ? {} : { title }),
      ...(resultPath === undefined || resultPath.trim() === '' ? {} : { resultPath }),
      ...(workspaceId === undefined || workspaceId.trim() === '' ? {} : { workspaceId }),
    }, {
      listGroupsForAgent: agent => store.agentGroups.listGroupsForAgent(agent),
      listMembers: groupId => store.agentGroups.listMembers(groupId),
      getAgent: agentId => agentRuntime.get(agentId),
      aliasOf: agentId => aliases.get(agentId),
      resolveCoordinator: groupId => teamLeadGrantService.coordinatorAgentId(groupId),
      ...(listSharedWorkspaceViews === undefined ? {} : { listSharedWorkspaces: listSharedWorkspaceViews }),
    })
    const agent = await agentRuntime.get(actorAgentId)
    const fileDeliveryContext = agent?.sandboxName !== undefined
      && (agent.capabilityProfile === undefined || agent.capabilityProfile.teamTools !== 'none')
      ? buildTaskFileDeliveryPromptContext({
          ...(taskId === undefined ? {} : { taskId }),
          ...(workspaceId === undefined || workspaceId.trim() === '' ? {} : { workspaceId }),
        })
      : undefined
    return [teamContext, fileDeliveryContext]
      .filter((value): value is string => value !== undefined && value !== '')
      .join('\n\n') || undefined
  }
  async function promptContextForTask(task: import('@she/core').Task, agentId: string): Promise<string | undefined> {
    const base = await promptContextForAgent(task.agentId ?? agentId, task.id, task.workspaceId, task.title, task.resultPath)
    // `/compact` handover: the fresh AgentSession's first turn receives the
    // archived summary (+ optional verbatim tail) exactly once as prompt
    // context, so the user's own message stays unmodified in the transcript.
    const handover = task.agentSessionId === null || task.agentSessionId === undefined
      ? undefined
      : await consumeSessionCompactHandover({ sessions: store.agentSessions, clock }, task.agentSessionId)
          .catch(() => undefined)
    return [handover, base]
      .filter((value): value is string => value !== undefined && value !== '')
      .join('\n\n') || undefined
  }
  /**
   * Compact completion report for delegated Team tasks. Details live in the
   * Worker result.md; the Coordinator receives only status + path, with task
   * id/title decoration applied centrally by TaskRunner.
   */
  async function reportPointerForTask(input: {
    readonly task: import('@she/core').Task
    readonly reportKind: string
  }): Promise<string | undefined> {
    if (input.task.teamGroupId === undefined || input.task.createdByAgentId === undefined) return undefined
    if (input.reportKind !== 'completed') return undefined
    const workerAgentId = input.task.agentId
    if (workerAgentId === undefined || workerAgentId.trim() === '') return undefined
    const views = await sharedWorkspaceService.list().catch(() => [])
    const resolved = resolveAgentSharedMount(workerAgentId, views)
    const mountPath = resolved?.mountPath ?? personalSharedMountPath(workerAgentId)
    const resultPath = input.task.resultPath
      ?? `${personalTaskDirAtMountPath(mountPath, input.task.id, input.task.workspaceId)}/result.md`
    return [`status: ${input.reportKind}`, `result: ${resultPath}`].join('\n')
  }
  async function promptContextForMailbox(actorAgentId: string): Promise<string | undefined> {
    const aliases = await agentRuntime.agentAliasMap()
    return await buildMailboxTeamPromptContext({ actorAgentId }, {
      listGroupsForAgent: agent => store.agentGroups.listGroupsForAgent(agent),
      listMembers: groupId => store.agentGroups.listMembers(groupId),
      getAgent: agentId => agentRuntime.get(agentId),
      aliasOf: agentId => aliases.get(agentId),
      resolveCoordinator: groupId => teamLeadGrantService.coordinatorAgentId(groupId),
      ...(listSharedWorkspaceViews === undefined ? {} : { listSharedWorkspaces: listSharedWorkspaceViews }),
    })
  }
  const modelContextForCommand = async (command: import('@she/protocol').GatewayCommandInvocation) => {
    const connectorId = command.connectorId?.trim() || undefined
    // The active conversation route is authoritative after `/connect` or
    // `/agent new`. Resolving only the connector default would show the
    // coordinator's model catalogue while the current worker is active.
    const route = await conversationRouteService.get(connectorId, command.conversation.id)
    const bound = await resolveBoundConnectorRoute(command)
    const agentId = route?.activeAgentId ?? bound?.agentId?.trim()
    if (agentId === undefined || agentId === '') return undefined
    const agent = await agentRuntime.get(agentId)
    if (agent === undefined) return undefined
    // ConversationRoute is authoritative. A missing Topic label is normal and
    // never re-derived from legacy ConversationBinding rows.
    const topic = route?.topicId === undefined ? undefined : await store.topics.get(route.topicId)
    const preferredSession = route?.activeAgentSessionId === undefined
      ? undefined
      : await store.agentSessions.get(route.activeAgentSessionId)
    const sessions = preferredSession !== undefined
      ? [preferredSession]
      : route?.workspaceId !== undefined && store.agentSessions.listByWorkspace !== undefined
        ? await store.agentSessions.listByWorkspace(route.workspaceId)
        : topic === undefined
          ? []
          : await store.agentSessions.listByTopic(topic.id)
    const session = preferredSession ?? [...sessions]
      .filter(item => item.agentId === agentId)
      .filter(item => route?.workspaceId === undefined
        || item.workspaceId === undefined
        || item.workspaceId === route.workspaceId)
      .sort((left, right) => right.updatedAt - left.updatedAt)[0]
    const metadata = session?.metadata
    const providerId = metadata?.modelProvider?.trim() || agent.model?.providerId
    const modelId = metadata?.modelId?.trim() || agent.model?.modelId
    const routeId = metadata?.modelRouteId?.trim() || agent.model?.routeId
    const effort = metadata?.modelEffort?.trim() || agent.model?.effort
    return {
      agentId,
      session,
      current: providerId === undefined || modelId === undefined
        ? undefined
        : {
            ...(routeId === undefined || routeId === '' ? {} : { routeId }),
            providerId,
            modelId,
            ...(effort === undefined || effort === '' ? {} : { effort }),
          },
    }
  }
  const agentModeViewForCommand = async (
    command: import('@she/protocol').GatewayCommandInvocation,
  ): Promise<GatewayAgentModeView> => {
    const connectorId = command.connectorId?.trim() || undefined
    const target = await sessionCommands.targetForCommand(command)
    const connector = connectorId === undefined
      ? undefined
      : connectorRegistry.connectors.find(item => item.id === connectorId)
    const agent = target.agentId === undefined ? undefined : await agentRuntime.get(target.agentId)
    const session = target.sessionId === undefined ? undefined : await store.agentSessions.get(target.sessionId)
    const sessionPreset = normalizeDshAgentPreset(session?.metadata?.agentPreset)
    const connectorPreset = normalizeDshAgentPreset(connector?.agentPreset)
    const agentPreset = normalizeDshAgentPreset(agent?.agentPreset)
    return {
      ...(connectorId === undefined ? {} : { connectorId }),
      ...(target.agentId === undefined ? {} : { agentId: target.agentId }),
      ...(target.sessionId === undefined ? {} : { sessionId: target.sessionId }),
      ...(sessionPreset === undefined ? {} : { sessionPreset }),
      ...(connectorPreset === undefined ? {} : { connectorPreset }),
      ...(agentPreset === undefined ? {} : { agentPreset }),
    }
  }
  const agentModes = {
    show: agentModeViewForCommand,
    setConnectorPreset: async (
      command: import('@she/protocol').GatewayCommandInvocation,
      preset: 'standard' | 'minimal' | null,
    ): Promise<GatewayAgentModeView> => {
      const connectorId = command.connectorId?.trim() ?? ''
      if (connectorId === '') {
        throw new TopicManagementError('invalid_request', '/mode 修改默认值需要在 Connector 会话中使用。')
      }
      const access = await gatewayPrincipalResolver.resolve({ connectorId, actorId: command.actor.id })
      if (access.kind !== 'owner') {
        throw new TopicManagementError('forbidden', '只有 owner 可以修改 Connector 默认 Agent 模式。')
      }
      const current = connectorRegistry.connectors.find(item => item.id === connectorId)
      if (current === undefined) throw new TopicManagementError('not_found', `connector not found: ${connectorId}`)
      if (preset !== null) {
        const targetAgentId = current.defaultAgentId?.trim() || current.agentId?.trim() || ''
        const targetAgent = targetAgentId === '' ? undefined : await agentRuntime.get(targetAgentId)
        if (targetAgent === undefined || !isDshAcpAgent(targetAgent)) {
          throw new TopicManagementError('conflict', '当前 Connector 绑定的 Agent 不支持 dsh Agent 模式（需要 long-lived dsh ACP Agent）。')
        }
      }
      const updatedAt = clock.now()
      const connectors = connectorRegistry.connectors.map(connector => {
        if (connector.id !== connectorId) return connector
        const next = { ...connector, updatedAt }
        if (preset === null) delete next.agentPreset
        else next.agentPreset = preset
        return next
      })
      connectorRegistry = await writeConnectorRegistry(config.connectorsPath, { schema: 1, connectors })
      return await agentModeViewForCommand(command)
    },
  }
  const userConcurrencyQuotaFor = (
    route: {
      readonly access?: import('./gateway-principal-resolver.js').GatewayAccessContext
      readonly workspaceId?: string
      readonly agentId?: string
    },
  ): {
    readonly workspaceId?: string
    readonly agentId?: string
    readonly maxConcurrentTasks: number
  } | undefined => {
    const access = route.access
    if (access?.kind !== 'user' || access.grantId === undefined || access.maxConcurrentTasks === undefined) return undefined
    return {
      ...(route.workspaceId === undefined ? {} : { workspaceId: route.workspaceId }),
      ...(route.agentId === undefined ? {} : { agentId: route.agentId }),
      maxConcurrentTasks: access.maxConcurrentTasks,
    }
  }

  const requestCompanionApi = async (method: 'GET' | 'POST', pathname: string, body?: unknown): Promise<unknown> => {
    if (config.companionApiUrl === undefined || config.companionApiUrl === '') {
      throw new TopicManagementError('conflict', 'companion update API is unavailable; start SHE through the installed companion/launcher')
    }
    let response: Response
    try {
      response = await fetch(`${config.companionApiUrl}${pathname}`, {
        method,
        headers: {
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(method === 'GET' ? {} : { 'x-she-local-action': '1' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(20_000),
      })
    } catch (error) {
      throw new TopicManagementError(
        'conflict',
        `companion API unreachable: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    const payload = await response.json().catch(() => undefined) as
      | { readonly ok?: unknown; readonly value?: unknown; readonly error?: { readonly message?: unknown } }
      | undefined
    if (!response.ok || payload?.ok !== true) {
      const message = typeof payload?.error?.message === 'string'
        ? payload.error.message
        : `companion API HTTP ${String(response.status)}`
      throw new TopicManagementError('conflict', message)
    }
    return payload.value
  }
  const assertSystemUpdateAllowed = async (command: GatewayCommandInvocation): Promise<void> => {
    if (command.actor.kind !== 'user') {
      throw new TopicManagementError('forbidden', '只有 owner 或本机用户可以更新 SHE。')
    }
    const connectorId = command.connectorId?.trim() ?? ''
    if (connectorId === '') return
    const actorId = command.actor.id.trim()
    if (actorId === '') throw new TopicManagementError('invalid_request', 'actor.id is required')
    const access = await gatewayPrincipalResolver.resolve({ connectorId, actorId })
    if (access.kind !== 'owner') {
      throw new TopicManagementError('forbidden', '只有 owner 或本机用户可以更新 SHE。')
    }
  }
  const systemUpdate = {
    status: async (
      command: GatewayCommandInvocation,
      input?: { readonly channel?: 'stable' | 'dev' },
    ): Promise<GatewaySystemUpdateStatus> => {
      await assertSystemUpdateAllowed(command)
      return await requestCompanionApi(
        'GET',
        `/api/updates/status${input?.channel === undefined ? '' : `?channel=${input.channel}`}`,
      ) as GatewaySystemUpdateStatus
    },
    apply: async (
      command: GatewayCommandInvocation,
      input: { readonly component: 'all' | 'core' | 'app'; readonly channel?: 'stable' | 'dev' },
    ): Promise<GatewaySystemUpdateStartResult> => {
      await assertSystemUpdateAllowed(command)
      return await requestCompanionApi('POST', '/api/updates/apply', input) as GatewaySystemUpdateStartResult
    },
  }

  const assertAliasOwner = async (command: GatewayCommandInvocation): Promise<void> => {
    if (command.actor.kind !== 'user') {
      throw new TopicManagementError('forbidden', '只有 owner 可以管理 Agent 别名。')
    }
    const connectorId = command.connectorId?.trim() ?? ''
    if (connectorId === '') return
    const access = await gatewayPrincipalResolver.resolve({ connectorId, actorId: command.actor.id })
    if (access.kind !== 'owner') {
      throw new TopicManagementError('forbidden', '只有 Connector owner 可以管理 Agent 别名。')
    }
  }

  const mailboxAgentForCommand = async (
    command: GatewayCommandInvocation,
  ): Promise<{ readonly agentId: string; readonly displayName?: string }> => {
    const connectorId = command.connectorId?.trim() || undefined
    const route = await conversationRouteService.get(connectorId, command.conversation.id)
    const bound = await resolveBoundConnectorRoute(command)
    const agentId = route?.activeAgentId ?? bound?.agentId?.trim()
    if (agentId === undefined || agentId === '') {
      throw new TopicManagementError('conflict', '当前会话还没有可查看的 Agent；请先发送消息或使用 `/connect <agent-id>`。')
    }
    const agent = await agentRuntime.get(agentId)
    return {
      agentId,
      ...(agent?.displayName === undefined ? {} : { displayName: agent.displayName }),
    }
  }
  const mailbox = {
    list: async (
      command: GatewayCommandInvocation,
      input: { readonly direction: 'inbox' | 'sent' | 'all'; readonly limit: number },
    ) => {
      const agent = await mailboxAgentForCommand(command)
      const limit = Math.max(1, Math.min(50, Math.trunc(input.limit)))
      if (input.direction === 'inbox') {
        const rows = await store.communications.list({ recipientAgentId: agent.agentId, limit })
        return { ...agent, messages: rows.map(communicationView) }
      }
      if (input.direction === 'sent') {
        const rows = await store.communications.list({ senderAgentId: agent.agentId, limit })
        return { ...agent, messages: rows.map(communicationView) }
      }
      const [inbox, sent] = await Promise.all([
        store.communications.list({ recipientAgentId: agent.agentId, limit }),
        store.communications.list({ senderAgentId: agent.agentId, limit }),
      ])
      const merged = new Map<string, import('@she/core').CommunicationMessage>()
      for (const message of [...inbox, ...sent]) merged.set(message.id, message)
      const messages = [...merged.values()]
        .sort((left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id))
        .slice(0, limit)
        .map(communicationView)
      return { ...agent, messages }
    },
    get: async (command: GatewayCommandInvocation, messageId: string) => {
      const agent = await mailboxAgentForCommand(command)
      const message = await store.communications.get(messageId)
      if (message === undefined) return undefined
      if (message.sender.agentId !== agent.agentId && message.recipient.agentId !== agent.agentId) return undefined
      return communicationDetailView(message)
    },
  }

  const topicTagViewOf = (
    topic: {
      readonly id: string
      readonly title: string
      readonly status: string
      readonly tags?: readonly string[]
    } | undefined,
  ): import('./command-service.js').GatewayTopicTagView =>
    topic === undefined || topic.id === 'topic-system-unfiled'
      ? {}
      : {
          topicId: topic.id,
          title: topic.title,
          status: topic.status,
          ...(topic.tags === undefined || topic.tags.length === 0 ? {} : { tags: [...topic.tags] }),
        }

  const topicTagContext = async (command: GatewayCommandInvocation) => {
    const connectorId = command.connectorId?.trim() || undefined
    const bound = await resolveBoundConnectorRoute(command, { allowUnavailableAgent: true })
    const boundConversationKey = bound !== undefined && 'conversationKey' in bound ? bound.conversationKey : undefined
    const boundWorkspaceId = bound !== undefined && 'workspaceId' in bound ? bound.workspaceId : undefined
    const conversationKey = boundConversationKey ?? command.conversation.id
    const route = await conversationRouteService.get(connectorId, conversationKey)
    return { connectorId, bound, boundWorkspaceId, conversationKey, route }
  }

  const resolveTopicForTag = async (
    command: GatewayCommandInvocation,
    ref: string,
  ): Promise<import('@she/core').Topic> => {
    const trimmed = normalizeTopicTagRef(ref)
    if (trimmed === '') throw new TopicManagementError('invalid_request', 'Topic reference must not be empty')
    if (trimmed.toLowerCase() === 'current') {
      const { route } = await topicTagContext(command)
      if (route?.topicId === undefined) {
        throw new TopicManagementError('not_found', '当前会话没有 Topic 标签。')
      }
      const topic = await store.topics.get(route.topicId)
      if (topic === undefined || topic.id === 'topic-system-unfiled') {
        throw new TopicManagementError('not_found', `topic not found: ${route.topicId}`)
      }
      return topic
    }
    const byId = await store.topics.get(trimmed)
    if (byId !== undefined && byId.id !== 'topic-system-unfiled') return byId
    const wanted = trimmed.toLowerCase()
    const matches = (await store.topics.listAll())
      .filter(topic => topic.id !== 'topic-system-unfiled' && topic.title.trim().toLowerCase() === wanted)
    if (matches.length === 0) throw new TopicManagementError('not_found', `topic not found: ${trimmed}`)
    if (matches.length > 1) {
      throw new TopicManagementError(
        'conflict',
        `Topic 标题不唯一：${matches.map(topic => `${topic.id}（${topic.title}）`).join('、')}；请使用 topic-id。`,
      )
    }
    return matches[0]!
  }

  const rememberTopicTag = async (command: GatewayCommandInvocation, topicId?: string): Promise<void> => {
    const { connectorId, bound, boundWorkspaceId, conversationKey, route } = await topicTagContext(command)
    const agentId = route?.activeAgentId ?? bound?.agentId?.trim()
    if (agentId === undefined || agentId === '') {
      throw new TopicManagementError('conflict', '当前会话还没有入口 Agent；请先发送一条消息或使用 /session new 建立会话。')
    }
    // A Topic is a soft label: relabeling keeps the active AgentSession when it
    // still matches the hard Agent/Workspace scope. If the stored pointer is
    // stale (missing row, other Agent or another Workspace), drop it instead of
    // letting the DB consistency trigger turn a normal `/tag` into
    // "SHE is unavailable: ...". The route self-heals on the next command.
    const activeSession = route?.activeAgentSessionId === undefined
      ? undefined
      : await store.agentSessions.get(route.activeAgentSessionId)
    const routeSession = activeSession?.agentId === agentId ? activeSession : undefined
    const workspaceId = route?.workspaceId ?? routeSession?.workspaceId ?? boundWorkspaceId
    const preservedSessionId = routeSession !== undefined
      && (workspaceId === undefined
        || routeSession.workspaceId === undefined
        || routeSession.workspaceId === workspaceId)
      ? routeSession.id
      : undefined
    await conversationRouteService.remember({
      ...(connectorId === undefined ? {} : { connectorId }),
      conversationKey,
      ...(topicId === undefined ? {} : { topicId }),
      ...(workspaceId === undefined ? {} : { workspaceId }),
      agentId,
      ...(preservedSessionId === undefined ? {} : { agentSessionId: preservedSessionId }),
      selectedBy: { kind: 'user', id: command.actor.id },
    })
  }

  let gatewayApprovalCommands: import('./command-service.js').GatewayApprovalCommands | undefined
  let taskLifecycleForCommands: TaskLifecycleService | undefined

  const compactTaskWait = new TaskTerminalResultService({
    tasks: store.tasks,
    events: store.events,
    clock,
    maxTimeoutMs: 180_000,
  })
  const submitCompactionTask = async (
    command: GatewayCommandInvocation,
    route: import('./context-compaction-service.js').CompactionRoute,
    request: string,
  ): Promise<{ readonly taskId: string; readonly topicId?: string; readonly agentSessionId?: string }> => {
    const connectorId = command.connectorId?.trim() || route.access?.connectorId?.trim() || undefined
    const originConversationKey = route.conversationKey?.trim()
      || (route.access?.kind === 'user' && connectorId !== undefined
        ? conversationKeyForConversation({
            connectorId,
            conversation: command.conversation,
            access: route.access,
          })
        : command.conversation.id)
    const submitted = await taskSubmission.submit({
      ...(route.topicId === undefined ? {} : { topicId: route.topicId }),
      ...(route.workspaceId === undefined ? {} : { workspaceId: route.workspaceId }),
      request,
      ...(route.agentId === undefined ? {} : { agentId: route.agentId }),
      ...(route.agentSessionId === undefined ? {} : { agentSessionId: route.agentSessionId }),
      sessionMode: 'reuse',
    }, {
      ...(route.agentPreset === undefined ? {} : { connectorAgentPreset: route.agentPreset }),
      requesterKind: route.access?.kind === 'user' ? 'user' : 'owner',
      ...(connectorId === undefined ? {} : { originConnectorId: connectorId }),
      ...(route.access?.principalId === undefined ? {} : { originPrincipalId: route.access.principalId }),
      originConversationKey,
      ...(route.workspaceId === undefined ? {} : { originWorkspaceId: route.workspaceId }),
      ...(route.agentSessionId === undefined ? {} : { originAgentSessionId: route.agentSessionId }),
    })
    return {
      taskId: submitted.task.taskId,
      ...(submitted.topicId === undefined ? {} : { topicId: submitted.topicId }),
      ...(submitted.agentSessionId === undefined ? {} : { agentSessionId: submitted.agentSessionId }),
    }
  }
  const compactArchiveDirFor = async (input: {
    readonly workspaceId?: string
    readonly sessionId: string
  }): Promise<string> => {
    if (input.workspaceId !== undefined && input.workspaceId !== '') {
      const view = await workspaceRuntime.routeHandlers.get(input.workspaceId).catch(() => undefined)
      if (view?.mountPath !== undefined && view.mountPath !== '') {
        return join(view.mountPath, '.she', 'compact')
      }
    }
    const scope = (input.workspaceId ?? 'default').replace(/[^A-Za-z0-9._-]/g, '_')
    return join(workspacePath, '.she', 'compact', scope)
  }
  const contextCompaction = new ContextCompactionService({
    sessions: store.agentSessions,
    tasks: store.tasks,
    events: store.events,
    clock,
    ids,
    resolveTarget: async command => await sessionCommands.targetForCommand(command),
    createSession: async command => {
      const created = await sessionCommands.create(command)
      return { sessionId: created.sessionId }
    },
    submitTask: submitCompactionTask,
    waitTask: async (taskId, options) => await compactTaskWait.wait(taskId, options),
    cancelTask: async (taskId, reason) => {
      if (taskLifecycleForCommands === undefined) return
      await taskLifecycleForCommands.cancel(taskId, { reason })
    },
    archiveDirFor: compactArchiveDirFor,
  })

  const service = new SheCommandService({
    commands,
    tasks: store.tasks,
    events: store.events,
    clock,
    systemUpdate,
    mailbox,
    runtimeActivity,
    topicTags: {
      show: async command => {
        const { route } = await topicTagContext(command)
        return topicTagViewOf(route?.topicId === undefined ? undefined : await store.topics.get(route.topicId))
      },
      set: async (command, topicId) => {
        const trimmed = topicId.trim()
        if (trimmed === '') throw new TopicManagementError('invalid_request', 'topicId must not be empty')
        const topic = await resolveTopicForTag(command, trimmed)
        await rememberTopicTag(command, topic.id)
        return topicTagViewOf(topic)
      },
      clear: async command => {
        // Clearing a Topic label writes NULL instead of the legacy hidden
        // placeholder Topic. Workspace/Agent/Session remain unchanged.
        await rememberTopicTag(command)
        return {}
      },
      list: async (_command, query) => {
        const needle = query?.trim().toLowerCase()
        return (await store.topics.listAll())
          .filter(topic => topic.id !== 'topic-system-unfiled')
          .filter(topic => needle === undefined || needle === '' || [
            topic.id,
            topic.title,
            topic.status,
            ...(topic.tags ?? []),
          ].some(value => value.toLowerCase().includes(needle)))
          .sort((left, right) => right.updatedAt - left.updatedAt)
          .map(topicTagViewOf)
      },
      resolve: async (command, ref) => topicTagViewOf(await resolveTopicForTag(command, ref)),
      create: async (command, input) => {
        const { route, bound } = await topicTagContext(command)
        if ((route?.activeAgentId ?? bound?.agentId?.trim() ?? '') === '') {
          throw new TopicManagementError('conflict', '当前会话还没有入口 Agent；请先发送一条消息或使用 /session new 建立会话。')
        }
        const topic = await topicManagement.createTopic({
          title: input.title,
          ...(input.tags === undefined || input.tags.length === 0 ? {} : { tags: input.tags }),
        })
        await rememberTopicTag(command, topic.id)
        return topicTagViewOf(topic)
      },
      rename: async (command, ref, title) => {
        const topic = await resolveTopicForTag(command, ref)
        return topicTagViewOf(await topicManagement.updateTopic(topic.id, { title }))
      },
      archive: async (command, ref) => {
        const topic = await resolveTopicForTag(command, ref)
        return topicTagViewOf(await topicManagement.archiveTopic(topic.id))
      },
      restore: async (command, ref) => {
        const topic = await resolveTopicForTag(command, ref)
        return topicTagViewOf(await topicManagement.updateTopic(topic.id, { status: 'active' }))
      },
    },
    approvals: {
      list: async (command, access) => {
        if (gatewayApprovalCommands === undefined) {
          throw new TopicManagementError('conflict', 'approval text commands are not configured')
        }
        return await gatewayApprovalCommands.list(command, access)
      },
      resolve: async (command, approvalId, decision, access) => {
        if (gatewayApprovalCommands === undefined) {
          throw new TopicManagementError('conflict', 'approval text commands are not configured')
        }
        return await gatewayApprovalCommands.resolve(command, approvalId, decision, access)
      },
    },
    resolveMessageRoute: async message => {
      const bound = await resolveBoundConnectorRoute(message)
      return bound ?? secretaryRouter.resolve(message)
    },
    resolveCommandRoute: async command => {
      // Commands must remain usable when the currently selected entry Agent
      // was deleted, otherwise `/connect` cannot repair the route from chat.
      // Commands that actually need a live Agent revalidate in their handlers.
      const bound = await resolveBoundConnectorRoute(command, { allowUnavailableAgent: true })
      return bound ?? {}
    },
    resolveTeamAgentGroups: resolveTeamAgentGroupsForCommand,
    agentSessions: sessionCommands,
    contextCompaction,
    agentModes,
    resolveModelCatalog: async command => {
      const context = await modelContextForCommand(command)
      if (context === undefined) return undefined
      const diagnostics = await agentRuntime.diagnostics(context.agentId)
      const alias = await agentRuntime.agentAlias(context.agentId)
      return {
        agentId: context.agentId,
        ...(diagnostics?.agent.displayName === undefined ? {} : { agentDisplayName: diagnostics.agent.displayName }),
        ...(alias === undefined ? {} : { agentAlias: alias }),
        ...(context.current === undefined ? {} : { current: context.current }),
        models: diagnostics?.models ?? [],
        supportsLiveSwitch: diagnostics?.info?.adapter === 'dsh' && diagnostics?.info?.runtime === 'http',
      }
    },
    agentRoutes: {
      list: async command => {
        const connectorId = command.connectorId?.trim() ?? ''
        if (connectorId === '') throw new TopicManagementError('invalid_request', 'connectorId is required')
        const access = await gatewayPrincipalResolver.resolve({ connectorId, actorId: command.actor.id })
        if (access.kind !== 'owner') throw new TopicManagementError('forbidden', 'only owner can select a target Agent')
        const agents = await agentRuntime.list()
        const aliasMap = await agentRuntime.agentAliasMap()
        const result: Array<{ agentId: string; alias?: string; displayName: string; canCoordinate: boolean }> = []
        for (const agent of agents) {
          if (!agent.enabled || !isAgentEntryCapable(agent)) continue
          if (await userAgentGrantService.isAgentExclusive(agent.id, connectorId)) continue
          const alias = aliasMap.get(agent.id)
          result.push({
            agentId: agent.id,
            ...(alias === undefined ? {} : { alias }),
            displayName: agent.displayName,
            canCoordinate: agent.capabilityProfile?.canCoordinate === true,
          })
        }
        return result.sort((left, right) => left.displayName.localeCompare(right.displayName))
      },
      select: async (command, agentId) => {
        const connectorId = command.connectorId?.trim() ?? ''
        if (connectorId === '') throw new TopicManagementError('invalid_request', 'connectorId is required')
        const access = await gatewayPrincipalResolver.resolve({ connectorId, actorId: command.actor.id })
        if (access.kind !== 'owner') throw new TopicManagementError('forbidden', 'only owner can select a target Agent')
        const agent = await agentRuntime.get(agentId)
        if (agent === undefined || !agent.enabled) throw new TopicManagementError('not_found', `agent not found or unavailable: ${agentId}`)
        if (!isAgentEntryCapable(agent)) {
          throw new TopicManagementError('conflict', `agent is not entry-capable: ${agentId}`)
        }
        if (await userAgentGrantService.isAgentExclusive(agentId, connectorId)) {
          throw new TopicManagementError('conflict', `agent is exclusively bound to a user: ${agentId}`)
        }
        const connector = connectorRegistry.connectors.find(item => item.id === connectorId)
        const teamGroupId = connector?.groupId?.trim() ?? ''
        const activeCoordinatorAgentId = teamGroupId === ''
          ? undefined
          : await teamLeadGrantService.coordinatorAgentId(teamGroupId)
        const mode = activeCoordinatorAgentId === agentId && isAgentCoordinatorCapable(agent)
          ? 'team-coordinator'
          : 'direct'
        const route = await conversationEntryRouteService.upsert({
          connectorId,
          platformUserId: command.actor.id,
          conversationId: command.conversation.id,
          entryAgentId: agentId,
          mode,
        })
        // Keep an already-active owner conversation route in sync so commands
        // such as `/model` and `/session` immediately follow the Agent that
        // `/connect` just selected, instead of reading the previous route.
        const previousRoute = await conversationRouteService.get(connectorId, command.conversation.id)
        // Existing routes are authoritative. A Workspace-only route is still
        // kept in sync when `/connect` selects a new Agent; no Topic is
        // inferred from ConversationBinding.
        const activeTopicId = previousRoute?.topicId
        if (previousRoute !== undefined || activeTopicId !== undefined) {
          await conversationRouteService.remember({
            connectorId,
            conversationKey: command.conversation.id,
            ...(activeTopicId === undefined ? {} : { topicId: activeTopicId }),
            ...(previousRoute?.workspaceId === undefined ? {} : { workspaceId: previousRoute.workspaceId }),
            agentId,
            ...(previousRoute?.activeAgentId === agentId && previousRoute.activeAgentSessionId !== undefined
              ? { agentSessionId: previousRoute.activeAgentSessionId }
              : {}),
            selectedBy: { kind: 'user', id: command.actor.id },
          })
        }
        return { agentId: route.entryAgentId, routeId: route.id }
      },
    },
    agentAliases: {
      list: async command => {
        await assertAliasOwner(command)
        return await agentRuntime.listAgentAliases()
      },
      resolve: async (_command, reference) => {
        const trimmed = reference.trim()
        if (trimmed === '') return trimmed
        const aliases = await agentRuntime.agentAliasMap()
        for (const [agentId, alias] of aliases) {
          if (alias === trimmed) return agentId
        }
        return trimmed
      },
      set: async (command, agentId, alias) => {
        await assertAliasOwner(command)
        try {
          return await agentRuntime.setAgentAlias(agentId, alias)
        } catch (error) {
          throw new TopicManagementError('conflict', error instanceof Error ? error.message : String(error))
        }
      },
      remove: async (command, reference) => {
        await assertAliasOwner(command)
        const trimmed = reference.trim()
        if (trimmed === '') return undefined
        const aliases = await agentRuntime.agentAliasMap()
        let agentId = trimmed
        let existingAlias = aliases.get(agentId)
        for (const [id, alias] of aliases) {
          if (alias === trimmed) {
            agentId = id
            existingAlias = alias
            break
          }
        }
        if (existingAlias === undefined) return undefined
        const agent = await agentRuntime.get(agentId)
        if (agent === undefined) return undefined
        try {
          const saved = await agentRuntime.setAgentAlias(agentId, null)
          return { ...saved, alias: existingAlias }
        } catch (error) {
          throw new TopicManagementError('conflict', error instanceof Error ? error.message : String(error))
        }
      },
    },
    selectModel: async (command, model) => {
      const context = await modelContextForCommand(command)
      if (context === undefined) return undefined
      await agentRuntime.update(context.agentId, { model })
      let live = false
      if (context.session?.externalSessionId !== undefined && context.session.externalSessionId !== '') {
        live = await agentRuntime.selectSessionModel(context.agentId, context.session.externalSessionId, model).catch(() => false)
      }
      if (context.session !== undefined) {
        await store.agentSessions.save({
          ...context.session,
          updatedAt: clock.now(),
          metadata: {
            ...(context.session.metadata ?? {}),
            ...(model.routeId === undefined ? {} : { modelRouteId: model.routeId }),
            modelProvider: model.providerId,
            modelId: model.modelId,
            ...(model.effort === undefined ? {} : { modelEffort: model.effort }),
            ...(model.variant === undefined ? {} : { modelVariant: model.variant }),
          },
        })
      }
      return { live, model, ...(context.session?.id === undefined ? {} : { sessionId: context.session.id }) }
    },
    resolveAgentModelCatalog: async (command, agentId) => {
      const connectorId = command.connectorId?.trim() || undefined
      if (connectorId !== undefined) {
        const connector = connectorRegistry.connectors.find(item => item.id === connectorId)
        if (connector === undefined) throw new TopicManagementError('not_found', `connector not found: ${connectorId}`)
        assertConnectorOwnerAllowed(connector, command.actor.id)
      }
      await authorizeAgentModelManagement(connectorId, agentId)
      return await modelControlService.agentCatalog(agentId)
    },
    selectAgentModel: async (command, agentId, model) => {
      const connectorId = command.connectorId?.trim() || undefined
      if (connectorId !== undefined) {
        const connector = connectorRegistry.connectors.find(item => item.id === connectorId)
        if (connector === undefined) throw new TopicManagementError('not_found', `connector not found: ${connectorId}`)
        assertConnectorOwnerAllowed(connector, command.actor.id)
      }
      await authorizeAgentModelManagement(connectorId, agentId)
      return await modelControlService.setAgentModel(agentId, model)
    },
    switchConversationAgent: async (command, input) => {
      const connectorId = command.connectorId?.trim() || undefined
      await authorizeConnectorOwner(connectorId, command.actor.id)
      const currentRoute = await conversationRouteService.get(connectorId, command.conversation.id)
      const topic = currentRoute?.topicId === undefined ? undefined : await store.topics.get(currentRoute.topicId)
      const workspaceId = currentRoute?.workspaceId
      if (topic === undefined && workspaceId === undefined) {
        throw new TopicManagementError('not_found', '当前会话还没有关联 Workspace 或 Topic 标签；请先发送一条普通消息。')
      }
      const target = await agentRuntime.get(input.agentId)
      if (target === undefined) throw new TopicManagementError('not_found', `agent not found: ${input.agentId}`)
      if (!target.enabled) throw new TopicManagementError('conflict', `agent is unavailable: ${input.agentId}`)
      if (!target.capabilities.includes('agent.prompt')) {
        throw new TopicManagementError('conflict', `agent ${input.agentId} does not declare agent.prompt`)
      }
      const session = input.newSession
        ? await topicManagement.createSession(topic?.id, {
            agentId: target.id,
            ...(workspaceId === undefined ? {} : { workspaceId }),
            adapterId: target.adapterId,
            ...(target.sandboxName === undefined ? {} : { sandboxName: target.sandboxName }),
            workspaceKey: target.workspaceKey ?? workspaceId ?? 'default',
            state: 'idle',
          })
        : undefined
      const route = await conversationRouteService.switch(connectorId, command.conversation.id, {
        ...(topic === undefined ? {} : { topicId: topic.id }),
        ...(workspaceId === undefined ? {} : { workspaceId }),
        agentId: target.id,
        ...(session !== undefined
          ? { agentSessionId: session.id }
          : currentRoute?.activeAgentId === target.id
            ? {}
            : { agentSessionId: null }),
        selectedBy: { kind: 'user', id: command.actor.id },
      })
      return {
        agentId: route.activeAgentId,
        ...(route.topicId === undefined ? {} : { topicId: route.topicId }),
        ...(route.activeAgentSessionId === undefined ? {} : { sessionId: route.activeAgentSessionId }),
      }
    },
    groupBackup: {
      preview: groupId => groupBackupRuntime.handlers.preview(groupId),
      start: (groupId, input, actor) => groupBackupRuntime.handlers.startBackup(groupId, input, actor),
      list: async groupId => await groupBackupRuntime.handlers.listJobs(groupId),
      get: async (groupId, jobId) => await groupBackupRuntime.handlers.getJob(groupId, jobId),
    },
    rememberCommandTask: async (command, result) => {
      if (result.agentId === undefined || result.agentId.trim() === '') return
      const connectorId = command.connectorId?.trim() || undefined
      const bound = await resolveBoundConnectorRoute(command)
      const access = bound !== undefined && 'access' in bound ? bound.access : undefined
      const routeConversationKey = access?.kind === 'user'
        ? (bound !== undefined && 'conversationKey' in bound && bound.conversationKey !== undefined
            ? bound.conversationKey
            : connectorId === undefined
              ? command.conversation.id
              : conversationKeyForConversation({
                  connectorId,
                  conversation: command.conversation,
                  access,
                }))
        : command.conversation.id
      const stored = await store.tasks.get(result.taskId)
      const previous = await conversationRouteService.get(connectorId, routeConversationKey)
      const workspaceId = result.workspaceId ?? stored?.workspaceId ?? previous?.workspaceId
      const agentSessionId = result.agentSessionId
        ?? (stored?.agentSessionId === null ? undefined : stored?.agentSessionId)
        ?? (previous?.activeAgentId === result.agentId.trim() ? previous.activeAgentSessionId : undefined)
      await conversationRouteService.remember({
        ...(connectorId === undefined ? {} : { connectorId }),
        conversationKey: routeConversationKey,
        ...(result.topicId === undefined ? {} : { topicId: result.topicId }),
        ...(workspaceId === undefined ? {} : { workspaceId }),
        agentId: result.agentId.trim(),
        ...(agentSessionId === undefined ? {} : { agentSessionId }),
        selectedBy: { kind: 'system', id: 'gateway-command' },
      })
    },
    submitMessage: async (message, route, auth) => {
      const userQuota = userConcurrencyQuotaFor(route)
      const attachments = await resolveTaskAttachments(message.attachments, attachmentConnectorScope(auth))
      const originConnectorId = message.connectorId?.trim() || route.access?.connectorId?.trim() || undefined
      const originConversationKey = route.conversationKey?.trim()
        || (route.access?.kind === 'user' && originConnectorId !== undefined
          ? conversationKeyForConversation({
              connectorId: originConnectorId,
              conversation: message.conversation,
              access: route.access,
            })
          : message.conversation.id)
      const submitted = await taskSubmission.submit({
        ...(route.topicId === undefined ? {} : { topicId: route.topicId }),
        ...(route.workspaceId === undefined ? {} : { workspaceId: route.workspaceId }),
        request: message.text,
        ...(route.agentId === undefined ? {} : { agentId: route.agentId }),
        ...(route.agentSessionId === undefined ? {} : { agentSessionId: route.agentSessionId }),
        sessionMode: 'reuse',
        ...(attachments === undefined ? {} : { attachments }),
        ...(message.idempotencyKey === undefined ? {} : { idempotencyKey: message.idempotencyKey }),
      }, {
        ...(route.agentPreset === undefined ? {} : { connectorAgentPreset: route.agentPreset }),
        ...(userQuota === undefined ? {} : { userConcurrencyQuota: userQuota }),
        requesterKind: route.access?.kind === 'user' ? 'user' : 'owner',
        ...(originConnectorId === undefined ? {} : { originConnectorId }),
        ...(route.access?.principalId === undefined ? {} : { originPrincipalId: route.access.principalId }),
        originConversationKey,
        ...(route.workspaceId === undefined ? {} : { originWorkspaceId: route.workspaceId }),
        ...(route.agentSessionId === undefined ? {} : { originAgentSessionId: route.agentSessionId }),
      })
      if (route.agentId !== undefined && route.agentId.trim() !== '') {
        const connectorId = message.connectorId?.trim() || undefined
        // User connector routes are keyed by the principal-scoped conversation
        // key so two humans sharing one platform chat never share a session or
        // task scope. Persist the route after every successful submission so
        // subsequent /list, /status, /stop and /cancel use the same hard scope
        // as the task that was just created.
        const routeConversationKey = route.access?.kind === 'user'
          ? route.conversationKey
            ?? (connectorId === undefined
              ? message.conversation.id
              : conversationKeyForConversation({
                  connectorId,
                  conversation: message.conversation,
                  access: route.access,
                }))
          : message.conversation.id
        await conversationRouteService.remember({
          ...(connectorId === undefined ? {} : { connectorId }),
          conversationKey: routeConversationKey,
          ...(submitted.topicId === undefined ? {} : { topicId: submitted.topicId }),
          ...(submitted.task.workspaceId === undefined ? {} : { workspaceId: submitted.task.workspaceId }),
          agentId: route.agentId.trim(),
          ...(submitted.agentSessionId === undefined ? {} : { agentSessionId: submitted.agentSessionId }),
          selectedBy: { kind: 'system', id: 'gateway-message' },
        })
      }
      return {
        taskId: submitted.task.taskId,
        ...(submitted.topicId === undefined ? {} : { topicId: submitted.topicId }),
        ...(submitted.agentSessionId === undefined ? {} : { agentSessionId: submitted.agentSessionId }),
        conversationKey: originConversationKey,
      }
    },
    submitCommand: async (command, route, request, auth) => {
      const userQuota = userConcurrencyQuotaFor(route)
      const attachments = await resolveTaskAttachments(command.attachments, attachmentConnectorScope(auth))
      const originConnectorId = command.connectorId?.trim() || route.access?.connectorId?.trim() || undefined
      const originConversationKey = route.conversationKey?.trim()
        || (route.access?.kind === 'user' && originConnectorId !== undefined
          ? conversationKeyForConversation({
              connectorId: originConnectorId,
              conversation: command.conversation,
              access: route.access,
            })
          : command.conversation.id)
      const submitted = await taskSubmission.submit({
        ...(route.topicId === undefined ? {} : { topicId: route.topicId }),
        ...(route.workspaceId === undefined ? {} : { workspaceId: route.workspaceId }),
        request,
        ...(route.agentId === undefined ? {} : { agentId: route.agentId }),
        ...(route.agentSessionId === undefined ? {} : { agentSessionId: route.agentSessionId }),
        sessionMode: 'reuse',
        ...(attachments === undefined ? {} : { attachments }),
        ...(command.idempotencyKey === undefined ? {} : { idempotencyKey: command.idempotencyKey }),
      }, {
        ...(route.agentPreset === undefined ? {} : { connectorAgentPreset: route.agentPreset }),
        ...(userQuota === undefined ? {} : { userConcurrencyQuota: userQuota }),
        requesterKind: route.access?.kind === 'user' ? 'user' : 'owner',
        ...(originConnectorId === undefined ? {} : { originConnectorId }),
        ...(route.access?.principalId === undefined ? {} : { originPrincipalId: route.access.principalId }),
        originConversationKey,
        ...(route.workspaceId === undefined ? {} : { originWorkspaceId: route.workspaceId }),
        ...(route.agentSessionId === undefined ? {} : { originAgentSessionId: route.agentSessionId }),
      })
      return {
        taskId: submitted.task.taskId,
        ...(submitted.topicId === undefined ? {} : { topicId: submitted.topicId }),
        ...(submitted.agentSessionId === undefined ? {} : { agentSessionId: submitted.agentSessionId }),
      }
    },
    cancelTaskLifecycle: async (taskId, input) => {
      if (taskLifecycleForCommands === undefined) {
        throw new TopicManagementError('conflict', 'task cancellation service is not ready')
      }
      const outcome = await taskLifecycleForCommands.cancelWithOutcome(taskId, input)
      return {
        task: outcome.detail.task,
        affectedTaskIds: outcome.affectedTaskIds,
        alreadyTerminal: outcome.alreadyTerminal,
      }
    },
  })
  const scheduleService = new ScheduleService({
    clock,
    ids,
    topics: store.topics,
    schedules: store.schedules,
    runs: store.scheduleRuns,
    tasks: store.tasks,
    events: store.events,
    dispatcher: taskSubmission,
    unitOfWork: store,
    workspaceIdForTopic: workspaceRuntime.workspaceIdForTopic,
    workspaces: workspaceRuntime.service,
    groups: store.agentGroups,
  })
  const scheduler = config.schedulerEnabled
    ? new SchedulerLoop(scheduleService, store.schedulerLeases, clock, {
        ownerId: `${hostname()}:${process.pid}:${clock.now().toString(36)}`,
        pollIntervalMs: config.schedulerPollIntervalMs,
        leaseTtlMs: config.schedulerLeaseTtlMs,
      })
    : undefined
  const taskLifecycle = new TaskLifecycleService({
    commands,
    taskSubmission,
    topics: store.topics,
    tasks: store.tasks,
    sessions: store.agentSessions,
    artifacts: store.artifacts,
    leases: store.leases,
    requests: store.requests,
    events: store.events,
    communications: store.communications,
    ids,
    clock,
    cancelRunningTask: (taskId: string, reason: string) => {
      taskCancellations.cancel(taskId, reason)
      scheduleForcedTurnRelease(taskId, reason)
    },
    cancelTaskWaits: async (taskId, reason) => { await taskWaitService.cancelForTask(taskId, reason) },
    onCancelRequest: () => { runtimeMetrics.recordCancellationRequest() },
    onCancelSettled: outcome => { runtimeMetrics.recordCancellationSettled(outcome) },
    onCancelFailed: () => { runtimeMetrics.recordCancellationFailure() },
    unitOfWork: store,
  })
  taskLifecycleForCommands = taskLifecycle
  const taskTerminalResult = new TaskTerminalResultService({
    tasks: store.tasks,
    events: store.events,
    clock,
  })
  const federationService = new FederationService({
    clock,
    ids,
    groups: store.agentGroups,
    links: store.teamFederationLinks,
    sessions: store.agentSessions,
    communications: store.communications,
    events: store.events,
    getAgent: agentId => agentRuntime.get(agentId),
    teamLeadGrants: teamLeadGrantService,
    resolveTeamSession: (teamGroupId, agentId) => resolveTeamSessionForGroup(teamGroupId, agentId),
  })
  let resolvePermissionForTeamTool: ((input: {
    readonly approvalId: string
    readonly decision: 'approve' | 'reject'
    readonly optionId: string
    readonly reason?: string
    readonly principal: import('@she/approval').ApprovalPrincipal
  }) => Promise<import('@she/protocol').AnyApprovalView>) | undefined
  const taskArtifactService = new TaskArtifactService({
    clock,
    ids,
    tasks: store.tasks,
    artifacts: store.artifacts,
    events: store.events,
    broker: brokerClient,
    root: config.artifactFilesRoot,
    getAgent: agentId => agentRuntime.get(agentId),
    unitOfWork: store,
  })
  const ACTIVE_AGENT_WORK_TASK_STATUSES = new Set([
    'queued', 'ready', 'dispatching', 'submitted', 'running',
    'waiting_reply', 'waiting_approval', 'waiting_resource', 'waiting_job',
  ])
  const hasActiveAgentWork = async (agentId: string): Promise<{ readonly active: boolean; readonly detail?: string }> => {
    if (agentTurnCoordinator.activeAgentIds().includes(agentId)) {
      return { active: true, detail: `active turn for agent ${agentId}` }
    }
    const activeSession = (await store.agentSessions.listByAgent(agentId))
      .find(session => session.state === 'busy' || session.state === 'starting')
    if (activeSession !== undefined) {
      return { active: true, detail: `active session ${activeSession.id} for agent ${agentId}` }
    }
    const activeTask = (await store.tasks.listAll())
      .find(task => task.agentId === agentId && ACTIVE_AGENT_WORK_TASK_STATUSES.has(task.status))
    if (activeTask !== undefined) return { active: true, detail: `active task ${activeTask.id}` }
    return { active: false }
  }
  const sandboxLifecycleLock = new KeyedAsyncLock()
  const sharedWorkspaceService = new SharedWorkspaceService({
    broker: brokerClient,
    getAgent: agentId => agentRuntime.get(agentId),
    hasActiveAgentWork,
    sandboxLock: sandboxLifecycleLock,
  })
  listSharedWorkspaceViews = () => sharedWorkspaceService.list()
  resolveSharedFolderResource = async resourceId => {
    const shared = await sharedWorkspaceService.get(resourceId)
    return shared === undefined ? undefined : { mountPath: shared.mountPath }
  }
  const agentSharedFolderService = new AgentSharedFolderService({
    sharedWorkspaces: sharedWorkspaceService,
    groups: store.agentGroups,
    getAgent: agentId => agentRuntime.get(agentId),
  })
  const sharedTopologyService = new SharedTopologyService({
    groups: store.agentGroups,
    listAgents: async () => await agentRuntime.list(),
    listSharedWorkspaces: async () => await sharedWorkspaceService.list(),
    listSandboxes: async () => await brokerClient.list(),
    listCollaborationMetrics: async () => await loadSharedTopologyCollaboration({
      listTasks: async () => await store.tasks.listAll(),
      ...(store.artifacts.summarizeByTask === undefined
        ? {}
        : { summarizeArtifactsByTask: async () => await store.artifacts.summarizeByTask!() }),
    }),
    clock,
  })
  const crossTeamShareService = new CrossTeamShareService({
    groups: store.agentGroups,
    listSharedWorkspaces: async () => await sharedWorkspaceService.list(),
    getAgent: agentId => agentRuntime.get(agentId),
    ensurePersonalFolder: async agentId => await agentSharedFolderService.ensurePersonalFolder(agentId),
    bind: async (resourceId, agentId, input) => await sharedWorkspaceService.bind(resourceId, agentId, input),
    unbind: async (resourceId, agentId, input) => await sharedWorkspaceService.unbind(resourceId, agentId, input),
    events: store.events,
    ids,
    clock,
  })
  const sharedTopologyApplyService = new SharedTopologyApplyService({
    syncTeam: async input => await agentSharedFolderService.ensureTeamSharedSpace(input.teamGroupId, input),
    bind: async (resourceId, agentId, input) => await sharedWorkspaceService.bind(resourceId, agentId, input),
    unbind: async (resourceId, agentId, options) => await sharedWorkspaceService.unbind(resourceId, agentId, options),
    crossTeamShare: async (input, actor) => await crossTeamShareService.share(input, actor),
    crossTeamRevoke: async (input, actor) => await crossTeamShareService.revoke(input, actor),
    events: store.events,
    ids,
    clock,
  })
  const sandboxBatchLifecycleService = new SandboxBatchLifecycleService({
    broker: brokerClient,
    groups: store.agentGroups,
    getAgent: agentId => agentRuntime.get(agentId),
    hasActiveAgentWork,
    resolveSharedMounts: async input => await agentSharedFolderService.planAgentMounts(input.agentId),
    events: store.events,
    ids,
    clock,
    sandboxLock: sandboxLifecycleLock,
  })
  const sandboxSettingsService = new SandboxSettingsService({
    broker: brokerClient,
    hasActiveAgentWork,
    resolveSharedMounts: async input => await agentSharedFolderService.planAgentMounts(input.agentId),
    invalidateSessions: async ({ sandboxName, reason }) => {
      const sessions = await store.agentSessions.listBySandbox(sandboxName)
      let invalidated = 0
      for (const session of sessions) {
        if (session.state === 'closed') continue
        const { externalSessionId: _droppedExternalSessionId, ...rest } = session
        const now = clock.now()
        await store.agentSessions.save({
          ...rest,
          state: 'idle',
          updatedAt: now,
          metadata: {
            ...(session.metadata ?? {}),
            recovery: reason,
            settingsInvalidatedAt: String(now),
          },
        })
        invalidated += 1
      }
      return invalidated
    },
    events: store.events,
    ids,
    clock,
    sandboxLock: sandboxLifecycleLock,
  })
  const teamToolService = new TeamToolService({
    teamLock: teamMutationLock,
    publishTaskArtifact: async input => await taskArtifactService.publish(input),
    sharedWorkspaces: {
      list: () => sharedWorkspaceService.list(),
      bind: (resourceId, agentId, input) => sharedWorkspaceService.bind(resourceId, agentId, input),
      unbind: (resourceId, agentId, options) => sharedWorkspaceService.unbind(resourceId, agentId, options),
    },
    teamLeadGrants: teamLeadGrantService,
    clock,
    ids,
    groups: store.agentGroups,
    sessions: store.agentSessions,
    communications: store.communications,
    coordinations: coordinationService,
    federation: federationService,
    tasks: store.tasks,
    taskSubmission,
    taskLifecycle,
    taskWaits: taskWaitService,
    events: store.events,
    getAgent: agentId => agentRuntime.get(agentId),
    agentAliasMap: () => agentRuntime.agentAliasMap(),
    groupBackup: {
      preview: async (groupId, actor) => await groupBackupRuntime.handlers.preview(groupId),
      start: async (groupId, input, actor) => await groupBackupRuntime.handlers.startBackup(groupId, input, actor),
      list: async groupId => await groupBackupRuntime.handlers.listJobs(groupId),
      get: async (groupId, jobId) => await groupBackupRuntime.handlers.getJob(groupId, jobId),
      requestRestore: async (groupId, input, actor) => await groupBackupRuntime.handlers.requestRestore(groupId, { ...input, mode: input.mode ?? 'restore-to-new-path' }, actor),
    },
    approvals: approvalService,
    approvalGrants: approvalGrantStore,
    approvalAuthorizer: approvalDecisionAuthorizer,
    resolvePermissionApproval: async input => {
      if (resolvePermissionForTeamTool === undefined) throw new TopicManagementError('conflict', 'permission runtime reply is not configured')
      return await resolvePermissionForTeamTool(input)
    },
  })
  agentRuntime.setTeamToolHandler(async request => await teamToolService.execute(
    request.toolName,
    request.actor,
    request.input,
  ))
  const requireTopicView = async (topicId: string) => {
    const view = await topicQuery.getTopic(topicId)
    if (view === undefined) throw new Error(`topic disappeared after mutation: ${topicId}`)
    return view
  }
  const topicHandlers = {
    listTopics: () => topicQuery.listTopics(),
    getTopic: (topicId: string) => topicQuery.getTopic(topicId),
    listBindings: (topicId: string) => topicQuery.listBindings(topicId),
    listSessions: (topicId: string) => topicQuery.listSessions(topicId),
    createTopic: async (input: CreateTopicRequest) => {
      const topic = await topicManagement.createTopic(input)
      return await requireTopicView(topic.id)
    },
    updateTopic: async (topicId: string, input: UpdateTopicRequest) => {
      const topic = await topicManagement.updateTopic(topicId, input)
      return await requireTopicView(topic.id)
    },
    archiveTopic: async (topicId: string) => {
      const topic = await topicManagement.archiveTopic(topicId)
      return await requireTopicView(topic.id)
    },
    createBinding: async (topicId: string, input: CreateConversationBindingRequest) =>
      topicBindingView(await topicManagement.createBinding(topicId, input)),
    unbind: async (bindingId: string) => topicBindingView(await topicManagement.unbind(bindingId)),
    createSession: async (topicId: string, input: CreateAgentSessionRequest) => {
      let normalized = input
      if (input.agentPreset !== undefined) {
        const preset = normalizeDshAgentPreset(input.agentPreset)
        if (preset === undefined) {
          throw new TopicManagementError('invalid_request', 'agentPreset must be standard or minimal')
        }
        const agent = await agentRuntime.get(input.agentId)
        if (agent === undefined || !isDshAcpAgent(agent)) {
          throw new TopicManagementError('invalid_request', 'agentPreset is only supported for long-lived dsh ACP agents')
        }
        normalized = { ...input, agentPreset: preset }
      }
      return topicSessionView(await topicManagement.createSession(topicId, normalized))
    },
    resumeSession: async (sessionId: string) => topicSessionView(await topicManagement.resumeSession(sessionId)),
    closeSession: async (sessionId: string) => topicSessionView(await topicManagement.closeSession(sessionId)),
    selectSessionModel: async (sessionId: string, model: import('@she/protocol').AgentModelRef) =>
      await modelControlService.setSessionModel(sessionId, model),
    clearTopicHistory: async (topicId: string) => {
      const cleared = await topicManagement.clearTopicHistory(topicId)
      return {
        topicId: cleared.topic.id,
        clearedAt: cleared.clearedAt,
        sessions: cleared.sessions.map(topicSessionView),
      }
    },
  }
  const agentTasks = {
    listAgents: () => agentRuntime.list(),
    updateAgent: (agentId: string, input: UpdateAgentRegistrationRequest) => agentRuntime.update(agentId, input),
    refreshAgentHealth: (agentId: string) => agentRuntime.refreshHealth(agentId),
    getAgentDiagnostics: (agentId: string) => agentRuntime.diagnostics(agentId),
    getAgentWork: async (agentId: string) => {
      if (await agentRuntime.get(agentId) === undefined) return undefined
      return await agentWorkScheduler.work(agentId)
    },
    getAgentModels: (agentId: string) => modelControlService.agentCatalog(agentId),
    setAgentModel: (agentId: string, input: import('@she/protocol').SetAgentModelRequest) =>
      modelControlService.setAgentModel(agentId, input.model),
    listAgentTasks: async (agentId: string, query: { readonly limit?: number; readonly offset?: number }) => {
      const limit = query.limit ?? 200
      const offset = query.offset ?? 0
      const tasks = store.tasks.listByAgent !== undefined
        ? await store.tasks.listByAgent(agentId, { limit, offset })
        : (await store.tasks.listAll())
            .filter(task => task.agentId === agentId)
            .sort((left, right) => right.createdAt - left.createdAt || right.seq - left.seq)
            .slice(offset, offset + limit)
      return tasks.map(topicTaskView)
    },
    listTasks: (query: {
      readonly topicId?: string
      readonly workspaceId?: string
      readonly teamGroupId?: string
      readonly agentSessionId?: string
      readonly status?: string
      readonly limit?: number
      readonly offset?: number
    }) => taskLifecycle.list(query),
    getTask: (taskId: string) => taskLifecycle.get(taskId),
    waitTask: (taskId: string, options: { readonly timeoutMs: number; readonly signal?: AbortSignal }) => taskTerminalResult.wait(taskId, options),
    cancelTask: (taskId: string, input: CancelTaskRequest) => taskLifecycle.cancel(taskId, input),
    retryTask: (taskId: string, input: RetryTaskRequest) => taskLifecycle.retry(taskId, input),
    clarifyTask: (taskId: string, input: import('@she/protocol').ClarifyTaskRequest) => taskLifecycle.clarify(taskId, input),
    submitTask: async (input: SubmitTaskRequest): Promise<SubmitTaskResponse> => {
      const attachments = await resolveTaskAttachments(input.attachments)
      return await taskSubmission.submit({
        ...input,
        ...(attachments === undefined ? {} : { attachments }),
      })
    },
    listSessions: async (query: {
      readonly topicId?: string
      readonly workspaceId?: string
      readonly agentId?: string
      readonly conversationKey?: string
    }) => {
      let sessions: readonly import('@she/core').AgentSession[]
      if (query.workspaceId !== undefined && store.agentSessions.listByWorkspace !== undefined) {
        sessions = await store.agentSessions.listByWorkspace(query.workspaceId)
      } else if (query.topicId !== undefined) {
        sessions = await store.agentSessions.listByTopic(query.topicId)
      } else if (query.conversationKey !== undefined) {
        // ConversationRoute is the authority for conversation scope. Resolve
        // the route's Workspace/Session instead of a deleted Topic lookup key.
        const routes = (await store.conversationRoutes.listAll())
          .filter(route => route.conversationKey === query.conversationKey)
        const byId = new Map<string, import('@she/core').AgentSession>()
        for (const route of routes) {
          if (route.activeAgentSessionId !== undefined) {
            const session = await store.agentSessions.get(route.activeAgentSessionId)
            if (session !== undefined) byId.set(session.id, session)
          }
          if (route.workspaceId !== undefined && store.agentSessions.listByWorkspace !== undefined) {
            for (const session of await store.agentSessions.listByWorkspace(route.workspaceId)) byId.set(session.id, session)
          }
        }
        sessions = [...byId.values()]
      } else if (query.agentId !== undefined) {
        sessions = await store.agentSessions.listByAgent(query.agentId)
      } else {
        sessions = await store.agentSessions.listAll()
      }
      if (query.agentId !== undefined) sessions = sessions.filter(session => session.agentId === query.agentId)
      return sessions.map(topicSessionView)
    },
    getSessionTranscript: (sessionId: string, limit?: number) => sessionTranscript.get(sessionId, {
      ...(limit === undefined ? {} : { limit }),
    }),
    clearSessionHistory: async (sessionId: string) => {
      const session = await store.agentSessions.get(sessionId)
      if (session === undefined) return undefined
      return topicSessionView(await topicManagement.clearSessionHistory(sessionId))
    },
    replySessionInteraction: async (sessionId: string, interactionId: string, input: { readonly answer: Readonly<Record<string, string | readonly string[]>> }) => {
      const session = await store.agentSessions.get(sessionId)
      if (session === undefined) throw new Error(`agent session not found: ${sessionId}`)
      if (session.state === 'closed') throw new Error(`agent session is closed: ${sessionId}`)
      if (session.externalSessionId === undefined || session.externalSessionId === '') {
        throw new Error(`agent session has no external runtime session: ${sessionId}`)
      }
      const resolved = await agentRuntime.resolve(session.agentId)
      if (resolved.agent.replyInteraction === undefined) {
        throw new Error(`agent runtime does not support interaction replies: ${session.agentId}`)
      }
      await resolved.agent.replyInteraction(session.externalSessionId, interactionId, input.answer)
      if (session.lastTaskId !== undefined) {
        await store.events.append([{
          eventId: ids.next('event'),
          aggregateType: 'task',
          aggregateId: session.lastTaskId,
          type: 'task.interaction_replied',
          occurredAt: clock.now(),
          payload: {
            taskId: session.lastTaskId,
            ...(session.topicId === undefined ? {} : { topicId: session.topicId }),
            ...(session.workspaceId === undefined ? {} : { workspaceId: session.workspaceId }),
            agentSessionId: session.id,
            interactionId,
          },
        }])
      }
      return { replied: true as const }
    },
  }
  const agentGroupService = new AgentGroupService({
    clock,
    ids,
    groups: store.agentGroups,
    workerGrants: store.workerGrants,
    events: store.events,
    getAgent: agentId => agentRuntime.get(agentId),
    getTopic: async topicId => {
      const topic = await store.topics.get(topicId)
      return topic === undefined ? undefined : { id: topic.id, status: topic.status }
    },
    onTeamMembershipChanged: async change => {
      try {
        const result = change.action === 'added'
          ? await agentSharedFolderService.syncTeam(change.groupId)
          : await agentSharedFolderService.reconcileAfterMemberRemoved(change.groupId, change.agentId)
        const incomplete = result.results.filter(item => item.status !== 'ok')
        if (incomplete.length > 0) {
          await store.events.append([{
            eventId: ids.next('event'),
            aggregateType: 'agent_group',
            aggregateId: change.groupId,
            type: 'agent_group.shared_folders_pending_rebind',
            occurredAt: clock.now(),
            payload: {
              action: change.action,
              agentId: change.agentId,
              pending: incomplete.map(item => ({
                agentId: item.agentId,
                status: item.status,
                ...(item.reason === undefined ? {} : { reason: item.reason }),
              })),
            },
          }]).catch(() => undefined)
        }
      } catch (error) {
        await store.events.append([{
          eventId: ids.next('event'),
          aggregateType: 'agent_group',
          aggregateId: change.groupId,
          type: 'agent_group.shared_folders_sync_failed',
          occurredAt: clock.now(),
          payload: {
            action: change.action,
            agentId: change.agentId,
            error: error instanceof Error ? error.message : String(error),
          },
        }]).catch(() => undefined)
      }
    },
  })
  const teamAgentProvisioningService = new TeamAgentProvisioningService({
    broker: brokerClient,
    prepareSharedMounts: async input => await agentSharedFolderService.prepareTeamAgentMounts({
      teamGroupId: input.teamGroupId,
      agentId: input.agentId,
      existingMounts: input.existingMounts,
    }),
    probeAgent: agentId => agentRuntime.refreshHealth(agentId),
    updateAgent: (agentId, input) => agentRuntime.update(agentId, input),
    groups: store.agentGroups,
    groupService: agentGroupService,
    teamLeadGrants: teamLeadGrantService,
    clock,
  })
  const userAgentGrantService = new UserAgentGrantService({
    grants: store.userAgentGrants,
    clock,
    ids,
    getAgent: agentId => agentRuntime.get(agentId),
  })
  const gatewayPrincipalResolver = new GatewayPrincipalResolver({
    getConnector: connectorId => connectorRegistry.connectors.find(connector => connector.id === connectorId),
    grants: userAgentGrantService,
    getAgent: agentId => agentRuntime.get(agentId),
  })
  const isOwnerPrincipal = (connectorId: string, principalId: string): boolean =>
    connectorRegistry.connectors.find(connector => connector.id === connectorId)?.ownerPlatformUserId === principalId
  const conversationEntryRouteService = new ConversationEntryRouteService({
    routes: store.conversationEntryRoutes,
    clock,
    ids,
    getAgent: agentId => agentRuntime.get(agentId),
    isOwnerPrincipal,
    isAgentExclusive: (agentId, connectorId) => userAgentGrantService.isAgentExclusive(agentId, connectorId),
    assertTeamCoordinator: async (connectorId, agentId) => {
      const connector = connectorRegistry.connectors.find(item => item.id === connectorId)
      const groupId = connector?.groupId?.trim() ?? ''
      if (groupId === '') {
        throw new TopicManagementError('conflict', 'connector is not bound to a TeamGroup; team-coordinator route requires an active Team Coordinator')
      }
      const coordinatorAgentId = await teamLeadGrantService.coordinatorAgentId(groupId)
      if (coordinatorAgentId !== agentId) {
        throw new TopicManagementError('conflict', `team-coordinator route must target the active Team Coordinator for ${groupId}`)
      }
    },
    authorizeUserAgent: async input => {
      const connector = connectorRegistry.connectors.find(item => item.id === input.connectorId)
      if (connector === undefined) return { allowed: false, reason: 'connector not found' }
      if (connector.accessRole === 'owner') {
        return connector.ownerPlatformUserId === input.principalId
          ? { allowed: true, reason: 'owner connector principal' }
          : { allowed: false, reason: 'owner connector only accepts the configured owner principal' }
      }
      if (connector.accessRole === 'user') {
        if (input.mode !== 'direct') return { allowed: false, reason: 'user connector routes must be direct' }
        const agentId = connector.defaultAgentId?.trim() || connector.agentId?.trim() || ''
        if (input.agentId !== agentId) return { allowed: false, reason: 'user connector route must target its default Direct Worker Agent' }
        if (connector.accessMode === 'open') return { allowed: true, reason: 'open user connector' }
        if (connector.accessMode === 'allowlist' && (connector.allowedPlatformUserIds ?? []).includes(input.principalId)) {
          return { allowed: true, reason: 'platform user is in the connector access list' }
        }
        return { allowed: false, reason: 'platform user is not allowed by this user connector' }
      }
      return isOwnerPrincipal(input.connectorId, input.principalId)
        ? { allowed: true, reason: 'owner connector principal' }
        : await userAgentGrantService.authorize(input)
    },
    getTopic: async topicId => {
      const topic = await store.topics.get(topicId)
      return topic === undefined ? undefined : { id: topic.id, status: topic.status }
    },
  })
  const teamAuthorizationQueryService = new TeamAuthorizationQueryService({
    groups: store.agentGroups,
    approvals: approvalGrantStore,
    taskExecutionGrants: store.taskExecutionGrants,
    listWorkerGrants: () => agentGroupService.listWorkerGrants(),
    clock,
  })
  const localActorId = 'pwa:local-user'
  const proposalHandlers = {
    resolvePrincipal: currentApprovalPrincipal,
    listProposals: async (query: {
      readonly topicId?: string
      readonly workspaceId?: string
      readonly teamGroupId?: string
      readonly query?: string
      readonly statuses?: readonly string[]
    }) => {
      const topicId = query.topicId?.trim() || undefined
      const workspaceId = query.workspaceId?.trim() || undefined
      const teamGroupId = query.teamGroupId?.trim() || undefined
      const proposals = await taskProposalService.list({
        ...(topicId === undefined ? {} : { topicId }),
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(teamGroupId === undefined ? {} : { teamGroupId }),
      })
      const statuses = query.statuses === undefined ? undefined : new Set(query.statuses)
      const search = query.query?.trim().toLowerCase()
      return proposals
        .filter(proposal => statuses === undefined || statuses.has(proposal.status))
        .filter(proposal => search === undefined || search === '' || proposal.title.toLowerCase().includes(search) || proposal.goal.toLowerCase().includes(search))
        .sort((left, right) => right.updatedAt - left.updatedAt || left.proposalId.localeCompare(right.proposalId))
        .map(proposalListItemView)
    },
    getProposal: async (proposalId: string) => {
      const proposal = await taskProposalService.get(proposalId)
      return proposal === undefined ? undefined : taskProposalView(proposal)
    },
    createProposal: async (input: import('@she/protocol').CreateTaskProposalRequest) => {
      return taskProposalView(await taskProposalService.create(input))
    },
    requestApproval: async (proposalId: string, input: import('@she/protocol').RequestTaskExecutionApprovalRequest, principal: import('@she/approval').ApprovalPrincipal) => {
      const result = await taskProposalApprovalService.requestExecution(proposalId, {
        requestedBy: principal,
        ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
        ...(input.summary === undefined ? {} : { summary: input.summary }),
        ...(input.workTaskIds === undefined ? {} : { workTaskIds: input.workTaskIds }),
        ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
        ...(input.teamGroupId === undefined ? {} : { teamGroupId: input.teamGroupId }),
        ...(input.extensions === undefined ? {} : { extensions: input.extensions }),
      })
      return { proposal: taskProposalView(result.proposal), approval: approvalRecordToView(result.approval) }
    },
    createWorkTasks: async (proposalId: string, input: import('@she/protocol').CreateWorkTasksFromProposalRequest) => {
      const proposal = await taskProposalService.get(proposalId)
      if (proposal === undefined) throw new TopicManagementError('not_found', `proposal not found: ${proposalId}`)
      const materialized = await workTaskService.materializeFromProposal(proposal, {
        ...(input.workTaskIds === undefined ? {} : { workTaskIds: input.workTaskIds }),
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.role === undefined ? {} : { role: input.role }),
      })
      return {
        tasks: materialized.tasks.map(task => workTaskView(
          task,
          materialized.links.filter(link => link.taskId === task.taskId),
        )),
        links: materialized.links.map(proposalTaskLinkView),
      }
    },
    retryMaterialization: async (proposalId: string) => {
      const result = await taskProposalApprovalService.retryMaterialization(proposalId)
      return taskProposalView(result.proposal)
    },
  }
  const replyPermission = async (record: import('@she/approval').ApprovalRecord) => {
    await replyPermissionToRuntime(record, {
      sessions: store.agentSessions,
      resolveAgent: async agentId => await agentRuntime.resolve(agentId),
    })
  }
  const replyPermissionCancellation = async (record: import('@she/approval').ApprovalRecord) => {
    await replyPermissionCancellationToRuntime(record, {
      sessions: store.agentSessions,
      resolveAgent: async agentId => await agentRuntime.resolve(agentId),
    })
  }
  const approvalExpiryWorker = new ApprovalExpiryWorker({
    approvals: approvalService,
    proposals: proposalRepository,
    clock,
    pollIntervalMs: Math.max(10, config.approvalExpiryPollMs),
    onResult: result => {
      if (result.expired.length > 0 || result.proposalsReopened > 0 || result.repliesFailed > 0) {
        process.stdout.write(`she-control-plane approval expiry: expired=${result.expired.length} proposalsReopened=${result.proposalsReopened} repliesFailed=${result.repliesFailed}\n`)
      }
    },
    onExpired: async record => {
      if (record.request.kind !== 'permission') return
      await replyPermissionCancellation(record)
    },
  })
  resolvePermissionForTeamTool = async input => {
    const record = await approvalService.get(input.approvalId)
    if (record === undefined) throw new TopicManagementError('not_found', `approval not found: ${input.approvalId}`)
    const result = await approvalService.resolveWithReply(input.approvalId, {
      decision: input.decision,
      optionId: input.optionId,
      resolvedBy: input.principal,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      expectedSubjectVersion: record.request.subject.version,
      ...(record.request.subject.digest === undefined ? {} : { expectedSubjectDigest: record.request.subject.digest }),
    }, replyPermission)
    return approvalRecordToView(result.record)
  }
  const taskExecutionGrantHandlers = {
    resolvePrincipal: currentApprovalPrincipal,
    listGrants: async (query: import('@she/protocol').TaskExecutionGrantListQuery) =>
      (await taskExecutionGrantService.list(query)).map(taskExecutionGrantView),
    createGrant: async (input: import('@she/protocol').CreateTaskExecutionGrantRequest, principal: import('@she/approval').ApprovalPrincipal) =>
      taskExecutionGrantView(await taskExecutionGrantService.create(input, principal)),
    revokeGrant: async (
      grantId: string,
      input: import('@she/protocol').RevokeTaskExecutionGrantRequest,
      principal: import('@she/approval').ApprovalPrincipal,
    ) => taskExecutionGrantView(await taskExecutionGrantService.revoke(grantId, principal, input.reason)),
  }
  const approvalGrantHandlers = {
    resolvePrincipal: currentApprovalPrincipal,
    listGrants: async (query: import('@she/protocol').ApprovalGrantListQuery) =>
      (await approvalGrantService.list(query)).map(approvalGrantView),
    createGrant: async (input: import('@she/protocol').CreateApprovalGrantRequest, principal: import('@she/approval').ApprovalPrincipal) =>
      approvalGrantView(await approvalGrantService.create(input, principal)),
    revokeGrant: async (
      grantId: string,
      input: import('@she/protocol').RevokeApprovalGrantRequest,
      principal: import('@she/approval').ApprovalPrincipal,
    ) => approvalGrantView(await approvalGrantService.revoke(grantId, principal, input.reason)),
  }
  const approvalHandlers = {
    resolvePrincipal: currentApprovalPrincipal,
    listApprovals: async (query: import('@she/protocol').ApprovalListQuery) => {
      const records = await approvalService.list(query)
      return records.map(approvalRecordToView)
    },
    getApproval: async (approvalId: string) => {
      const record = await approvalService.get(approvalId)
      return record === undefined ? undefined : approvalRecordToView(record)
    },
    resolveApproval: async (approvalId: string, input: import('@she/protocol').ResolveApprovalApiRequest, principal: import('@she/approval').ApprovalPrincipal) => {
      const record = await approvalService.get(approvalId)
      if (record === undefined) throw new TopicManagementError('not_found', `approval not found: ${approvalId}`)
      const authority = record.status === 'pending'
        ? await approvalDecisionAuthorizer.authorize({ record, actor: principal, action: 'resolve' })
        : undefined
      if (authority !== undefined && !authority.allowed) {
        throw new ApprovalError('forbidden', `approval decision denied (${authority.code}): ${authority.reason}`)
      }
      let consumedGrantId: string | undefined
      if (authority?.allowed === true && authority.grant !== undefined) {
        // Reserve before committing the decision, then release on any later
        // failure. usedApprovalIds keeps successful retries idempotent.
        await approvalDecisionAuthorizer.consumeGrantUse(authority.grant, approvalId)
        consumedGrantId = authority.grant.grantId
      }
      try {
        if (record.request.kind === 'task_execution') {
          const result = await taskProposalApprovalService.resolveExecution(approvalId, {
            decision: input.decision,
            resolvedBy: principal,
            ...(input.optionId === undefined ? {} : { optionId: input.optionId }),
            ...(input.reason === undefined ? {} : { reason: input.reason }),
          })
          return approvalRecordToView(result.approval)
        }
        const result = await approvalService.resolveWithReply(approvalId, {
          decision: input.decision,
          resolvedBy: principal,
          ...(input.optionId === undefined ? {} : { optionId: input.optionId }),
          ...(input.reason === undefined ? {} : { reason: input.reason }),
          expectedSubjectVersion: record.request.subject.version,
          ...(record.request.subject.digest === undefined ? {} : { expectedSubjectDigest: record.request.subject.digest }),
        }, replyPermission)
        return approvalRecordToView(result.record)
      } catch (error) {
        if (consumedGrantId !== undefined) {
          // Only release a reservation that did not result in a committed
          // approval. If a concurrent request won the decision, its use of the
          // shared approvalId must remain charged.
          const latest = await approvalService.get(approvalId).catch(() => undefined)
          if (latest === undefined || latest.status === 'pending' || latest.status === 'expired' || latest.status === 'cancelled') {
            await approvalDecisionAuthorizer.releaseGrantUse(consumedGrantId, approvalId).catch(() => undefined)
          }
        }
        throw error
      }
    },
    cancelApproval: async (approvalId: string, input: import('@she/protocol').CancelApprovalApiRequest, principal: import('@she/approval').ApprovalPrincipal) => {
      const record = await approvalService.get(approvalId)
      if (record === undefined) throw new TopicManagementError('not_found', `approval not found: ${approvalId}`)
      const authority = record.status === 'pending'
        ? await approvalDecisionAuthorizer.authorize({ record, actor: principal, action: 'cancel' })
        : undefined
      if (authority !== undefined && !authority.allowed) {
        throw new ApprovalError('forbidden', `approval cancellation denied (${authority.code}): ${authority.reason}`)
      }
      let consumedGrantId: string | undefined
      if (authority?.allowed === true && authority.grant !== undefined) {
        await approvalDecisionAuthorizer.consumeGrantUse(authority.grant, approvalId)
        consumedGrantId = authority.grant.grantId
      }
      try {
        if (record.request.kind === 'task_execution') {
          const result = await taskProposalApprovalService.cancelExecution(
            approvalId,
            principal,
            input.reason,
          )
          return approvalRecordToView(result.approval)
        }
        const result = await approvalService.rejectWithReply(approvalId, {
          by: principal,
          ...(input.reason === undefined ? {} : { reason: input.reason }),
        }, replyPermission)
        return approvalRecordToView(result.record)
      } catch (error) {
        if (consumedGrantId !== undefined) {
          const latest = await approvalService.get(approvalId).catch(() => undefined)
          if (latest === undefined || latest.status === 'pending' || latest.status === 'expired' || latest.status === 'cancelled') {
            await approvalDecisionAuthorizer.releaseGrantUse(consumedGrantId, approvalId).catch(() => undefined)
          }
        }
        throw error
      }
    },
  }
  gatewayApprovalCommands = {
    list: async (_command, access) => {
      if (access?.kind === 'user') throw new TopicManagementError('forbidden', 'only owner can list pending approvals')
      return (await approvalService.listPending()).map(approvalRecordToView)
    },
    resolve: async (_command, approvalId, decision, access) => {
      if (access?.kind === 'user') throw new TopicManagementError('forbidden', 'only owner can resolve approvals')
      const principal: import('@she/approval').ApprovalPrincipal = {
        kind: 'user',
        id: access?.principalId?.trim() || 'local-owner',
      }
      return await approvalHandlers.resolveApproval(approvalId, { decision }, principal)
    },
  }
  const reconcileStaleCrossTeamShares = async (reason: string): Promise<void> => {
    try {
      const result = await crossTeamShareService.reconcileStaleCrossTeamShares(`system:${reason}`)
      if (result.failed.length > 0) {
        process.stderr.write(
          `cross-team share reconciliation left ${String(result.failed.length)} stale mount(s): ${result.failed.join('; ')}\n`,
        )
      }
    } catch (error) {
      process.stderr.write(
        `cross-team share reconciliation failed: ${error instanceof Error ? error.message : String(error)}\n`,
      )
    }
  }
  const agentGroupHandlers = {
    listGroups: () => agentGroupService.listGroups(),
    listGroupMemberships: () => agentGroupService.listGroupMemberships(),
    getGroup: (groupId: string) => agentGroupService.getGroup(groupId),
    createGroup: (input: Parameters<AgentGroupService['createGroup']>[0]) => agentGroupService.createGroup(input, localActorId),
    updateGroup: async (groupId: string, input: Parameters<AgentGroupService['updateGroup']>[1]) => {
      const before = await store.agentGroups.get(groupId)
      const updated = await agentGroupService.updateGroup(groupId, input, localActorId)
      if (before?.kind === 'team' && before.enabled && !updated.enabled) {
        await reconcileStaleCrossTeamShares('team-disable')
      }
      return updated
    },
    archiveGroup: async (groupId: string, input: Parameters<AgentGroupService['archiveGroup']>[1]) => {
      const before = await store.agentGroups.get(groupId)
      const archived = await agentGroupService.archiveGroup(groupId, input, localActorId)
      if (before?.kind === 'team') await reconcileStaleCrossTeamShares('team-archive')
      return archived
    },
    restoreGroup: (groupId: string) => agentGroupService.restoreGroup(groupId, localActorId),
    listAudit: (groupId: string, limit: number) => agentGroupService.listAudit(groupId, limit),
    listAuditPage: (groupId: string, cursor: string | null, limit: number) => agentGroupService.listAuditPage(groupId, cursor, limit),
    authorizationSummary: (groupId: string) => teamAuthorizationQueryService.get(groupId),
    listMembers: (groupId: string) => agentGroupService.listMembers(groupId),
    addMember: async (groupId: string, input: Parameters<AgentGroupService['addMember']>[1]) => {
      const group = await store.agentGroups.get(groupId)
      const before = await store.agentGroups.listMembers(groupId)
      if (input.makeCoordinator === true) {
        if (group?.kind !== 'team') {
          throw new TopicManagementError('conflict', 'makeCoordinator is only valid for team groups')
        }
        const agent = await agentRuntime.get(input.agentId)
        if (agent === undefined || !agent.enabled) {
          throw new TopicManagementError('conflict', `agent is unavailable: ${input.agentId}`)
        }
        if (!isAgentCoordinatorCapable(agent)) {
          throw new TopicManagementError('conflict', `agent ${input.agentId} is not coordinator-capable`)
        }
      }
      const member = await agentGroupService.addMember(groupId, input, localActorId)
      if (input.makeCoordinator === true) {
        await teamLeadGrantService.setTeamCoordinator(groupId, input.agentId, localActorId)
      } else if (input.makeCoordinator === undefined && before.length === 0) {
        // Backward-compatible first-member convenience: bootstrap a Coordinator
        // only when the Team was empty. Later additions and explicit clears
        // never silently promote an Agent.
        await teamLeadGrantService.autoAssignCoordinator(groupId, localActorId)
      }
      return member
    },
    createTeamAgent: (groupId: string, input: Parameters<TeamAgentProvisioningService['createTeamAgent']>[1]) =>
      teamAgentProvisioningService.createTeamAgent(groupId, input, localActorId),
    removeMember: async (groupId: string, agentId: string) => {
      const group = await store.agentGroups.get(groupId)
      const removedCoordinator = group?.kind === 'team'
        && await teamLeadGrantService.coordinatorAgentId(groupId) === agentId
      if (group?.kind === 'team' && removedCoordinator) {
        // Reject before mutation when an active delegated tree still depends
        // on the outgoing Coordinator.
        const activeChild = store.tasks.findActiveByTeamGroup !== undefined
          ? await store.tasks.findActiveByTeamGroup(groupId, { parentOnly: true })
          : (await store.tasks.listAll()).find(task =>
              task.teamGroupId === groupId
              && task.parentTaskId !== undefined
              && (task.status === 'queued' || task.status === 'ready' || task.status === 'dispatching' || task.status === 'submitted' || task.status === 'running' || task.status === 'waiting_reply' || task.status === 'waiting_approval' || task.status === 'waiting_resource' || task.status === 'waiting_job'))
        if (activeChild !== undefined) {
          throw new TopicManagementError(
            'conflict',
            `team ${groupId} has active delegated task ${activeChild.id}; finish or cancel it before removing coordinator ${agentId}`,
          )
        }
      }
      const removed = await agentGroupService.removeMember(groupId, agentId, localActorId)
      if (removed) await teamLeadGrantService.reconcileCoordinator(groupId, localActorId)
      if (removed && removedCoordinator) await reconcileStaleCrossTeamShares('coordinator-removed')
      return removed
    },
    setCoordinator: async (groupId: string, input: import('@she/protocol').SetAgentGroupCoordinatorRequest) => {
      const before = await store.agentGroups.get(groupId)
      const updated = await teamLeadGrantService.setTeamCoordinator(groupId, input.agentId, localActorId)
      // Star Topology shared folders bind the Coordinator ro into every Worker
      // folder and every Worker ro into the Coordinator folder. Reconcile when
      // the Coordinator changes so neither side keeps a stale mount.
      await agentSharedFolderService.syncTeam(groupId).catch(error => {
        process.stderr.write(`team shared-folder coordinator resync failed: ${error instanceof Error ? error.message : String(error)}\n`)
      })
      if (before?.kind === 'team' && before.coordinatorAgentId !== input.agentId) {
        await reconcileStaleCrossTeamShares('coordinator-change')
      }
      return updated
    },
    clearCoordinator: async (groupId: string) => {
      const before = await store.agentGroups.get(groupId)
      const result = await teamLeadGrantService.clearTeamCoordinator(groupId, localActorId)
      if (before?.kind === 'team' && before.coordinatorAgentId !== undefined) {
        await reconcileStaleCrossTeamShares('coordinator-clear')
      }
      return result
    },
    listWorkerGrants: (groupId?: string) => agentGroupService.listWorkerGrants(groupId),
    createWorkerGrant: (input: Parameters<AgentGroupService['createWorkerGrant']>[0]) => agentGroupService.createWorkerGrant(input, localActorId),
    updateWorkerGrant: (grantId: string, input: Parameters<AgentGroupService['updateWorkerGrant']>[1]) => agentGroupService.updateWorkerGrant(grantId, input),
    revokeWorkerGrant: (grantId: string) => agentGroupService.revokeWorkerGrant(grantId),
    listAgentModels: (groupId: string) => modelControlService.groupCatalogs(groupId),
    updateAgentModels: (groupId: string, input: import('@she/protocol').GroupAgentModelUpdateRequest) =>
      modelControlService.setGroupModels(groupId, input),
  }
  const scheduleHandlers = {
    listSchedules: (query: {
      readonly topicId?: string
      readonly workspaceId?: string
      readonly teamGroupId?: string
      readonly status?: string
      readonly limit?: number
      readonly offset?: number
    }): Promise<readonly ScheduleView[]> =>
      scheduleService.list(query),
    getSchedule: (scheduleId: string): Promise<ScheduleDetailView | undefined> => scheduleService.get(scheduleId),
    createSchedule: (input: CreateScheduleRequest): Promise<ScheduleDetailView> => scheduleService.create(input),
    updateSchedule: (scheduleId: string, input: UpdateScheduleRequest): Promise<ScheduleDetailView> =>
      scheduleService.update(scheduleId, input),
    pauseSchedule: (scheduleId: string): Promise<ScheduleDetailView> => scheduleService.pause(scheduleId),
    resumeSchedule: (scheduleId: string): Promise<ScheduleDetailView> => scheduleService.resume(scheduleId),
    runScheduleNow: (scheduleId: string): Promise<ScheduleDetailView> => scheduleService.runNow(scheduleId),
    listScheduleRuns: (scheduleId: string): Promise<readonly ScheduleRunView[]> => scheduleService.listRuns(scheduleId),
  }
  const eventAccess = createEventStreamAccess({
    entryRoutes: store.conversationEntryRoutes,
    routes: conversationRouteService,
    tasks: store.tasks,
    sessions: store.agentSessions,
    connectors: () => connectorRegistry.connectors,
  })
  const server = new ControlPlaneServer({
    teamLeadGrants: {
      list: query => teamLeadGrantService.list(query),
      create: (input, actorId) => teamLeadGrantService.create(input, actorId),
      revoke: (grantId, _input, actorId) => teamLeadGrantService.revoke(grantId, actorId),
    },
    conversationRoutes: {
      getConversationRoute: async (connectorId, conversationKey) => {
        const route = await conversationRouteService.get(connectorId, conversationKey)
        return route === undefined ? undefined : {
          ...(route.connectorId === undefined ? {} : { connectorId: route.connectorId }),
          conversationKey: route.conversationKey,
          ...(route.topicId === undefined ? {} : { topicId: route.topicId }),
          ...(route.workspaceId === undefined ? {} : { workspaceId: route.workspaceId }),
          activeAgentId: route.activeAgentId,
          ...(route.activeAgentSessionId === undefined ? {} : { activeAgentSessionId: route.activeAgentSessionId }),
          selectedBy: route.selectedBy,
          updatedAt: route.updatedAt,
        }
      },
      putConversationRoute: async (connectorId, conversationKey, input) =>
        await conversationRouteService.switch(connectorId, conversationKey, input),
    },
    socketPath: config.socketPath,
    ...(await readOptionalToken(join(expandHome(config.tokenFile))).then(token => token === undefined ? {} : { token })),
    serverVersion: config.serverVersion,
    eventStreamDefaultTail: 'latest',
    scopedTokens: () => loadScopedConnectorTokens(config.connectorTokensPath),
    eventScopeFor: eventAccess.eventScopeFor,
    eventAuthorization: eventAccess.eventAuthorization,
    eventTopicAuthorization: eventAccess.eventTopicAuthorization,
    eventScopeMetadata: eventAccess.eventScopeMetadata,
    handlers: service,
    topics: topicHandlers,
    secretaryRoutes: {
      getRoutes: () => secretaryRouter.snapshot(),
      updateRoutes: async input => {
        const next = await writeSecretaryRoutesConfig(config.secretaryRoutesPath, input)
        secretaryRouter.replace(next)
        return secretaryRouter.snapshot()
      },
    },
    connectors: {
      getRegistry: () => connectorRegistry,
      updateRegistry: async input => {
        const next = parseConnectorRegistry(input)
        await validateConnectorRegistryBindings(next)
        connectorRegistry = await writeConnectorRegistry(config.connectorsPath, next)
        return connectorRegistry
      },
    },
    conversationEntryRoutes: {
      list: (connectorId?: string) => conversationEntryRouteService.list(connectorId),
      get: (routeId: string) => conversationEntryRouteService.get(routeId),
      upsert: (input: Parameters<ConversationEntryRouteService['upsert']>[0]) => conversationEntryRouteService.upsert(input),
      update: (routeId: string, input: Parameters<ConversationEntryRouteService['update']>[1]) => conversationEntryRouteService.update(routeId, input),
      remove: (routeId: string) => conversationEntryRouteService.delete(routeId),
    },
    userAgentGrants: {
      list: (query: { readonly principalId?: string; readonly agentId?: string }) => userAgentGrantService.list(query),
      get: (grantId: string) => userAgentGrantService.get(grantId),
      create: (input: Parameters<UserAgentGrantService['create']>[0]) => userAgentGrantService.create(input, localActorId),
      update: (grantId: string, input: Parameters<UserAgentGrantService['update']>[1]) => userAgentGrantService.update(grantId, input),
      revoke: (grantId: string, input: { readonly reason?: string }) => userAgentGrantService.revoke(grantId, localActorId, input.reason),
    },
    sharedTopology: {
      get: () => sharedTopologyService.get(),
      crossTeamShare: input => crossTeamShareService.share(input),
      crossTeamRevoke: input => crossTeamShareService.revoke(input),
      apply: input => sharedTopologyApplyService.apply(input),
    },
    sharedWorkspaces: {
      list: () => sharedWorkspaceService.list(),
      get: resourceId => sharedWorkspaceService.get(resourceId),
      create: input => sharedWorkspaceService.create(input),
      delete: (resourceId, options) => sharedWorkspaceService.delete(resourceId, options),
      deletionPlan: resourceId => sharedWorkspaceService.deletionPlan(resourceId),
      detachPolicy: (resourceId, input) => sharedWorkspaceService.detachPolicy(resourceId, input),
      uploadFile: (resourceId, input) => sharedWorkspaceService.uploadFile(resourceId, input),
      bind: (resourceId, agentId, input) => sharedWorkspaceService.bind(resourceId, agentId, input),
      unbind: (resourceId, agentId, options) => sharedWorkspaceService.unbind(resourceId, agentId, options),
      syncTeam: input => agentSharedFolderService.syncTeam(input.teamGroupId, {
        ...(input.rebind === undefined ? {} : { rebind: input.rebind }),
      }),
      sharePersonal: async (resourceId, input) => {
        const current = await sharedWorkspaceService.get(resourceId)
        if (current === undefined) throw new TopicManagementError('not_found', `shared workspace not found: ${resourceId}`)
        if (current.ownerAgentId === undefined) {
          throw new TopicManagementError('conflict', 'only an owner-bound Agent personal shared folder can be shared with this endpoint')
        }
        if (current.id !== personalSharedResourceId(current.ownerAgentId)) {
          throw new TopicManagementError('conflict', `shared workspace ${resourceId} is not an Agent personal shared folder`)
        }
        return await agentSharedFolderService.sharePersonalFolderWithAgent(current.ownerAgentId, input.targetAgentId, {
          rebind: input.rebind ?? true,
        })
      },
    },
    sandboxes: {
      batchLifecycle: input => sandboxBatchLifecycleService.run(input),
      applySettings: (sandboxName, input) => sandboxSettingsService.apply(sandboxName, input),
      migrateNetwork: (sandboxName, input) => sandboxSettingsService.migrate(sandboxName, input),
    },
    workspaces: workspaceRuntime.routeHandlers,
    communications: {
      list: async query => {
        const rows = await communicationService.list({
          limit: query.limit,
          ...(query.offset === undefined ? {} : { offset: query.offset }),
          ...(query.recipientAgentId === undefined ? {} : { recipientAgentId: query.recipientAgentId }),
          ...(query.recipientGroupId === undefined ? {} : { recipientGroupId: query.recipientGroupId }),
          ...(query.taskId === undefined ? {} : { taskId: query.taskId }),
          ...(query.topicId === undefined ? {} : { topicId: query.topicId }),
          ...(query.state === undefined ? {} : { state: query.state as import('@she/core').CommunicationDeliveryState }),
        })
        return rows.map(communicationView)
      },
      get: async id => {
        const message = await communicationService.get(id)
        return message === undefined ? undefined : communicationDetailView(message)
      },
      claim: async input => await communicationService.claim(input.recipientAgentId, input.limit),
      deliver: async id => await communicationService.deliver(id),
      ack: async id => await communicationService.ack(id),
      fail: async (id, input) => await communicationService.fail(id, input),
      retry: async id => await communicationService.retry(id),
      deferredStatus: () => deferredCommunicationWorker.status(),
      deliveryStatus: () => communicationDeliveryStatus(),
      metrics: query => communicationMetrics.snapshot(query),
    },
    agentTasks,
    coordinations: {
      send: input => coordinationService.send(input),
    },
    federation: {
      listLinks: query => federationService.listLinks(query),
      createLink: input => federationService.createLink(input, localActorId),
      updateLink: (linkId, input) => federationService.updateLink(linkId, input, localActorId),
      revokeLink: linkId => federationService.revokeLink(linkId, localActorId),
      send: input => federationService.send(input),
    },
    agentGroups: agentGroupHandlers,
    groupBackups: groupBackupRuntime.handlers,
    workerData: {
      listLeases: () => workerDataLifecycle.list(),
      reapLease: (id: string) => workerDataLifecycle.reapLeaseById(id),
      status: () => workerDataLifecycle.status(),
    },
    schedules: scheduleHandlers,
    proposals: proposalHandlers,
    workTasks: workTaskHandlers,
    approvals: approvalHandlers,
    approvalGrants: approvalGrantHandlers,
    taskExecutionGrants: taskExecutionGrantHandlers,
    eventStore: store.events,
    clock,
    workerStatus,
    runtimeActivity,
    schedulerStatus: () => {
      if (scheduler === undefined) return { enabled: false, leader: false, updatedAt: clock.now() }
      const status = scheduler.status()
      return {
        enabled: status.enabled,
        leader: status.leader,
        ownerId: status.ownerId,
        ...(status.lastTickAt === null ? {} : { lastTickAt: status.lastTickAt }),
        ...(status.lastError === null ? {} : { lastError: status.lastError }),
        updatedAt: status.updatedAt,
      }
    },
    agentStatus,
    artifacts: store.artifacts,
    artifactRoot: workspacePath,
    artifactFilesRoot: config.artifactFilesRoot,
    artifactAuthorization: async (auth, input) => {
      if (auth.kind === 'owner') return true
      let taskId = input.taskId
      if (taskId === undefined && input.artifactId !== undefined) {
        const artifact = await store.artifacts.get(input.artifactId)
        taskId = artifact?.taskId
      }
      if (taskId === undefined) return false
      const task = await store.tasks.get(taskId)
      if (task === undefined) return false
      return await eventAccess.eventAuthorization(auth, {
        ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
        taskId: task.id,
        ...(task.workspaceId === undefined ? {} : { workspaceId: task.workspaceId }),
        ...(task.teamGroupId === undefined ? {} : { teamGroupId: task.teamGroupId }),
        ...(task.agentSessionId === null ? {} : { agentSessionId: task.agentSessionId }),
      })
    },
    attachments: {
      upload: async input => (await attachmentStore.put(input)).ref,
    },
    attachmentMaxBytes: config.attachmentMaxBytes,
    attachmentStatus: () => attachmentStore.status(),
    requestShutdown: () => {
      setTimeout(() => process.kill(process.pid, 'SIGTERM'), 250).unref()
    },
    storeIntegrity: () => store.integrityReport(),
    storeStats: () => store.transactionStats(),
    topicMigrationDryRun: () => topicMigrationDryRun.run(),
    backupStore: () => createFullStateBackup({ config, store, approvalStore, groupBackupRuntime, credentialStore }),
    modelCredentials: async () => await credentialStore.list(),
    modelProxyStatus,
    modelProxyCapabilities: () => modelProxyCapabilities.list(),
    issueModelProxyCapability: async (input) => {
      await assertModelProxyUpstreamResolvable(input.upstreamBaseUrl, modelProxyUpstreamPolicy)
      const issued = modelProxyCapabilities.issue(input)
      return { capability: issued.capability, token: issued.token }
    },
    revokeModelProxyCapability: (capabilityId) => modelProxyCapabilities.revoke(capabilityId),
    rotateModelProxyCapability: (capabilityId) => {
      if (modelProxyCapabilities.get(capabilityId) === undefined) return undefined
      const issued = modelProxyCapabilities.rotate(capabilityId)
      return { capability: issued.capability, token: issued.token }
    },
    rebindModelProxyCapability: async (capabilityId, input) => {
      if (modelProxyCapabilities.get(capabilityId) === undefined) return undefined
      await assertModelProxyUpstreamResolvable(input.upstreamBaseUrl, modelProxyUpstreamPolicy)
      return modelProxyCapabilities.rebind(capabilityId, input)
    },
  })
  const sweepEventRetention = async (): Promise<void> => {
    try {
      if (store.events.pruneOlderThan !== undefined) {
        await store.events.pruneOlderThan(clock.now() - config.eventRetentionMs)
      }
      if (config.eventMaxCount > 0) {
        const bounds = await store.events.bounds()
        if (bounds.count > config.eventMaxCount && bounds.newestSequence !== null) {
          // Keep the newest N observations. Sequence gaps are harmless: this
          // remains a lower bound on the retained window.
          const cutoff = Math.max(1, bounds.newestSequence - config.eventMaxCount + 1)
          await store.events.pruneBefore(cutoff)
        }
      }
    } catch (error) {
      process.stderr.write(`she-control-plane event retention sweep failed: ${error instanceof Error ? error.message : String(error)}\n`)
    }
  }
  await sweepEventRetention()
  const eventRetentionTimer = setInterval(() => { void sweepEventRetention() }, config.eventRetentionSweepMs)
  eventRetentionTimer.unref()
  const sweepAttachments = async (): Promise<void> => {
    try {
      // Attachment refs live on durable tasks; communication attachment refs
      // are derived from task submissions and therefore covered by this set.
      const referencedIds = new Set<string>()
      for (const task of await store.tasks.listAll()) {
        for (const attachment of task.attachments) referencedIds.add(attachment.id)
      }
      const result = await attachmentStore.sweep({ referencedIds })
      if (result.removedExpired > 0 || result.removedOrphans > 0 || result.failed > 0) {
        process.stdout.write(
          `she-control-plane attachment cleanup: expired=${String(result.removedExpired)} orphans=${String(result.removedOrphans)} bytes=${String(result.removedBytes)} failed=${String(result.failed)} files=${String(result.usage.files)} bytesUsed=${String(result.usage.bytes)}\n`,
        )
      }
    } catch (error) {
      process.stderr.write(`she-control-plane attachment cleanup failed: ${error instanceof Error ? error.message : String(error)}\n`)
    }
  }
  await sweepAttachments()
  const attachmentCleanupTimer = setInterval(() => { void sweepAttachments() }, config.attachmentCleanupIntervalMs)
  attachmentCleanupTimer.unref()
  const taskWaitExpiryTimer = setInterval(() => {
    void taskWaitService.expireDue().catch(error => {
      process.stderr.write(`she-control-plane task wait expiry failed: ${error instanceof Error ? error.message : String(error)}\n`)
    })
  }, config.taskWaitPollMs)
  taskWaitExpiryTimer.unref()
  if (config.workerRecoveryIntervalMs > 0) {
    workerRecoveryTimer = setInterval(() => {
      void reconcileRecoveredLeases(false)
    }, config.workerRecoveryIntervalMs)
    workerRecoveryTimer.unref()
  }
  await server.start()
  if (config.approvalExpiryPollMs > 0) {
    approvalExpiryWorker.start()
    process.stdout.write(`she-control-plane approval expiry worker enabled (poll ${config.approvalExpiryPollMs}ms)\n`)
  } else {
    process.stdout.write('she-control-plane approval expiry worker disabled (SHE_APPROVAL_EXPIRY_POLL_MS=0)\n')
  }
  if (config.materializationReconcileMs > 0) {
    void reconcileMaterializations()
    materializationReconcileTimer = setInterval(() => { void reconcileMaterializations() }, config.materializationReconcileMs)
    materializationReconcileTimer.unref()
    process.stdout.write(`she-control-plane materialization reconciler enabled (poll ${config.materializationReconcileMs}ms)\n`)
  } else {
    process.stdout.write('she-control-plane materialization reconciler disabled (SHE_MATERIALIZATION_RECONCILE_MS=0)\n')
  }
  deferredCommunicationWorker.start()
  workerDataLifecycle.start()
  if (scheduler !== undefined) {
    await scheduler.start()
    process.stdout.write(`she-control-plane scheduler enabled (poll ${config.schedulerPollIntervalMs}ms)\n`)
  } else {
    process.stdout.write('she-control-plane scheduler disabled (SHE_SCHEDULER_ENABLED=0)\n')
  }
  process.stdout.write(`she-control-plane listening on ${config.socketPath}\n`)

  const shutdown = async (signal: string) => {
    process.stdout.write(`she-control-plane shutting down (${signal})\n`)
    const timeoutMs = Number.isInteger(config.shutdownTimeoutMs) && config.shutdownTimeoutMs > 0
      ? config.shutdownTimeoutMs
      : 30_000
    const forceExit = setTimeout(() => {
      process.stderr.write(`she-control-plane shutdown exceeded ${String(timeoutMs)}ms; forcing exit\n`)
      process.exit(1)
    }, timeoutMs)
    forceExit.unref()
    try {
      approvalExpiryWorker.stop()
      for (const timer of forceReleaseTimers.values()) clearTimeout(timer)
      forceReleaseTimers.clear()
      clearInterval(eventRetentionTimer)
      clearInterval(attachmentCleanupTimer)
      clearInterval(taskWaitExpiryTimer)
      if (materializationReconcileTimer !== undefined) clearInterval(materializationReconcileTimer)
      if (workerRecoveryTimer !== undefined) clearInterval(workerRecoveryTimer)
      await scheduler?.stop()
      await Promise.allSettled([
        communicationWorker?.stop(),
        deferredCommunicationWorker.stop(),
        worker?.stop(),
      ])
      await workerDataLifecycle.stop()
      await modelProxy?.close()
      modelProxyCapabilities.flush()
      groupBackupRuntime.close()
      await server.close()
      approvalStore.close()
      store.close()
      clearTimeout(forceExit)
      process.exit(0)
    } catch (error) {
      process.stderr.write(`she-control-plane shutdown error: ${error instanceof Error ? error.message : String(error)}\n`)
      clearTimeout(forceExit)
      process.exit(1)
    }
  }
  process.once('SIGINT', () => void shutdown('SIGINT'))
  process.once('SIGTERM', () => void shutdown('SIGTERM'))
}

const isDirect = process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))
if (isDirect) {
  await main()
}

export { main }
