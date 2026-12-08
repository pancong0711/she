import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentAdapter } from '@she/agent-sdk'
import type {
  AgentAdapterDescriptor,
  AgentEventEnvelope,
  AgentHealth,
  AgentPromptRequest,
  AgentSessionRef,
  AgentSessionSpec,
  AgentSessionStatus,
} from '@she/protocol'
import { makeCapabilitySet } from '@she/protocol'
import {
  InMemoryAgentSessionRepository,
  InMemoryArtifactRepository,
  InMemoryEventStore,
  InMemoryLeaseRepository,
  InMemoryTaskRepository,
  InMemoryTaskRequestStore,
  InMemoryTopicRepository,
  SequentialIdGenerator,
  TaskRunner,
  TaskService,
} from '@she/control'

class FixedClock {
  constructor(private value: number) {}
  now(): number {
    return this.value
  }
  advance(ms: number): void {
    this.value += ms
  }
}

type FakeBehavior = 'success' | 'throw' | 'error-event' | 'no-turn-end' | 'usage-over-budget' | 'wait-for-abort'

class FakeAgent implements AgentAdapter {
  readonly descriptor: AgentAdapterDescriptor = {
    adapterId: 'fake',
    displayName: 'Fake Agent',
    version: '0.1.0',
    capabilities: makeCapabilitySet(['agent.session.create', 'agent.prompt', 'agent.event.stream']),
  }

  readonly createdSessions: string[] = []
  readonly resumedSessions: string[] = []
  readonly prompts: string[] = []
  readonly promptModels: Array<{ providerId: string; modelId: string }> = []
  readonly cancelledSessions: string[] = []

  constructor(
    private readonly clock: FixedClock,
    private readonly behavior: FakeBehavior,
  ) {}

  async health(): Promise<AgentHealth> {
    return { adapterId: 'fake', ok: true, checkedAt: this.clock.now() }
  }

  async createSession(spec: AgentSessionSpec): Promise<AgentSessionRef> {
    this.createdSessions.push(spec.sessionKey)
    return {
      adapterId: 'fake',
      sessionId: `session-${spec.sessionKey}`,
      sessionKey: spec.sessionKey,
      workspace: spec.workspace,
      createdAt: this.clock.now(),
    }
  }

  async resumeSession(sessionId: string): Promise<AgentSessionRef> {
    this.resumedSessions.push(sessionId)
    return {
      adapterId: 'fake',
      sessionId,
      sessionKey: 'topic-000001',
      workspace: { key: 'workspace-1' },
      createdAt: this.clock.now(),
    }
  }

  async *prompt(_input: AgentPromptRequest): AsyncIterable<AgentEventEnvelope> {
    this.prompts.push(_input.text)
    if (_input.model !== undefined) this.promptModels.push({ providerId: _input.model.providerId, modelId: _input.model.modelId })
    if (this.behavior === 'throw') throw new Error('fake agent exploded')
    if (this.behavior === 'wait-for-abort') {
      yield {
        eventId: 'event-wait',
        sessionId: 'session-topic-000001',
        sequence: 1,
        emittedAt: this.clock.now(),
        event: { kind: 'text-delta', text: 'waiting' },
      }
      await new Promise<void>(resolvePromise => {
        if (_input.signal?.aborted === true) resolvePromise()
        else _input.signal?.addEventListener('abort', () => resolvePromise(), { once: true })
      })
      yield {
        eventId: 'event-abort',
        sessionId: 'session-topic-000001',
        sequence: 2,
        emittedAt: this.clock.now(),
        event: { kind: 'turn-end', reason: 'cancelled' },
      }
      return
    }
    yield {
      eventId: 'event-1',
      sessionId: 'session-topic-000001',
      sequence: 1,
      emittedAt: this.clock.now(),
      event: { kind: 'text-delta', text: 'working' },
    }
    if (this.behavior === 'error-event') {
      yield {
        eventId: 'event-2',
        sessionId: 'session-topic-000001',
        sequence: 2,
        emittedAt: this.clock.now(),
        event: {
          kind: 'error',
          error: { code: 'internal', message: 'fake model failed', retryable: true },
        },
      }
      return
    }
    if (this.behavior === 'no-turn-end') return
    if (this.behavior === 'usage-over-budget') {
      yield {
        eventId: 'event-usage',
        sessionId: 'session-topic-000001',
        sequence: 2,
        emittedAt: this.clock.now(),
        event: { kind: 'usage', totalTokens: 50 },
      }
      yield {
        eventId: 'event-3',
        sessionId: 'session-topic-000001',
        sequence: 3,
        emittedAt: this.clock.now(),
        event: { kind: 'turn-end', reason: 'completed' },
      }
      return
    }
    yield {
      eventId: 'event-2',
      sessionId: 'session-topic-000001',
      sequence: 2,
      emittedAt: this.clock.now(),
      event: { kind: 'turn-end', reason: 'completed' },
    }
  }

  async cancel(sessionId: string): Promise<void> { this.cancelledSessions.push(sessionId) }

  async status(sessionId: string): Promise<AgentSessionStatus> {
    return { sessionId, state: 'idle' }
  }

  async dispose(_sessionId: string): Promise<void> {}
}

const cleanup: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

function createHarness(behavior: FakeBehavior = 'success') {
  const clock = new FixedClock(1_000)
  const ids = new SequentialIdGenerator()
  const events = new InMemoryEventStore()
  const topics = new InMemoryTopicRepository()
  const tasks = new InMemoryTaskRepository()
  const artifacts = new InMemoryArtifactRepository()
  const requests = new InMemoryTaskRequestStore()
  const leases = new InMemoryLeaseRepository()
  const deps = { clock, ids, topics, tasks, artifacts, requests, events, leases }
  const agent = new FakeAgent(clock, behavior)
  return {
    clock,
    topics,
    tasks,
    requests,
    leases,
    events,
    artifacts,
    deps,
    agent,
    service: new TaskService(deps),
    runner: new TaskRunner({ ...deps, agent }, { defaultLeaseTtlMs: 100 }),
  }
}

describe('TaskRunner', () => {
  it('runs a queued task through a fake agent to succeeded', async () => {
    const { service, runner, tasks, requests, leases, events } = createHarness('success')
    const submitted = await service.submit({
      conversationKey: 'chat-1',
      workspaceKey: 'workspace-1',
      request: 'please do the thing',
    })

    const result = await runner.runNext({ topicId: submitted.topic.id, ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('succeeded')
    expect(result?.task.agentSessionId).toBe(`session-${submitted.topic.id}`)
    expect(result?.agentEvents.map(event => event.event.kind)).toEqual(['text-delta', 'turn-end'])
    expect(result?.topic.activeTaskId).toBeNull()
    expect((await tasks.get(submitted.task.id))?.status).toBe('succeeded')
    expect(await requests.get(submitted.task.id)).toBeUndefined()
    expect(await leases.findByTaskId(submitted.task.id)).toBeUndefined()
    const page = await events.readAfter(null)
    expect(page.events.some(item => item.event.type === 'task.agent_event')).toBe(true)
  })

  it('reports the claim before agent execution starts', async () => {
    const { service, runner } = createHarness('success')
    const submitted = await service.submit({
      conversationKey: 'chat-1',
      workspaceKey: 'workspace-1',
      request: 'claim callback',
    })
    let claimedTaskId: string | undefined
    const result = await runner.runNext({
      topicId: submitted.topic.id,
      ownerId: 'worker-1',
      onClaim: task => { claimedTaskId = task.id },
    })
    expect(claimedTaskId).toBe(submitted.task.id)
    expect(result?.finalStatus).toBe('succeeded')
  })

  it('persists a markdown report artifact for a successful task workspace', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'she-report-'))
    cleanup.push(async () => rm(workspace, { recursive: true, force: true }))
    const { service, runner, artifacts, events } = createHarness('success')
    const submitted = await service.submit({
      conversationKey: 'chat-1',
      workspaceKey: 'workspace-1',
      request: 'write a report',
    })
    const result = await runner.runNext({ topicId: submitted.topic.id, ownerId: 'worker-1', workspacePath: workspace })
    expect(result?.finalStatus).toBe('succeeded')
    expect(result?.task.reportArtifactId).toBeTruthy()
    const list = await artifacts.listByTask(submitted.task.id)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ kind: 'report', fileName: `${submitted.task.id}.md` })
    const report = await readFile(join(workspace, list[0].storageRef), 'utf8')
    expect(report).toContain('# SHE task report')
    expect(report).toContain('working')
    const page = await events.readAfter(null)
    expect(page.events.some(item => item.event.type === 'artifact.created')).toBe(true)
  })

  it('marks the task failed and releases its lease when the adapter throws', async () => {
    const { service, runner, tasks, requests, leases } = createHarness('throw')
    const submitted = await service.submit({
      conversationKey: 'chat-1',
      workspaceKey: 'workspace-1',
      request: 'fail this task',
    })

    const result = await runner.runNext({ topicId: submitted.topic.id, ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('failed')
    expect(result?.task.error).toMatchObject({ code: 'agent_error' })
    expect((await tasks.get(submitted.task.id))?.status).toBe('failed')
    expect(await requests.get(submitted.task.id)).toBeUndefined()
    expect(await leases.findByTaskId(submitted.task.id)).toBeUndefined()
  })

  it('turns an agent error event into a failed task', async () => {
    const { service, runner } = createHarness('error-event')
    const submitted = await service.submit({
      conversationKey: 'chat-1',
      workspaceKey: 'workspace-1',
      request: 'return an error',
    })

    const result = await runner.runNext({ topicId: submitted.topic.id, ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('failed')
    expect(result?.task.error).toMatchObject({ code: 'internal', message: 'fake model failed' })
  })

  it('fails closed when prompt stream ends without turn-end', async () => {
    const { service, runner } = createHarness('no-turn-end')
    const submitted = await service.submit({
      conversationKey: 'chat-1',
      workspaceKey: 'workspace-1',
      request: 'forget to end',
    })

    const result = await runner.runNext({ topicId: submitted.topic.id, ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('failed')
    expect(result?.task.error?.code).toBe('turn_end_missing')
  })

  it('creates one durable SHE session and resumes its adapter session on later tasks', async () => {
    const clock = new FixedClock(1_000)
    const ids = new SequentialIdGenerator()
    const events = new InMemoryEventStore()
    const topics = new InMemoryTopicRepository()
    const tasks = new InMemoryTaskRepository()
    const artifacts = new InMemoryArtifactRepository()
    const requests = new InMemoryTaskRequestStore()
    const leases = new InMemoryLeaseRepository()
    const sessions = new InMemoryAgentSessionRepository()
    const agent = new FakeAgent(clock, 'success')
    const deps = { clock, ids, topics, tasks, artifacts, requests, events, leases, sessions }
    const service = new TaskService(deps)
    const runner = new TaskRunner({ ...deps, agent }, { defaultLeaseTtlMs: 100 })

    const first = await service.submit({
      conversationKey: 'chat-1', workspaceKey: 'workspace-1', request: 'first task', agentId: 'fake',
    })
    const firstRun = await runner.runNext({ topicId: first.topic.id, ownerId: 'worker-1', workspacePath: '/workspace' })
    const sessionId = firstRun?.task.agentSessionId
    expect(sessionId).toBeTruthy()
    const session = await sessions.get(sessionId!)
    expect(session).toMatchObject({ topicId: first.topic.id, agentId: 'fake', state: 'idle', externalSessionId: `session-${sessionId}` })
    expect(agent.createdSessions).toEqual([sessionId])

    const second = await service.submit({
      topicId: first.topic.id,
      request: 'second task',
      agentId: 'fake',
      agentSessionId: sessionId!,
      sessionMode: 'reuse',
    })
    await runner.runNext({ topicId: first.topic.id, ownerId: 'worker-1', workspacePath: '/workspace' })
    expect(agent.resumedSessions).toEqual([`session-${sessionId}`])
    expect(agent.createdSessions).toEqual([sessionId])
    expect(await sessions.listByTopic(first.topic.id)).toHaveLength(1)
    expect((await tasks.get(second.task.id))?.agentSessionId).toBe(sessionId)
  })

  it('fails a task when streamed usage exceeds the team token-credit budget', async () => {
    const h = createHarness('usage-over-budget')
    const runner = new TaskRunner({
      ...h.deps,
      resolveAgent: async () => ({
        agent: h.agent,
        agentId: 'fake',
        workspaceKey: 'workspace-1',
        workspacePath: '/workspace',
        maxCreditsPerTask: 10,
      }),
    }, { defaultLeaseTtlMs: 100 })
    const submitted = await h.service.submit({
      conversationKey: 'chat-budget',
      workspaceKey: 'workspace-1',
      request: 'spend too much',
      agentId: 'fake',
    })
    const result = await runner.runNext({ topicId: submitted.topic.id, ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('failed')
    expect(result?.task.error).toMatchObject({ code: 'budget_exceeded', retryable: false })
    expect(h.agent.cancelledSessions).toHaveLength(1)
    expect(h.agent.cancelledSessions[0]).toContain('session-')
    const page = await h.events.readAfter(null)
    expect(page.events.some(item => item.event.type === 'task.agent_event'
      && (item.event.payload as { event?: { kind?: string } }).event?.kind === 'usage')).toBe(true)
  })

  it('forwards the resolved per-task model on every prompt turn', async () => {
    const h = createHarness('success')
    const runner = new TaskRunner({
      ...h.deps,
      resolveAgent: async () => ({
        agent: h.agent,
        agentId: 'fake',
        workspaceKey: 'workspace-1',
        workspacePath: '/workspace',
        model: { providerId: 'provider-a', modelId: 'model-a' },
      }),
    }, { defaultLeaseTtlMs: 100 })
    const submitted = await h.service.submit({
      conversationKey: 'chat-model',
      workspaceKey: 'workspace-1',
      request: 'use the policy model',
      agentId: 'fake',
    })
    const result = await runner.runNext({ topicId: submitted.topic.id, ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('succeeded')
    expect(h.agent.promptModels).toEqual([{ providerId: 'provider-a', modelId: 'model-a' }])
  })

  it('returns undefined when the queue is empty', async () => {
    const { runner } = createHarness()
    expect(await runner.runNext({ topicId: 'missing', ownerId: 'worker-1' })).toBeUndefined()
  })
  it('forwards the task abort signal and cancels the adapter session', async () => {
    const h = createHarness('wait-for-abort')
    const controller = new AbortController()
    const runner = new TaskRunner({
      ...h.deps,
      agent: h.agent,
      signalForTask: () => controller.signal,
    }, { defaultLeaseTtlMs: 100 })
    const submitted = await h.service.submit({
      conversationKey: 'chat-cancel',
      workspaceKey: 'workspace-1',
      request: 'wait until cancelled',
      agentId: 'fake',
    })
    const running = runner.runNext({ topicId: submitted.topic.id, ownerId: 'worker-1' })
    for (let attempt = 0; attempt < 100 && h.agent.prompts.length === 0; attempt += 1) {
      await new Promise(resolvePromise => setTimeout(resolvePromise, 5))
    }
    controller.abort('test cancel')
    const result = await running
    expect(result?.finalStatus).toBe('interrupted')
    expect(h.agent.cancelledSessions).toHaveLength(1)
  })

})
