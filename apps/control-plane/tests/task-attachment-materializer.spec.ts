import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AttachmentStore, createTaskAttachmentMaterializer } from '@she/control-plane'
import type { Task } from '@she/core'

const cleanup: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

function taskWithAttachment(ref: Task['attachments'][number]): Task {
  return {
    id: 'task-000001',
    topicId: 'topic-1',
    seq: 1,
    status: 'running',
    priority: 'interactive',
    risk: 'workspace-write',
    requestHash: 'a'.repeat(64),
    requestExcerpt: 'review attachment',
    idempotencyKey: null,
    attachments: [ref],
    originMessageId: null,
    lastReportMessageId: null,
    agentSessionId: null,
    sandboxName: null,
    laneKey: 'lane-1',
    reportArtifactId: null,
    error: null,
    createdAt: 1,
    updatedAt: 1,
    startedAt: 1,
    finishedAt: null,
  }
}

describe('task attachment materializer', () => {
  it('stages bytes through the broker for sandbox agents', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-materializer-'))
    cleanup.push(async () => { await rm(dir, { recursive: true, force: true }) })
    const attachments = new AttachmentStore({ root: join(dir, 'attachments'), maxBytes: 1024 })
    const stored = await attachments.put({
      fileName: 'brief.pdf',
      mediaType: 'application/pdf',
      bytes: Buffer.from('pdf bytes'),
    })
    const calls: Array<Record<string, unknown>> = []
    const materializer = createTaskAttachmentMaterializer({
      attachments,
      broker: {
        stageInboxFile: async (name, request) => {
          calls.push({ name, ...request })
          return {
            attachmentId: request.attachmentId,
            containerPath: `/inbox/attachments/${request.taskId}/hash-brief.pdf`,
            hostRelativePath: `attachments/${request.taskId}/hash-brief.pdf`,
            bytes: stored.ref.bytes,
            sha256: stored.ref.sha256!,
          }
        },
      },
    })
    const prepared = await materializer.prepare({
      task: taskWithAttachment(stored.ref),
      agentId: 'sandbox:sbx-1:opencode',
      sandboxName: 'sbx-1',
    })
    expect(calls[0]).toMatchObject({
      name: 'sbx-1',
      taskId: 'task-000001',
      attachmentId: stored.ref.id,
      fileName: 'brief.pdf',
      mediaType: 'application/pdf',
      sha256: stored.ref.sha256,
    })
    expect(prepared).toEqual([{
      attachmentId: stored.ref.id,
      fileName: 'brief.pdf',
      mediaType: 'application/pdf',
      bytes: stored.ref.bytes,
      path: '/inbox/attachments/task-000001/hash-brief.pdf',
    }])
  })

  it('writes host workspace attachments into .she and returns a relative path', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-materializer-host-'))
    cleanup.push(async () => { await rm(dir, { recursive: true, force: true }) })
    const workspace = join(dir, 'workspace')
    const attachments = new AttachmentStore({ root: join(dir, 'attachments'), maxBytes: 1024 })
    const stored = await attachments.put({
      fileName: 'notes.txt',
      mediaType: 'text/plain',
      bytes: Buffer.from('host file'),
    })
    const materializer = createTaskAttachmentMaterializer({ attachments })
    const prepared = await materializer.prepare({
      task: taskWithAttachment(stored.ref),
      agentId: 'host:opencode-default',
      workspacePath: workspace,
    })
    expect(prepared[0]?.path).toBe('.she/attachments/task-000001/01-notes.txt')
    expect(await readFile(join(workspace, prepared[0]!.path), 'utf8')).toBe('host file')
  })
})
