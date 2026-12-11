import { mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { computeProposalPlanDigest, type TaskProposal } from '@she/core'
import { FileTaskProposalRepository } from '../src/file-task-proposal-repository.js'

const cleanup: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

function proposal(proposalId: string, topicId = 'topic-1'): TaskProposal {
  const base: TaskProposal = {
    proposalId,
    topicId,
    title: `Proposal ${proposalId}`,
    motivation: 'test',
    goal: 'test goal',
    scope: 'test scope',
    acceptanceCriteria: [{ criterionId: 'ac-1', description: 'done', status: 'pending' }],
    expectedOutputs: [{ kind: 'answer', description: 'summary' }],
    plan: [{ step: 'work', assigneeAgentId: 'worker-1' }],
    risk: 'low',
    origin: 'user',
    sourceTurnIds: [],
    planVersion: 1,
    planDigest: 'placeholder',
    status: 'draft',
    createdAt: 1,
    updatedAt: 2,
  }
  return { ...base, planDigest: computeProposalPlanDigest(base) }
}

describe('FileTaskProposalRepository', () => {
  it('persists proposals across repository instances and lists by topic', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-proposals-'))
    cleanup.push(async () => rm(dir, { recursive: true, force: true }))
    const path = join(dir, 'proposals.json')
    const first = new FileTaskProposalRepository(path)
    await first.save(proposal('proposal-1'))
    await first.save(proposal('proposal-2'))
    await first.save(proposal('proposal-3', 'topic-2'))

    const reopened = new FileTaskProposalRepository(path)
    await expect(reopened.get('proposal-1')).resolves.toMatchObject({ proposalId: 'proposal-1' })
    await expect(reopened.listByTopic('topic-1')).resolves.toMatchObject([
      { proposalId: 'proposal-1' },
      { proposalId: 'proposal-2' },
    ])
    await expect(reopened.listAll()).resolves.toMatchObject([
      { proposalId: 'proposal-1' },
      { proposalId: 'proposal-2' },
      { proposalId: 'proposal-3' },
    ])
  })

  it('rejects a symlink-backed proposal store', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-proposals-'))
    cleanup.push(async () => rm(dir, { recursive: true, force: true }))
    const target = join(dir, 'target.json')
    const link = join(dir, 'proposals.json')
    const seed = new FileTaskProposalRepository(target)
    await seed.save(proposal('proposal-1'))
    await symlink(target, link)
    const repository = new FileTaskProposalRepository(link)
    await expect(repository.get('proposal-1')).rejects.toThrow('symlink')
  })
})
