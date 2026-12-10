import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SheClient } from '@she/client'
import { InMemoryEventStore } from '@she/control'
import type { GatewayMessageEvent } from '@she/protocol'
import { ControlPlaneServer } from '@she/control-plane'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

describe('WorkTask execution HTTP API', () => {
  it('submits an approved WorkTask through the client contract', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-work-task-execute-'))
    const socketPath = join(dir, 'control.sock')
    const calls: string[] = []
    const server = new ControlPlaneServer({
      socketPath,
      serverVersion: 'test',
      eventStore: new InMemoryEventStore(),
      handlers: {
        async command() { throw new Error('not used') },
        async message(input: GatewayMessageEvent) { return { accepted: true, requestId: input.requestId } },
        async interaction(input) { return { accepted: true, interactionId: input.interactionId } },
        async snapshot() { return { protocolVersion: 'gateway.v1', generatedAt: 1, cursor: null, tasks: [] } },
      },
      workTasks: {
        listWorkTaskResults: async () => [],
        updateResult: async () => { throw new Error('not used') },
        execute: async (taskId, input) => {
          calls.push(`${taskId}:${input.sessionMode ?? 'new'}`)
          return {
            task: {
              taskId, topicId: 'topic-1', title: 'Work', status: 'queued',
              createdFromTurnIds: [], approvedPlanVersion: 1,
              executionTaskId: 'agent-task-1', createdAt: 1, updatedAt: 2,
            },
            execution: {
              task: {
                taskId: 'agent-task-1', topicId: 'topic-1', seq: 1, status: 'queued',
                priority: 'normal', risk: 'workspace-write', excerpt: 'Execute approved WorkTask',
                workTaskId: taskId, createdAt: 1, updatedAt: 2,
              },
              topicId: 'topic-1', sessionMode: 'new', deduplicated: false,
            },
          }
        },
      },
    })
    await server.start()
    cleanup.push(async () => {
      await server.close()
      await rm(dir, { recursive: true, force: true })
    })
    const client = new SheClient({ socketPath })
    await expect(client.executeWorkTask('worktask-1', { sessionMode: 'new' })).resolves.toMatchObject({
      task: { taskId: 'worktask-1', status: 'queued', executionTaskId: 'agent-task-1' },
      execution: { task: { taskId: 'agent-task-1', workTaskId: 'worktask-1' } },
    })
    expect(calls).toEqual(['worktask-1:new'])
  })
})
