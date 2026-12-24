import { describe, expect, it } from 'vitest'
import { InMemoryEventStore, SequentialIdGenerator, SystemClock } from '@she/control'
import type { CrossTeamCoordinatorShareView, TeamSharedFolderSyncView } from '@she/protocol'
import { SharedTopologyApplyService } from '../src/shared-topology-apply-service.js'

function shareView(sourceAgentId: string, targetAgentId: string): CrossTeamCoordinatorShareView {
  return {
    action: 'shared',
    sourceAgentId,
    targetAgentId,
    sourceTeamId: 'team-a',
    targetTeamId: 'team-b',
    resourceId: 'res',
    mountPath: '/shared/res',
    mode: 'ro',
  }
}

async function setup(failTeamSync = false) {
  const events = new InMemoryEventStore()
  const calls: string[] = []
  const service = new SharedTopologyApplyService({
    syncTeam: async input => {
      calls.push(`team-sync:${input.teamGroupId}`)
      if (failTeamSync) throw new Error('team sync failed')
      return { teamGroupId: input.teamGroupId, memberCount: 1, results: [] } satisfies TeamSharedFolderSyncView
    },
    bind: async (resourceId, agentId, input) => {
      calls.push(`bind:${resourceId}:${agentId}:${input.mode}`)
    },
    unbind: async (resourceId, agentId) => {
      calls.push(`unbind:${resourceId}:${agentId}`)
    },
    crossTeamShare: async input => {
      calls.push(`share:${input.sourceAgentId}:${input.targetAgentId}`)
      return shareView(input.sourceAgentId, input.targetAgentId)
    },
    crossTeamRevoke: async input => {
      calls.push(`revoke:${input.sourceAgentId}:${input.targetAgentId}`)
      return { ...shareView(input.sourceAgentId, input.targetAgentId), action: 'revoked' }
    },
    events,
    ids: new SequentialIdGenerator(),
    clock: new SystemClock(),
  })
  return { service, calls, events }
}

describe('SharedTopologyApplyService', () => {
  it('applies topology operations sequentially and audits each draft application', async () => {
    const { service, calls, events } = await setup()
    const result = await service.apply({
      operations: [
        { kind: 'team-sync', teamGroupId: 'team-a', rebind: true },
        { kind: 'workspace-bind', resourceId: 'shr-docs', agentId: 'coord', mode: 'rw', rebind: true },
        { kind: 'cross-team-share', sourceAgentId: 'coord', targetAgentId: 'coord-b', targetTeamId: 'team-b' },
        { kind: 'workspace-unbind', resourceId: 'shr-old', agentId: 'worker' },
        { kind: 'cross-team-revoke', sourceAgentId: 'coord', targetAgentId: 'coord-b' },
      ],
    })
    expect(result).toMatchObject({ applied: 5, failed: 0 })
    expect(calls).toEqual([
      'team-sync:team-a',
      'bind:shr-docs:coord:rw',
      'share:coord:coord-b',
      'unbind:shr-old:worker',
      'revoke:coord:coord-b',
    ])
    const stored = await events.readAfter(null)
    expect(stored.events.at(-1)?.event).toMatchObject({
      type: 'shared_topology.applied',
      aggregateId: 'shared-topology',
      payload: {
        operationCount: 5,
        applied: 5,
        failed: 0,
        operationKinds: ['team-sync', 'workspace-bind', 'cross-team-share', 'workspace-unbind', 'cross-team-revoke'],
        actor: 'owner',
      },
    })
  })

  it('isolates partial failures and keeps processing later operations', async () => {
    const { service, calls } = await setup(true)
    const result = await service.apply({
      operations: [
        { kind: 'team-sync', teamGroupId: 'team-a' },
        { kind: 'workspace-bind', resourceId: 'shr-docs', agentId: 'coord', mode: 'ro' },
      ],
    })
    expect(result).toEqual({
      applied: 1,
      failed: 1,
      results: [
        { index: 0, kind: 'team-sync', status: 'failed', reason: 'team sync failed' },
        { index: 1, kind: 'workspace-bind', status: 'applied' },
      ],
    })
    expect(calls).toEqual(['team-sync:team-a', 'bind:shr-docs:coord:ro'])
  })

  it('validates operation shape and bounds', async () => {
    const { service } = await setup()
    await expect(service.apply({ operations: [] })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.apply({
      operations: Array.from({ length: 51 }, () => ({ kind: 'team-sync', teamGroupId: 'team-a' })),
    })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.apply({
      operations: [{ kind: 'workspace-bind', resourceId: 'shr', agentId: 'a', mode: 'invalid' } as never],
    })).rejects.toMatchObject({ code: 'invalid_request' })
  })
})
