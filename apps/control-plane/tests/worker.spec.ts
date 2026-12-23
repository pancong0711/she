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
    const topic = await management.createTopic({ title: 'Concurrent', defaultAgentId: 'agent-fake' })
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

  it('claims tasks even when their Topic labels are archived', async () => {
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
    await topics.save({
      id: 'topic-archived', title: 'Archived label', status: 'active',
      createdAt: 900, updatedAt: 900, lastActiveAt: 900,
    })
    const submitted = await commands.submit({
      topicId: 'topic-archived', workspaceId: 'workspace', request: 'archived-topic-task',
    })
    const topic = await topics.get('topic-archived')
    if (topic === undefined) throw new Error('topic expected')
    await topics.save({ ...topic, status: 'archived' })

    const agent = new GatedAgent()
    const worker = new TaskWorker({
      deps,
      resolveAgent: async () => ({ agent: agent as never, agentId: 'agent-fake', workspaceKey: 'workspace', workspacePath: '/workspace' }),
      workspacePath: '/workspace',
      pollIntervalMs: 10,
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
})
