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
import type { Task, Topic } from '@she/core'
import type { GatewayCommandInvocation, GatewayMessageEvent } from '@she/protocol'
import { SheCommandService, resolveControlPlaneConfig, type SheCommandServiceDeps } from '@she/control-plane'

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

function createService(overrides: Partial<Pick<SheCommandServiceDeps, 'resolveTeamAgentGroups' | 'submitCommand' | 'agentSessions' | 'resolveCommandRoute' | 'agentRoutes'>> = {}) {
  const clock = new SystemClock()
  const events = new InMemoryEventStore()
  const tasks = new InMemoryTaskRepository()
  const topics = new InMemoryTopicRepository()
  const commands = new TaskService({
    clock,
    ids: new SequentialIdGenerator(),
    topics,
    tasks,
    artifacts: new InMemoryArtifactRepository(),
    requests: new InMemoryTaskRequestStore(),
    events,
  })
  return { service: new SheCommandService({ commands, tasks, events, clock, ...overrides }), tasks, topics }
}

describe('SheCommandService', () => {
  it('returns a categorized help card with one command per block', async () => {
    const { service } = createService()
    const help = await service.command(createCommand('/help'))
    expect(help.accepted).toBe(true)
    const helpIntent = help.commandResult?.renderIntents[0]
    if (helpIntent?.kind !== 'card') throw new Error('help card expected')
    expect(helpIntent.title).toBe('SHE help')
    expect(helpIntent.blocks.filter(block => block.type === 'text').map(block => block.text)).toEqual([
      'Available commands, grouped by purpose.',
      '**Tasks**',
      '`/submit <request>` — enqueue a task',
      '`/list` — list tasks in this conversation',
      '`/status <task-id>` — show task status',
      '`/cancel <task-id>` — cancel a queued or running task',
      '`/stop` — cancel the latest active task in this conversation',
      '**Models**',
      '`/model` — show the current model and available models',
      '`/model agent` — list TeamGroup agents and their current models',
      '`/model <provider>/<model>` — switch this agent model',
      '`/model effort <level>` — set reasoning effort for the current model',
      '**Sessions**',
      '`/session` — list sessions for this conversation and Agent',
      '`/session new` — create a new session and make it preferred',
      '`/session use <session-id>` — select an existing session',
      '`/session resume <session-id>` — resume a closed session and select it',
      '**Owner routing**',
      '`/connect` — list Agents the owner may route this conversation to',
      '`/connect <agent-id>` — select the entry Agent for this owner conversation',
      '**General**',
      '`/agent` — list agents in the current TeamGroup',
      '`/help` — show this command list',
      '`/she <command>` — legacy alias for any SHE command',
    ])
    expect(helpIntent.blocks.every(block => block.type === 'text')).toBe(true)

    const legacy = await service.command(createCommand('/she help'))
    expect(legacy.accepted).toBe(true)
    const unknown = await service.command(createCommand('/nope'))
    expect(unknown.accepted).toBe(false)
    expect(unknown.commandResult?.renderIntents[0]).toMatchObject({ kind: 'text' })
  })




  it('scopes user task visibility and denies model switching', async () => {
    const { service, tasks, topics } = createService({
      resolveCommandRoute: () => ({
        agentId: 'agent-a',
        access: {
          kind: 'user',
          principalId: 'user-1',
          connectorId: 'feishu-owner',
          boundAgentId: 'agent-a',
          grantId: 'grant-1',
        },
      }),
      resolveModelCatalog: async () => ({ models: [], supportsLiveSwitch: false }),
    })
    const task = (id: string, agentId: string): Task => ({
      id,
      topicId: 'topic-1',
      seq: id === 'task-a' ? 1 : 2,
      status: 'queued',
      priority: 'normal',
      risk: 'low',
      requestHash: `hash-${id}`,
      requestExcerpt: id,
      idempotencyKey: null,
      attachments: [],
      originMessageId: null,
      lastReportMessageId: null,
      agentSessionId: null,
      sandboxName: null,
      agentId,
      reportArtifactId: null,
      error: null,
      createdAt: 1,
      updatedAt: 1,
      startedAt: null,
      finishedAt: null,
    })
    const topic: Topic = {
      id: 'topic-1',
      conversationKey: 'chat-1',
      displayNo: '1',
      title: 'chat',
      workspaceKey: 'default',
      status: 'active',
      activeTaskId: null,
      createdAt: 1,
      updatedAt: 1,
      lastActiveAt: 1,
    }
    await topics.save(topic)
    await tasks.save(task('task-a', 'agent-a'))
    await tasks.save(task('task-b', 'agent-b'))

    const list = await service.command(createCommand('/list'))
    const listCard = list.commandResult?.renderIntents[0]
    if (listCard?.kind !== 'card') throw new Error('task list card expected')
    const listBlock = listCard.blocks.find(block => block.type === 'list')
    if (listBlock?.type !== 'list') throw new Error('task list block expected')
    expect(listBlock.items.map(item => item.id)).toEqual(['task-a'])

    const crossAgent = await service.command(createCommand('/status task-b'))
    expect(crossAgent.accepted).toBe(false)
    expect(crossAgent.commandResult?.renderIntents[0]).toMatchObject({
      kind: 'text',
      text: expect.stringMatching(/只能查看自己绑定 Agent/),
    })

    const deniedModel = await service.command(createCommand('/model'))
    expect(deniedModel.accepted).toBe(false)
    expect(deniedModel.commandResult?.renderIntents[0]).toMatchObject({
      kind: 'text',
      text: expect.stringMatching(/不能切换模型/),
    })
  })

  it('allows owner /connect target selection and denies user principals', async () => {
    const selected: string[] = []
    const { service } = createService({
      resolveCommandRoute: command => ({
        agentId: 'agent-a',
        access: command.actor.id === 'owner-1'
          ? { kind: 'owner', principalId: 'owner-1', connectorId: 'feishu-owner' }
          : { kind: 'user', principalId: 'user-1', connectorId: 'feishu-owner', boundAgentId: 'agent-a', grantId: 'grant-1' },
      }),
      agentRoutes: {
        list: async () => [
          { agentId: 'agent-a', displayName: 'Agent A', canCoordinate: false },
          { agentId: 'agent-b', displayName: 'Agent B', canCoordinate: true },
        ],
        select: async (_command, agentId) => {
          selected.push(agentId)
          return { agentId, routeId: 'route-1' }
        },
      },
    })
    const owner = createCommand('/connect')
    owner.actor.id = 'owner-1'
    const listed = await service.command(owner)
    const card = listed.commandResult?.renderIntents[0]
    if (card?.kind !== 'card') throw new Error('owner routing card expected')
    expect(card.title).toBe('SHE owner Agent routing')

    const selectedResult = await service.command({ ...owner, requestId: 'req-connect', rawCommand: '/connect agent-b' })
    expect(selectedResult.accepted).toBe(true)
    expect(selected).toEqual(['agent-b'])

    const user = createCommand('/connect agent-b', 'req-user-connect')
    const denied = await service.command(user)
    expect(denied.accepted).toBe(false)
    expect(denied.commandResult?.renderIntents[0]).toMatchObject({
      kind: 'text',
      text: expect.stringMatching(/只有 owner/),
    })
  })

  it('denies user principals access to whole-team discovery commands', async () => {
    const { service } = createService({
      resolveCommandRoute: () => ({
        agentId: 'worker-a',
        access: {
          kind: 'user',
          principalId: 'user-1',
          connectorId: 'feishu-owner',
          boundAgentId: 'worker-a',
          grantId: 'grant-1',
        },
      }),
      resolveTeamAgentGroups: async () => {
        throw new Error('user must not reach team discovery')
      },
    })
    for (const command of ['/agent', '/model agent']) {
      const result = await service.command(createCommand(command))
      expect(result.accepted).toBe(false)
      expect(result.commandResult?.renderIntents[0]).toMatchObject({
        kind: 'text',
        text: expect.stringMatching(/普通 user/),
      })
    }
  })

  it('lists TeamGroup agents and their models through /agent and /model agent', async () => {
    const { service } = createService({
      resolveTeamAgentGroups: async () => ([{
        groupId: 'team-alpha',
        name: 'Team Alpha',
        topicId: 'topic-alpha',
        members: [
          {
            agentId: 'secretary-a',
            displayName: 'Secretary A',
            role: 'secretary',
            enabled: true,
            model: { providerId: 'proxy-openai', modelId: 'gpt-5.1', effort: 'high' },
          },
          {
            agentId: 'worker-a',
            displayName: 'Worker A',
            role: 'worker',
            enabled: true,
          },
        ],
      }]),
    })
    const agents = await service.command(createCommand('/agent'))
    const agentIntent = agents.commandResult?.renderIntents[0]
    if (agentIntent?.kind !== 'card') throw new Error('agent card expected')
    expect(agentIntent.title).toBe('SHE agents')
    expect(agentIntent.blocks.filter(block => block.type === 'text').map(block => block.text)).toEqual([
      '**Team Alpha** · `team-alpha` · topic `topic-alpha`',
      '`secretary-a` · Secretary A · secretary',
      '`worker-a` · Worker A · worker',
    ])

    const models = await service.command(createCommand('/model agent'))
    const modelIntent = models.commandResult?.renderIntents[0]
    if (modelIntent?.kind !== 'card') throw new Error('agent model card expected')
    expect(modelIntent.title).toBe('SHE agent models')
    expect(modelIntent.blocks.filter(block => block.type === 'text').map(block => block.text)).toEqual([
      '**Team Alpha** · `team-alpha` · topic `topic-alpha`',
      '`secretary-a` · Secretary A · secretary · model `proxy-openai/gpt-5.1 · high`',
      '`worker-a` · Worker A · worker · model not configured',
    ])
  })

  it('lists, creates, selects and resumes gateway sessions', async () => {
    const calls: string[] = []
    const session = (sessionId: string, state: string, preferred = false) => ({
      sessionId,
      topicId: 'topic-alpha',
      agentId: 'secretary-a',
      state,
      updatedAt: 1_700_000_000_000,
      preferred,
    })
    const { service } = createService({
      agentSessions: {
        list: async () => {
          calls.push('list')
          return {
            topicId: 'topic-alpha',
            agentId: 'secretary-a',
            preferredSessionId: 'session-1',
            sessions: [session('session-1', 'idle', true), session('session-2', 'closed')],
          }
        },
        create: async () => {
          calls.push('create')
          return session('session-3', 'starting', true)
        },
        use: async (_command, sessionId) => {
          calls.push(`use:${sessionId}`)
          return session(sessionId, 'idle', true)
        },
        resume: async (_command, sessionId) => {
          calls.push(`resume:${sessionId}`)
          return session(sessionId, 'idle', true)
        },
      },
    })

    const listed = await service.command(createCommand('/session'))
    const listedIntent = listed.commandResult?.renderIntents[0]
    if (listedIntent?.kind !== 'card') throw new Error('session card expected')
    expect(listedIntent.title).toBe('SHE sessions')
    expect(listedIntent.blocks.filter(block => block.type === 'text').map(block => block.text)).toEqual([
      '**Sessions**',
      '✓ `session-1` · idle · 2023-11-14T22:13:20.000Z',
      '• `session-2` · closed · 2023-11-14T22:13:20.000Z',
    ])

    const created = await service.command(createCommand('/session new'))
    expect(created.accepted).toBe(true)
    expect(created.commandResult?.renderIntents[0]).toMatchObject({ kind: 'text' })
    const used = await service.command(createCommand('/session use session-1'))
    const resumed = await service.command(createCommand('/session resume session-2'))
    expect(used.accepted).toBe(true)
    expect(resumed.accepted).toBe(true)
    expect(calls).toEqual(['list', 'create', 'use:session-1', 'resume:session-2'])
  })

  it('routes /submit through the shared task submitter so it can reuse a session', async () => {
    const seen: Array<{ agentId?: string; request: string; sessionMode?: string }> = []
    const { service } = createService({
      submitCommand: async (_command, route, request) => {
        seen.push({
          ...(route.agentId === undefined ? {} : { agentId: route.agentId }),
          request,
          sessionMode: 'reuse',
        })
        return { taskId: 'task-routed', topicId: 'topic-routed' }
      },
    })
    const submitted = await service.command(createCommand('/submit implement feature'))
    expect(submitted).toMatchObject({ accepted: true, taskId: 'task-routed', topicId: 'topic-routed' })
    expect(seen).toEqual([{ request: 'implement feature', sessionMode: 'reuse' }])
  })

  it('explains when no TeamGroup is available', async () => {
    const { service } = createService({ resolveTeamAgentGroups: async () => [] })
    const agents = await service.command(createCommand('/agent'))
    expect(agents.accepted).toBe(false)
    expect(agents.commandResult?.renderIntents[0]).toMatchObject({
      kind: 'text',
      text: 'The connected Secretary Agent does not belong to an enabled TeamGroup.',
    })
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
    const service = new SheCommandService({
      commands,
      tasks,
      events,
      clock,
      resolveCommandRoute: () => ({
        agentId: 'sandbox:sbx-secretary:dsh',
        routeId: 'connector:feishu-owner',
      }),
    })
    const submitted = await service.command(createCommand('/submit connector-bound task', 'req-connector-submit'))
    expect(submitted.accepted).toBe(true)
    expect(await tasks.get(submitted.taskId!)).toMatchObject({
      agentId: 'sandbox:sbx-secretary:dsh',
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
})
