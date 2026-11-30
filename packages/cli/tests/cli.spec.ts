import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { InMemoryEventStore } from '../../control/src/index.js'
import { ControlPlaneServer } from '../../../apps/control-plane/src/index.js'

const execFileAsync = promisify(execFile)
const cleanup: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

describe('she CLI', () => {
  it('prints versioned JSON for topic list', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-cli-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const socketPath = join(root, 'control.sock')
    const topic = {
      id: 'topic-1', title: 'CLI topic', status: 'active' as const, workspaceKey: 'default',
      concurrencyPolicy: 'serial' as const,
      counts: { agents: 0, sessions: 0, tasks: 0, runningTasks: 0 },
      createdAt: 1, updatedAt: 1, lastActiveAt: 1,
    }
    const server = new ControlPlaneServer({
      socketPath,
      serverVersion: 'test',
      handlers: {
        async command() { throw new Error('not used') },
        async message() { throw new Error('not used') },
        async interaction() { throw new Error('not used') },
        async snapshot() { return { protocolVersion: 'gateway.v1', generatedAt: 1, cursor: null, tasks: [] } },
      },
      topics: {
        async listTopics() { return [topic] },
        async getTopic(id: string) { return id === topic.id ? { ...topic, bindings: [], sessions: [], tasks: [] } : undefined },
        async listBindings() { return [] },
        async listSessions() { return [] },
        async createTopic(input) {
          return { ...topic, id: 'topic-created', title: input.title, bindings: [], sessions: [], tasks: [] }
        },
        async updateTopic(id) { return { ...topic, id, bindings: [], sessions: [], tasks: [] } },
        async archiveTopic(id) { return { ...topic, id, status: 'archived' as const, bindings: [], sessions: [], tasks: [] } },
        async createBinding() { throw new Error('not used') },
        async unbind() { throw new Error('not used') },
        async createSession() { throw new Error('not used') },
        async resumeSession() { throw new Error('not used') },
        async closeSession() { throw new Error('not used') },
      },
      eventStore: new InMemoryEventStore(),
    })
    await server.start()
    cleanup.push(() => server.close())

    const { stdout } = await execFileAsync(process.execPath, [
      'packages/cli/dist/index.js', '--socket', socketPath, '--json', 'topic', 'list',
    ], { cwd: process.cwd(), timeout: 10_000 })
    const payload = JSON.parse(stdout)
    expect(payload).toMatchObject({
      schema: 'she.cli.v1',
      ok: true,
      command: 'topic.list',
      data: [{ id: 'topic-1', title: 'CLI topic' }],
    })
  })
  it('creates a topic with versioned JSON output', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-cli-create-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const socketPath = join(root, 'control.sock')
    const topic = {
      id: 'topic-1', title: 'Base', status: 'active' as const, workspaceKey: 'default',
      concurrencyPolicy: 'serial' as const,
      counts: { agents: 0, sessions: 0, tasks: 0, runningTasks: 0 },
      createdAt: 1, updatedAt: 1, lastActiveAt: 1,
    }
    const server = new ControlPlaneServer({
      socketPath,
      serverVersion: 'test',
      handlers: {
        async command() { throw new Error('not used') },
        async message() { throw new Error('not used') },
        async interaction() { throw new Error('not used') },
        async snapshot() { return { protocolVersion: 'gateway.v1', generatedAt: 1, cursor: null, tasks: [] } },
      },
      topics: {
        async listTopics() { return [] },
        async getTopic() { return undefined },
        async listBindings() { return [] },
        async listSessions() { return [] },
        async createTopic(input) {
          return { ...topic, id: 'topic-created', title: input.title, bindings: [], sessions: [], tasks: [] }
        },
        async updateTopic() { throw new Error('not used') },
        async archiveTopic() { throw new Error('not used') },
        async createBinding() { throw new Error('not used') },
        async unbind() { throw new Error('not used') },
        async createSession() { throw new Error('not used') },
        async resumeSession() { throw new Error('not used') },
        async closeSession() { throw new Error('not used') },
      },
      eventStore: new InMemoryEventStore(),
    })
    await server.start()
    cleanup.push(() => server.close())

    const { stdout } = await execFileAsync(process.execPath, [
      'packages/cli/dist/index.js', '--socket', socketPath, '--json',
      'topic', 'create', '--title', 'CLI created', '--workspace', 'default', '--policy', 'per-session',
    ], { cwd: process.cwd(), timeout: 10_000 })
    const payload = JSON.parse(stdout)
    expect(payload).toMatchObject({
      schema: 'she.cli.v1', ok: true, command: 'topic.create',
      data: { id: 'topic-created', title: 'CLI created' },
    })
  })

})
