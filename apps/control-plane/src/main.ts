#!/usr/bin/env node
/** Executable entrypoint for the local SHE control-plane daemon. */

import { constants as fsConstants, existsSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { dirname, join, parse } from 'node:path'
import { access, mkdir, readFile, realpath, stat } from 'node:fs/promises'
import { FlatTeamService, ScheduleService, SchedulerLoop, SystemClock, TimeOrderedIdGenerator, TopicManagementError, TopicManagementService, TaskService } from '@she/control'
import { SandboxBrokerClient } from '@she/client'
import type { AgentModelRef, AgentRuntimeStatus, CancelTaskRequest, CreateAgentSessionRequest, CreateConversationBindingRequest, CreateScheduleRequest, CreateTopicRequest, GatewayWorkerHealth, ModelProxyStatusView, RetryTaskRequest, ScheduleDetailView, ScheduleRunView, ScheduleView, SubmitTaskRequest, SubmitTaskResponse, UpdateAgentRegistrationRequest, UpdateScheduleRequest, UpdateTopicRequest, WorkspaceAccessView } from '@she/protocol'
import { OpenCodeAgentAdapter } from '@she/agent-opencode'
import { SqliteStore, pruneBackups } from '@she/store-sqlite'
import { ControlPlaneServer } from './server.js'
import { SheCommandService } from './command-service.js'
import { TopicQueryService, topicBindingView, topicSessionView, topicTaskView } from './topic-query-service.js'
import { AgentRuntimeManager, HOST_OPENCODE_AGENT_ID } from './agent-runtime-manager.js'
import { TeamCoordinationService } from './team-coordination-service.js'
import { resolveTeamModelPolicy } from './team-model-policy.js'
import { TaskSubmissionService } from './task-submission-service.js'
import { TaskLifecycleService } from './task-lifecycle-service.js'
import { TaskCancellationRegistry } from './task-cancellation.js'
import { TeamToolService } from './team-tool-service.js'
import { TaskWorker } from './worker.js'
import { SessionTranscriptService } from './session-transcript-service.js'
import { FileCredentialStore, defaultCredentialRoot } from '@she/credential-store'
import { HostModelProxy, JsonlModelProxyAuditLog, ModelProxyCapabilityManager, ModelProxyPriceTable } from '@she/model-proxy'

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
  readonly workerPollIntervalMs: number
  readonly workerLeaseTtlMs: number
  readonly workerConcurrency: number
  readonly schedulerEnabled: boolean
  readonly schedulerPollIntervalMs: number
  readonly schedulerLeaseTtlMs: number
  readonly slowTransactionMs: number
  readonly backupRetention: number
  readonly modelProxyEnabled: boolean
  readonly modelProxySocketPath: string
  readonly modelProxyCapabilitiesPath: string
  readonly modelProxyAuditPath: string
  readonly modelProxyPriceTablePath: string
  readonly model?: AgentModelRef
}

function expandHome(path: string): string {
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
  const workerPollIntervalMs = Number(env.SHE_WORKER_POLL_MS ?? 1_000)
  const workerLeaseTtlMs = Number(env.SHE_WORKER_LEASE_TTL_MS ?? 5 * 60_000)
  const workerConcurrency = Number(env.SHE_WORKER_CONCURRENCY ?? 2)
  const schedulerPollIntervalMs = Number(env.SHE_SCHEDULER_POLL_MS ?? 5_000)
  const schedulerLeaseTtlMs = Number(env.SHE_SCHEDULER_LEASE_TTL_MS ?? 30_000)
  const slowTransactionMs = Number(env.SHE_SLOW_TRANSACTION_MS ?? 1_000)
  const backupRetention = Number(env.SHE_BACKUP_RETENTION ?? 10)
  const providerId = env.SHE_AGENT_MODEL_PROVIDER?.trim()
  const modelId = env.SHE_AGENT_MODEL_ID?.trim()
  const variant = env.SHE_AGENT_MODEL_VARIANT?.trim()
  const effort = env.SHE_AGENT_MODEL_EFFORT?.trim()
  return {
    socketPath: env.SHE_CONTROL_SOCKET?.trim() || join(runtimeDir, 'control.sock'),
    databasePath: env.SHE_DB_PATH?.trim() || join(stateHome, 'she.db'),
    tokenFile,
    serverVersion: env.SHE_VERSION?.trim() || '0.1.0',
    workerEnabled: env.SHE_WORKER_ENABLED === '1',
    opencodeUrl: env.SHE_OPENCODE_URL?.trim() || 'http://127.0.0.1:49375',
    opencodeUsername: env.SHE_OPENCODE_USERNAME?.trim() || 'opencode',
    opencodePasswordFile: env.SHE_OPENCODE_PASSWORD_FILE?.trim() || join(configHome, 'opencode', 'service.json'),
    brokerSocketPath: env.SHE_BROKER_SOCKET?.trim() || join(runtimeDir, 'broker.sock'),
    brokerTokenFile: env.SHE_BROKER_TOKEN_FILE?.trim() || join(configHome, 'broker-token'),
    workspacePath: env.SHE_WORKSPACE_PATH?.trim()
      || join(env.SHE_WORKSPACE_ROOT?.trim() || join(sheHome, 'workspaces'), 'default'),
    workerPollIntervalMs: Number.isInteger(workerPollIntervalMs) && workerPollIntervalMs > 0 ? workerPollIntervalMs : 1_000,
    workerLeaseTtlMs: Number.isInteger(workerLeaseTtlMs) && workerLeaseTtlMs > 0 ? workerLeaseTtlMs : 5 * 60_000,
    workerConcurrency: Number.isInteger(workerConcurrency) && workerConcurrency > 0 && workerConcurrency <= 32 ? workerConcurrency : 2,
    schedulerEnabled: env.SHE_SCHEDULER_ENABLED !== '0',
    schedulerPollIntervalMs: Number.isInteger(schedulerPollIntervalMs) && schedulerPollIntervalMs > 0 ? schedulerPollIntervalMs : 5_000,
    schedulerLeaseTtlMs: Number.isInteger(schedulerLeaseTtlMs) && schedulerLeaseTtlMs >= 1_000 ? schedulerLeaseTtlMs : 30_000,
    slowTransactionMs: Number.isInteger(slowTransactionMs) && slowTransactionMs >= 0 ? slowTransactionMs : 1_000,
    backupRetention: Number.isInteger(backupRetention) && backupRetention >= 1 ? backupRetention : 10,
    modelProxyEnabled: env.SHE_MODEL_PROXY_ENABLED !== '0',
    modelProxySocketPath: env.SHE_MODEL_PROXY_SOCKET?.trim() || join(runtimeDir, 'model-proxy.sock'),
    modelProxyCapabilitiesPath: env.SHE_MODEL_PROXY_CAPABILITIES?.trim() || join(stateHome, 'model-proxy', 'capabilities.json'),
    modelProxyAuditPath: env.SHE_MODEL_PROXY_AUDIT?.trim() || join(stateHome, 'model-proxy', 'audit.jsonl'),
    modelProxyPriceTablePath: env.SHE_MODEL_PROXY_PRICES?.trim() || join(stateHome, 'model-proxy', 'prices.json'),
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

async function readOptionalToken(path: string): Promise<string | undefined> {
  try {
    const value = (await readFile(path, 'utf8')).trim()
    return value === '' ? undefined : value
  } catch {
    return undefined
  }
}

async function readOpenCodeCredential(path: string): Promise<string> {
  const text = await readFile(path, 'utf8')
  const parsed = JSON.parse(text) as { password?: unknown }
  if (typeof parsed.password !== 'string' || parsed.password === '') {
    throw new Error(`OpenCode credential file has no password: ${path}`)
  }
  return parsed.password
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
  const service = new SheCommandService({
    commands,
    tasks: store.tasks,
    events: store.events,
    clock,
  })
  let worker: TaskWorker | undefined
  let agent: OpenCodeAgentAdapter | undefined
  let workerDisabledError: string | undefined
  const workspacePath = join(expandHome(config.workspacePath))
  const brokerToken = await readOptionalToken(join(expandHome(config.brokerTokenFile)))
  const brokerClient = new SandboxBrokerClient({
    socketPath: join(expandHome(config.brokerSocketPath)),
    ...(brokerToken === undefined ? {} : { token: brokerToken }),
    timeoutMs: 15_000,
  })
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
  const modelProxyCapabilities = new ModelProxyCapabilityManager({
    filePath: config.modelProxyCapabilitiesPath,
    priceTable: modelProxyPriceTable,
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
  const flatTeam = new FlatTeamService({
    clock,
    ids,
    teams: store.teams,
    topics: store.topics,
    events: store.events,
    getAgent: async agentId => {
      const agent = await agentRuntime.get(agentId)
      if (agent === undefined) return undefined
      return {
        id: agent.id,
        displayName: agent.displayName,
        enabled: agent.enabled,
        health: agent.health,
        capabilities: agent.capabilities,
      }
    },
    unitOfWork: store,
  })
  if (config.workerEnabled) {
    try {
      const credential = await readOpenCodeCredential(join(expandHome(config.opencodePasswordFile)))
      await mkdir(workspacePath, { recursive: true, mode: 0o700 })
      agent = new OpenCodeAgentAdapter({
        baseUrl: config.opencodeUrl,
        username: config.opencodeUsername,
        credential,
      })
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
          unitOfWork: store,
        },
        resolveAgent: async (task, topic) => {
          const resolved = await agentRuntime.resolve(task.agentId)
          if (task.agentId === undefined || topic.teamId === undefined) return resolved
          const member = await store.teams.getMember(topic.teamId, task.agentId)
          const selected = resolveTeamModelPolicy({
            agentId: task.agentId,
            ...(resolved.model === undefined ? {} : { resolvedModel: resolved.model }),
            ...(member?.modelPolicy === undefined ? {} : { policy: member.modelPolicy }),
          })
          return {
            ...resolved,
            ...(selected.model === undefined ? {} : { model: selected.model }),
            ...(selected.maxCreditsPerTask === undefined ? {} : { maxCreditsPerTask: selected.maxCreditsPerTask }),
          }
        },
        workspacePath,
        pollIntervalMs: config.workerPollIntervalMs,
        leaseTtlMs: config.workerLeaseTtlMs,
        concurrency: config.workerConcurrency,
        cancellations: taskCancellations,
        ...(config.model === undefined ? {} : { model: config.model }),
      })
    } catch (error) {
      workerDisabledError = error instanceof Error ? error.message : String(error)
      process.stderr.write(`she-control-plane worker disabled: ${workerDisabledError}\n`)
    }
  } else {
    process.stdout.write('she-control-plane worker disabled (SHE_WORKER_ENABLED != 1)\n')
  }
  const workerStatus = (): GatewayWorkerHealth => worker?.status() ?? {
    enabled: config.workerEnabled,
    state: config.workerEnabled ? 'error' : 'disabled',
    ...(workerDisabledError === undefined ? {} : { lastError: workerDisabledError }),
    updatedAt: Date.now(),
  }
  const agentStatus = async (): Promise<AgentRuntimeStatus> => {
    const health = agent === undefined
      ? {
          adapterId: 'opencode',
          ok: false,
          detail: config.workerEnabled
            ? (workerDisabledError ?? 'OpenCode adapter is not configured')
            : 'worker disabled (SHE_WORKER_ENABLED != 1)',
          checkedAt: Date.now(),
        }
      : await agent.health()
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
  const topicQuery = new TopicQueryService({
    topics: store.topics,
    tasks: store.tasks,
    bindings: store.conversationBindings,
    sessions: store.agentSessions,
    topicSessionPreferences: store.topicSessionPreferences,
  })
  const sessionTranscript = new SessionTranscriptService({
    sessions: store.agentSessions,
    tasks: store.tasks,
    events: store.events,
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
  })
  const taskSubmission = new TaskSubmissionService({
    commands,
    topics: store.topics,
    tasks: store.tasks,
    sessions: store.agentSessions,
    preferences: store.topicSessionPreferences,
    topicManagement,
    getAgent: agentId => agentRuntime.get(agentId),
    getTeamMember: async (teamId, agentId) => {
      const member = await store.teams.getMember(teamId, agentId)
      return member === undefined ? undefined : { canExecute: member.capabilities.canExecute }
    },
    now: () => clock.now(),
    unitOfWork: store,
  })
  const teamCoordination = new TeamCoordinationService({
    topics: store.topics,
    teams: store.teams,
    tasks: store.tasks,
    taskSubmission,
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
    cancelRunningTask: (taskId: string, reason: string) => { taskCancellations.cancel(taskId, reason) },
    unitOfWork: store,
  })
  const teamTools = new TeamToolService({
    clock,
    ids,
    teams: store.teams,
    topics: store.topics,
    tasks: store.tasks,
    events: store.events,
    getAgent: agentId => agentRuntime.get(agentId),
    taskSubmission,
    taskLifecycle,
    wakeAgent: input => teamCoordination.wakeForMessage(input),
    unitOfWork: store,
  })
  agentRuntime.setHostToolHandler(teamTools)
  worker?.setTaskSettledHandler(async result => {
    await teamCoordination.injectChildResult(result.task)
  })
  if (worker !== undefined) {
    let reconciliationRunning = false
    const reconcileTeamChildResults = async (): Promise<void> => {
      if (reconciliationRunning) return
      reconciliationRunning = true
      try {
        const result = await teamCoordination.reconcileChildResults()
        if (result.queued > 0) {
          process.stdout.write(`team coordination recovered ${String(result.queued)} child-result wake task(s)\n`)
        }
      } catch (error) {
        process.stderr.write(`team coordination reconciliation failed: ${error instanceof Error ? error.message : String(error)}\n`)
      } finally {
        reconciliationRunning = false
      }
    }
    void reconcileTeamChildResults()
    const configuredInterval = Number(process.env.SHE_TEAM_RECONCILE_INTERVAL_MS ?? '60000')
    if (Number.isFinite(configuredInterval) && configuredInterval > 0) {
      const timer = setInterval(() => { void reconcileTeamChildResults() }, configuredInterval)
      timer.unref()
    }
  }
  if (worker !== undefined) {
    worker.start()
    process.stdout.write(`she-control-plane worker enabled -> ${config.opencodeUrl}\n`)
  }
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
      let createdTopicId = ''
      // Topic creation and team binding share one outer transaction. If the team
      // or lead is invalid, the topic is rolled back instead of being orphaned.
      await store.run(async () => {
        const { teamId, ...topicInput } = input
        const topic = await topicManagement.createTopic(topicInput)
        createdTopicId = topic.id
        if (teamId !== undefined) {
          await flatTeam.assignTopicTeam(topic.id, {
            teamId,
            ...(input.defaultAgentId === undefined ? {} : { activeAgentId: input.defaultAgentId }),
          })
        }
      })
      return await requireTopicView(createdTopicId)
    },
    updateTopic: async (topicId: string, input: UpdateTopicRequest) => {
      await store.run(async () => {
        const current = await store.topics.get(topicId)
        if (current?.teamId !== undefined && input.defaultAgentId !== undefined) {
          const nextAgentId = input.defaultAgentId?.trim() ?? ''
          if (nextAgentId === '') {
            throw new TopicManagementError('conflict', 'team-bound topics must use the active-agent endpoint to switch leads')
          }
          if (nextAgentId !== current.defaultAgentId) {
            await flatTeam.setActiveAgent(topicId, { agentId: nextAgentId })
          }
          const { defaultAgentId: _defaultAgentId, ...rest } = input
          if (Object.values(rest).some(value => value !== undefined)) {
            await topicManagement.updateTopic(topicId, rest)
          }
        } else {
          await topicManagement.updateTopic(topicId, input)
        }
      })
      return await requireTopicView(topicId)
    },
    archiveTopic: async (topicId: string) => {
      const topic = await topicManagement.archiveTopic(topicId)
      return await requireTopicView(topic.id)
    },
    createBinding: async (topicId: string, input: CreateConversationBindingRequest) =>
      topicBindingView(await topicManagement.createBinding(topicId, input)),
    unbind: async (bindingId: string) => topicBindingView(await topicManagement.unbind(bindingId)),
    createSession: async (topicId: string, input: CreateAgentSessionRequest) =>
      topicSessionView(await topicManagement.createSession(topicId, input)),
    resumeSession: async (sessionId: string) => topicSessionView(await topicManagement.resumeSession(sessionId)),
    closeSession: async (sessionId: string) => topicSessionView(await topicManagement.closeSession(sessionId)),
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
    listTasks: (query: { readonly topicId?: string; readonly status?: string; readonly limit?: number; readonly offset?: number }) => taskLifecycle.list(query),
    getTask: (taskId: string) => taskLifecycle.get(taskId),
    cancelTask: (taskId: string, input: CancelTaskRequest) => taskLifecycle.cancel(taskId, input),
    retryTask: (taskId: string, input: RetryTaskRequest) => taskLifecycle.retry(taskId, input),
    submitTask: (input: SubmitTaskRequest): Promise<SubmitTaskResponse> => taskSubmission.submit(input),
    listSessions: async (query: { readonly topicId?: string; readonly agentId?: string; readonly conversationKey?: string }) => {
      const topicId = query.topicId ?? (query.conversationKey === undefined
        ? undefined
        : (await store.topics.findActiveByConversation(query.conversationKey))?.id)
      let sessions = topicId === undefined
        ? query.agentId === undefined
          ? await store.agentSessions.listAll()
          : await store.agentSessions.listByAgent(query.agentId)
        : await store.agentSessions.listByTopic(topicId)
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
            topicId: session.topicId,
            agentSessionId: session.id,
            interactionId,
          },
        }])
      }
      return { replied: true as const }
    },
  }
  const teamHandlers = {
    listTeams: async () => {
      const teams = await flatTeam.listTeams()
      const views = await Promise.all(teams.map(team => flatTeam.getTeamView(team.id)))
      return views.filter((view): view is NonNullable<typeof view> => view !== undefined)
    },
    getTeam: (teamId: string) => flatTeam.getTeamView(teamId),
    listMembers: (teamId: string) => flatTeam.listMemberViews(teamId),
    createTeam: async (input: { readonly name: string }) => {
      const team = await flatTeam.createTeam(input)
      return (await flatTeam.getTeamView(team.id))!
    },
    addMember: async (teamId: string, input: import('@she/protocol').AddTeamMemberRequest) => {
      await flatTeam.addMember(teamId, input)
      return (await flatTeam.getTeamView(teamId))!
    },
    updateMember: async (teamId: string, agentId: string, input: import('@she/protocol').UpdateTeamMemberRequest) => {
      await flatTeam.updateMember(teamId, agentId, input)
      return (await flatTeam.getTeamView(teamId))!
    },
    removeMember: async (teamId: string, agentId: string) => {
      await flatTeam.removeMember(teamId, agentId)
      return (await flatTeam.getTeamView(teamId))!
    },
    listLeaders: async (teamId: string) => {
      const team = await flatTeam.getTeamView(teamId)
      if (team === undefined) return undefined
      const candidates: import('@she/protocol').TeamLeaderCandidateView[] = []
      for (const member of team.members) {
        if (!member.capabilities.canExecute) continue
        const agent = await agentRuntime.get(member.agentId)
        if (agent === undefined || !agent.enabled) continue
        candidates.push({ ...member, agent })
      }
      return candidates
    },
    assignTopicTeam: async (topicId: string, input: import('@she/protocol').AssignTopicTeamRequest) => {
      const result = await flatTeam.assignTopicTeam(topicId, input)
      return { topicId, ...result }
    },
    setActiveAgent: async (topicId: string, input: import('@she/protocol').SetActiveAgentRequest) => {
      const result = await flatTeam.setActiveAgent(topicId, input)
      return { topicId, ...result }
    },
    getActiveAgent: (topicId: string) => flatTeam.getTopicActiveAgent(topicId),
  }
  const scheduleHandlers = {
    listSchedules: (query: { readonly topicId?: string; readonly status?: string; readonly limit?: number; readonly offset?: number }): Promise<readonly ScheduleView[]> =>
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
  const server = new ControlPlaneServer({
    socketPath: config.socketPath,
    ...(await readOptionalToken(join(expandHome(config.tokenFile))).then(token => token === undefined ? {} : { token })),
    serverVersion: config.serverVersion,
    handlers: service,
    topics: topicHandlers,
    teams: teamHandlers,
    agentTasks,
    schedules: scheduleHandlers,
    eventStore: store.events,
    clock,
    workerStatus,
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
    requestShutdown: () => {
      setTimeout(() => process.kill(process.pid, 'SIGTERM'), 250).unref()
    },
    storeIntegrity: () => store.integrityReport(),
    storeStats: () => store.transactionStats(),
    backupStore: async () => {
      const backupDir = join(dirname(config.databasePath), 'backups')
      const result = await store.backupTo(join(backupDir, `she-${new Date().toISOString().replace(/[:.]/g, '-')}.db`))
      await pruneBackups(backupDir, config.backupRetention)
      return result
    },
    modelCredentials: async () => await credentialStore.list(),
    modelProxyStatus,
    modelProxyCapabilities: () => modelProxyCapabilities.list(),
    issueModelProxyCapability: (input) => {
      const issued = modelProxyCapabilities.issue(input)
      return { capability: issued.capability, token: issued.token }
    },
    revokeModelProxyCapability: (capabilityId) => modelProxyCapabilities.revoke(capabilityId),
    rotateModelProxyCapability: (capabilityId) => {
      if (modelProxyCapabilities.get(capabilityId) === undefined) return undefined
      const issued = modelProxyCapabilities.rotate(capabilityId)
      return { capability: issued.capability, token: issued.token }
    },
    rebindModelProxyCapability: (capabilityId, input) => {
      if (modelProxyCapabilities.get(capabilityId) === undefined) return undefined
      return modelProxyCapabilities.rebind(capabilityId, input)
    },
  })
  await server.start()
  if (scheduler !== undefined) {
    await scheduler.start()
    process.stdout.write(`she-control-plane scheduler enabled (poll ${config.schedulerPollIntervalMs}ms)\n`)
  } else {
    process.stdout.write('she-control-plane scheduler disabled (SHE_SCHEDULER_ENABLED=0)\n')
  }
  process.stdout.write(`she-control-plane listening on ${config.socketPath}\n`)

  const shutdown = async (signal: string) => {
    process.stdout.write(`she-control-plane shutting down (${signal})\n`)
    await scheduler?.stop()
    await worker?.stop()
    await modelProxy?.close()
    await server.close()
    store.close()
    process.exit(0)
  }
  process.once('SIGINT', () => void shutdown('SIGINT'))
  process.once('SIGTERM', () => void shutdown('SIGTERM'))
}

const isDirect = process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))
if (isDirect) {
  await main()
}

export { main }
