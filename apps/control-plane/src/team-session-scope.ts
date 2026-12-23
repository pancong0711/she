/** TeamSession scope helpers shared by Team tools, coordination and approvals. */

import type { AgentGroup, AgentSession } from '@she/core'

/** Primary TeamGroup marker stored in AgentSession.metadata. */
export const TEAM_GROUP_SESSION_METADATA_KEY = 'teamGroupId'

type TeamScope = Pick<AgentGroup, 'id' | 'topicId'>

export function teamSessionGroupId(session: AgentSession): string | undefined {
  const value = session.metadata?.[TEAM_GROUP_SESSION_METADATA_KEY]?.trim()
  return value === undefined || value === '' ? undefined : value
}

export function stampTeamSessionGroup(session: AgentSession, teamGroupId: string): AgentSession {
  if (teamSessionGroupId(session) === teamGroupId) return session
  return {
    ...session,
    metadata: {
      ...(session.metadata ?? {}),
      [TEAM_GROUP_SESSION_METADATA_KEY]: teamGroupId,
    },
  }
}

/**
 * True when a Session belongs to a Team collaboration scope.
 *
 * New sessions carry `metadata.teamGroupId`; legacy sessions that predate the
 * marker fall back to the old TeamGroup.topicId association. A session that
 * already declares a different TeamGroup never matches through a legacy topic.
 */
export function sessionMatchesTeam(session: AgentSession, team: TeamScope): boolean {
  const stamped = teamSessionGroupId(session)
  if (stamped !== undefined) return stamped === team.id
  return team.topicId !== undefined && session.topicId === team.topicId
}

/** Pick the most recently updated non-closed Team session for one agent. */
export function pickTeamSession(
  sessions: readonly AgentSession[],
  team: TeamScope,
  agentId: string,
): AgentSession | undefined {
  return sessions
    .filter(session => session.agentId === agentId && session.state !== 'closed')
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .find(session => sessionMatchesTeam(session, team))
}
