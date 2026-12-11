import { describe, expect, it } from 'vitest'
import {
  InMemoryArtifactRepository,
  InMemoryEventStore,
  InMemoryTaskRepository,
  InMemoryTaskRequestStore,
  InMemoryTopicRepository,
  SequentialIdGenerator,
  SystemClock,
  TaskService,
} from '@she/control'
import type { GatewayCommandInvocation, GatewayMessageEvent } from '@she/protocol'
import { TopicManagementError } from '@she/control'
import { SheCommandService, resolveControlPlaneConfig } from '@she/control-plane'

function createCommand(text: string, requestId = 'req-1'): GatewayCommandInvocation {
  return {
    kind: 'command',
    requestId,
    actor: { id: 'user-1', kind: 'user' },
    conversation: { id: 'chat-1', kind: 'dm' },
    rawCommand: text,
  }
}

function createMessage(text: string, requestId = 'req-message', conversationId = 'chat-1'): GatewayMessageEvent {
  return {
    kind: 'message',
    requestId,
    actor: { id: 'user-1', kind: 'user' },
    conversation: { id: conversationId, kind: 'dm' },
    text,
  }
}

function createService(groupBackup?: import('../src/command-service.js').GroupBackupCommandHandlers) {
  const clock = new SystemClock()
  const events = new InMemoryEventStore()
  const tasks = new InMemoryTaskRepository()
  const commands = new TaskService({
    clock,
    ids: new SequentialIdGenerator(),
    topics: new InMemoryTopicRepository(),
    tasks,
    artifacts: new InMemoryArtifactRepository(),
    requests: new InMemoryTaskRequestStore(),
    events,
  })
  return { service: new SheCommandService({ commands, tasks, events, clock, ...(groupBackup === undefined ? {} : { groupBackup }) }), tasks }
}

describe('SheCommandService', () => {
  it('returns a help card and handles direct as well as legacy commands', async () => {
    const { service } = createService()
    const help = await service.command(createCommand('/help'))
    expect(help.accepted).toBe(true)
    expect(help.commandResult?.renderIntents[0]?.kind).toBe('card')
    const legacy = await service.command(createCommand('/she help'))
    expect(legacy.accepted).toBe(true)
    const unknown = await service.command(createCommand('/nope'))
    expect(unknown.accepted).toBe(false)
    expect(unknown.commandResult?.renderIntents[0]).toMatchObject({ kind: 'text' })
  })

  it('submits, lists, reports status and cancels a task', async () => {
    const { service, tasks } = createService()
    const submitted = await service.command(createCommand('/she submit implement feature', 'req-submit'))
    expect(submitted.accepted).toBe(true)
    expect(submitted.taskId).toBeTypeOf('string')
    const taskId = submitted.taskId
    if (taskId === undefined) throw new Error('task id expected')

    const list = await service.command(createCommand('/she list', 'req-list'))
    expect(list.commandResult?.renderIntents[0]).toMatchObject({ kind: 'card', title: 'SHE tasks · 1' })

    const status = await service.command(createCommand(`/she status ${taskId}`, 'req-status'))
    expect(status.accepted).toBe(true)
    expect(status.commandResult?.renderIntents[0]).toMatchObject({ kind: 'card', title: `Task ${taskId}` })

    const snapshot = await service.snapshot()
    expect(snapshot.tasks).toHaveLength(1)
    expect(snapshot.cursor).toBe('evt:2')

    const cancelled = await service.command(createCommand(`/she cancel ${taskId}`, 'req-cancel'))
    expect(cancelled.accepted).toBe(true)
    expect((await tasks.get(taskId))?.status).toBe('cancelled')
  })

  it('routes gateway messages through the explicit secretary resolver and preferred submitter', async () => {
    const clock = new SystemClock()
    const events = new InMemoryEventStore()
    const tasks = new InMemoryTaskRepository()
    const commands = new TaskService({
      clock,
      ids: new SequentialIdGenerator(),
      topics: new InMemoryTopicRepository(),
      tasks,
      artifacts: new InMemoryArtifactRepository(),
      requests: new InMemoryTaskRequestStore(),
      events,
    })
    const seen: Array<{ agentId?: string; workspaceKey?: string; text: string }> = []
    const service = new SheCommandService({
      commands,
      tasks,
      events,
      clock,
      resolveMessageRoute: () => ({
        agentId: 'sandbox:secretary-a:opencode',
        workspaceKey: 'tenant-a',
        routeId: 'route-a',
      }),
      submitMessage: async (message, route) => {
        seen.push({
          ...(route.agentId === undefined ? {} : { agentId: route.agentId }),
          ...(route.workspaceKey === undefined ? {} : { workspaceKey: route.workspaceKey }),
          text: message.text,
        })
        return { taskId: 'task-routed', topicId: 'topic-routed' }
      },
    })
    const result = await service.message(createMessage('hello secretary'))
    expect(result).toEqual({
      accepted: true,
      requestId: 'req-message',
      taskId: 'task-routed',
      topicId: 'topic-routed',
    })
    expect(seen).toEqual([{
      agentId: 'sandbox:secretary-a:opencode',
      workspaceKey: 'tenant-a',
      text: 'hello secretary',
    }])
  })

  it('applies the connector-bound agent to /submit write commands', async () => {
    const clock = new SystemClock()
    const events = new InMemoryEventStore()
    const tasks = new InMemoryTaskRepository()
    const commands = new TaskService({
      clock,
      ids: new SequentialIdGenerator(),
      topics: new InMemoryTopicRepository(),
      tasks,
      artifacts: new InMemoryArtifactRepository(),
      requests: new InMemoryTaskRequestStore(),
      events,
    })
    const remembered: Array<{ topicId: string; agentId?: string }> = []
    const service = new SheCommandService({
      commands,
      tasks,
      events,
      clock,
      resolveCommandRoute: () => ({
        agentId: 'sandbox:sbx-secretary:dsh',
        routeId: 'connector:feishu-owner',
      }),
      rememberCommandTask: async (_command, result) => {
        remembered.push({
          topicId: result.topicId,
          ...(result.agentId === undefined ? {} : { agentId: result.agentId }),
        })
      },
    })
    const submitted = await service.command(createCommand('/submit connector-bound task', 'req-connector-submit'))
    expect(submitted.accepted).toBe(true)
    expect(await tasks.get(submitted.taskId!)).toMatchObject({
      agentId: 'sandbox:sbx-secretary:dsh',
    })
    expect(remembered).toEqual([{
      topicId: submitted.topicId,
      agentId: 'sandbox:sbx-secretary:dsh',
    }])
  })

  it('switches the active Agent and optionally creates a new session through /agent', async () => {
    const clock = new SystemClock()
    const events = new InMemoryEventStore()
    const tasks = new InMemoryTaskRepository()
    const commands = new TaskService({
      clock,
      ids: new SequentialIdGenerator(),
      topics: new InMemoryTopicRepository(),
      tasks,
      artifacts: new InMemoryArtifactRepository(),
      requests: new InMemoryTaskRequestStore(),
      events,
    })
    const calls: Array<{ agentId: string; newSession: boolean }> = []
    const service = new SheCommandService({
      commands,
      tasks,
      events,
      clock,
      switchConversationAgent: async (_command, input) => {
        calls.push(input)
        return {
          agentId: input.agentId,
          topicId: 'topic-1',
          ...(input.newSession ? { sessionId: 'session-new' } : {}),
        }
      },
    })
    const switched = await service.command(createCommand('/agent sandbox:b:opencode', 'req-agent'))
    expect(switched.accepted).toBe(true)
    expect(calls.at(-1)).toEqual({ agentId: 'sandbox:b:opencode', newSession: false })
    const fresh = await service.command(createCommand('/agent new sandbox:c:opencode', 'req-agent-new'))
    expect(fresh.accepted).toBe(true)
    expect(calls.at(-1)).toEqual({ agentId: 'sandbox:c:opencode', newSession: true })
    expect(fresh.commandResult?.renderIntents[0]).toMatchObject({
      kind: 'text',
      text: expect.stringContaining('session-new'),
    })
    const rejecting = new SheCommandService({
      commands,
      tasks,
      events,
      clock,
      switchConversationAgent: async () => { throw new TopicManagementError('conflict', 'agent unavailable') },
    })
    const failed = await rejecting.command(createCommand('/agent missing', 'req-agent-fail'))
    expect(failed.accepted).toBe(false)
    expect(failed.commandResult?.renderIntents[0]).toMatchObject({
      kind: 'text',
      text: expect.stringContaining('agent unavailable'),
    })
  })

  it('lists and switches models through /model', async () => {
    const clock = new SystemClock()
    const events = new InMemoryEventStore()
    const tasks = new InMemoryTaskRepository()
    const commands = new TaskService({
      clock,
      ids: new SequentialIdGenerator(),
      topics: new InMemoryTopicRepository(),
      tasks,
      artifacts: new InMemoryArtifactRepository(),
      requests: new InMemoryTaskRequestStore(),
      events,
    })
    const selected: Array<{ providerId: string; modelId: string; routeId?: string; effort?: string }> = []
    const service = new SheCommandService({
      commands,
      tasks,
      events,
      clock,
      resolveModelCatalog: async () => ({
        current: { routeId: 'openai-main', providerId: 'she-proxy-openai-main', modelId: 'gpt-5.1' },
        models: [{
          routeId: 'openai-main',
          providerId: 'she-proxy-openai-main',
          modelId: 'gpt-5.1',
          name: 'GPT 5.1',
          variants: [],
          efforts: ['low', 'high'],
        }],
        supportsLiveSwitch: true,
      }),
      selectModel: async (_command, model) => {
        selected.push({
          providerId: model.providerId,
          modelId: model.modelId,
          ...(model.routeId === undefined ? {} : { routeId: model.routeId }),
          ...(model.effort === undefined ? {} : { effort: model.effort }),
        })
        return { live: true, model, sessionId: 'session-1' }
      },
    })
    const listed = await service.command(createCommand('/model', 'req-model-list'))
    expect(listed.accepted).toBe(true)
    expect(listed.commandResult?.renderIntents[0]).toMatchObject({ kind: 'card', title: 'SHE model' })
    const switched = await service.command(createCommand('/model she-proxy-openai-main/gpt-5.1', 'req-model-switch'))
    expect(switched.accepted).toBe(true)
    expect(selected.at(-1)).toEqual({ routeId: 'openai-main', providerId: 'she-proxy-openai-main', modelId: 'gpt-5.1' })
    const effort = await service.command(createCommand('/model effort high', 'req-model-effort'))
    expect(effort.accepted).toBe(true)
    expect(selected.at(-1)).toEqual({ routeId: 'openai-main', providerId: 'she-proxy-openai-main', modelId: 'gpt-5.1', effort: 'high' })
  })


  it('lists and sets another Agent model through /model agent', async () => {
    const { service, tasks } = createService()
    const selected: Array<{ agentId: string; providerId: string; modelId: string }> = []
    const withModels = new SheCommandService({
      commands: (service as unknown as { deps: { commands: TaskService } }).deps.commands,
      tasks,
      events: new InMemoryEventStore(),
      clock: new SystemClock(),
      resolveAgentModelCatalog: async (_command, agentId) => agentId === 'agent-b'
        ? {
            agentId,
            current: { providerId: 'openai', modelId: 'gpt-a' },
            models: [{ providerId: 'openai', modelId: 'gpt-a' }, { providerId: 'openai', modelId: 'gpt-b' }],
            supportsLiveSwitch: false,
            checkedAt: 1,
          }
        : undefined,
      selectAgentModel: async (_command, agentId, model) => {
        selected.push({ agentId, providerId: model.providerId, modelId: model.modelId })
        return {
          agentId,
          current: model,
          models: [{ providerId: 'openai', modelId: 'gpt-a' }, { providerId: 'openai', modelId: 'gpt-b' }],
          supportsLiveSwitch: false,
          checkedAt: 2,
        }
      },
    })
    const listed = await withModels.command(createCommand('/model agent agent-b', 'req-agent-model-list'))
    expect(listed.accepted).toBe(true)
    expect(listed.commandResult?.renderIntents[0]).toMatchObject({ kind: 'card', title: 'Agent model · agent-b' })
    const changed = await withModels.command(createCommand('/model agent agent-b openai/gpt-b', 'req-agent-model-set'))
    expect(changed.accepted).toBe(true)
    expect(selected).toEqual([{ agentId: 'agent-b', providerId: 'openai', modelId: 'gpt-b' }])
  })

  it('accepts ordinary messages, deduplicates idempotency keys and routes conversations to topics', async () => {
    const { service, tasks } = createService()
    const first = await service.message({ ...createMessage('implement feature'), idempotencyKey: 'feishu:message:m1' })
    expect(first).toMatchObject({ accepted: true, requestId: 'req-message' })
    expect(first.taskId).toBeTypeOf('string')
    expect(first.topicId).toBeTypeOf('string')
    const duplicate = await service.message({ ...createMessage('implement feature'), idempotencyKey: 'feishu:message:m1' })
    expect(duplicate.taskId).toBe(first.taskId)
    expect(duplicate.topicId).toBe(first.topicId)
    expect(await tasks.get(first.taskId!)).toMatchObject({ status: 'queued', topicId: first.topicId })

    const otherConversation = await service.message(createMessage('second conversation', 'req-other', 'chat-2'))
    expect(otherConversation.topicId).not.toBe(first.topicId)

    const list = await service.command(createCommand('/list', 'req-list'))
    expect(list.commandResult?.renderIntents[0]).toMatchObject({ kind: 'card', title: 'SHE tasks · 1' })
  })

  it('cancels the latest active task through /stop', async () => {
    const { service, tasks } = createService()
    const accepted = await service.message(createMessage('long running task'))
    const stopped = await service.command(createCommand('/stop', 'req-stop'))
    expect(stopped.accepted).toBe(true)
    expect(await tasks.get(accepted.taskId!)).toMatchObject({ status: 'cancelled' })
  })

  it('returns not-found and usage errors as render intents', async () => {
    const { service } = createService()
    const notFound = await service.command(createCommand('/she status missing', 'req-nf'))
    expect(notFound.accepted).toBe(false)
    const usage = await service.command(createCommand('/she submit', 'req-usage'))
    expect(usage.accepted).toBe(false)
  })
})

describe('resolveControlPlaneConfig', () => {
  it('uses SHE_HOME defaults and explicit environment overrides', () => {
    const defaults = resolveControlPlaneConfig({ SHE_HOME: '/srv/she' })
    expect(defaults.socketPath).toBe('/srv/she/run/control.sock')
    expect(defaults.databasePath).toBe('/srv/she/state/she.db')
    expect(defaults.approvalDatabasePath).toBe('/srv/she/state/approvals.db')
    expect(defaults.proposalStorePath).toBe('/srv/she/state/proposals.json')
    expect(defaults.workTaskStorePath).toBe('/srv/she/state/work-tasks.json')
    expect(defaults.materializationReconcileMs).toBe(30_000)
    expect(defaults.materializationMaxAttempts).toBe(5)
    expect(defaults.materializationRetryDelayMs).toBe(5_000)
    expect(defaults.materializationPendingStaleMs).toBe(60_000)
    expect(defaults.approvalActorMaxSkewMs).toBe(300_000)
    expect(defaults.approvalExpiryPollMs).toBe(5_000)
    expect(defaults.approvalGrantsPath).toBe('/srv/she/state/approval-grants.json')
    expect(defaults.taskExecutionGrantsPath).toBe('/srv/she/state/task-execution-grants.json')
    expect(defaults.modelProxyEnabled).toBe(true)
    expect(defaults.modelProxySocketPath).toBe('/srv/she/run/model-proxy.sock')
    expect(defaults.modelProxyCapabilitiesPath).toBe('/srv/she/state/model-proxy/capabilities.json')
    expect(defaults.modelProxyPriceTablePath).toBe('/srv/she/state/model-proxy/prices.json')
    expect(defaults.secretaryRoutesPath).toBe('/srv/she/config/secretary-routes.json')

    const longHome = resolveControlPlaneConfig({ SHE_HOME: `/srv/${'x'.repeat(180)}` })
    expect(Buffer.byteLength(longHome.socketPath, 'utf8')).toBeLessThanOrEqual(100)
    expect(Buffer.byteLength(longHome.modelProxySocketPath, 'utf8')).toBeLessThanOrEqual(100)
    expect(Buffer.byteLength(longHome.brokerSocketPath, 'utf8')).toBeLessThanOrEqual(100)
    expect(longHome.socketPath).not.toContain('x'.repeat(20))

    const overridden = resolveControlPlaneConfig({
      SHE_HOME: '/srv/she',
      SHE_RUNTIME_DIR: '/run/user/1000/she',
      SHE_STATE_HOME: '/state',
      SHE_CONFIG_HOME: '/config',
      SHE_CONTROL_SOCKET: '/tmp/custom.sock',
      SHE_DB_PATH: '/tmp/custom.db',
      SHE_APPROVAL_DB_PATH: '/tmp/approvals.db',
      SHE_PROPOSAL_STORE_FILE: '/tmp/proposals.json',
      SHE_WORK_TASK_STORE_FILE: '/tmp/work-tasks.json',
      SHE_APPROVAL_PRINCIPAL_ID: 'pwa:owner',
      SHE_APPROVAL_ACTOR_SECRET_FILE: '/run/secrets/approval-actor',
      SHE_APPROVAL_ACTOR_MAX_SKEW_MS: '60000',
      SHE_APPROVAL_EXPIRY_POLL_MS: '0',
      SHE_APPROVAL_GRANTS_FILE: '/tmp/approval-grants.json',
      SHE_TASK_EXECUTION_GRANTS_FILE: '/tmp/task-execution-grants.json',
      SHE_MATERIALIZATION_RECONCILE_MS: '0',
      SHE_MATERIALIZATION_MAX_ATTEMPTS: '7',
      SHE_MATERIALIZATION_RETRY_DELAY_MS: '1000',
      SHE_MATERIALIZATION_PENDING_STALE_MS: '120000',
    })
    expect(overridden).toMatchObject({
      socketPath: '/tmp/custom.sock',
      databasePath: '/tmp/custom.db',
      approvalDatabasePath: '/tmp/approvals.db',
      proposalStorePath: '/tmp/proposals.json',
      workTaskStorePath: '/tmp/work-tasks.json',
      approvalPrincipalId: 'pwa:owner',
      approvalActorSecretFile: '/run/secrets/approval-actor',
      approvalActorMaxSkewMs: 60_000,
      approvalExpiryPollMs: 0,
      approvalGrantsPath: '/tmp/approval-grants.json',
      taskExecutionGrantsPath: '/tmp/task-execution-grants.json',
      materializationReconcileMs: 0,
      materializationMaxAttempts: 7,
      materializationRetryDelayMs: 1_000,
      materializationPendingStaleMs: 120_000,
      tokenFile: '/config/token',
    })
  })
  it('routes /backup commands through the shared group backup handlers', async () => {
    const calls: string[] = []
    const { service } = createService({
      async preview(groupId, actor) {
        calls.push(`preview:${groupId}:${actor.kind}:${actor.id}`)
        return {
          previewId: 'preview-1', schema: 1, groupId, generatedAt: 1_000,
          sources: [], fileCount: 0, totalBytes: 0, warnings: [], scopeDigest: 'a'.repeat(64),
        }
      },
      async start(groupId, input, actor) {
        calls.push(`start:${groupId}:${input.previewId}:${actor.channel}`)
        return {
          id: 'job-1', schema: 1, groupId, requestedBy: actor, mode: 'full', state: 'queued',
          progress: { filesTotal: 0, filesDone: 0, bytesTotal: 0, bytesUploaded: 0 }, createdAt: 1_000,
        }
      },
      async list(groupId) { calls.push(`list:${groupId}`); return [] },
      async get(groupId, jobId) { calls.push(`get:${groupId}:${jobId}`); return undefined },
    })
    const preview = await service.command(createCommand('/backup preview team-a', 'req-backup-preview'))
    expect(preview.accepted).toBe(true)
    const run = await service.command(createCommand('/backup run team-a preview-1 ' + 'a'.repeat(64), 'req-backup-run'))
    expect(run.accepted).toBe(true)
    await service.command(createCommand('/backup list team-a', 'req-backup-list'))
    await service.command(createCommand('/backup status team-a job-1', 'req-backup-status'))
    expect(calls).toEqual([
      'preview:team-a:user:user-1',
      'start:team-a:preview-1:api',
      'list:team-a',
      'get:team-a:job-1',
    ])
  })

})
