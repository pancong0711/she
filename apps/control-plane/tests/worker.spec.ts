import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentSessionRepository,
  InMemoryArtifactRepository,
  InMemoryConversationBindingRepository,
  InMemoryEventStore,
  InMemoryLeaseRepository,
  InMemoryTaskRepository,
  InMemoryTaskRequestStore,
  InMemoryTopicRepository,
  SequentialIdGenerator,
  SystemClock,
  TaskService,
  TopicManagementService,
} from '@she/control'
import { makeCapabilitySet } from '@she/protocol'
import { TaskCancellationRegistry } from '../src/task-cancellation.js'
import { TaskWorker } from '../src/worker.js'

// The worker test only needs the structural AgentAdapter surface.
class GatedAgent {
  readonly descriptor = {
    adapterId: 'fake', displayName: 'Fake', version: '0.1.0',
    capabilities: makeCapabilitySet(['agent.session.create', 'agent.session.resume', 'agent.prompt', 'agent.event.stream']),
  }
  readonly started: string[] = []
  private readonly releasers = new Map<string, () => void>()

  async health() { return { adapterId: 'fake', ok: true, checkedAt: Date.now() } }
  async createSession(spec: { sessionKey: string; workspace: { key: string; path?: string } }) {
    return { adapterId: 'fake', sessionId: `ext-${spec.sessionKey}`, sessionKey: spec.sessionKey, workspace: spec.workspace, createdAt: Date.now() }
  }
  async resumeSession(sessionId: string) {
    return { adapterId: 'fake', sessionId, sessionKey: sessionId, workspace: { key: 'workspace' }, createdAt: Date.now() }
  }
  async *prompt(input: { text: string; signal?: AbortSignal }) {
    this.started.push(input.text)
    let aborted = false
    await new Promise<void>(resolvePromise => {
      this.releasers.set(input.text, resolvePromise)
      input.signal?.addEventListener('abort', () => {
        aborted = true
        resolvePromise()
      }, { once: true })
    })
    if (aborted) {
      yield { eventId: `${input.text}-cancelled`, sessionId: 'x', sequence: 1, emittedAt: Date.now(), event: { kind: 'turn-end', reason: 'cancelled' as const } }
      return
    }
    yield { eventId: `${input.text}-1`, sessionId: 'x', sequence: 1, emittedAt: Date.now(), event: { kind: 'text-delta', text: `${input.text}-done` } }
    yield { eventId: `${input.text}-2`, sessionId: 'x', sequence: 2, emittedAt: Date.now(), event: { kind: 'turn-end', reason: 'completed' } }
  }
  release(text: string) { this.releasers.get(text)?.() }
  async cancel() {}
  async status(sessionId: string) { return { sessionId, state: 'idle' as const } }
  async dispose() {}
}

function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const startedAt = Date.now()
    const timer = setInterval(() => {
      if (predicate()) { clearInterval(timer); resolvePromise(); return }
      if (Date.now() - startedAt > timeoutMs) { clearInterval(timer); rejectPromise(new Error('condition timeout')) }
    }, 20)
  })
}

describe('TaskWorker concurrency', () => {
  it('runs different sessions in parallel while serializing the same session', async () => {
    const clock = new SystemClock()
    const ids = new SequentialIdGenerator()
    const topics = new InMemoryTopicRepository()
    const tasks = new InMemoryTaskRepository()
    const artifacts = new InMemoryArtifactRepository()
    const requests = new InMemoryTaskRequestStore()
    const events = new InMemoryEventStore()
    const leases = new InMemoryLeaseRepository()
    const sessions = new InMemoryAgentSessionRepository()
    const bindings = new InMemoryConversationBindingRepository()
    const deps = { clock, ids, topics, tasks, artifacts, requests, events, leases }
    const commands = new TaskService(deps)
    const management = new TopicManagementService({ ...deps, bindings, sessions })
    const topic = await management.createTopic({ title: 'Concurrent', workspaceKey: 'workspace', concurrencyPolicy: 'per-session', defaultAgentId: 'agent-fake' })
    const sessionA = await management.createSession(topic.id, { agentId: 'agent-fake', externalSessionId: 'ext-session-a' })
    const sessionB = await management.createSession(topic.id, { agentId: 'agent-fake', externalSessionId: 'ext-session-b' })
    const a1 = await commands.submit({ topicId: topic.id, request: 'a1', agentId: 'agent-fake', agentSessionId: sessionA.id, sessionMode: 'reuse' })
    const a2 = await commands.submit({ topicId: topic.id, request: 'a2', agentId: 'agent-fake', agentSessionId: sessionA.id, sessionMode: 'reuse' })
    const b1 = await commands.submit({ topicId: topic.id, request: 'b1', agentId: 'agent-fake', agentSessionId: sessionB.id, sessionMode: 'reuse' })

    const agent = new GatedAgent()
    const settled: string[] = []
    const worker = new TaskWorker({
      deps: { ...deps, sessions },
      resolveAgent: async () => ({ agent: agent as never, agentId: 'agent-fake', workspaceKey: 'workspace', workspacePath: '/workspace' }),
      workspacePath: '/workspace',
      pollIntervalMs: 10,
      concurrency: 3,
    })
    worker.setTaskSettledHandler(result => { settled.push(result.task.id) })
    worker.start()
    try {
      await waitFor(() => agent.started.length >= 2)
      expect(agent.started.sort()).toEqual(['a1', 'b1'])
      expect((await tasks.get(a2.task.id))?.status).toBe('queued')

      agent.release('a1')
      await waitFor(() => agent.started.includes('a2'))
      expect((await tasks.get(a1.task.id))?.status).toBe('succeeded')
      expect((await tasks.get(a2.task.id))?.status).toBe('running')

      agent.release('b1')
      agent.release('a2')
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const current = await Promise.all([a1, a2, b1].map(item => tasks.get(item.task.id)))
        if (current.every(task => task !== undefined && (task.status === 'succeeded' || task.status === 'failed'))) break
        await new Promise(resolvePromise => setTimeout(resolvePromise, 20))
      }
      expect((await tasks.get(a1.task.id))?.status).toBe('succeeded')
      expect((await tasks.get(a2.task.id))?.status).toBe('succeeded')
      expect((await tasks.get(b1.task.id))?.status).toBe('succeeded')
      await waitFor(() => settled.length === 3)
      expect(settled.sort()).toEqual([a1.task.id, a2.task.id, b1.task.id].sort())
    } finally {
      await worker.stop()
    }
  })
  it('cancels active task signals before waiting during stop', async () => {
    const clock = new SystemClock()
    const ids = new SequentialIdGenerator()
    const topics = new InMemoryTopicRepository()
    const tasks = new InMemoryTaskRepository()
    const artifacts = new InMemoryArtifactRepository()
    const requests = new InMemoryTaskRequestStore()
    const events = new InMemoryEventStore()
    const leases = new InMemoryLeaseRepository()
    const sessions = new InMemoryAgentSessionRepository()
    const bindings = new InMemoryConversationBindingRepository()
    const deps = { clock, ids, topics, tasks, artifacts, requests, events, leases }
    const commands = new TaskService(deps)
    const management = new TopicManagementService({ ...deps, bindings, sessions })
    const topic = await management.createTopic({ title: 'Stop', workspaceKey: 'workspace', defaultAgentId: 'agent-fake' })
    const session = await management.createSession(topic.id, { agentId: 'agent-fake', externalSessionId: 'ext-stop' })
    await commands.submit({ topicId: topic.id, request: 'blocking', agentId: 'agent-fake', agentSessionId: session.id, sessionMode: 'reuse' })
    const agent = new GatedAgent()
    const cancellations = new TaskCancellationRegistry()
    const worker = new TaskWorker({
      deps: { ...deps, sessions },
      resolveAgent: async () => ({ agent: agent as never, agentId: 'agent-fake', workspaceKey: 'workspace', workspacePath: '/workspace' }),
      workspacePath: '/workspace',
      pollIntervalMs: 10,
      concurrency: 1,
      cancellations,
    })
    worker.start()
    await waitFor(() => agent.started.length === 1)
    await expect(Promise.race([
      worker.stop().then(() => 'stopped'),
      new Promise<string>(resolvePromise => setTimeout(() => resolvePromise('timeout'), 1_000)),
    ])).resolves.toBe('stopped')
    expect(cancellations.size).toBe(0)
  })

})
