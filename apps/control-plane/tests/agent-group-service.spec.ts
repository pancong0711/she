import { describe, expect, it } from 'vitest'
import { SequentialIdGenerator } from '@she/control'
import { SqliteStore } from '@she/store-sqlite'
import { AgentGroupService, type AgentGroupAgentLookupView, type AgentGroupMembershipChange } from '../src/agent-group-service.js'

function setup(options: { readonly onTeamMembershipChanged?: (change: AgentGroupMembershipChange) => Promise<void> | void } = {}) {
  const store = SqliteStore.open(':memory:')
  let now = 1_000
  const ids = new SequentialIdGenerator()
  const topics = new Map<string, { id: string; status: string }>([
    ['topic-active', { id: 'topic-active', status: 'active' }],
    ['topic-archived', { id: 'topic-archived', status: 'archived' }],
  ])
  const agents = new Map<string, AgentGroupAgentLookupView>([
    ['secretary-a', { id: 'secretary-a', enabled: true, agentRole: 'secretary' }],
    ['secretary-b', { id: 'secretary-b', enabled: true, agentRole: 'secretary' }],
    ['secretary-c', { id: 'secretary-c', enabled: true, agentRole: 'secretary' }],
    ['worker-a', { id: 'worker-a', enabled: true, agentRole: 'worker' }],
    ['worker-b', { id: 'worker-b', enabled: true, agentRole: 'worker' }],
    ['worker-c', { id: 'worker-c', enabled: true, agentRole: 'worker' }],
    ['worker-d', { id: 'worker-d', enabled: true, agentRole: 'worker' }],
    ['worker-e', { id: 'worker-e', enabled: true, agentRole: 'worker' }],
    ['worker-f', { id: 'worker-f', enabled: true, agentRole: 'worker' }],
    ['worker-disabled', { id: 'worker-disabled', enabled: false, agentRole: 'worker' }],
  ])
  const service = new AgentGroupService({
    clock: { now: () => now },
    ids,
    groups: store.agentGroups,
    workerGrants: store.workerGrants,
    events: store.events,
    getAgent: agentId => agents.get(agentId),
    getTopic: async topicId => topics.get(topicId),
    ...(options.onTeamMembershipChanged === undefined ? {} : { onTeamMembershipChanged: options.onTeamMembershipChanged }),
  })
  return { store, service, advance: (ms: number) => { now += ms } }
}

describe('AgentGroupService', () => {
  it('creates all group kinds, allows any enabled agent and enforces one scheduling group per worker', async () => {
    const { service } = setup()
    const secretaries = await service.createGroup({
      name: 'Team Secretaries',
      kind: 'secretary',
      scope: { kind: 'owner' },
      capabilities: ['coordination.notice'],
    }, 'owner')
    expect(secretaries).toMatchObject({ kind: 'secretary', visibility: 'private', enabled: true })
    await expect(service.addMember(secretaries.id, { agentId: 'secretary-a' }, 'owner')).resolves.toMatchObject({
      groupId: secretaries.id,
      agentId: 'secretary-a',
    })
    await expect(service.addMember(secretaries.id, { agentId: 'worker-a' }, 'owner')).resolves.toMatchObject({
      groupId: secretaries.id,
      agentId: 'worker-a',
    })

    const workers = await service.createGroup({
      name: 'Build Workers',
      kind: 'worker',
      scope: { kind: 'owner' },
      capabilities: ['agent.prompt'],
      schedulingPolicy: { strategy: 'least-queue', maxConcurrentTasks: 2 },
    }, 'owner')
    await expect(service.addMember(workers.id, { agentId: 'worker-a', weight: 2 }, 'owner')).resolves.toMatchObject({
      groupId: workers.id,
      agentId: 'worker-a',
      weight: 2,
    })
    const another = await service.createGroup({
      name: 'Another Worker Group',
      kind: 'worker',
      scope: { kind: 'owner' },
      capabilities: ['agent.prompt'],
    }, 'owner')
    await expect(service.addMember(another.id, { agentId: 'worker-a' }, 'owner'))
      .rejects.toMatchObject({ code: 'conflict' })
    await expect(service.addMember(workers.id, { agentId: 'worker-disabled' }, 'owner'))
      .rejects.toMatchObject({ code: 'conflict' })
  })

  it('requires shared public worker groups for grants and supports revocation', async () => {
    const { service } = setup()
    const privateWorkers = await service.createGroup({
      name: 'Private Workers',
      kind: 'worker',
      scope: { kind: 'owner' },
      capabilities: ['agent.prompt'],
    }, 'owner')
    await expect(service.createWorkerGrant({
      groupId: privateWorkers.id,
      principalId: 'user-a',
      tenantId: 'tenant-a',
      maxConcurrentTasks: 1,
      maxQueuedTasks: 10,
    }, 'owner')).rejects.toMatchObject({ code: 'conflict' })

    const publicPool = await service.createGroup({
      name: 'Public Builders',
      kind: 'worker',
      scope: { kind: 'shared' },
      visibility: 'public',
      capabilities: ['agent.prompt'],
    }, 'owner')
    const grant = await service.createWorkerGrant({
      groupId: publicPool.id,
      principalId: 'user-a',
      tenantId: 'tenant-a',
      allowedCapabilities: ['agent.prompt'],
      maxConcurrentTasks: 2,
      maxQueuedTasks: 20,
      priority: 'high',
    }, 'owner')
    expect(grant).toMatchObject({
      groupId: publicPool.id,
      principalId: 'user-a',
      enabled: true,
      priority: 'high',
      maxConcurrentTasks: 2,
    })
    await expect(service.createWorkerGrant({
      groupId: publicPool.id,
      principalId: 'user-a',
      tenantId: 'tenant-a',
      maxConcurrentTasks: 1,
      maxQueuedTasks: 1,
    }, 'owner')).rejects.toMatchObject({ code: 'conflict' })
    const revoked = await service.revokeWorkerGrant(grant.id)
    expect(revoked.enabled).toBe(false)
    await expect(service.updateWorkerGrant(grant.id, { maxConcurrentTasks: 3 })).resolves.toMatchObject({
      maxConcurrentTasks: 3,
      enabled: false,
    })
    await expect(service.createWorkerGrant({
      groupId: publicPool.id,
      principalId: 'user-a',
      tenantId: 'tenant-a',
      maxConcurrentTasks: 1,
      maxQueuedTasks: 1,
    }, 'owner')).resolves.toMatchObject({ enabled: true })
  })

  it('supports mixed-role TeamGroups without affecting worker scheduling groups', async () => {
    const { service } = setup()
    const team = await service.createGroup({
      name: 'Project Alpha',
      kind: 'team',
      scope: { kind: 'owner' },
      capabilities: ['coordination.notice'],
    }, 'owner')
    await expect(service.addMember(team.id, { agentId: 'secretary-a' }, 'owner')).resolves.toMatchObject({
      groupId: team.id, agentId: 'secretary-a',
    })
    await expect(service.addMember(team.id, { agentId: 'worker-a' }, 'owner')).resolves.toMatchObject({
      groupId: team.id, agentId: 'worker-a',
    })
    await expect(service.addMember(team.id, { agentId: 'worker-b' }, 'owner')).resolves.toMatchObject({
      groupId: team.id, agentId: 'worker-b',
    })
    await expect(service.addMember(team.id, { agentId: 'worker-disabled' }, 'owner'))
      .rejects.toMatchObject({ code: 'conflict' })

    const workerGroup = await service.createGroup({
      name: 'Schedulable Workers', kind: 'worker', scope: { kind: 'owner' }, capabilities: ['agent.prompt'],
    }, 'owner')
    await expect(service.addMember(workerGroup.id, { agentId: 'worker-a' }, 'owner')).resolves.toBeDefined()
    await expect(service.addMember(team.id, { agentId: 'secretary-b' }, 'owner')).resolves.toMatchObject({
      groupId: team.id, agentId: 'secretary-b',
    })

    const capped = await service.createGroup({
      name: 'Capped Team', kind: 'team', scope: { kind: 'owner' },
    }, 'owner')
    await service.addMember(capped.id, { agentId: 'secretary-c' }, 'owner')
    await service.addMember(capped.id, { agentId: 'worker-c' }, 'owner')
    await service.addMember(capped.id, { agentId: 'worker-d' }, 'owner')
    await service.addMember(capped.id, { agentId: 'worker-e' }, 'owner')
    await expect(service.addMember(capped.id, { agentId: 'worker-f' }, 'owner')).resolves.toMatchObject({
      groupId: capped.id, agentId: 'worker-f',
    })

    await expect(service.createGroup({
      name: 'Shared Team', kind: 'team', scope: { kind: 'shared' },
    }, 'owner')).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('rejects adding an agent to more than one TeamGroup while allowing worker-group membership', async () => {
    const { service } = setup()
    const teamA = await service.createGroup({
      name: 'Team A', kind: 'team', scope: { kind: 'owner' },
    }, 'owner')
    const teamB = await service.createGroup({
      name: 'Team B', kind: 'team', scope: { kind: 'owner' },
    }, 'owner')
    const workerGroup = await service.createGroup({
      name: 'Worker Pool', kind: 'worker', scope: { kind: 'owner' }, capabilities: ['agent.prompt'],
    }, 'owner')

    await expect(service.addMember(teamA.id, { agentId: 'worker-a' }, 'owner')).resolves.toBeDefined()
    await expect(service.addMember(workerGroup.id, { agentId: 'worker-a' }, 'owner')).resolves.toBeDefined()
    await expect(service.addMember(teamB.id, { agentId: 'worker-a' }, 'owner'))
      .rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/already belongs to team group/) })
  })

  it('enforces ephemeral data policy for shared worker pools and accepts ttl for private workers', async () => {
    const { service } = setup()
    const shared = await service.createGroup({
      name: 'Shared Workers',
      kind: 'worker',
      scope: { kind: 'shared' },
      visibility: 'public',
      capabilities: ['agent.prompt'],
    }, 'owner')
    expect(shared.dataPolicy).toMatchObject({
      mode: 'ephemeral',
      retentionMs: 300_000,
      restartAfterScrub: true,
      scrubScopes: ['scratch', 'cache', 'outbox', 'inbox'],
    })
    await expect(service.createGroup({
      name: 'Persistent Shared Workers',
      kind: 'worker',
      scope: { kind: 'shared' },
      visibility: 'public',
      dataPolicy: {
        mode: 'persistent', retentionMs: 0, scrubScopes: ['scratch'],
        restartAfterScrub: true, allowFollowUpWithinTtl: false,
      },
    }, 'owner')).rejects.toMatchObject({ code: 'invalid_request' })

    const privateWorkers = await service.createGroup({
      name: 'Private TTL Workers',
      kind: 'worker',
      scope: { kind: 'owner' },
      dataPolicy: {
        mode: 'ttl', retentionMs: 60_000, scrubScopes: ['scratch', 'cache'],
        restartAfterScrub: false, allowFollowUpWithinTtl: true,
      },
    }, 'owner')
    expect(privateWorkers.dataPolicy).toMatchObject({ mode: 'ttl', retentionMs: 60_000 })

    await expect(service.createGroup({
      name: 'Bad Secretary Policy',
      kind: 'secretary',
      scope: { kind: 'owner' },
      dataPolicy: {
        mode: 'ttl', retentionMs: 60_000, scrubScopes: ['scratch'],
        restartAfterScrub: false, allowFollowUpWithinTtl: true,
      },
    }, 'owner')).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('associates TeamGroups with active Topics and rejects invalid associations', async () => {
    const { service } = setup()
    const team = await service.createGroup({
      name: 'Topic Team',
      kind: 'team',
      scope: { kind: 'owner' },
      capabilities: ['coordination.notice'],
      topicId: 'topic-active',
    }, 'owner')
    expect(team).toMatchObject({ kind: 'team', topicId: 'topic-active' })
    const updated = await service.updateGroup(team.id, { topicId: 'topic-active' }, 'operator')
    expect(updated.topicId).toBe('topic-active')
    await expect(service.updateGroup(team.id, { topicId: null }, 'operator')).resolves.toMatchObject({})
    expect((await service.getGroup(team.id))?.topicId).toBeUndefined()
    await expect(service.updateGroup(team.id, { topicId: 'missing-topic' }, 'operator'))
      .rejects.toMatchObject({ code: 'not_found' })
    await expect(service.updateGroup(team.id, { topicId: 'topic-archived' }, 'operator'))
      .rejects.toMatchObject({ code: 'conflict' })
    await expect(service.createGroup({
      name: 'Bad Topic Workers',
      kind: 'worker',
      scope: { kind: 'owner' },
      topicId: 'topic-active',
    }, 'owner')).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('maps automatic shared-folder pending items into TeamGroup audit views', async () => {
    const { service, store } = setup()
    const team = await service.createGroup({
      name: 'Sync Team',
      kind: 'team',
      scope: { kind: 'owner' },
      capabilities: [],
    }, 'owner')
    await store.events.append([{
      eventId: 'event-shared-folder-pending',
      aggregateType: 'agent_group',
      aggregateId: team.id,
      type: 'agent_group.shared_folders_pending_rebind',
      occurredAt: 2_000,
      payload: {
        action: 'added',
        agentId: 'worker-a',
        pending: [
          { agentId: 'worker-a', status: 'skipped', reason: 'agent is not idle' },
          { agentId: 'worker-b', status: 'failed' },
        ],
      },
    }])
    const audit = await service.listAudit(team.id, 100)
    expect(audit.find(item => item.type === 'agent_group.shared_folders_pending_rebind')).toMatchObject({
      pending: [
        { agentId: 'worker-a', status: 'skipped', reason: 'agent is not idle' },
        { agentId: 'worker-b', status: 'failed' },
      ],
    })
  })

  it('archives, restores and exposes an actor-aware TeamGroup audit trail', async () => {
    const { service, advance } = setup()
    const team = await service.createGroup({
      name: 'Lifecycle Team',
      kind: 'team',
      scope: { kind: 'owner' },
      capabilities: ['coordination.notice'],
    }, 'owner')
    await service.addMember(team.id, { agentId: 'secretary-a' }, 'owner')
    await service.addMember(team.id, { agentId: 'worker-a' }, 'owner')
    advance(10)
    const archived = await service.archiveGroup(team.id, { reason: 'project closed' }, 'operator-a')
    expect(archived).toMatchObject({
      enabled: false,
      archivedBy: 'operator-a',
      archiveReason: 'project closed',
    })
    expect(archived.archivedAt).toBe(1_010)
    await expect(service.archiveGroup(team.id, {}, 'operator-b')).resolves.toMatchObject({
      archivedBy: 'operator-a',
      archiveReason: 'project closed',
    })
    await expect(service.addMember(team.id, { agentId: 'secretary-b' }, 'owner'))
      .rejects.toMatchObject({ code: 'conflict' })

    advance(10)
    const restored = await service.restoreGroup(team.id, 'operator-b')
    expect(restored).toMatchObject({ enabled: true })
    expect(restored.archivedAt).toBeUndefined()
    expect(restored.archivedBy).toBeUndefined()
    expect(restored.archiveReason).toBeUndefined()

    const audit = await service.listAudit(team.id, 100)
    expect(audit.map(item => item.type)).toEqual(expect.arrayContaining([
      'agent_group.changed',
      'agent_group.member_added',
    ]))
    expect(audit[0]).toMatchObject({
      actorId: 'operator-b',
      enabled: true,
      changedFields: expect.arrayContaining(['restored', 'enabled']),
    })
    const archiveEvent = audit.find(item => item.reason === 'project closed')
    expect(archiveEvent).toMatchObject({
      actorId: 'operator-a',
      enabled: false,
      changedFields: expect.arrayContaining(['archived', 'enabled']),
    })
    expect(audit.filter(item => item.type === 'agent_group.member_added')).toHaveLength(2)
    expect(audit.find(item => item.type === 'agent_group.member_added')).toMatchObject({ actorId: 'owner' })
    await expect(service.listAudit('missing')).rejects.toMatchObject({ code: 'not_found' })
  })

  it('fires the Team membership reconciliation hook only for team groups', async () => {
    const changes: AgentGroupMembershipChange[] = []
    const { service } = setup({ onTeamMembershipChanged: change => { changes.push(change) } })
    const team = await service.createGroup({
      name: 'Hooked Team',
      kind: 'team',
      scope: { kind: 'owner' },
    }, 'owner')
    const workers = await service.createGroup({
      name: 'Unhooked Workers',
      kind: 'worker',
      scope: { kind: 'owner' },
    }, 'owner')

    await service.addMember(team.id, { agentId: 'secretary-a' }, 'owner')
    await service.removeMember(team.id, 'secretary-a', 'owner')
    await service.addMember(workers.id, { agentId: 'worker-a' }, 'owner')

    expect(changes).toEqual([
      { action: 'added', groupId: team.id, agentId: 'secretary-a' },
      { action: 'removed', groupId: team.id, agentId: 'secretary-a' },
    ])
  })

  it('lists groups and members in one aggregate without per-group member reads', async () => {
    const { store, service } = setup()
    const team = await service.createGroup({
      name: 'Aggregate Team',
      kind: 'team',
      scope: { kind: 'owner' },
    }, 'owner')
    const workers = await service.createGroup({
      name: 'Aggregate Workers',
      kind: 'worker',
      scope: { kind: 'owner' },
    }, 'owner')
    await service.addMember(team.id, { agentId: 'worker-a' }, 'owner')
    await service.addMember(workers.id, { agentId: 'worker-b' }, 'owner')

    let memberReads = 0
    const original = store.agentGroups.listMembers.bind(store.agentGroups)
    store.agentGroups.listMembers = async groupId => {
      memberReads += 1
      return await original(groupId)
    }
    const result = await service.listGroupMemberships()
    expect(memberReads).toBe(0)
    expect(result.find(item => item.group.id === team.id)).toMatchObject({
      group: { id: team.id, name: 'Aggregate Team', kind: 'team' },
      members: [{ groupId: team.id, agentId: 'worker-a', enabled: true }],
    })
    expect(result.find(item => item.group.id === workers.id)?.members)
      .toMatchObject([{ groupId: workers.id, agentId: 'worker-b', enabled: true }])
  })

  it('rejects invalid group scopes and duplicate names', async () => {
    const { service } = setup()
    await service.createGroup({ name: 'Owner Secretaries', kind: 'secretary', scope: { kind: 'owner' } }, 'owner')
    await expect(service.createGroup({ name: 'Owner Secretaries', kind: 'secretary', scope: { kind: 'owner' } }, 'owner'))
      .rejects.toMatchObject({ code: 'conflict' })
    await expect(service.createGroup({ name: 'Shared Secretary', kind: 'secretary', scope: { kind: 'shared' } }, 'owner'))
      .rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.updateGroup('missing', { name: 'x' })).rejects.toMatchObject({ code: 'not_found' })
  })

  it('keyset-paginates AgentGroup audit newest-first and rejects malformed cursors', async () => {
    const { service } = setup()
    const team = await service.createGroup({
      name: 'Audit Paging Team',
      kind: 'team',
      scope: { kind: 'owner' },
      capabilities: ['coordination.notice'],
    }, 'owner')
    await service.addMember(team.id, { agentId: 'secretary-a' }, 'owner')
    await service.addMember(team.id, { agentId: 'worker-a' }, 'owner')
    await service.addMember(team.id, { agentId: 'worker-b' }, 'owner')

    const all = await service.listAudit(team.id, 100)
    const paged: typeof all[number][] = []
    let cursor: string | null = null
    let pages = 0
    while (true) {
      const page = await service.listAuditPage(team.id, cursor, 2)
      paged.push(...page.events)
      pages += 1
      if (!page.hasMore) break
      expect(page.nextCursor).not.toBeNull()
      cursor = page.nextCursor
      if (pages > 10) throw new Error('audit pagination did not terminate')
    }
    expect(pages).toBeGreaterThan(1)
    expect(paged.map(event => event.eventId)).toEqual(all.map(event => event.eventId))
    await expect(service.listAuditPage(team.id, 'not-a-cursor', 10))
      .rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.listAuditPage(team.id, null, 0))
      .rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.listAuditPage('missing', null, 10))
      .rejects.toMatchObject({ code: 'not_found' })
  })
})
