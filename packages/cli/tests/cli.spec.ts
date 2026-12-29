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
      id: 'topic-1', title: 'CLI topic', status: 'active' as const,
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
  it('manages Topic.tags and clears conversation Topic labels through the CLI', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-cli-tags-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const socketPath = join(root, 'control.sock')
    const baseTopic = {
      id: 'topic-1',
      title: 'Paper Project',
      status: 'active' as const,
      tags: ['research'],
      counts: { agents: 0, sessions: 0, tasks: 0, runningTasks: 0 },
      createdAt: 1,
      updatedAt: 1,
      lastActiveAt: 1,
    }
    let route: import('@she/protocol').ConversationRouteView = {
      conversationKey: 'chat-1',
      topicId: 'topic-1',
      workspaceId: 'ws-1',
      activeAgentId: 'agent-1',
      activeAgentSessionId: 'session-1',
      selectedBy: { kind: 'user', id: 'seed' },
      updatedAt: 1,
    }
    const topicUpdates: Array<Record<string, unknown>> = []
    const routeUpdates: Array<Record<string, unknown>> = []
    const createdTopics: Array<Record<string, unknown>> = []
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
        async listTopics() { return [baseTopic] },
        async getTopic(id: string) {
          return id === baseTopic.id ? { ...baseTopic, bindings: [], sessions: [], tasks: [] } : undefined
        },
        async listBindings() { return [] },
        async listSessions() { return [] },
        async createTopic(input: Record<string, unknown>) {
          createdTopics.push(input)
          return { ...baseTopic, id: 'topic-created', title: String(input.title), tags: input.tags, bindings: [], sessions: [], tasks: [] }
        },
        async updateTopic(id: string, input: Record<string, unknown>) {
          topicUpdates.push({ id, ...input })
          return { ...baseTopic, id, ...input, bindings: [], sessions: [], tasks: [] }
        },
        async archiveTopic(id: string) { return { ...baseTopic, id, status: 'archived' as const, bindings: [], sessions: [], tasks: [] } },
        async createBinding() { throw new Error('not used') },
        async unbind() { throw new Error('not used') },
        async createSession() { throw new Error('not used') },
        async resumeSession() { throw new Error('not used') },
        async closeSession() { throw new Error('not used') },
      },
      conversationRoutes: {
        async getConversationRoute() { return route },
        async putConversationRoute(_connectorId, _conversationKey, input) {
          routeUpdates.push({ ...input })
          const { topicId: _oldTopic, ...rest } = route
          route = input.topicId === null
            ? rest
            : input.topicId === undefined
              ? route
              : { ...route, topicId: input.topicId }
          return route
        },
      },
      eventStore: new InMemoryEventStore(),
    })
    await server.start()
    cleanup.push(() => server.close())

    const filtered = await execFileAsync(process.execPath, [
      'packages/cli/dist/index.js', '--socket', socketPath, '--json', 'tag', 'list', '--query', 'research',
    ], { cwd: process.cwd(), timeout: 10_000 })
    expect(JSON.parse(filtered.stdout)).toMatchObject({
      ok: true,
      command: 'tag.list',
      data: [{ id: 'topic-1', title: 'Paper Project', tags: ['research'] }],
    })

    const used = await execFileAsync(process.execPath, [
      'packages/cli/dist/index.js', '--socket', socketPath, '--json',
      'tag', 'use', '`Paper Project`', '--conversation', 'chat-1',
    ], { cwd: process.cwd(), timeout: 10_000 })
    expect(JSON.parse(used.stdout)).toMatchObject({ ok: true, command: 'tag.use', data: { topicId: 'topic-1' } })
    expect(routeUpdates[0]).toMatchObject({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      agentSessionId: 'session-1',
      topicId: 'topic-1',
    })

    const cleared = await execFileAsync(process.execPath, [
      'packages/cli/dist/index.js', '--socket', socketPath, '--json',
      'tag', 'clear', '--conversation', 'chat-1',
    ], { cwd: process.cwd(), timeout: 10_000 })
    expect(JSON.parse(cleared.stdout)).toMatchObject({ ok: true, command: 'tag.clear' })
    expect(routeUpdates[1]).toMatchObject({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      agentSessionId: 'session-1',
      topicId: null,
    })

    const added = await execFileAsync(process.execPath, [
      'packages/cli/dist/index.js', '--socket', socketPath, '--json',
      'topic', 'update', 'topic-1', '--tag-add', 'writing,ops',
    ], { cwd: process.cwd(), timeout: 10_000 })
    expect(JSON.parse(added.stdout)).toMatchObject({ ok: true, command: 'topic.update' })
    expect(topicUpdates[0]).toMatchObject({ id: 'topic-1', tags: ['research', 'writing', 'ops'] })

    const clearedTags = await execFileAsync(process.execPath, [
      'packages/cli/dist/index.js', '--socket', socketPath, '--json',
      'topic', 'update', 'topic-1', '--tags', '',
    ], { cwd: process.cwd(), timeout: 10_000 })
    expect(JSON.parse(clearedTags.stdout)).toMatchObject({ ok: true, command: 'topic.update' })
    expect(topicUpdates[1]).toMatchObject({ id: 'topic-1', tags: [] })

    const created = await execFileAsync(process.execPath, [
      'packages/cli/dist/index.js', '--socket', socketPath, '--json',
      'tag', 'new', 'Inbox', '--tags', 'alpha,beta', '--use', '--conversation', 'chat-1',
    ], { cwd: process.cwd(), timeout: 10_000 })
    expect(JSON.parse(created.stdout)).toMatchObject({
      ok: true,
      command: 'tag.new',
      data: { topic: { id: 'topic-created', title: 'Inbox' }, route: { topicId: 'topic-created' } },
    })
    expect(createdTopics[0]).toMatchObject({ title: 'Inbox', tags: ['alpha', 'beta'] })
  })

  it('creates a topic with versioned JSON output', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-cli-create-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const socketPath = join(root, 'control.sock')
    const topic = {
      id: 'topic-1', title: 'Base', status: 'active' as const,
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

  it('lists schedules and creates a cron schedule with versioned JSON output', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-cli-schedule-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const socketPath = join(root, 'control.sock')
    const schedule = {
      id: 'schedule-1', topicId: 'topic-1', title: 'Daily', request: 'do it',
      status: 'active' as const,
      trigger: { type: 'cron' as const, expression: '0 9 * * *', timezone: 'UTC' },
      missedRunPolicy: 'run_once' as const, sessionMode: 'new' as const,
      priority: 'background' as const, risk: 'workspace-write' as const,
      nextRunAt: 1_700_000_000_000, lastRunAt: null, lastTaskId: null, lastError: null,
      createdAt: 1, updatedAt: 1, completedAt: null,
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
      schedules: {
        async listSchedules() { return [schedule] },
        async getSchedule(id: string) { return id === schedule.id ? { schedule, runs: [] } : undefined },
        async createSchedule(input) {
          return { schedule: { ...schedule, id: 'schedule-created', title: input.title }, runs: [] }
        },
        async updateSchedule() { throw new Error('not used') },
        async pauseSchedule() { throw new Error('not used') },
        async resumeSchedule() { throw new Error('not used') },
        async runScheduleNow() { throw new Error('not used') },
        async listScheduleRuns() { return [] },
      },
      eventStore: new InMemoryEventStore(),
    })
    await server.start()
    cleanup.push(() => server.close())

    const listed = await execFileAsync(process.execPath, [
      'packages/cli/dist/index.js', '--socket', socketPath, '--json', 'schedule', 'list',
    ], { cwd: process.cwd(), timeout: 10_000 })
    expect(JSON.parse(listed.stdout)).toMatchObject({
      ok: true, command: 'schedule.list', data: [{ id: 'schedule-1', title: 'Daily' }],
    })

    const created = await execFileAsync(process.execPath, [
      'packages/cli/dist/index.js', '--socket', socketPath, '--json', 'schedule', 'create',
      '--topic', 'topic-1', '--title', 'Created', '--prompt', 'do scheduled work',
      '--cron', '0 9 * * *', '--timezone', 'UTC',
    ], { cwd: process.cwd(), timeout: 10_000 })
    expect(JSON.parse(created.stdout)).toMatchObject({
      ok: true, command: 'schedule.create', data: { schedule: { id: 'schedule-created', title: 'Created' } },
    })
  })

  it('submits and lists tasks by Workspace/Team without requiring a Topic', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-cli-task-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const socketPath = join(root, 'control.sock')
    let submitted: Record<string, unknown> | undefined
    let listUrl = ''
    const snapshot = {
      taskId: 'task-cli-1', workspaceId: 'ws-1',
      seq: 1, status: 'queued', priority: 'interactive', risk: 'workspace-write',
      excerpt: 'do work', createdAt: 1, updatedAt: 1,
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
      agentTasks: {
        async listAgents() { return [] },
        async updateAgent() { return undefined },
        async refreshAgentHealth() { return undefined },
        async getAgentDiagnostics() { return undefined },
        async listTasks(query) {
          listUrl = `ws=${query.workspaceId ?? ''}&team=${query.teamGroupId ?? ''}`
          return [snapshot]
        },
        async getTask() { return undefined },
        async cancelTask() { throw new Error('not used') },
        async retryTask() { throw new Error('not used') },
        async clarifyTask() { throw new Error('not used') },
        async submitTask(input) {
          submitted = input as unknown as Record<string, unknown>
          return {
            task: { ...snapshot, taskId: 'task-cli-created' },
            agentSessionId: 'session-cli-1',
            sessionMode: 'new',
            deduplicated: false,
          }
        },
        async listSessions() { return [] },
      },
      eventStore: new InMemoryEventStore(),
    })
    await server.start()
    cleanup.push(() => server.close())

    const submittedOutput = await execFileAsync(process.execPath, [
      'packages/cli/dist/index.js', '--socket', socketPath, '--json',
      'task', 'submit', '--workspace', 'ws-1', '--agent', 'agent-1', '--prompt', 'do work',
    ], { cwd: process.cwd(), timeout: 10_000 })
    expect(JSON.parse(submittedOutput.stdout)).toMatchObject({
      ok: true,
      command: 'task.submit',
      data: { task: { taskId: 'task-cli-created', workspaceId: 'ws-1' } },
    })
    expect(submitted).toMatchObject({ request: 'do work', workspaceId: 'ws-1', agentId: 'agent-1' })
    expect(submitted?.topicId).toBeUndefined()
    expect(submitted?.conversationKey).toBeUndefined()

    const listedOutput = await execFileAsync(process.execPath, [
      'packages/cli/dist/index.js', '--socket', socketPath, '--json',
      'task', 'list', '--workspace', 'ws-1', '--team', 'team-1',
    ], { cwd: process.cwd(), timeout: 10_000 })
    expect(JSON.parse(listedOutput.stdout)).toMatchObject({
      ok: true,
      command: 'task.list',
      data: [{ taskId: 'task-cli-1' }],
    })
    expect(listUrl).toBe('ws=ws-1&team=team-1')
  })

  it('manages host credentials without exposing secret values', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-cli-credential-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const env = { ...process.env, SHE_CREDENTIAL_ROOT: join(root, 'credentials') }
    const setResult = await execFileAsync('sh', ['-c', `printf '%s' 'sk-cli-test-secret' | ${JSON.stringify(process.execPath)} packages/cli/dist/index.js --json credential set openai-main --provider openai --label Main`], {
      cwd: process.cwd(), env, timeout: 10_000,
    })
    expect(JSON.parse(setResult.stdout)).toMatchObject({
      schema: 'she.cli.v1', ok: true, command: 'credential.set',
      data: { id: 'openai-main', provider: 'openai', label: 'Main', backend: 'file' },
    })
    const listed = await execFileAsync(process.execPath, ['packages/cli/dist/index.js', '--json', 'credential', 'list'], {
      cwd: process.cwd(), env, timeout: 10_000,
    })
    expect(listed.stdout).not.toContain('sk-cli-test-secret')
    expect(JSON.parse(listed.stdout)).toMatchObject({
      ok: true, command: 'credential.list', data: [{ id: 'openai-main', provider: 'openai' }],
    })
    const removed = await execFileAsync(process.execPath, ['packages/cli/dist/index.js', '--json', 'credential', 'remove', 'openai-main'], {
      cwd: process.cwd(), env, timeout: 10_000,
    })
    expect(JSON.parse(removed.stdout)).toMatchObject({ ok: true, command: 'credential.remove', data: { removed: true } })
  })

  it('lists credentials and manages model proxy capabilities through the control plane', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-cli-proxy-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const socketPath = join(root, 'control.sock')
    const server = new ControlPlaneServer({
      socketPath,
      serverVersion: 'test',
      handlers: {
        async command() { throw new Error('not used') },
        async message() { throw new Error('not used') },
        async interaction() { throw new Error('not used') },
        async snapshot() { return { protocolVersion: 'gateway.v1', generatedAt: 1, cursor: null, tasks: [] } },
      },
      eventStore: new InMemoryEventStore(),
      modelCredentials: () => [{ id: 'openai-main', provider: 'openai', backend: 'file', createdAt: 1, updatedAt: 1 }],
      modelProxyCapabilities: () => [{
        id: 'cap-1', sandboxName: 'sbx-main', provider: 'openai', credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com', allowedPathPrefixes: ['/v1/'], createdAt: 1, expiresAt: 2, requestCount: 0,
      }],
      issueModelProxyCapability: input => ({
        capability: {
          id: 'cap-issued', sandboxName: input.sandboxName, provider: input.provider,
          credentialId: input.credentialId, upstreamBaseUrl: input.upstreamBaseUrl,
          allowedPathPrefixes: input.allowedPathPrefixes ?? ['/v1/'],
          ...(input.allowedModels === undefined ? {} : { allowedModels: input.allowedModels }),
          createdAt: 1, expiresAt: 2, requestCount: 0,
        },
        token: 'she-cap-token',
      }),
      rotateModelProxyCapability: capabilityId => capabilityId === 'cap-1'
        ? {
            capability: {
              id: 'cap-1', sandboxName: 'sbx-main', provider: 'openai', credentialId: 'openai-main',
              upstreamBaseUrl: 'https://api.openai.com', allowedPathPrefixes: ['/v1/'],
              createdAt: 1, expiresAt: 2, requestCount: 3,
            },
            token: 'she-cap-rotated',
          }
        : undefined,
      revokeModelProxyCapability: capabilityId => capabilityId === 'cap-1',
    })
    await server.start()
    cleanup.push(() => server.close())

    const credentials = await execFileAsync(process.execPath, ['packages/cli/dist/index.js', '--socket', socketPath, '--json', 'proxy', 'credentials'], { cwd: process.cwd(), timeout: 10_000 })
    expect(JSON.parse(credentials.stdout)).toMatchObject({ ok: true, command: 'proxy.credentials', data: [{ id: 'openai-main' }] })

    const listed = await execFileAsync(process.execPath, ['packages/cli/dist/index.js', '--socket', socketPath, '--json', 'proxy', 'list'], { cwd: process.cwd(), timeout: 10_000 })
    expect(JSON.parse(listed.stdout)).toMatchObject({ ok: true, command: 'proxy.list', data: [{ id: 'cap-1' }] })

    const issued = await execFileAsync(process.execPath, [
      'packages/cli/dist/index.js', '--socket', socketPath, '--json', 'proxy', 'issue',
      '--sandbox', 'sbx-main', '--provider', 'openai', '--credential-id', 'openai-main',
      '--upstream', 'https://api.openai.com', '--ttl', '1h', '--models', 'gpt-test,gpt-mini',
      '--max-requests', '10', '--max-total-tokens', '1000',
    ], { cwd: process.cwd(), timeout: 10_000 })
    expect(JSON.parse(issued.stdout)).toMatchObject({ ok: true, command: 'proxy.issue', data: { token: 'she-cap-token' } })

    const rotated = await execFileAsync(process.execPath, ['packages/cli/dist/index.js', '--socket', socketPath, '--json', 'proxy', 'rotate', 'cap-1'], { cwd: process.cwd(), timeout: 10_000 })
    expect(JSON.parse(rotated.stdout)).toMatchObject({
      ok: true, command: 'proxy.rotate', data: { capability: { id: 'cap-1' }, token: 'she-cap-rotated' },
    })

    const revoked = await execFileAsync(process.execPath, ['packages/cli/dist/index.js', '--socket', socketPath, '--json', 'proxy', 'revoke', 'cap-1'], { cwd: process.cwd(), timeout: 10_000 })
    expect(JSON.parse(revoked.stdout)).toMatchObject({ ok: true, command: 'proxy.revoke', data: { revoked: true } })
  })

  it('reads communication metrics and delivery status through the CLI', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-cli-comms-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const socketPath = join(root, 'control.sock')
    const metrics = {
      generatedAt: 10,
      scannedMessages: 3,
      totals: { messages: 3, bytes: 42, taskReports: 1, inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      topTasks: [{ taskId: 'task-1', messages: 2, reports: 1, bytes: 20, inputTokens: 10, outputTokens: 5, totalTokens: 15, lastActivityAt: 10 }],
      topThreads: [{ threadId: 'task:task-1', messages: 2, bytes: 20, agents: ['worker-1', 'secretary-1'], lastMessageAt: 10 }],
      topAgents: [{ agentId: 'worker-1', sent: 2, received: 0, bytes: 20, lastActivityAt: 10 }],
    }
    const delivery = {
      state: 'idle', maxBatchSize: 20, batchWindowMs: 25,
      batchesDelivered: 2, mailboxTurns: 2, messagesDelivered: 3,
      passiveMessagesStored: 1, duplicateReportsSuppressed: 1, controlMessagesDelivered: 0,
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
      eventStore: new InMemoryEventStore(),
      communications: {
        async list() { return [] },
        async get() { return undefined },
        async claim() { return [] },
        async deliver() { throw new Error('not used') },
        async ack() { throw new Error('not used') },
        async fail() { throw new Error('not used') },
        async retry() { throw new Error('not used') },
        deliveryStatus: () => delivery,
        metrics: query => ({ ...metrics, scannedMessages: query.limit }),
      },
    })
    await server.start()
    cleanup.push(() => server.close())

    const metricsResult = await execFileAsync(process.execPath, [
      'packages/cli/dist/index.js', '--socket', socketPath, '--json', 'communications', 'metrics', '--limit', '7',
    ], { cwd: process.cwd(), timeout: 10_000 })
    expect(JSON.parse(metricsResult.stdout)).toMatchObject({
      schema: 'she.cli.v1', ok: true, command: 'communications.metrics', data: { scannedMessages: 7, totals: { totalTokens: 15 } },
    })
    const deliveryResult = await execFileAsync(process.execPath, [
      'packages/cli/dist/index.js', '--socket', socketPath, '--json', 'communications', 'delivery',
    ], { cwd: process.cwd(), timeout: 10_000 })
    expect(JSON.parse(deliveryResult.stdout)).toMatchObject({
      schema: 'she.cli.v1', ok: true, command: 'communications.delivery', data: { batchesDelivered: 2, duplicateReportsSuppressed: 1 },
    })
  })

})
