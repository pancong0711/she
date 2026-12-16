/** One-time compatibility migration from legacy global Secretary roles. */

import type { AgentGroupRepository, Clock, EventStore, IdGenerator, TeamLeadGrantRepository, TeamLeadPermission } from '@she/core'
import type { AgentInstanceView } from '@she/protocol'

const LEGACY_PERMISSIONS: readonly TeamLeadPermission[] = [
  'team.delegate_task',
  'team.cancel_child_task',
  'team.message_workers',
  'team.send_federated_message',
]

export interface LegacyFlatTeamMigrationDeps {
  readonly groups: AgentGroupRepository
  readonly teamLeadGrants: TeamLeadGrantRepository
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined> | AgentInstanceView | undefined
  readonly clock: Clock
  readonly ids: IdGenerator
  readonly events?: EventStore
  readonly log?: (message: string) => void
}

/**
 * Materialize an initial Team-scoped lead grant for legacy TeamGroups that
 * still rely on the old global `agentRole === 'secretary'` field.
 *
 * Existing grants are never replaced. Historical Task rows are not rewritten.
 */
export async function migrateLegacyTeamLeadGrants(
  deps: LegacyFlatTeamMigrationDeps,
): Promise<{ readonly created: number; readonly skipped: number }> {
  let created = 0
  let skipped = 0
  const groups = (await deps.groups.listAll()).filter(group => group.kind === 'team' && group.enabled && group.archivedAt === undefined)
  for (const group of groups) {
    const active = (await deps.teamLeadGrants.listByTeam(group.id))
      .filter(grant => grant.revokedAt === undefined)
      .filter(grant => grant.expiresAt === undefined || grant.expiresAt > deps.clock.now())
    if (group.coordinatorAgentId !== undefined) {
      skipped += 1
      continue
    }
    if (active.length > 0) {
      // Backfill the new authoritative TeamGroup field from the legacy
      // active grant without creating another grant.
      const coordinatorAgentId = active
        .sort((left, right) => right.createdAt - left.createdAt)[0]!.leaderAgentId
      await deps.groups.save({
        ...group,
        coordinatorAgentId,
        updatedAt: deps.clock.now(),
      })
      skipped += 1
      continue
    }
    const members = (await deps.groups.listMembers(group.id)).filter(member => member.enabled)
    const legacyLeaders: AgentInstanceView[] = []
    for (const member of members) {
      const agent = await deps.getAgent(member.agentId)
      if (agent?.enabled === true && agent.agentRole === 'secretary') legacyLeaders.push(agent)
    }
    if (legacyLeaders.length === 0) {
      skipped += 1
      continue
    }
    legacyLeaders.sort((left, right) => left.id.localeCompare(right.id))
    if (legacyLeaders.length > 1) {
      deps.log?.(`legacy TeamGroup ${group.id} has multiple Secretary Agents; migrating ${legacyLeaders[0]!.id} as initial coordinator`)
    }
    const leader = legacyLeaders[0]!
    const now = deps.clock.now()
    const grant = {
      id: deps.ids.next('lead'),
      schema: 1 as const,
      scope: { kind: 'team' as const, teamGroupId: group.id },
      leaderAgentId: leader.id,
      permissions: LEGACY_PERMISSIONS,
      maxDelegationDepth: 1,
      maxFanout: 3,
      createdBy: group.createdBy,
      createdAt: now,
    }
    await deps.teamLeadGrants.save(grant)
    await deps.groups.save({
      ...group,
      coordinatorAgentId: leader.id,
      updatedAt: now,
    })
    await deps.events?.append([{
      eventId: deps.ids.next('event'),
      aggregateType: 'team_lead_grant',
      aggregateId: grant.id,
      type: 'team_lead_grant.changed',
      occurredAt: now,
      payload: {
        grantId: grant.id,
        scopeKind: 'team',
        teamGroupId: group.id,
        leaderAgentId: leader.id,
        revoked: false,
        occurredAt: now,
      },
    }])
    created += 1
  }
  return { created, skipped }
}
