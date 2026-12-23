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
  async *prompt(input: { text: string }) {
    this.started.push(input.text)
    await new Promise<void>(resolvePromise => this.releasers.set(input.text, resolvePromise))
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
    const worker = new TaskWorker({
      deps: { ...deps, sessions },
      resolveAgent: async () => ({ agent: agent as never, agentId: 'agent-fake', workspaceKey: 'workspace', workspacePath: '/workspace' }),
      workspacePath: '/workspace',
      pollIntervalMs: 10,
      concurrency: 3,
    })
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
    } finally {
      await worker.stop()
    }
  })

  it('v2 queue claims tasks even when every Topic is archived', async () => {
    const clock = new SystemClock()
    const ids = new SequentialIdGenerator()
    const topics = new InMemoryTopicRepository()
    const tasks = new InMemoryTaskRepository()
    const artifacts = new InMemoryArtifactRepository()
    const requests = new InMemoryTaskRequestStore()
    const events = new InMemoryEventStore()
    const leases = new InMemoryLeaseRepository()
    const deps = { clock, ids, topics, tasks, artifacts, requests, events, leases }
    const commands = new TaskService(deps)
    const submitted = await commands.submit({
      conversationKey: 'chat-archived-topic', workspaceKey: 'workspace', request: 'archived-topic-task',
    })
    const topic = await topics.get(submitted.topic.id)
    if (topic === undefined) throw new Error('topic expected')
    await topics.save({ ...topic, status: 'archived', activeTaskId: null })

    const agent = new GatedAgent()
    const worker = new TaskWorker({
      deps,
      resolveAgent: async () => ({ agent: agent as never, agentId: 'agent-fake', workspaceKey: 'workspace', workspacePath: '/workspace' }),
      workspacePath: '/workspace',
      pollIntervalMs: 10,
      queueMode: 'v2',
    })
    worker.start()
    try {
      await waitFor(() => agent.started.includes('archived-topic-task'))
      agent.release('archived-topic-task')
      await waitFor(() => tasks.get(submitted.task.id).then(task => task?.status === 'succeeded'))
    } finally {
      await worker.stop()
    }
  })

  it('legacy queue mode keeps per-Topic gating as the rollback path', async () => {
    const clock = new SystemClock()
    const ids = new SequentialIdGenerator()
    const topics = new InMemoryTopicRepository()
    const tasks = new InMemoryTaskRepository()
    const artifacts = new InMemoryArtifactRepository()
    const requests = new InMemoryTaskRequestStore()
    const events = new InMemoryEventStore()
    const leases = new InMemoryLeaseRepository()
    const deps = { clock, ids, topics, tasks, artifacts, requests, events, leases }
    const commands = new TaskService(deps)
    const archived = await commands.submit({
      conversationKey: 'chat-legacy-archived', workspaceKey: 'workspace', request: 'legacy-archived-task',
    })
    const active = await commands.submit({
      conversationKey: 'chat-legacy-active', workspaceKey: 'workspace', request: 'legacy-active-task',
    })
    const archivedTopic = await topics.get(archived.topic.id)
    if (archivedTopic === undefined) throw new Error('topic expected')
    await topics.save({ ...archivedTopic, status: 'archived', activeTaskId: null })

    const agent = new GatedAgent()
    const worker = new TaskWorker({
      deps,
      resolveAgent: async () => ({ agent: agent as never, agentId: 'agent-fake', workspaceKey: 'workspace', workspacePath: '/workspace' }),
      workspacePath: '/workspace',
      pollIntervalMs: 10,
      queueMode: 'legacy',
    })
    worker.start()
    try {
      await waitFor(() => agent.started.includes('legacy-active-task'))
      agent.release('legacy-active-task')
      await waitFor(() => tasks.get(active.task.id).then(task => task?.status === 'succeeded'))
      await new Promise<void>(resolvePromise => setTimeout(resolvePromise, 50))
      expect(agent.started).toEqual(['legacy-active-task'])
      expect((await tasks.get(archived.task.id))?.status).toBe('queued')
    } finally {
      await worker.stop()
    }
  })
})
