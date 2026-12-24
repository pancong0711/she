import { describe, expect, it } from 'vitest'
import { InMemoryArtifactRepository } from '@she/control'
import type { ArtifactTaskSummary, Task } from '@she/core'
import { loadSharedTopologyCollaboration } from '../src/shared-topology-collaboration.js'

function task(id: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    seq: 1,
    status: 'succeeded',
    priority: 'interactive',
    risk: 'workspace-write',
    requestHash: `hash-${id}`,
    requestExcerpt: `excerpt-${id}`,
    idempotencyKey: null,
    attachments: [],
    originMessageId: null,
    lastReportMessageId: null,
    agentSessionId: null,
    sandboxName: null,
    reportArtifactId: null,
    error: null,
    createdAt: 1,
    updatedAt: 1,
    startedAt: null,
    finishedAt: null,
    ...overrides,
  }
}

function artifactSummary(
  taskId: string,
  count: number,
  totalBytes: number,
  byteSquareSum: number,
): ArtifactTaskSummary {
  return { taskId, count, totalBytes, byteSquareSum }
}

describe('loadSharedTopologyCollaboration', () => {
  it('aggregates task interactions and output artifact size signals per Agent pair', async () => {
    const tasks: Task[] = [
      task('root', { agentId: 'agent-a' }),
      task('child-1', { parentTaskId: 'root', agentId: 'agent-b', coordinatorAgentId: 'agent-a' }),
      task('child-2', { parentTaskId: 'root', agentId: 'agent-b', coordinatorAgentId: 'agent-a' }),
      task('child-3', { parentTaskId: 'root', agentId: 'agent-c', coordinatorAgentId: 'agent-a' }),
    ]
    const result = await loadSharedTopologyCollaboration({
      listTasks: async () => tasks,
      summarizeArtifactsByTask: async () => [
        artifactSummary('child-1', 2, 1_500, 1_250_000),
        artifactSummary('child-2', 1, 500, 250_000),
        artifactSummary('root', 9, 9_999, 99_999_999),
      ],
    })

    expect(result[0]).toEqual({
      sourceAgentId: 'agent-a',
      targetAgentId: 'agent-b',
      taskInteractions: 2,
      outputFiles: 3,
      outputBytes: 2000,
      outputByteSquareSum: 1_500_000,
    })
    expect(result.find(item => item.targetAgentId === 'agent-c')).toMatchObject({
      taskInteractions: 1,
      outputFiles: 0,
      outputBytes: 0,
    })
  })

  it('uses canonical Agent ordering, caps output size, and preserves byte square sums safely', async () => {
    const tasks: Task[] = [
      task('root', { agentId: 'z-agent' }),
      task('child', { parentTaskId: 'root', agentId: 'a-agent' }),
      task('unrelated', { agentId: 'solo-agent' }),
    ]
    const result = await loadSharedTopologyCollaboration({
      listTasks: async () => tasks,
      summarizeArtifactsByTask: async () => [
        artifactSummary('child', 1, 300 * 1024 * 1024, (300 * 1024 * 1024) ** 2),
      ],
      maxPairs: 1,
    })
    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({
      sourceAgentId: 'a-agent',
      targetAgentId: 'z-agent',
      taskInteractions: 1,
      outputFiles: 1,
    })
    expect(Number.isFinite(result[0]!.outputByteSquareSum)).toBe(true)
    expect(result.some(item => item.sourceAgentId === 'solo-agent')).toBe(false)
  })
  it('summarizes per-task artifact count, bytes and squared size in memory', async () => {
    const artifacts = new InMemoryArtifactRepository()
    const base = {
      kind: 'output' as const,
      sha256: 'sha',
      storageRef: 'outbox/task/a.bin',
      createdAt: 1,
    }
    await artifacts.save({ ...base, id: 'a1', taskId: 'task-1', fileName: 'a.bin', bytes: 10 })
    await artifacts.save({ ...base, id: 'a2', taskId: 'task-1', fileName: 'b.bin', bytes: 30 })
    await artifacts.save({ ...base, id: 'a3', taskId: 'task-2', fileName: 'c.bin', bytes: 5 })
    expect(await artifacts.summarizeByTask?.()).toEqual([
      { taskId: 'task-1', count: 2, totalBytes: 40, byteSquareSum: 1_000 },
      { taskId: 'task-2', count: 1, totalBytes: 5, byteSquareSum: 25 },
    ])
  })

})
