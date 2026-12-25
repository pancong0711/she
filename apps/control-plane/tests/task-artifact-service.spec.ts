import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  InMemoryArtifactRepository,
  InMemoryEventStore,
  InMemoryTaskRepository,
  SequentialIdGenerator,
} from '@she/control'
import type { AgentInstanceView, SandboxOutboxFileExportReceipt, SandboxOutboxFileExportRequest } from '@she/protocol'
import { TaskArtifactService } from '../src/task-artifact-service.js'

const cleanup: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

function agent(overrides: Partial<AgentInstanceView> = {}): AgentInstanceView {
  return {
    id: 'sandbox:sbx-worker:codex',
    displayName: 'Worker',
    kind: 'codex',
    adapterId: 'codex',
    runtime: 'sandbox',
    sandboxName: 'sbx-worker',
    health: 'healthy',
    enabled: true,
    capabilities: ['agent.prompt'],
    ...overrides,
  }
}

async function setup(input: {
  readonly broker?: (sandboxName: string, request: SandboxOutboxFileExportRequest) => Promise<SandboxOutboxFileExportReceipt>
  readonly agent?: AgentInstanceView
} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'she-task-artifact-'))
  cleanup.push(async () => rm(dir, { recursive: true, force: true }))
  const tasks = new InMemoryTaskRepository()
  const artifacts = new InMemoryArtifactRepository()
  const events = new InMemoryEventStore()
  const now = 1_700_000_000_000
  await tasks.save({
    id: 'task-1',
    title: '生成报告',
    resultPath: '/shared/worker-1/tasks/task-1/result.md',
    topicId: 'topic-1',
    workspaceId: 'ws-1',
    teamGroupId: 'team-1',
    seq: 1,
    status: 'running',
    priority: 'interactive',
    risk: 'workspace-write',
    requestHash: 'hash',
    requestExcerpt: 'generate a report',
    idempotencyKey: null,
    attachments: [],
    originMessageId: null,
    agentSessionId: 'session-1',
    sandboxName: 'sbx-worker',
    agentId: 'sandbox:sbx-worker:codex',
    parentTaskId: 'task-root',
    rootTaskId: 'task-root',
    originConnectorId: 'feishu-1',
    originPrincipalId: 'alice',
    originConversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
    lastReportMessageId: null,
    reportArtifactId: null,
    error: null,
    createdAt: now,
    updatedAt: now,
  })
  const service = new TaskArtifactService({
    clock: { now: () => now },
    ids: new SequentialIdGenerator(),
    tasks,
    artifacts,
    events,
    root: join(dir, 'artifacts'),
    getAgent: async agentId => agentId === 'sandbox:sbx-worker:codex' ? (input.agent ?? agent()) : undefined,
    broker: {
      exportOutboxFile: input.broker ?? (async (_sandboxName, request) => {
        const bytes = Buffer.from(`bytes:${request.fromOutbox}`, 'utf8')
        return {
          fromSandbox: 'sbx-worker',
          fromOutbox: request.fromOutbox,
          fileName: request.fromOutbox.split('/').pop() ?? 'artifact.bin',
          bytes: bytes.byteLength,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          dataBase64: bytes.toString('base64'),
        }
      }),
    },
  })
  return { dir, tasks, artifacts, events, service, now }
}

describe('TaskArtifactService', () => {
  it('publishes a sandbox outbox file as a durable user-facing artifact', async () => {
    const { dir, artifacts, events, service } = await setup()
    const result = await service.publish({
      taskId: 'task-1',
      agentId: 'sandbox:sbx-worker:codex',
      files: [{ fromOutbox: 'dist/report.pdf', as: 'final-report.pdf' }],
      caption: 'Final report',
    })
    expect(result.taskId).toBe('task-1')
    expect(result.artifacts).toHaveLength(1)
    expect(result.artifacts[0]).toMatchObject({
      fileName: 'final-report.pdf',
      mediaType: 'application/pdf',
      caption: 'Final report',
      delivery: 'auto',
      final: true,
    })
    const stored = await artifacts.get(result.artifacts[0]!.id)
    expect(stored).toMatchObject({ taskId: 'task-1', kind: 'output', fileName: 'final-report.pdf' })
    expect(await readFile(join(dir, 'artifacts', stored!.storageRef), 'utf8')).toBe('bytes:dist/report.pdf')
    const page = await events.listByAggregate('artifact', stored!.id)
    expect(page).toHaveLength(1)
    expect(page[0]?.event).toMatchObject({
      type: 'artifact.created',
      payload: {
        taskId: 'task-1',
        title: '生成报告',
        seq: 1,
        parentTaskId: 'task-root',
        rootTaskId: 'task-root',
        sourceAgentId: 'sandbox:sbx-worker:codex',
        sourceAgentRole: 'worker',
        resultPath: '/shared/worker-1/tasks/task-1/result.md',
        topicId: 'topic-1',
        workspaceId: 'ws-1',
        teamGroupId: 'team-1',
        agentSessionId: 'session-1',
        originConnectorId: 'feishu-1',
        originPrincipalId: 'alice',
        originConversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
        kind: 'output',
        fileName: 'final-report.pdf',
        mediaType: 'application/pdf',
        caption: 'Final report',
        delivery: 'auto',
        final: true,
      },
    })
  })

  it('supports on-demand artifacts without marking them final', async () => {
    const { service } = await setup()
    const result = await service.publish({
      taskId: 'task-1',
      agentId: 'sandbox:sbx-worker:codex',
      files: [{ fromOutbox: 'out.csv' }],
      delivery: 'on-demand',
    })
    expect(result.artifacts[0]).toMatchObject({
      fileName: 'out.csv',
      mediaType: 'text/csv; charset=utf-8',
      delivery: 'on-demand',
      final: false,
    })
  })

  it('rejects non-sandbox agents, foreign tasks and corrupted broker receipts', async () => {
    const { service, tasks } = await setup()
    const host = await setup({ agent: agent({ runtime: 'host', sandboxName: undefined }) })
    await expect(host.service.publish({
      taskId: 'task-1',
      agentId: 'sandbox:sbx-worker:codex',
      files: [{ fromOutbox: 'report.txt' }],
    })).rejects.toMatchObject({ code: 'conflict' })

    const existing = await tasks.get('task-1')
    await tasks.save({ ...existing!, agentId: 'sandbox:sbx-other:codex' })
    await expect(service.publish({
      taskId: 'task-1',
      agentId: 'sandbox:sbx-worker:codex',
      files: [{ fromOutbox: 'report.txt' }],
    })).rejects.toMatchObject({ code: 'forbidden' })

    const corrupted = await setup({
      broker: async () => ({
        fromSandbox: 'sbx-worker',
        fromOutbox: 'report.txt',
        fileName: 'report.txt',
        bytes: 999,
        sha256: '0'.repeat(64),
        dataBase64: Buffer.from('actual', 'utf8').toString('base64'),
      }),
    })
    await expect(corrupted.service.publish({
      taskId: 'task-1',
      agentId: 'sandbox:sbx-worker:codex',
      files: [{ fromOutbox: 'report.txt' }],
    })).rejects.toMatchObject({ code: 'conflict' })
  })
})
