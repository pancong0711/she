/** Team Coordinator epoch metadata and stale-session helpers. */

import type { AgentGroup, AgentSession } from '@she/core'

export function teamRoleEpochMetadataKey(teamGroupId: string): string {
  return `teamRoleEpoch:${teamGroupId}`
}

export function teamRoleStaleMetadataKey(teamGroupId: string): string {
  return `teamRoleStale:${teamGroupId}`
}

/**
 * Mark an existing Team collaboration session as belonging to a previous
 * Coordinator epoch. The session stays readable for history/audit; the next
 * task or mailbox delivery rotates to a fresh AgentSession.
 */
export function markSessionStaleForTeam(
  session: AgentSession,
  teamGroupId: string,
  now: number,
): AgentSession {
  if (session.metadata?.[teamRoleStaleMetadataKey(teamGroupId)] === 'true') return session
  return {
    ...session,
    metadata: {
      ...(session.metadata ?? {}),
      [teamRoleStaleMetadataKey(teamGroupId)]: 'true',
    },
    updatedAt: now,
  }
}

/**
 * A session is stale when the Coordinator switch explicitly marked it stale,
 * or when it carries an older Team epoch marker.
 */
export function isSessionStaleForTeam(session: AgentSession, group: AgentGroup): boolean {
  if (session.metadata?.[teamRoleStaleMetadataKey(group.id)] === 'true') return true
  const currentEpoch = group.coordinatorEpoch ?? 0
  if (currentEpoch <= 0) return false
  const recorded = session.metadata?.[teamRoleEpochMetadataKey(group.id)]
  if (recorded === undefined || recorded === '') return false
  const epoch = Number(recorded)
  return !Number.isFinite(epoch) || epoch < currentEpoch
}

/** Epoch metadata stamped onto a newly created Team collaboration session. */
export function teamSessionEpochMetadata(groups: readonly AgentGroup[]): Readonly<Record<string, string>> {
  const entries: Array<readonly [string, string]> = []
  for (const group of groups) {
    if (group.kind !== 'team') continue
    entries.push([teamRoleEpochMetadataKey(group.id), String(group.coordinatorEpoch ?? 0)])
  }
  return Object.fromEntries(entries)
}
