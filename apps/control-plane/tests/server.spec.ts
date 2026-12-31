import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { InMemoryArtifactRepository, InMemoryEventStore } from '@she/control'
import { SheClient, SheClientError } from '@she/client'
import type { SheDomainEvent, StoredEvent } from '@she/core'
import {
  GATEWAY_PROTOCOL_VERSION,
  APPROVAL_WIRE_FIXTURES,
  GATEWAY_V1_FIXTURES,
  makeCapabilitySet,
  type GatewayCommandInvocation,
  type GatewayInteractionResponse,
  type GatewayMessageEvent,
  type AgentRuntimeStatus,
  type CreateAgentSessionRequest,
  type CreateConversationBindingRequest,
  type CreateTopicRequest,
  type SubmitTaskRequest,
  type UpdateTopicRequest,
} from '@she/protocol'
import { AttachmentStore, ControlPlaneServer, attachmentConnectorScope, mapDomainEventToGateway, type EventAuthorizationInput, type TopicQueryHandlers } from '@she/control-plane'

const cleanup: (() => Promise<void>)[] = []

function domainTaskEvent(eventId: string, sequence: number): SheDomainEvent {
  return {
    eventId,
    aggregateType: 'task',
    aggregateId: `task-${sequence}`,
    type: 'task.enqueued',
    occurredAt: 1_700_000_000_000 + sequence,
    payload: {
      taskId: `task-${sequence}`,
      topicId: 'topic-1',
      seq: sequence,
      priority: 'interactive',
      queuePosition: sequence,
    },
  }
}

async function harness(options: {
  readonly scopedTokens?: readonly { readonly connectorId: string; readonly tokenHash: string; readonly principalId?: string }[]
  readonly artifactAuthorization?: (auth: { readonly kind: 'owner' | 'connector'; readonly connectorId?: string; readonly principalId?: string }, input: { readonly taskId?: string; readonly artifactId?: string }) => Promise<boolean> | boolean
  readonly eventAuthorization?: (auth: { readonly kind: 'owner' | 'connector'; readonly connectorId?: string; readonly principalId?: string }, input: EventAuthorizationInput) => Promise<boolean> | boolean
} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'she-server-'))
  const socketPath = join(dir, 'control.sock')
  const eventStore = new InMemoryEventStore()
  const scheduleListQueries: unknown[] = []
  let shutdownCalls = 0
  const artifacts = new InMemoryArtifactRepository()
  const attachmentStore = new AttachmentStore({ root: join(dir, 'attachments'), maxBytes: 1024 * 1024 })
  const artifactRoot = join(dir, 'workspace')
  const artifactFilesRoot = join(dir, 'artifact-files')
  await mkdir(join(artifactRoot, '.she', 'reports'), { recursive: true })
  await mkdir(artifactFilesRoot, { recursive: true })
  const reportBytes = Buffer.from('# SHE report\n\ncompleted\n', 'utf8')
  await writeFile(join(artifactRoot, '.she', 'reports', 'task-1.md'), reportBytes)
  await artifacts.save({
    id: 'artifact-1',
    taskId: 'task-1',
    kind: 'report',
    fileName: 'task-1.md',
    bytes: reportBytes.byteLength,
    sha256: 'a'.repeat(64),
    storageRef: '.she/reports/task-1.md',
    createdAt: 1_700_000_000_000,
  })
  const command = GATEWAY_V1_FIXTURES.commandRequest.command as GatewayCommandInvocation
  const handlers = {
    async command(input: GatewayCommandInvocation) {
      expect(input.requestId).toBe(command.requestId)
      return GATEWAY_V1_FIXTURES.commandResult
    },
    async message(input: GatewayMessageEvent, auth?: Parameters<typeof attachmentConnectorScope>[0]) {
      if (input.attachments !== undefined && input.attachments.length > 0) {
        const scope = attachmentConnectorScope(auth)
        await attachmentStore.resolveRefs(input.attachments, scope === undefined ? {} : { connectorId: scope })
      }
      return { accepted: true, requestId: input.requestId, taskId: 'task-message-1', topicId: 'topic-message-1' }
    },
    async interaction(input: GatewayInteractionResponse) {
      return { accepted: true, interactionId: input.interactionId }
    },
    async snapshot() {
      return GATEWAY_V1_FIXTURES.snapshot
    },
  }
  const agentStatus: AgentRuntimeStatus = {
    configured: true,
    adapterId: 'opencode',
    displayName: 'OpenCode',
    url: 'http://127.0.0.1:49375',
    username: 'opencode',
    credentialFile: '/home/test/.config/opencode/service.json',
    health: { adapterId: 'opencode', ok: true, version: '2.0.0', checkedAt: 1_700_000_000_000 },
    workspace: {
      key: 'worker-default',
      path: '/home/test/workspace',
      realPath: '/home/test/workspace',
      source: 'SHE_WORKSPACE_PATH',
      exists: true,
      isDirectory: true,
      readable: true,
      writable: true,
      executable: true,
      readOnly: false,
      leafAuthorized: true,
      warnings: [],
    },
  }
  const topicSummary = {
    id: 'topic-1',
    title: 'Topic 1',
    status: 'active' as const,
    counts: { agents: 1, sessions: 1, tasks: 1, runningTasks: 0 },
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    lastActiveAt: 1_700_000_000_000,
  }
  const topicDetail = {
    ...topicSummary,
    bindings: [{
      id: 'binding-1', topicId: 'topic-1', conversationKey: 'feishu:chat-1', channel: 'feishu',
      active: true, createdAt: 1_700_000_000_000, lastSeenAt: 1_700_000_000_000,
    }],
    sessions: [{
      id: 'session-1', topicId: 'topic-1', agentId: 'opencode', adapterId: 'opencode',
      workspaceKey: 'default', state: 'idle' as const, createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000,
    }],
    tasks: [GATEWAY_V1_FIXTURES.snapshot.tasks[0]],
  }
  const topics: TopicQueryHandlers = {
    async listTopics() { return [topicSummary] },
    async getTopic(topicId: string) { return topicId === 'topic-1' || topicId === 'topic-created' ? topicDetail : undefined },
    async listBindings(topicId: string) { return topicId === 'topic-1' ? topicDetail.bindings : [] },
    async listSessions(topicId: string) { return topicId === 'topic-1' ? topicDetail.sessions : [] },
    async createTopic(input: CreateTopicRequest) {
      return { ...topicDetail, id: 'topic-created', title: input.title }
    },
    async updateTopic(topicId: string, input: UpdateTopicRequest) {
      return { ...topicDetail, id: topicId, ...(input.title === undefined ? {} : { title: input.title }) }
    },
    async archiveTopic(topicId: string) {
      return { ...topicDetail, id: topicId, status: 'archived' as const }
    },
    async createBinding(topicId: string, input: CreateConversationBindingRequest) {
      return {
        id: 'binding-new', topicId, conversationKey: input.conversationKey, channel: input.channel ?? 'unknown',
        active: true, createdAt: 1_700_000_000_000, lastSeenAt: 1_700_000_000_000,
      }
    },
    async unbind(bindingId: string) {
      return {
        id: bindingId, topicId: 'topic-1', conversationKey: 'feishu:chat-1', channel: 'feishu',
        active: false, createdAt: 1_700_000_000_000, lastSeenAt: 1_700_000_000_000,
      }
    },
    async createSession(topicId: string, input: CreateAgentSessionRequest) {
      return {
        id: 'session-new', topicId, agentId: input.agentId, adapterId: input.adapterId ?? input.agentId,
        ...(input.sandboxName === undefined ? {} : { sandboxName: input.sandboxName }),
        workspaceKey: input.workspaceKey ?? 'default', state: input.state ?? 'idle' as const,
        createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000,
      }
    },
    async resumeSession(sessionId: string) {
      return { ...topicDetail.sessions[0]!, id: sessionId, state: 'idle' as const }
    },
    async closeSession(sessionId: string) {
      return { ...topicDetail.sessions[0]!, id: sessionId, state: 'closed' as const }
    },
    async selectSessionModel(sessionId: string, model: import('@she/protocol').AgentModelRef) {
      return {
        ...topicDetail.sessions[0]!, id: sessionId,
        metadata: { modelProvider: model.providerId, modelId: model.modelId },
      }
    },
    async clearTopicHistory(topicId: string) {
      return {
        topicId,
        clearedAt: 1_700_000_000_000,
        sessions: topicDetail.sessions.map(session => ({ ...session, historyClearedAt: 1_700_000_000_000 })),
      }
    },
  }
  let teamLeadGrant = {
    id: 'lead-1',
    schema: 1 as const,
    scope: { kind: 'team' as const, teamGroupId: 'team-1' },
    leaderAgentId: 'sandbox:sbx-1:opencode',
    permissions: ['team.delegate_task' as const],
    maxDelegationDepth: 1,
    maxFanout: 3,
    createdBy: 'owner',
    createdAt: 1_700_000_000_000,
  }
  let conversationRoute = {
    connectorId: 'feishu-owner',
    conversationKey: 'feishu:chat-1',
    topicId: 'topic-1',
    activeAgentId: 'sandbox:sbx-1:opencode',
    activeAgentSessionId: 'session-1',
    selectedBy: { kind: 'user' as const, id: 'owner' },
    updatedAt: 1_700_000_000_000,
  }
  const server = new ControlPlaneServer({
    socketPath,
    token: 'test-token',
    serverVersion: '0.1.0',
    ...(options.scopedTokens === undefined ? {} : { scopedTokens: options.scopedTokens }),
    capabilities: makeCapabilitySet(['text.inbound', 'text.outbound']),
    handlers,
    topics,
    teamLeadGrants: {
      async list(query) {
        return query.teamGroupId === 'team-1' || query.rootTaskId === undefined ? [teamLeadGrant] : []
      },
      async create(input, actorId) {
        teamLeadGrant = {
          ...teamLeadGrant,
          id: 'lead-created',
          scope: input.scope,
          leaderAgentId: input.leaderAgentId,
          permissions: input.permissions ?? teamLeadGrant.permissions,
          createdBy: actorId,
        }
        return teamLeadGrant
      },
      async revoke(grantId) {
        teamLeadGrant = { ...teamLeadGrant, id: grantId, revokedAt: 1_700_000_000_100 }
        return teamLeadGrant
      },
    },
    conversationRoutes: {
      async getConversationRoute(connectorId, conversationKey) {
        return connectorId === conversationRoute.connectorId && conversationKey === conversationRoute.conversationKey
          ? conversationRoute
          : undefined
      },
      async putConversationRoute(connectorId, conversationKey, input) {
        conversationRoute = {
          ...conversationRoute,
          ...(connectorId === undefined ? {} : { connectorId }),
          conversationKey,
          ...(input.topicId === undefined ? {} : { topicId: input.topicId }),
          activeAgentId: input.agentId,
          ...(input.agentSessionId === null || input.agentSessionId === undefined
            ? {}
            : { activeAgentSessionId: input.agentSessionId }),
          selectedBy: input.selectedBy ?? { kind: 'user' as const },
          updatedAt: 1_700_000_000_100,
        }
        return conversationRoute
      },
    },
    agentTasks: {
      async listAgents() {
        return [{
          id: 'sandbox:sbx-1:opencode', displayName: 'sbx-1 · OpenCode', kind: 'opencode', adapterId: 'opencode',
          runtime: 'sandbox' as const, endpoint: 'http://127.0.0.1:49123', sandboxName: 'sbx-1', workspaceKey: 'workspace',
          health: 'healthy' as const, enabled: true, version: '2.4.2', capabilities: ['agent.prompt'], lastCheckedAt: 1_700_000_000_000,
        }]
      },
      async updateAgent(agentId: string, input: import('@she/protocol').UpdateAgentRegistrationRequest) {
        return {
          id: agentId, displayName: 'Renamed Agent', kind: 'opencode', adapterId: 'opencode', runtime: 'sandbox' as const,
          sandboxName: 'sbx-1', workspaceKey: 'workspace', health: 'healthy' as const, enabled: false,
          capabilities: ['agent.prompt'], lastCheckedAt: 1_700_000_000_000,
          ...(input.model === undefined || input.model === null ? {} : { model: input.model }),
        }
      },
      async refreshAgentHealth() {
        return {
          id: 'sandbox:sbx-1:opencode', displayName: 'sbx-1 · OpenCode', kind: 'opencode', adapterId: 'opencode', runtime: 'sandbox' as const,
          sandboxName: 'sbx-1', workspaceKey: 'workspace', health: 'healthy' as const, enabled: true,
          capabilities: ['agent.prompt'], lastCheckedAt: 1_700_000_000_000,
        }
      },
      async getAgentDiagnostics() {
        return {
          agent: {
            id: 'sandbox:sbx-1:opencode', displayName: 'sbx-1 · OpenCode', kind: 'opencode', adapterId: 'opencode', runtime: 'sandbox' as const,
            sandboxName: 'sbx-1', workspaceKey: 'workspace', health: 'healthy' as const, enabled: true,
            capabilities: ['agent.prompt'], lastCheckedAt: 1_700_000_000_000,
          },
          credentialAvailable: true,
          models: [{ providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash', name: 'DeepSeek', variants: ['high'] }],
          checks: [{ id: 'endpoint', status: 'ok' as const, label: 'OpenCode endpoint is reachable' }],
          checkedAt: 1_700_000_000_000,
        }
      },
      async getAgentModels(agentId: string) {
        return {
          agentId,
          current: { providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash' },
          models: [{ providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash' }],
          supportsLiveSwitch: false,
          checkedAt: 1_700_000_000_000,
        }
      },
      async setAgentModel(agentId: string, input: import('@she/protocol').SetAgentModelRequest) {
        return {
          agentId,
          ...(input.model === null ? {} : { current: input.model }),
          models: [{ providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash' }],
          supportsLiveSwitch: false,
          checkedAt: 1_700_000_000_001,
        }
      },
      async getAgentWork(agentId: string) {
        return {
          agentId,
          configuredConcurrency: 4,
          effectiveConcurrency: 4,
          running: [],
          queued: [{
            taskId: 'task-queued', topicId: 'topic-1', status: 'queued', agentId,
            title: 'queued task', queuePosition: 1, createdAt: 1_700_000_000_000,
          }],
          recent: [],
          updatedAt: 1_700_000_000_000,
        }
      },
      async listAgentTasks(agentId: string) {
        return [{ ...GATEWAY_V1_FIXTURES.snapshot.tasks[0]!, agentId }]
      },
      async listTasks() {
        return [GATEWAY_V1_FIXTURES.snapshot.tasks[0]!]
      },
      async getTask(taskId: string) {
        if (taskId === 'task-missing') return undefined
        return {
          task: { ...GATEWAY_V1_FIXTURES.snapshot.tasks[0]!, taskId },
          topic: { id: 'topic-1', title: 'Topic 1', status: 'active' as const },
          session: topicDetail.sessions[0]!,
          lease: null,
          artifacts: [],
          events: [{ eventId: 'event-1', sequence: 1, cursor: 'evt:1', type: 'task.enqueued', occurredAt: 1_700_000_000_000, payload: { taskId } }],
        }
      },
      async waitTask(taskId: string, options: { readonly timeoutMs: number }) {
        expect(options.timeoutMs).toBeGreaterThan(0)
        return {
          task: { ...GATEWAY_V1_FIXTURES.snapshot.tasks[0]!, taskId, status: 'succeeded', error: undefined },
          terminal: true,
          timedOut: false,
          replyText: `reply:${taskId}`,
          replyTruncated: false,
        }
      },
      async cancelTask(taskId: string) {
        return {
          task: { ...GATEWAY_V1_FIXTURES.snapshot.tasks[0]!, taskId, status: 'cancelled' },
          topic: { id: 'topic-1', title: 'Topic 1', status: 'active' as const },
          session: topicDetail.sessions[0]!, lease: null, artifacts: [], events: [],
        }
      },
      async retryTask(taskId: string) {
        return {
          task: { ...GATEWAY_V1_FIXTURES.snapshot.tasks[0]!, taskId: 'task-retried', agentId: 'sandbox:sbx-1:opencode' },
          topicId: 'topic-1', agentSessionId: 'session-new', sessionMode: 'new' as const, deduplicated: false,
        }
      },
      async submitTask(input: SubmitTaskRequest) {
        return {
          task: { ...GATEWAY_V1_FIXTURES.snapshot.tasks[0]!, taskId: 'task-submitted', agentId: input.agentId },
          topicId: 'topic-1', agentSessionId: 'session-new', sessionMode: input.sessionMode ?? 'new', deduplicated: false,
        }
      },
      async listSessions() { return topicDetail.sessions },
      async getSessionTranscript(sessionId: string) {
        return {
          session: { ...topicDetail.sessions[0]!, id: sessionId },
          messages: [{
            id: 'msg-1', sessionId, topicId: 'topic-1', taskId: 'task-1', role: 'user' as const,
            text: 'hello', at: 1_700_000_000_000,
          }],
          tasks: [GATEWAY_V1_FIXTURES.snapshot.tasks[0]!],
        }
      },
      async replySessionInteraction() { return { replied: true as const } },
      async clearSessionHistory(sessionId: string) {
        return { ...topicDetail.sessions[0]!, id: sessionId, historyClearedAt: 1_700_000_000_000 }
      },
    },
    schedules: {
      async listSchedules(query?: unknown) {
        if (query !== undefined) scheduleListQueries.push(query)
        return [{
          id: 'schedule-1', topicId: 'topic-1', topicTitle: 'Topic 1', title: 'Daily', request: 'do it',
          status: 'active' as const,
          trigger: { type: 'cron' as const, expression: '0 9 * * *', timezone: 'UTC' },
          missedRunPolicy: 'run_once' as const, sessionMode: 'new' as const,
          priority: 'background' as const, risk: 'workspace-write' as const,
          nextRunAt: 1_700_000_000_000, lastRunAt: null, lastTaskId: null, lastError: null,
          createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000, completedAt: null,
        }]
      },
      async getSchedule(scheduleId: string) {
        if (scheduleId !== 'schedule-1') return undefined
        const schedule = (await this.listSchedules())[0]!
        return {
          schedule,
          runs: [{
            id: 'run-1', scheduleId, scheduledFor: 1_699_999_000_000, cause: 'scheduled' as const,
            status: 'dispatched' as const, taskId: 'task-1', error: null, createdAt: 1_700_000_000_000,
            updatedAt: 1_700_000_000_000,
          }],
        }
      },
      async createSchedule(input) {
        const schedule = (await this.listSchedules())[0]!
        return { schedule: { ...schedule, id: 'schedule-created', title: input.title }, runs: [] }
      },
      async updateSchedule(scheduleId) {
        return (await this.getSchedule(scheduleId))!
      },
      async pauseSchedule(scheduleId) {
        const detail = (await this.getSchedule(scheduleId))!
        return { ...detail, schedule: { ...detail.schedule, status: 'paused' as const } }
      },
      async resumeSchedule(scheduleId) {
        return (await this.getSchedule(scheduleId))!
      },
      async runScheduleNow(scheduleId) {
        return (await this.getSchedule(scheduleId))!
      },
      async listScheduleRuns(scheduleId) {
        return (await this.getSchedule(scheduleId))?.runs ?? []
      },
    },
    eventStore,
    workerStatus: () => ({ enabled: true, state: 'idle', updatedAt: 1_700_000_000_000 }),
    agentStatus: () => agentStatus,
    artifacts,
    artifactRoot,
    artifactFilesRoot,
    ...(options.artifactAuthorization === undefined ? {} : { artifactAuthorization: options.artifactAuthorization }),
    ...(options.eventAuthorization === undefined ? {} : { eventAuthorization: options.eventAuthorization }),
    attachments: {
      upload: async input => (await attachmentStore.put(input)).ref,
    },
    attachmentMaxBytes: 1024 * 1024,
    requestShutdown: () => { shutdownCalls += 1 },
    storeIntegrity: () => ({ ok: true, checkedAt: 1_700_000_000_000, issues: [] }),
    storeStats: () => ({ total: 2, committed: 1, rolledBack: 1, slow: 0, maxDurationMs: 3 }),
    topicMigrationDryRun: () => ({
      schema: 1 as const,
      generatedAt: 1_700_000_000_000,
      phase: 'expand-preflight' as const,
      summary: {
        topics: 1, userVisibleTopics: 1, systemUnfiledTopics: 0, derivedWorkspaces: 1,
        conversationBindings: 1, conversationRoutes: 0, sessions: 1, tasks: 1, schedules: 0,
        proposals: 0, workTasks: 0, executionGrants: 0, teamGroups: 0,
        teamGroupsWithTopic: 0, teamGroupsWithoutTopic: 0, missingWorkspaceId: 2,
        legacyTopicReferences: 4,
      },
      diagnostics: [{ name: 'missing_workspace_id', count: 2 }],
      topics: [],
    }),
    backupStore: () => ({ path: '/tmp/she-backup.db', bytes: 123, createdAt: 1_700_000_000_000 }),
    modelCredentials: () => [{
      id: 'openai-main', provider: 'openai', label: 'Main', backend: 'file' as const,
      createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000,
    }],
    modelProxyStatus: () => ({
      enabled: true, state: 'running', endpoint: 'unix:///tmp/she-model-proxy.sock',
      activeCapabilities: 1, capabilitiesPath: '/tmp/capabilities.json', auditPath: '/tmp/audit.jsonl',
      priceTablePath: '/tmp/prices.json', priceTableEntries: 2,
      updatedAt: 1_700_000_000_000,
    }),
    modelProxyCapabilities: () => [{
      id: 'cap-1', sandboxName: 'sbx-main', provider: 'openai', credentialId: 'openai-main',
      upstreamBaseUrl: 'https://api.openai.com', allowedPathPrefixes: ['/v1/'],
      allowedModels: ['gpt-test'], createdAt: 1_700_000_000_000, expiresAt: 1_700_003_600_000,
      requestCount: 2, lastUsedAt: 1_700_000_000_500,
      promptTokens: 10, completionTokens: 20, totalTokens: 30, estimatedCostUsd: 0.0123,
    }],
    issueModelProxyCapability: (input) => ({
      capability: {
        id: 'cap-issued', sandboxName: input.sandboxName, provider: input.provider,
        credentialId: input.credentialId, upstreamBaseUrl: input.upstreamBaseUrl,
        allowedPathPrefixes: input.allowedPathPrefixes ?? ['/v1/'],
        ...(input.allowedModels === undefined ? {} : { allowedModels: input.allowedModels }),
        ...(input.maxRequests === undefined ? {} : { maxRequests: input.maxRequests }),
        ...(input.maxRequestBytes === undefined ? {} : { maxRequestBytes: input.maxRequestBytes }),
        createdAt: 1_700_000_000_000, expiresAt: 1_700_003_600_000, requestCount: 0,
        promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCostUsd: 0,
      },
      token: 'she-cap-issued-token',
    }),
    rebindModelProxyCapability: (capabilityId, input) => capabilityId === 'cap-1'
      ? {
          id: 'cap-1', sandboxName: 'sbx-main', provider: input.provider, credentialId: input.credentialId,
          upstreamBaseUrl: input.upstreamBaseUrl, allowedPathPrefixes: ['/v1/'],
          ...(input.allowedModels === undefined ? {} : { allowedModels: input.allowedModels }),
          ...(input.maxRequests === undefined ? {} : { maxRequests: input.maxRequests }),
          ...(input.maxRequestBytes === undefined ? {} : { maxRequestBytes: input.maxRequestBytes }),
          ...(input.maxTotalTokens === undefined ? {} : { maxTotalTokens: input.maxTotalTokens }),
          ...(input.maxEstimatedCostUsd === undefined ? {} : { maxEstimatedCostUsd: input.maxEstimatedCostUsd }),
          createdAt: 1_700_000_000_000, expiresAt: 1_700_003_600_000,
          requestCount: 2, lastUsedAt: 1_700_000_000_500,
          promptTokens: 10, completionTokens: 20, totalTokens: 30, estimatedCostUsd: 0.0123,
        }
      : undefined,
    revokeModelProxyCapability: (capabilityId) => capabilityId === 'cap-1',
    rotateModelProxyCapability: (capabilityId) => capabilityId === 'cap-1'
      ? {
          capability: {
            id: 'cap-1', sandboxName: 'sbx-main', provider: 'openai', credentialId: 'openai-main',
            upstreamBaseUrl: 'https://api.openai.com', allowedPathPrefixes: ['/v1/'],
            allowedModels: ['gpt-test'], createdAt: 1_700_000_000_000, expiresAt: 1_700_003_600_000,
            requestCount: 2, lastUsedAt: 1_700_000_000_500,
            promptTokens: 10, completionTokens: 20, totalTokens: 30, estimatedCostUsd: 0.0123,
          },
          token: 'she-cap-rotated-token',
        }
      : undefined,
    eventPollIntervalMs: 5,
    heartbeatIntervalMs: 10_000,
    clock: { now: () => 1_700_000_000_000 },
  })
  await server.start()
  cleanup.push(async () => {
    await server.close()
    await rm(dir, { recursive: true, force: true })
  })
  return { dir, socketPath, eventStore, artifacts, artifactRoot, artifactFilesRoot, attachmentStore, scheduleListQueries, get shutdownCalls() { return shutdownCalls }, client: new SheClient({ socketPath, token: 'test-token', timeoutMs: 1_000 }) }
}

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

describe('control-plane gateway event mapping', () => {
  it('routes user messages and interaction requests with the AgentSession id', () => {
    const user = mapDomainEventToGateway({
      cursor: 'evt:1', sequence: 1,
      event: {
        eventId: 'event-user', aggregateType: 'task', aggregateId: 'task-1', type: 'task.user_message', occurredAt: 1,
        payload: { taskId: 'task-1', topicId: 'topic-1', workspaceId: 'workspace-1', agentSessionId: 'session-1', text: 'hello' },
      },
    } as StoredEvent<SheDomainEvent>)
    expect(user).toMatchObject({
      type: 'task', event: { type: 'user.message', text: 'hello', agentSessionId: 'session-1', workspaceId: 'workspace-1' },
    })
    const interaction = mapDomainEventToGateway({
      cursor: 'evt:2', sequence: 2,
      event: {
        eventId: 'event-interaction', aggregateType: 'task', aggregateId: 'task-1', type: 'task.agent_event', occurredAt: 2,
        payload: {
          taskId: 'task-1', topicId: 'topic-1', workspaceId: 'workspace-1', agentSessionId: 'session-1',
          event: {
            kind: 'interaction-request', interactionId: 'frm-1', title: 'Confirm',
            fields: [{ key: 'q0', title: 'Continue?', type: 'select', required: true }],
          },
        },
      },
    } as StoredEvent<SheDomainEvent>)
    expect(interaction).toMatchObject({
      type: 'task',
      event: {
        type: 'interaction.requested', interactionId: 'frm-1', agentSessionId: 'session-1', workspaceId: 'workspace-1',
        fields: [{ key: 'q0', type: 'select' }],
      },
    })
  })

  it('propagates host task identity onto accepted/completed/agent events', () => {
    const accepted = mapDomainEventToGateway({
      cursor: 'evt:31', sequence: 31,
      event: {
        eventId: 'event-accepted', aggregateType: 'task', aggregateId: 'task-child', type: 'task.enqueued', occurredAt: 31,
        payload: {
          taskId: 'task-child', topicId: 'topic-1', seq: 7, queuePosition: 1, priority: 'interactive',
          title: '写 helloworld', parentTaskId: 'task-root', rootTaskId: 'task-root',
          sourceAgentId: 'worker-1', sourceAgentRole: 'worker', resultPath: '/shared/worker/result.md',
          originConnectorId: 'feishu-1', originPrincipalId: 'alice',
          originConversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
        },
      },
    } as StoredEvent<SheDomainEvent>)
    expect(accepted).toMatchObject({
      type: 'task',
      event: {
        type: 'task.accepted', taskId: 'task-child', title: '写 helloworld', seq: 7,
        parentTaskId: 'task-root', rootTaskId: 'task-root', sourceAgentId: 'worker-1',
        sourceAgentRole: 'worker', resultPath: '/shared/worker/result.md',
        connectorId: 'feishu-1', principalId: 'alice',
        conversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
      },
    })

    const completed = mapDomainEventToGateway({
      cursor: 'evt:32', sequence: 32,
      event: {
        eventId: 'event-completed', aggregateType: 'task', aggregateId: 'task-child', type: 'task.status_changed', occurredAt: 32,
        payload: {
          taskId: 'task-child', topicId: 'topic-1', from: 'running', to: 'succeeded', reason: 'agent_turn_completed',
          title: '写 helloworld', seq: 7, parentTaskId: 'task-root', rootTaskId: 'task-root',
          sourceAgentId: 'worker-1', sourceAgentRole: 'worker', summary: '写 helloworld',
        },
      },
    } as StoredEvent<SheDomainEvent>)
    expect(completed).toMatchObject({
      type: 'task',
      event: {
        type: 'task.completed', title: '写 helloworld', seq: 7, parentTaskId: 'task-root',
        rootTaskId: 'task-root', summary: '写 helloworld',
        terminalEnvelope: {
          status: 'succeeded',
          headline: '任务已完成 · 任务编号 #7 · task task-child · 写 helloworld',
          title: '写 helloworld',
          seq: 7,
        },
      },
    })
  })

  it('propagates task identity and hard scope onto artifact events', () => {
    const artifact = mapDomainEventToGateway({
      cursor: 'evt:34', sequence: 34,
      event: {
        eventId: 'event-artifact-identity', aggregateType: 'artifact', aggregateId: 'artifact-3', type: 'artifact.created', occurredAt: 34,
        payload: {
          artifactId: 'artifact-3', taskId: 'task-child', topicId: 'topic-1',
          title: '生成报告', seq: 7, parentTaskId: 'task-root', rootTaskId: 'task-root',
          sourceAgentId: 'worker-1', sourceAgentRole: 'worker', resultPath: '/shared/worker/result.md',
          workspaceId: 'ws-1', teamGroupId: 'team-1', agentSessionId: 'session-1',
          originConnectorId: 'feishu-1', originPrincipalId: 'alice',
          originConversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
          kind: 'output', fileName: 'report.md', bytes: 12, final: true, delivery: 'auto',
        },
      },
    } as StoredEvent<SheDomainEvent>)
    expect(artifact).toMatchObject({
      type: 'task',
      event: {
        type: 'artifact.created', taskId: 'task-child', title: '生成报告', seq: 7,
        parentTaskId: 'task-root', rootTaskId: 'task-root',
        sourceAgentId: 'worker-1', sourceAgentRole: 'worker',
        resultPath: '/shared/worker/result.md',
        workspaceId: 'ws-1', teamGroupId: 'team-1', agentSessionId: 'session-1',
        connectorId: 'feishu-1', principalId: 'alice',
        conversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
      },
    })
  })

  it('omits empty topicId on artifacts instead of writing an empty string', () => {
    const artifact = mapDomainEventToGateway({
      cursor: 'evt:33', sequence: 33,
      event: {
        eventId: 'event-artifact-no-topic', aggregateType: 'artifact', aggregateId: 'artifact-2', type: 'artifact.created', occurredAt: 33,
        payload: {
          artifactId: 'artifact-2', taskId: 'task-1', kind: 'report', fileName: 'report.md', bytes: 1,
        },
      },
    } as StoredEvent<SheDomainEvent>)
    expect(artifact).toMatchObject({ type: 'task', event: { type: 'artifact.created', taskId: 'task-1' } })
    expect((artifact as { event?: { topicId?: string } }).event?.topicId).toBeUndefined()
  })

  it('preserves terminal outcome and artifact folding metadata', () => {
    const cancelled = mapDomainEventToGateway({
      cursor: 'evt:3', sequence: 3,
      event: {
        eventId: 'event-cancelled', aggregateType: 'task', aggregateId: 'task-1', type: 'task.status_changed', occurredAt: 3,
        payload: { taskId: 'task-1', topicId: 'topic-1', from: 'running', to: 'cancelled', reason: 'user cancelled' },
      },
    } as StoredEvent<SheDomainEvent>)
    expect(cancelled).toMatchObject({
      type: 'task',
      event: {
        type: 'task.failed', outcome: 'cancelled', terminal: true, error: { code: 'cancelled' },
        terminalEnvelope: { status: 'cancelled', headline: expect.stringContaining('任务已取消 · 任务编号 #?') },
      },
    })

    const attention = mapDomainEventToGateway({
      cursor: 'evt:4', sequence: 4,
      event: {
        eventId: 'event-attention', aggregateType: 'task', aggregateId: 'task-1', type: 'task.status_changed', occurredAt: 4,
        payload: { taskId: 'task-1', topicId: 'topic-1', from: 'running', to: 'needs_attention', reason: 'input required' },
      },
    } as StoredEvent<SheDomainEvent>)
    expect(attention).toMatchObject({
      type: 'task',
      event: {
        type: 'task.failed', outcome: 'needs_attention', terminal: false,
        terminalEnvelope: { status: 'needs_attention', headline: expect.stringContaining('任务等待补充信息') },
      },
    })

    const artifact = mapDomainEventToGateway({
      cursor: 'evt:5', sequence: 5,
      event: {
        eventId: 'event-artifact', aggregateType: 'artifact', aggregateId: 'artifact-1', type: 'artifact.created', occurredAt: 5,
        payload: {
          artifactId: 'artifact-1', taskId: 'task-1', topicId: 'topic-1', kind: 'report',
          fileName: 'report.md', bytes: 12, sha256: 'b'.repeat(64), mediaType: 'text/markdown; charset=utf-8',
          caption: 'Report export', final: false, delivery: 'on-demand',
        },
      },
    } as StoredEvent<SheDomainEvent>)
    expect(artifact).toMatchObject({
      type: 'task',
      event: {
        type: 'artifact.created', topicId: 'topic-1',
        artifact: {
          id: 'artifact-1', taskId: 'task-1', kind: 'report', sha256: 'b'.repeat(64),
          mediaType: 'text/markdown; charset=utf-8', caption: 'Report export', final: false, delivery: 'on-demand',
        },
      },
    })
  })
})

describe('approval gateway event mapping', () => {
  it('maps approval domain events to top-level approval server events', () => {
    const pending = APPROVAL_WIRE_FIXTURES.taskExecution
    const requested = mapDomainEventToGateway({
      cursor: 'evt:20',
      sequence: 20,
      event: {
        eventId: 'event-approval-requested',
        aggregateType: 'approval',
        aggregateId: pending.request.approvalId,
        type: 'approval.requested',
        occurredAt: 20,
        payload: {
          approvalId: pending.request.approvalId,
          kind: 'task_execution',
          topicId: 'topic-fixture-1',
          approval: pending,
        },
      },
    } as StoredEvent<SheDomainEvent>)
    expect(requested).toMatchObject({
      type: 'approval',
      event: {
        type: 'approval.requested',
        approvalId: pending.request.approvalId,
        approvalKind: 'task_execution',
        topicId: 'topic-fixture-1',
        approval: { status: 'pending' },
      },
    })

    const resolvedView = {
      ...pending,
      status: 'approved' as const,
      updatedAt: 21,
      resolution: {
        approvalId: pending.request.approvalId,
        decision: 'approve' as const,
        optionId: 'approve',
        resolvedBy: { kind: 'user' as const, id: 'owner-1' },
        resolvedAt: 21,
      },
    }
    const resolved = mapDomainEventToGateway({
      cursor: 'evt:21',
      sequence: 21,
      event: {
        eventId: 'event-approval-resolved',
        aggregateType: 'approval',
        aggregateId: pending.request.approvalId,
        type: 'approval.resolved',
        occurredAt: 21,
        payload: {
          approvalId: pending.request.approvalId,
          kind: 'task_execution',
          topicId: 'topic-fixture-1',
          approval: resolvedView,
        },
      },
    } as StoredEvent<SheDomainEvent>)
    expect(resolved).toMatchObject({
      type: 'approval',
      event: {
        type: 'approval.resolved',
        decision: 'approve',
        approval: { status: 'approved' },
      },
    })
  })
})

describe('control-plane gateway.v1 server', () => {
  it('serves health, hello, command, interaction and snapshot', async () => {
    const { client } = await harness()
    const health = await client.health()
    expect(health.protocolVersion).toBe(GATEWAY_PROTOCOL_VERSION)
    expect(health.service).toBe('she-control-plane')

    const welcome = await client.hello()
    expect(welcome.capabilities.values).toContain('text.outbound')

    const commandResult = await client.command(GATEWAY_V1_FIXTURES.commandRequest.command)
    expect(commandResult.commandResult?.renderIntents).toHaveLength(2)

    const messageResult = await client.message({
      kind: 'message',
      requestId: 'req-message',
      actor: { id: 'user-1', kind: 'user' },
      conversation: { id: 'chat-1', kind: 'dm' },
      text: 'hello agent',
    })
    expect(messageResult).toMatchObject({ accepted: true, requestId: 'req-message', taskId: 'task-message-1', topicId: 'topic-message-1' })

    const interactionResult = await client.interaction({
      kind: 'interaction',
      requestId: 'req-int',
      actor: { id: 'user-1', kind: 'user' },
      conversation: { id: 'chat-1', kind: 'dm' },
      interactionId: 'interaction-1',
      values: { decision: 'approve' },
    })
    expect(interactionResult.interactionId).toBe('interaction-1')

    const snapshot = await client.snapshot()
    expect(snapshot.cursor).toBe('evt:1')
    expect(snapshot.tasks).toHaveLength(1)
  })

  it('rejects malformed gateway command and interaction envelopes before handlers', async () => {
    const { client } = await harness()
    const command = GATEWAY_V1_FIXTURES.commandRequest.command as GatewayCommandInvocation
    await expect(client.command({
      ...command,
      actor: { id: '', kind: 'user' },
    } as GatewayCommandInvocation)).rejects.toMatchObject({ code: 'protocol_mismatch' })
    await expect(client.command({
      ...command,
      rawCommand: '   ',
    } as GatewayCommandInvocation)).rejects.toMatchObject({ code: 'protocol_mismatch' })
    await expect(client.command({
      ...command,
      kind: 'message',
    } as unknown as GatewayCommandInvocation)).rejects.toMatchObject({ code: 'protocol_mismatch' })

    const interaction: GatewayInteractionResponse = {
      kind: 'interaction',
      requestId: 'req-invalid-interaction',
      actor: { id: 'user-1', kind: 'user' },
      conversation: { id: 'chat-1', kind: 'dm' },
      interactionId: 'interaction-1',
      values: { decision: 'approve' },
    }
    await expect(client.interaction({
      ...interaction,
      interactionId: '',
    })).rejects.toMatchObject({ code: 'protocol_mismatch' })
    await expect(client.interaction({
      ...interaction,
      actor: { id: ' ', kind: 'user' },
    })).rejects.toMatchObject({ code: 'protocol_mismatch' })
    await expect(client.interaction({
      ...interaction,
      values: null as unknown as GatewayInteractionResponse['values'],
    })).rejects.toMatchObject({ code: 'protocol_mismatch' })
  })

  it('serves topic, binding and session read models', async () => {
    const { client } = await harness()
    const topics = await client.topics()
    expect(topics).toHaveLength(1)
    expect(topics[0]).toMatchObject({ id: 'topic-1', title: 'Topic 1' })
    const topic = await client.topic('topic-1')
    expect(topic.bindings[0]?.conversationKey).toBe('feishu:chat-1')
    expect(topic.sessions[0]?.id).toBe('session-1')
    expect(await client.topicSessions('topic-1')).toHaveLength(1)
    expect(await client.topicBindings('topic-1')).toHaveLength(1)
    await expect(client.topic('missing')).rejects.toMatchObject({ code: 'not_found' })
  })

  it('loads a session transcript and replies to an agent interaction', async () => {
    const { client } = await harness()
    await expect(client.sessionTranscript('session-1')).resolves.toMatchObject({
      session: { id: 'session-1' },
      messages: [{ role: 'user', text: 'hello' }],
      tasks: [{ taskId: 'task-fixture-1' }],
    })
    await expect(client.replySessionInteraction('session-1', 'frm-1', { answer: { q0: 'Yes' } }))
      .resolves.toEqual({ replied: true })
  })

  it('clears session and topic Chat history markers through the client', async () => {
    const { client } = await harness()
    await expect(client.selectAgentSessionModel('session-1', {
      routeId: 'openai-main', providerId: 'she-proxy-openai-main', modelId: 'gpt-5.1', effort: 'high',
    })).resolves.toMatchObject({
      id: 'session-1', metadata: { modelProvider: 'she-proxy-openai-main', modelId: 'gpt-5.1' },
    })
    await expect(client.clearSessionHistory('session-1')).resolves.toMatchObject({
      id: 'session-1', historyClearedAt: 1_700_000_000_000,
    })
    await expect(client.clearTopicHistory('topic-1')).resolves.toMatchObject({
      topicId: 'topic-1',
      clearedAt: 1_700_000_000_000,
      sessions: [{ historyClearedAt: 1_700_000_000_000 }],
    })
  })

  it('creates, lists and revokes scoped team lead grants', async () => {
    const { client } = await harness()
    await expect(client.teamLeadGrants({ teamGroupId: 'team-1' })).resolves.toMatchObject([
      { id: 'lead-1', leaderAgentId: 'sandbox:sbx-1:opencode' },
    ])
    await expect(client.createTeamLeadGrant({
      scope: { kind: 'team', teamGroupId: 'team-1' },
      leaderAgentId: 'sandbox:sbx-2:opencode',
    })).resolves.toMatchObject({ id: 'lead-created', leaderAgentId: 'sandbox:sbx-2:opencode' })
    await expect(client.revokeTeamLeadGrant('lead-created')).resolves.toMatchObject({
      id: 'lead-created', revokedAt: 1_700_000_000_100,
    })
  })

  it('reads and switches the active Agent route for a conversation', async () => {
    const { client } = await harness()
    await expect(client.conversationRoute('feishu-owner', 'feishu:chat-1')).resolves.toMatchObject({
      connectorId: 'feishu-owner', conversationKey: 'feishu:chat-1', activeAgentId: 'sandbox:sbx-1:opencode',
    })
    await expect(client.putConversationRoute('feishu-owner', 'feishu:chat-1', {
      agentId: 'sandbox:sbx-2:opencode',
      agentSessionId: null,
      selectedBy: { kind: 'user', id: 'owner' },
    })).resolves.toMatchObject({
      activeAgentId: 'sandbox:sbx-2:opencode', selectedBy: { kind: 'user', id: 'owner' },
    })
    await expect(client.conversationRoute('feishu-owner', 'missing')).rejects.toMatchObject({ code: 'not_found' })
  })

  it('writes topics, bindings and sessions through the management API', async () => {
    const { client } = await harness()
    const created = await client.createTopic({ title: 'Created topic' })
    expect(created).toMatchObject({ id: 'topic-created', title: 'Created topic' })
    const updated = await client.updateTopic('topic-created', { title: 'Renamed topic' })
    expect(updated.title).toBe('Renamed topic')
    expect((await client.archiveTopic('topic-created')).status).toBe('archived')

    const binding = await client.createTopicBinding('topic-1', {
      conversationKey: 'feishu:chat-2', channel: 'feishu',
    })
    expect(binding).toMatchObject({ id: 'binding-new', conversationKey: 'feishu:chat-2', active: true })
    expect((await client.unbindConversation('binding-new')).active).toBe(false)

    const session = await client.createTopicSession('topic-1', {
      agentId: 'opencode', adapterId: 'opencode', sandboxName: 'sbx-1',
    })
    expect(session).toMatchObject({ id: 'session-new', state: 'idle', sandboxName: 'sbx-1' })
    expect((await client.resumeAgentSession('session-new')).state).toBe('idle')
    expect((await client.closeAgentSession('session-new')).state).toBe('closed')
  })

  it('exposes routable agents, submits targeted tasks and lists sessions', async () => {
    const { client } = await harness()
    const agents = await client.agentRegistry()
    expect(agents[0]).toMatchObject({ id: 'sandbox:sbx-1:opencode', runtime: 'sandbox', health: 'healthy' })

    const submitted = await client.submitTask({
      request: 'work in sandbox', workspaceId: 'workspace-1',
      agentId: 'sandbox:sbx-1:opencode', sessionMode: 'new',
    })
    expect(submitted).toMatchObject({
      topicId: 'topic-1', agentSessionId: 'session-new', sessionMode: 'new',
      task: { taskId: 'task-submitted', agentId: 'sandbox:sbx-1:opencode' },
    })
    expect(await client.agentSessions({ agentId: 'opencode' })).toHaveLength(1)
  })

  it('reads and updates Agent model catalogs through the unified API', async () => {
    const { client } = await harness()
    await expect(client.agentModels('sandbox:sbx-1:opencode')).resolves.toMatchObject({
      agentId: 'sandbox:sbx-1:opencode',
      current: { providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash' },
      supportsLiveSwitch: false,
    })
    await expect(client.setAgentModel('sandbox:sbx-1:opencode', {
      providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash',
    })).resolves.toMatchObject({
      agentId: 'sandbox:sbx-1:opencode',
      current: { providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash' },
    })
  })

  it('exposes per-Agent workload and task lists', async () => {
    const { client } = await harness()
    await expect(client.agentWork('sandbox:sbx-1:opencode')).resolves.toMatchObject({
      agentId: 'sandbox:sbx-1:opencode',
      effectiveConcurrency: 4,
      queued: [{ taskId: 'task-queued', queuePosition: 1 }],
    })
    await expect(client.agentTasks('sandbox:sbx-1:opencode')).resolves.toMatchObject([
      { agentId: 'sandbox:sbx-1:opencode' },
    ])
  })

  it('updates agent registration preferences and refreshes health', async () => {
    const { client } = await harness()
    const updated = await client.updateAgent('sandbox:sbx-1:opencode', {
      enabled: false,
      displayName: 'Renamed Agent',
      model: { providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash', variant: 'high', effort: 'high' },
    })
    expect(updated).toMatchObject({
      id: 'sandbox:sbx-1:opencode',
      displayName: 'Renamed Agent',
      enabled: false,
      model: { providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash', variant: 'high', effort: 'high' },
    })
    await expect(client.updateAgent('sandbox:sbx-1:opencode', { model: { providerId: '', modelId: '' } as never }))
      .rejects.toMatchObject({ code: 'invalid_request' })
    const healthy = await client.refreshAgentHealth('sandbox:sbx-1:opencode')
    expect(healthy).toMatchObject({ health: 'healthy', enabled: true })
    const diagnostics = await client.agentDiagnostics('sandbox:sbx-1:opencode')
    expect(diagnostics).toMatchObject({
      credentialAvailable: true,
      models: [{ providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash' }],
    })
  })

  it('serves task detail, cancel and retry lifecycle actions', async () => {
    const { client } = await harness()
    const list = await client.tasks()
    expect(list).toHaveLength(1)
    const detail = await client.task('task-1')
    expect(detail).toMatchObject({
      task: { taskId: 'task-1' },
      topic: { id: 'topic-1' },
      session: { id: 'session-1' },
    })
    expect(detail.events[0]).toMatchObject({ type: 'task.enqueued' })

    const cancelled = await client.cancelTask('task-1', { reason: 'test' })
    expect(cancelled.task.status).toBe('cancelled')
    const retried = await client.retryTask('task-1', { request: 'retry', sessionMode: 'new' })
    expect(retried).toMatchObject({ task: { taskId: 'task-retried' }, sessionMode: 'new' })
  })

  it('serves read-only agent health and workspace authorization status', async () => {
    const { client } = await harness()
    const status = await client.agents()
    expect(status).toMatchObject({
      configured: true,
      adapterId: 'opencode',
      health: { ok: true, version: '2.0.0' },
      workspace: { leafAuthorized: true, readOnly: false, writable: true },
    })
    expect(JSON.stringify(status)).not.toContain('credentialContent')
  })

  it('uploads inbound attachment bytes and returns a server-owned AttachmentRef', async () => {
    const { client, attachmentStore } = await harness()
    const bytes = Buffer.from('uploaded attachment bytes', 'utf8')
    const attachment = await client.uploadAttachment({
      fileName: 'brief.txt',
      mediaType: 'text/plain',
      bytes,
    })
    expect(attachment).toMatchObject({
      fileName: 'brief.txt',
      mediaType: 'text/plain',
      bytes: bytes.byteLength,
      source: 'upload',
    })
    expect(attachment.id).toMatch(/^att-/)
    expect(attachment.sha256).toHaveLength(64)
    expect(Buffer.from((await attachmentStore.get(attachment.id))!.bytes).toString('utf8')).toBe('uploaded attachment bytes')

    const accepted = await client.message({
      kind: 'message',
      requestId: 'req-attachment-only',
      actor: { id: 'ou_owner', kind: 'user' },
      conversation: { id: 'oc_chat', kind: 'dm' },
      text: '',
      attachments: [attachment],
    })
    expect(accepted).toMatchObject({ accepted: true, requestId: 'req-attachment-only' })
  })

  it('lets an owner-authenticated message reference its upload when connectorId is set', async () => {
    // Tokenless installs and legacy connectors authenticate as owner while
    // still sending connectorId for routing. Attachment ownership must come
    // from the authenticated principal, not that client-supplied field.
    const { client, attachmentStore } = await harness()
    const attachment = await client.uploadAttachment({
      fileName: 'project.zip',
      mediaType: 'application/zip',
      bytes: Buffer.from('zip-bytes', 'utf8'),
    })
    expect((await attachmentStore.get(attachment.id))?.connectorId).toBeUndefined()
    const accepted = await client.message({
      kind: 'message',
      requestId: 'req-owner-connector-attachment',
      connectorId: 'feishu-owner',
      actor: { id: 'ou_owner', kind: 'user' },
      conversation: { id: 'oc_chat', kind: 'dm' },
      text: '<file key="file_v3_zip" name="project.zip"/>',
      attachments: [attachment],
    })
    expect(accepted).toMatchObject({ accepted: true, requestId: 'req-owner-connector-attachment' })
  })

  it('allows connector tokens to upload attachments and reference them on a message', async () => {
    const connectorToken = 'connector-attachment-token'
    const { socketPath, attachmentStore } = await harness({
      scopedTokens: [{
        connectorId: 'feishu-connector',
        tokenHash: createHash('sha256').update(connectorToken).digest('hex'),
      }],
    })
    const connector = new SheClient({ socketPath, token: connectorToken, timeoutMs: 1_000 })
    const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])
    const attachment = await connector.uploadAttachment({
      fileName: 'project.zip',
      mediaType: 'application/zip',
      bytes,
    })
    expect(attachment).toMatchObject({
      fileName: 'project.zip',
      mediaType: 'application/zip',
      bytes: bytes.byteLength,
      source: 'upload',
    })
    expect((await attachmentStore.get(attachment.id))?.connectorId).toBe('feishu-connector')
    const accepted = await connector.message({
      kind: 'message',
      requestId: 'req-connector-attachment',
      connectorId: 'feishu-connector',
      actor: { id: 'ou_owner', kind: 'user' },
      conversation: { id: 'oc_chat', kind: 'dm' },
      text: '<file key="file_v3_zip" name="project.zip"/>',
      attachments: [attachment],
    })
    expect(accepted).toMatchObject({ accepted: true, requestId: 'req-connector-attachment' })

    const otherToken = 'other-connector-token'
    const other = await harness({
      scopedTokens: [{
        connectorId: 'feishu-connector',
        tokenHash: createHash('sha256').update(connectorToken).digest('hex'),
      }, {
        connectorId: 'feishu-other',
        tokenHash: createHash('sha256').update(otherToken).digest('hex'),
      }],
    })
    const otherClient = new SheClient({ socketPath: other.socketPath, token: otherToken, timeoutMs: 1_000 })
    const foreign = await otherClient.uploadAttachment({
      fileName: 'foreign.zip',
      mediaType: 'application/zip',
      bytes: Buffer.from('foreign-bytes', 'utf8'),
    })
    const owner = new SheClient({ socketPath: other.socketPath, token: 'test-token', timeoutMs: 1_000 })
    const connectorClient = new SheClient({ socketPath: other.socketPath, token: connectorToken, timeoutMs: 1_000 })
    const shared = await owner.uploadAttachment({
      fileName: 'owner.zip',
      mediaType: 'application/zip',
      bytes: Buffer.from('owner-bytes', 'utf8'),
    })
    await expect(connectorClient.message({
      kind: 'message',
      requestId: 'req-cross-connector-attachment',
      connectorId: 'feishu-connector',
      actor: { id: 'ou_owner', kind: 'user' },
      conversation: { id: 'oc_chat', kind: 'dm' },
      text: '<file key="file_v3_zip" name="foreign.zip"/>',
      attachments: [foreign],
    })).rejects.toMatchObject({ code: 'forbidden', message: expect.stringContaining('does not belong to this connector') })
    await expect(connectorClient.message({
      kind: 'message',
      requestId: 'req-owner-unowned-attachment',
      connectorId: 'feishu-connector',
      actor: { id: 'ou_owner', kind: 'user' },
      conversation: { id: 'oc_chat', kind: 'dm' },
      text: '<file key="file_v3_zip" name="owner.zip"/>',
      attachments: [shared],
    })).rejects.toMatchObject({ code: 'forbidden', message: expect.stringContaining('does not belong to this connector') })
  })

  it('lists and downloads persisted task report artifacts', async () => {
    const { client } = await harness()
    const list = await client.artifacts('task-1')
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ id: 'artifact-1', fileName: 'task-1.md', downloadPath: '/v1/artifacts/artifact-1/download' })
    const download = await client.downloadArtifact('artifact-1')
    expect(Buffer.from(download.bytes).toString('utf8')).toContain('# SHE report')
    expect(download.contentType).toContain('text/markdown')
  })

  it('downloads artifacts with non-ASCII filenames via RFC 5987 content-disposition', async () => {
    const h = await harness()
    const fileName = '20261221-设计-Team工具按角色加载与Worker新建Session.md'
    const bytes = Buffer.from('# 中文产物\n', 'utf8')
    const storageRef = `outbox/task-1/artifact-unicode-${fileName}`
    await mkdir(join(h.artifactFilesRoot, 'outbox', 'task-1'), { recursive: true })
    await writeFile(join(h.artifactFilesRoot, storageRef), bytes)
    await h.artifacts.save({
      id: 'artifact-unicode',
      taskId: 'task-1',
      kind: 'output',
      fileName,
      bytes: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      storageRef,
      createdAt: 1_700_000_000_000,
    })

    const download = await h.client.downloadArtifact('artifact-unicode')
    expect(Buffer.from(download.bytes)).toEqual(bytes)
    const disposition = download.contentDisposition ?? ''
    expect(disposition).toContain('attachment; filename="')
    expect(disposition).toContain("filename*=UTF-8''")
    const encoded = disposition.slice(disposition.indexOf("filename*=UTF-8''") + "filename*=UTF-8''".length)
    expect(decodeURIComponent(encoded)).toBe(fileName)

    await h.artifacts.save({
      id: 'artifact-missing-file',
      taskId: 'task-1',
      kind: 'output',
      fileName: 'missing.md',
      bytes: 1,
      sha256: 'b'.repeat(64),
      storageRef: 'outbox/task-1/does-not-exist.md',
      createdAt: 1_700_000_000_000,
    })
    await expect(h.client.downloadArtifact('artifact-missing-file')).rejects.toMatchObject({
      code: 'not_found',
      message: 'artifact file is missing',
    })
  })

  it('authorizes connector-scoped artifact list and download by task ownership', async () => {
    const connectorTokenA = 'connector-artifact-token-a'
    const connectorTokenB = 'connector-artifact-token-b'
    const h = await harness({
      scopedTokens: [
        { connectorId: 'feishu-a', tokenHash: createHash('sha256').update(connectorTokenA).digest('hex') },
        { connectorId: 'feishu-b', tokenHash: createHash('sha256').update(connectorTokenB).digest('hex') },
      ],
      artifactAuthorization: (auth, input) => auth.kind === 'connector' && auth.connectorId === 'feishu-a' && input.taskId === 'task-1',
    })
    const bytes = Buffer.from('%PDF-1.7 outbox artifact', 'utf8')
    const storageRef = 'outbox/task-1/artifact-outbox-report.pdf'
    await mkdir(join(h.artifactFilesRoot, 'outbox', 'task-1'), { recursive: true })
    await writeFile(join(h.artifactFilesRoot, storageRef), bytes)
    await h.artifacts.save({
      id: 'artifact-outbox',
      taskId: 'task-1',
      kind: 'output',
      fileName: 'report.pdf',
      bytes: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      storageRef,
      createdAt: 1_700_000_000_000,
    })

    const ownerList = await h.client.artifacts('task-1')
    expect(ownerList.map(item => item.id)).toContain('artifact-outbox')
    const ownerDownload = await h.client.downloadArtifact('artifact-outbox')
    expect(Buffer.from(ownerDownload.bytes)).toEqual(bytes)
    expect(ownerDownload.contentType).toContain('application/pdf')

    const connectorA = new SheClient({ socketPath: h.socketPath, token: connectorTokenA, timeoutMs: 1_000 })
    const connectorB = new SheClient({ socketPath: h.socketPath, token: connectorTokenB, timeoutMs: 1_000 })
    expect((await connectorA.artifacts('task-1')).map(item => item.id)).toContain('artifact-outbox')
    const downloaded = await connectorA.downloadArtifact('artifact-outbox')
    expect(Buffer.from(downloaded.bytes)).toEqual(bytes)
    await expect(connectorB.artifacts('task-1')).rejects.toMatchObject({ code: 'forbidden' })
    await expect(connectorB.downloadArtifact('artifact-outbox')).rejects.toMatchObject({ code: 'forbidden' })
    await connectorA.close()
    await connectorB.close()
  })

  it('serves an authenticated admin shutdown request for supervised core recovery', async () => {
    const h = await harness()
    const result = await h.client.shutdown()
    expect(result.shuttingDown).toBe(true)
    expect(h.shutdownCalls).toBe(1)
  })

  it('returns structured errors for authentication failures', async () => {
    const { socketPath } = await harness()
    const client = new SheClient({ socketPath, token: 'wrong-token', timeoutMs: 1_000 })
    await expect(client.health()).rejects.toMatchObject({ code: 'unauthorized' })
  })

  it('streams mapped task events as NDJSON', async () => {
    const { client, eventStore } = await harness()
    await eventStore.append([domainTaskEvent('event-1', 1)])
    const iterator = client.events()[Symbol.asyncIterator]()
    const first = await iterator.next()
    expect(first.value).toMatchObject({
      type: 'task',
      event: { type: 'task.accepted', taskId: 'task-1', topicId: 'topic-1' },
    })
    await iterator.return?.()
  })

  it('rejects cursors older than the replay window with cursor_expired', async () => {
    const { client, eventStore } = await harness()
    await eventStore.append([
      domainTaskEvent('event-1', 1),
      domainTaskEvent('event-2', 2),
      domainTaskEvent('event-3', 3),
    ])
    await eventStore.pruneBefore(3)
    await expect(client.events({ cursor: 'evt:1' }).next()).rejects.toMatchObject({
      name: 'SheClientError',
      code: 'cursor_expired',
    })
    const iterator = client.events({ cursor: 'evt:2' })[Symbol.asyncIterator]()
    const next = await iterator.next()
    expect(next.value).toMatchObject({ type: 'task', event: { cursor: 'evt:3' } })
    await iterator.return?.()
  })
  it('serves schedule management and run history through the client', async () => {
    const { client, scheduleListQueries } = await harness()
    const schedules = await client.schedules({
      topicId: 'topic-1',
      workspaceId: 'workspace-1',
      teamGroupId: 'team-1',
    })
    expect(schedules).toMatchObject([{ id: 'schedule-1', title: 'Daily' }])
    expect(scheduleListQueries.at(-1)).toEqual({
      topicId: 'topic-1',
      workspaceId: 'workspace-1',
      teamGroupId: 'team-1',
      limit: 100,
      offset: 0,
    })
    const detail = await client.schedule('schedule-1')
    expect(detail.runs).toMatchObject([{ id: 'run-1', taskId: 'task-1', status: 'dispatched' }])
    const created = await client.createSchedule({
      topicId: 'topic-1',
      title: 'Created schedule',
      request: 'do it',
      trigger: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC' },
    })
    expect(created.schedule).toMatchObject({ id: 'schedule-created', title: 'Created schedule' })
    const paused = await client.pauseSchedule('schedule-1')
    expect(paused.schedule.status).toBe('paused')
    expect(await client.scheduleRuns('schedule-1')).toHaveLength(1)
  })

  it('validates bounded task and schedule list queries', async () => {
    const { client } = await harness()
    await expect(client.tasks({ limit: 0 })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(client.schedules({ limit: 501 })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('exposes read-only store integrity and transaction stats diagnostics', async () => {
    const { client } = await harness()
    await expect(client.storeIntegrity()).resolves.toMatchObject({ ok: true, issues: [] })
    await expect(client.storeStats()).resolves.toMatchObject({ total: 2, committed: 1, rolledBack: 1 })
    await expect(client.storeBackup()).resolves.toMatchObject({ path: '/tmp/she-backup.db', bytes: 123 })
    await expect(client.topicMigrationDryRun()).resolves.toMatchObject({ schema: 1, phase: 'expand-preflight' })
  })

  it('exposes model credential and proxy capability metadata', async () => {
    const { client } = await harness()
    await expect(client.modelCredentials()).resolves.toMatchObject([{ id: 'openai-main', provider: 'openai' }])
    await expect(client.modelProxyStatus()).resolves.toMatchObject({ state: 'running', activeCapabilities: 1 })
    await expect(client.modelProxyCapabilities()).resolves.toMatchObject([{ id: 'cap-1', sandboxName: 'sbx-main', requestCount: 2 }])
    await expect(client.issueModelProxyCapability({
      sandboxName: 'sbx-new', provider: 'openai', credentialId: 'openai-main', upstreamBaseUrl: 'https://api.openai.com',
    })).resolves.toMatchObject({ capability: { id: 'cap-issued' }, token: 'she-cap-issued-token' })
    await expect(client.rotateModelProxyCapability('cap-1')).resolves.toMatchObject({
      capability: { id: 'cap-1', requestCount: 2 }, token: 'she-cap-rotated-token',
    })
    await expect(client.rebindModelProxyCapability('cap-1', {
      provider: 'openrouter', credentialId: 'openrouter-team',
      upstreamBaseUrl: 'https://openrouter.ai/api', allowedModels: ['openrouter/test-model'],
      maxTotalTokens: 2_000, maxEstimatedCostUsd: 0.5,
    })).resolves.toMatchObject({
      id: 'cap-1', provider: 'openrouter', credentialId: 'openrouter-team', requestCount: 2,
      maxEstimatedCostUsd: 0.5,
    })
    await expect(client.rotateModelProxyCapability('missing')).rejects.toMatchObject({ code: 'not_found' })
    await expect(client.revokeModelProxyCapability('cap-1')).resolves.toMatchObject({ revoked: true })
    await expect(client.revokeModelProxyCapability('missing')).rejects.toMatchObject({ code: 'not_found' })
  })

  it('inspects persisted events through the admin event route', async () => {
    const { client, eventStore } = await harness()
    await eventStore.append([domainTaskEvent('event-inspector-1', 1)])
    const page = await client.inspectEvents({ aggregateType: 'task', aggregateId: 'task-1' })
    expect(page.events).toMatchObject([{
      eventId: 'event-inspector-1',
      aggregateType: 'task',
      aggregateId: 'task-1',
      type: 'task.enqueued',
    }])
    await expect(client.inspectEvents({ limit: 0 })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('waits for a task terminal result for owner callers', async () => {
    const { client } = await harness()
    const result = await client.waitTask('task-1', { timeoutMs: 5_000 })
    expect(result).toMatchObject({
      terminal: true,
      timedOut: false,
      replyText: 'reply:task-1',
      task: { taskId: 'task-1', status: 'succeeded' },
    })
    await expect(client.task('task-1')).resolves.toMatchObject({ task: { taskId: 'task-1' } })
    await expect(client.waitTask('task-1', { timeoutMs: 0 })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(client.waitTask('task-1', { timeoutMs: 120_001 })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('limits connector tokens to authorized task result waits', async () => {
    const tokenA = 'connector-wait-token-a'
    const tokenB = 'connector-wait-token-b'
    const h = await harness({
      scopedTokens: [
        { connectorId: 'dingtalk-a', tokenHash: createHash('sha256').update(tokenA).digest('hex') },
        { connectorId: 'dingtalk-b', tokenHash: createHash('sha256').update(tokenB).digest('hex') },
      ],
      eventAuthorization: (auth, input) => auth.kind === 'connector'
        && auth.connectorId === 'dingtalk-a'
        && input.taskId === 'task-1',
    })
    const allowed = new SheClient({ socketPath: h.socketPath, token: tokenA, timeoutMs: 1_000 })
    await expect(allowed.waitTask('task-1', { timeoutMs: 5_000 })).resolves.toMatchObject({
      terminal: true,
      replyText: 'reply:task-1',
    })
    const denied = new SheClient({ socketPath: h.socketPath, token: tokenB, timeoutMs: 1_000 })
    await expect(denied.waitTask('task-1', { timeoutMs: 5_000 })).rejects.toMatchObject({
      code: 'forbidden',
      message: expect.stringContaining('not authorized'),
    })
    await expect(allowed.waitTask('task-missing', { timeoutMs: 5_000 })).rejects.toMatchObject({ code: 'not_found' })
    // Owner-only task detail stays closed to connector tokens.
    await expect(allowed.task('task-1')).rejects.toMatchObject({
      code: 'forbidden',
      message: expect.stringContaining('gateway endpoints'),
    })
  })

})
