import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  InMemoryAgentSessionPreferenceRepository,
  InMemoryAgentSessionRepository,
  InMemoryArtifactRepository,
  InMemoryConversationBindingRepository,
  InMemoryConversationRouteRepository,
  InMemoryEventStore,
  InMemoryTaskRepository,
  InMemoryTaskRequestStore,
  InMemoryTopicAgentSessionPreferenceRepository,
  InMemoryTopicRepository,
  SequentialIdGenerator,
  SystemClock,
  TaskService,
  TopicManagementService,
} from '@she/control'
import type { GatewayCommandInvocation, TaskWaitResultView } from '@she/protocol'
import {
  ContextCompactionService,
  COMPACT_HANDOVER_METADATA_KEY,
  COMPACT_SUMMARY_INSTRUCTION,
  COMPACT_SUMMARY_MARKER,
  buildCompactOpener,
  consumeSessionCompactHandover,
  extractSessionCompactTurns,
  normalizeCompactSummary,
  parseCompactCommandArgs,
  type CompactionRoute,
  type ContextCompactionTarget,
} from '../src/context-compaction-service.js'
import { ConversationRouteService } from '../src/conversation-route-service.js'
import { GatewaySessionCommandService } from '../src/gateway-session-commands.js'
import type { GatewayAccessContext } from '../src/gateway-principal-resolver.js'

const cleanup: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

function makeCommand(overrides: Partial<GatewayCommandInvocation> = {}): GatewayCommandInvocation {
  return {
    kind: 'command',
    requestId: 'req-compact',
    rawCommand: '/compact',
    connectorId: 'conn-1',
    actor: { id: 'user-1', kind: 'user' },
    conversation: { id: 'chat-1', kind: 'group' },
    ...overrides,
  }
}

async function createHarness(options: {
  readonly wait?: (taskId: string, signal?: AbortSignal) => Promise<TaskWaitResultView>
  readonly summaryReply?: string
  readonly targetSessionId?: string
  readonly activeTask?: boolean
  readonly mkdirImpl?: (path: string, opts: { recursive: true; mode?: number }) => Promise<unknown>
} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'she-compact-'))
  cleanup.push(async () => { await rm(dir, { recursive: true, force: true }) })
  const clock = new SystemClock()
  const ids = new SequentialIdGenerator()
  const topics = new InMemoryTopicRepository()
  const tasks = new InMemoryTaskRepository()
  const requests = new InMemoryTaskRequestStore()
  const artifacts = new InMemoryArtifactRepository()
  const events = new InMemoryEventStore()
  const sessions = new InMemoryAgentSessionRepository()
  const sessionsPrefs = new InMemoryAgentSessionPreferenceRepository()
  const topicPrefs = new InMemoryTopicAgentSessionPreferenceRepository()
  const bindings = new InMemoryConversationBindingRepository()
  const routeRepo = new InMemoryConversationRouteRepository()
  const commands = new TaskService({ clock, ids, topics, tasks, artifacts, requests, events })
  const oldSessionId = 'session-old'
  await sessions.save({
    id: oldSessionId,
    workspaceId: 'ws-1',
    agentId: 'agent-1',
    adapterId: 'codex',
    workspaceKey: 'ws-1',
    state: 'idle',
    createdAt: clock.now(),
    updatedAt: clock.now(),
  })
  const access: GatewayAccessContext = {
    kind: 'user',
    principalId: 'user-1',
    connectorId: 'conn-1',
    boundAgentId: 'agent-1',
  }
  const worker = {
    id: 'agent-1',
    displayName: 'Agent 1',
    kind: 'codex' as const,
    adapterId: 'codex',
    runtime: 'sandbox' as const,
    sandboxName: 'sbx-agent-1',
    health: 'healthy' as const,
    enabled: true,
    agentRole: 'worker' as const,
    capabilities: ['agent.prompt'],
  }
  const getAgent = async (agentId: string) => agentId === worker.id ? worker : undefined
  const topicManagement = new TopicManagementService({
    clock,
    ids,
    topics,
    tasks,
    bindings,
    sessions,
    topicSessionPreferences: topicPrefs,
    events,
  })
  const routes = new ConversationRouteService({
    routes: routeRepo,
    topics,
    sessions,
    getAgent,
    clock,
    ids,
    events,
  })
  const conversationKey = 'chat-1'
  const state: {
    sessionId: string | undefined
    created: number
    order: string[]
    archiveFilesAtReset: number
    submissions: Array<{ readonly request: string; readonly sessionId?: string }>
    canceled: string[]
  } = {
    sessionId: options.targetSessionId ?? oldSessionId,
    created: 0,
    order: [],
    archiveFilesAtReset: -1,
    submissions: [],
    canceled: [],
  }
  await routes.remember({
    connectorId: 'conn-1',
    conversationKey,
    workspaceId: 'ws-1',
    agentId: 'agent-1',
    agentSessionId: oldSessionId,
    selectedBy: { kind: 'system', id: 'test' },
  })
  const sessionCommands = new GatewaySessionCommandService({
    clock,
    ids,
    events,
    topics,
    sessions,
    preferences: topicPrefs,
    sessionPreferences: sessionsPrefs,
    routes,
    topicManagement,
    connectors: () => [],
    resolveBoundRoute: async () => ({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      connectorId: 'conn-1',
      conversationKey,
      groupShared: true,
      access,
    }),
    authorizeOwner: async () => undefined,
    getAgent,
  })

  const recordTurn = async (user: string, assistant: string): Promise<string> => {
    const submitted = await commands.submit({
      workspaceId: 'ws-1',
      request: user,
      agentId: 'agent-1',
      agentSessionId: oldSessionId,
      sessionMode: 'reuse',
    })
    const taskId = submitted.task.id
    await events.append([
      {
        eventId: ids.next('event'),
        aggregateType: 'task',
        aggregateId: taskId,
        type: 'task.user_message',
        occurredAt: clock.now(),
        payload: { taskId, text: user },
      } as never,
      {
        eventId: ids.next('event'),
        aggregateType: 'task',
        aggregateId: taskId,
        type: 'task.agent_event',
        occurredAt: clock.now(),
        payload: { taskId, event: { kind: 'text-delta', text: assistant } },
      } as never,
    ])
    await tasks.save({ ...submitted.task, status: 'succeeded', updatedAt: clock.now() })
    return taskId
  }
  if (options.activeTask === true) {
    await commands.submit({
      workspaceId: 'ws-1',
      request: 'still running',
      agentId: 'agent-1',
      agentSessionId: oldSessionId,
      sessionMode: 'reuse',
    })
  }

  let summaryTaskCounter = 0
  const summaryReply = options.summaryReply ?? '## 摘要\n\n### 背景与目标\n- 做事'
  const defaultWait = async (taskId: string): Promise<TaskWaitResultView> => ({
    task: { taskId, status: 'succeeded', excerpt: 'summary', createdAt: 1, updatedAt: 1 } as never,
    terminal: true,
    timedOut: false,
    replyText: summaryReply,
  })

  const resolveTarget = async (): Promise<ContextCompactionTarget> => ({
    connectorId: 'conn-1',
    workspaceId: 'ws-1',
    agentId: 'agent-1',
    ...(state.sessionId === undefined ? {} : { sessionId: state.sessionId }),
    conversationKey,
    groupShared: true,
    access,
  })

  const service = new ContextCompactionService({
    sessions,
    tasks,
    events,
    clock,
    ids,
    resolveTarget,
    createSession: async command => {
      state.order.push('createSession')
      state.archiveFilesAtReset = (await readdir(dir).catch(() => [])).length
      const created = await sessionCommands.create(command)
      state.created += 1
      state.sessionId = created.sessionId
      return { sessionId: created.sessionId }
    },
    submitTask: async (_command, route: CompactionRoute, request: string) => {
      state.order.push(request === COMPACT_SUMMARY_INSTRUCTION ? 'submitSummary' : 'submitOpener')
      state.submissions.push({
        request,
        ...(route.agentSessionId === undefined ? {} : { sessionId: route.agentSessionId }),
      })
      if (request === COMPACT_SUMMARY_INSTRUCTION) {
        summaryTaskCounter += 1
        return { taskId: `task-summary-${String(summaryTaskCounter)}` }
      }
      return { taskId: 'task-opener-1' }
    },
    waitTask: async (taskId, waitOptions) => {
      state.order.push('wait')
      if (options.wait !== undefined) {
        return await options.wait(taskId, waitOptions.signal)
      }
      return await defaultWait(taskId)
    },
    cancelTask: async taskId => { state.canceled.push(taskId) },
    archiveDirFor: () => dir,
    ...(options.mkdirImpl === undefined ? {} : { mkdirImpl: options.mkdirImpl }),
  })

  return {
    dir,
    clock,
    ids,
    events,
    tasks,
    sessions,
    commands,
    routes,
    service,
    state,
    recordTurn,
    access,
    oldSessionId,
    getSessionId: () => state.sessionId,
  }
}

describe('/compact command parsing and helpers', () => {
  it('parses [N] and optional question like feishu4dsh', () => {
    expect(parseCompactCommandArgs('')).toEqual({ keepTurns: 0, question: '' })
    expect(parseCompactCommandArgs('2')).toEqual({ keepTurns: 2, question: '' })
    expect(parseCompactCommandArgs('2 下一步做什么')).toEqual({ keepTurns: 2, question: '下一步做什么' })
    expect(parseCompactCommandArgs('继续做')).toEqual({ keepTurns: 0, question: '继续做' })
    expect(parseCompactCommandArgs('999 多轮')).toEqual({ keepTurns: 50, question: '多轮' })
  })

  it('strips model preamble before the first markdown heading', () => {
    expect(normalizeCompactSummary('思考：先总结\n\n# 标题\n\n内容')).toBe('# 标题\n\n内容')
    expect(normalizeCompactSummary('  plain text  ')).toBe('plain text')
  })

  it('budgets verbatim tails newest-first and appends the question', () => {
    const opener = buildCompactOpener({
      summary: '# S',
      tails: ['oldest-oldest', 'newer-tail', 'newest-tail'],
      question: '接下来？',
      tailCharBudget: 22,
    })
    expect(opener).toContain(COMPACT_SUMMARY_INSTRUCTION.length > 0 ? '## 上一会话摘要' : '')
    expect(opener).toContain('## 新问题')
    expect(opener).toContain('接下来？')
    expect(opener).toContain('newest-tail')
    expect(opener).toContain('（……超出预算已截断')
  })
})

describe('ContextCompactionService', () => {
  it('summarizes, archives before reset, opens a fresh session and consumes handover once', async () => {
    const h = await createHarness()
    await h.recordTurn('第一轮问题', '第一轮回答')
    await h.recordTurn('第二轮问题', '第二轮回答')
    await h.recordTurn('第三轮问题', '第三轮回答')
    const outcome = await h.service.compact(makeCommand(), {
      conversationKey: 'chat-1',
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      agentSessionId: h.oldSessionId,
      access: h.access,
      groupShared: true,
    }, { keepTurns: 2, question: '' })
    if (outcome.status !== 'compacted') throw new Error(`unexpected: ${outcome.status}`)
    expect(outcome.newSessionId).not.toBe(h.oldSessionId)
    expect(outcome.tailTurns).toBe(2)
    expect(outcome.taskId).toBeUndefined()
    expect(existsSync(outcome.archivePath)).toBe(true)
    expect(h.state.order).toEqual(['submitSummary', 'wait', 'createSession'])
    // Archive/handover files were already on disk when the destructive reset ran.
    expect(h.state.archiveFilesAtReset).toBe(2)
    const archive = await readFile(outcome.archivePath, 'utf8')
    expect(archive).toContain('# SHE 会话压缩摘要')
    expect(archive).toContain(h.oldSessionId)
    expect(archive).toContain('### 背景与目标')
    expect(archive).not.toContain('思考：先总结')
    expect(h.state.submissions).toHaveLength(1)
    expect(h.state.submissions[0]?.request).toBe(COMPACT_SUMMARY_INSTRUCTION)
    expect(h.state.submissions[0]?.sessionId).toBe(h.oldSessionId)

    const fresh = await h.sessions.get(outcome.newSessionId)
    expect(fresh?.metadata?.[COMPACT_HANDOVER_METADATA_KEY]).toBe(outcome.handoverPath)
    const route = await h.routes.get('conn-1', 'chat-1')
    expect(route?.activeAgentSessionId).toBe(outcome.newSessionId)

    // The fresh session's next task receives the summary + tail exactly once.
    const prefix = await consumeSessionCompactHandover({ sessions: h.sessions, clock: h.clock }, outcome.newSessionId)
    expect(prefix).toContain('## 上一会话摘要')
    expect(prefix).toContain('### 背景与目标')
    expect(prefix).toContain('第二轮问题')
    expect(prefix).toContain('第三轮问题')
    expect(prefix).toContain('## 用户消息')
    expect(await consumeSessionCompactHandover({ sessions: h.sessions, clock: h.clock }, outcome.newSessionId)).toBeUndefined()
    expect((await h.sessions.get(outcome.newSessionId))?.metadata?.[COMPACT_HANDOVER_METADATA_KEY]).toBeUndefined()
  })

  it('submits the handover opener with question into the new session and returns its taskId', async () => {
    const h = await createHarness()
    await h.recordTurn('旧问题', '旧回答')
    const outcome = await h.service.compact(makeCommand(), {
      conversationKey: 'chat-1',
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      agentSessionId: h.oldSessionId,
      access: h.access,
      groupShared: true,
    }, { keepTurns: 1, question: '下一步怎么做？' })
    if (outcome.status !== 'compacted') throw new Error(`unexpected: ${outcome.status}`)
    expect(outcome.taskId).toBe('task-opener-1')
    expect(outcome.tailTurns).toBe(1)
    expect(h.state.submissions).toHaveLength(2)
    expect(h.state.submissions[1]?.sessionId).toBe(outcome.newSessionId)
    expect(h.state.submissions[1]?.request).toContain('## 新问题')
    expect(h.state.submissions[1]?.request).toContain('下一步怎么做？')
    expect(h.state.submissions[1]?.request).toContain('旧问题')
    const fresh = await h.sessions.get(outcome.newSessionId)
    expect(fresh?.metadata?.[COMPACT_HANDOVER_METADATA_KEY]).toBeUndefined()
  })

  it('leaves the session untouched when the summary is empty or the task fails', async () => {
    const empty = await createHarness({ summaryReply: '   ' })
    await empty.recordTurn('问题', '回答')
    const emptyOutcome = await empty.service.compact(makeCommand(), {
      conversationKey: 'chat-1',
      agentId: 'agent-1',
      access: empty.access,
    }, { keepTurns: 0, question: '' })
    expect(emptyOutcome).toMatchObject({ status: 'failed', reason: 'empty_summary' })
    expect(empty.state.created).toBe(0)
    expect(empty.getSessionId()).toBe(empty.oldSessionId)
    expect(await readdir(empty.dir)).toEqual([])

    const failed = await createHarness({
      wait: async taskId => ({
        task: { taskId, status: 'failed', error: { message: 'model unavailable' } } as never,
        terminal: true,
        timedOut: false,
      }),
    })
    await failed.recordTurn('问题', '回答')
    const failedOutcome = await failed.service.compact(makeCommand(), {
      conversationKey: 'chat-1',
      agentId: 'agent-1',
      access: failed.access,
    }, { keepTurns: 0, question: '' })
    expect(failedOutcome).toMatchObject({ status: 'failed', reason: 'summary_task_failed' })
    expect(failed.state.created).toBe(0)
    expect(await failed.routes.get('conn-1', 'chat-1')).toMatchObject({ activeAgentSessionId: failed.oldSessionId })
  })

  it('times out, cancels the summary task and keeps the session', async () => {
    const h = await createHarness({
      wait: async taskId => ({
        task: { taskId, status: 'running' } as never,
        terminal: false,
        timedOut: true,
      }),
    })
    await h.recordTurn('问题', '回答')
    const outcome = await h.service.compact(makeCommand(), {
      conversationKey: 'chat-1',
      agentId: 'agent-1',
      access: h.access,
    }, { keepTurns: 0, question: '' })
    expect(outcome).toMatchObject({ status: 'failed', reason: 'timeout' })
    expect(h.state.canceled).toEqual(['task-summary-1'])
    expect(h.state.created).toBe(0)
  })

  it('is busy while a task is running or another compaction is in flight', async () => {
    const active = await createHarness({ activeTask: true })
    await active.recordTurn('问题', '回答')
    const busyOutcome = await active.service.compact(makeCommand(), {
      conversationKey: 'chat-1',
      agentId: 'agent-1',
      access: active.access,
    }, { keepTurns: 0, question: '' })
    expect(busyOutcome.status).toBe('busy')

    let release!: (value: TaskWaitResultView) => void
    const waiting = await createHarness({
      wait: async taskId => await new Promise<TaskWaitResultView>(resolve => {
        release = resolve
        void taskId
      }),
    })
    await waiting.recordTurn('问题', '回答')
    const route: CompactionRoute = {
      conversationKey: 'chat-1',
      agentId: 'agent-1',
      access: waiting.access,
    }
    const first = waiting.service.compact(makeCommand(), route, { keepTurns: 0, question: '' })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(waiting.service.isCompacting(route)).toBe(true)
    const second = await waiting.service.compact(makeCommand({ requestId: 'req-2' }), route, { keepTurns: 0, question: '' })
    expect(second.status).toBe('busy')
    release({
      task: { taskId: 'task-summary-1', status: 'succeeded' } as never,
      terminal: true,
      timedOut: false,
      replyText: '# 摘要\n\n内容',
    })
    expect((await first).status).toBe('compacted')
    expect(waiting.service.isCompacting(route)).toBe(false)
  })

  it('enforces single-flight before the first await', async () => {
    let release!: (value: TaskWaitResultView) => void
    let waitStarted!: () => void
    const waitStartedPromise = new Promise<void>(resolve => { waitStarted = resolve })
    const h = await createHarness({
      wait: async taskId => await new Promise<TaskWaitResultView>(resolve => {
        release = resolve
        waitStarted()
        void taskId
      }),
    })
    await h.recordTurn('问题', '回答')
    const route: CompactionRoute = {
      conversationKey: 'chat-1',
      agentId: 'agent-1',
      access: h.access,
    }
    const first = h.service.compact(makeCommand(), route, { keepTurns: 0, question: '' })
    await expect(h.service.compact(makeCommand({ requestId: 'req-concurrent' }), route, { keepTurns: 0, question: '' }))
      .resolves.toMatchObject({ status: 'busy' })
    await waitStartedPromise
    release({
      task: { taskId: 'task-summary-1', status: 'succeeded' } as never,
      terminal: true,
      timedOut: false,
      replyText: '# 摘要\n\n内容',
    })
    await expect(first).resolves.toMatchObject({ status: 'compacted' })
  })

  it('cancel aborts an in-flight compaction, cancels the summary task and keeps the session', async () => {
    const h = await createHarness({
      wait: async (taskId, signal) => await new Promise<TaskWaitResultView>((resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        void taskId
      }),
    })
    await h.recordTurn('问题', '回答')
    const route: CompactionRoute = { conversationKey: 'chat-1', agentId: 'agent-1', access: h.access }
    const pending = h.service.compact(makeCommand(), route, { keepTurns: 0, question: '' })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(h.service.cancel(route, 'stop')).toBe(true)
    const outcome = await pending
    expect(outcome).toMatchObject({ status: 'canceled' })
    expect(h.state.canceled).toEqual(['task-summary-1'])
    expect(h.state.created).toBe(0)
    expect(await h.routes.get('conn-1', 'chat-1')).toMatchObject({ activeAgentSessionId: h.oldSessionId })
  })

  it('reports no_session / no_history before touching anything', async () => {
    const noHistory = await createHarness()
    const outcome = await noHistory.service.compact(makeCommand(), {
      conversationKey: 'chat-1',
      agentId: 'agent-1',
      access: noHistory.access,
    }, { keepTurns: 0, question: '' })
    expect(outcome.status).toBe('no_history')
    expect(noHistory.state.submissions).toHaveLength(0)

    const noSession = await createHarness({ targetSessionId: 'missing-session' })
    const missing = await noSession.service.compact(makeCommand(), {
      conversationKey: 'chat-1',
      agentId: 'agent-1',
      access: noSession.access,
    }, { keepTurns: 0, question: '' })
    expect(missing.status).toBe('no_session')
  })

  it('fails without resetting when archive persistence fails', async () => {
    const h = await createHarness({
      mkdirImpl: async () => { throw new Error('disk full') },
    })
    await h.recordTurn('问题', '回答')
    const outcome = await h.service.compact(makeCommand(), {
      conversationKey: 'chat-1',
      agentId: 'agent-1',
      access: h.access,
    }, { keepTurns: 0, question: '' })
    expect(outcome).toMatchObject({ status: 'failed', reason: 'archive_failed' })
    expect(h.state.created).toBe(0)
    expect(await h.routes.get('conn-1', 'chat-1')).toMatchObject({ activeAgentSessionId: h.oldSessionId })
  })

  it('skips internal summary turns and clears stale handover markers', async () => {
    const h = await createHarness()
    await h.recordTurn('真实问题', '真实回答')
    await h.commands.submit({
      workspaceId: 'ws-1',
      request: COMPACT_SUMMARY_INSTRUCTION,
      agentId: 'agent-1',
      agentSessionId: h.oldSessionId,
      sessionMode: 'reuse',
    })
    const turns = await extractSessionCompactTurns({ tasks: h.tasks, events: h.events }, h.oldSessionId)
    expect(turns).toEqual([{ user: '真实问题', assistant: '真实回答' }])

    const session = {
      id: 'session-stale',
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      adapterId: 'codex',
      workspaceKey: 'ws-1',
      state: 'idle' as const,
      createdAt: 1,
      updatedAt: 1,
      metadata: { [COMPACT_HANDOVER_METADATA_KEY]: join(h.dir, 'missing.handover.json') },
    }
    await h.sessions.save(session)
    await expect(consumeSessionCompactHandover({ sessions: h.sessions, clock: h.clock }, session.id)).resolves.toBeUndefined()
    expect((await h.sessions.get(session.id))?.metadata?.[COMPACT_HANDOVER_METADATA_KEY]).toBeUndefined()

    const corruptPath = join(h.dir, 'corrupt.handover.json')
    await writeFile(corruptPath, '{not json', 'utf8')
    await h.sessions.save({
      ...session,
      metadata: { [COMPACT_HANDOVER_METADATA_KEY]: corruptPath },
    })
    await expect(consumeSessionCompactHandover({ sessions: h.sessions, clock: h.clock }, session.id)).resolves.toBeUndefined()
  })
})
