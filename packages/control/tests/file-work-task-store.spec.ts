import { mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { WorkTask } from '@she/core'
import { FileWorkTaskStore } from '../src/file-work-task-store.js'

const cleanup: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

function workTask(taskId: string, topicId = 'topic-1'): WorkTask {
  return {
    taskId,
    topicId,
    title: `Task ${taskId}`,
    status: 'approved',
    createdFromTurnIds: ['turn-1'],
    approvedPlanVersion: 1,
    createdAt: 1,
    updatedAt: 2,
  }
}

describe('FileWorkTaskStore', () => {
  it('persists WorkTasks and ProposalTaskLinks across instances', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-worktasks-'))
    cleanup.push(async () => rm(dir, { recursive: true, force: true }))
    const path = join(dir, 'work-tasks.json')
    const first = new FileWorkTaskStore(path)
    await first.save(workTask('worktask-1'))
    await first.save(workTask('worktask-2'))
    await first.saveLink({ proposalId: 'proposal-1', taskId: 'worktask-1', role: 'implements', createdAt: 1 })
    await first.saveLink({ proposalId: 'proposal-2', taskId: 'worktask-1', role: 'contributes', createdAt: 1 })

    const reopened = new FileWorkTaskStore(path)
    await expect(reopened.get('worktask-1')).resolves.toMatchObject({ taskId: 'worktask-1' })
    await expect(reopened.listByTopic('topic-1')).resolves.toHaveLength(2)
    await expect(reopened.listByProposal('proposal-1')).resolves.toHaveLength(1)
    await expect(reopened.listByTask('worktask-1')).resolves.toHaveLength(2)
  })

  it('rejects symlink-backed stores', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-worktasks-'))
    cleanup.push(async () => rm(dir, { recursive: true, force: true }))
    const target = join(dir, 'target.json')
    const link = join(dir, 'work-tasks.json')
    const seed = new FileWorkTaskStore(target)
    await seed.save(workTask('worktask-1'))
    await symlink(target, link)
    await expect(new FileWorkTaskStore(link).get('worktask-1')).rejects.toThrow('symlink')
  })
})
