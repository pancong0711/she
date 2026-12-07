import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import type { TeamLeaderCandidateView, TeamMemberView, TeamView, TopicActiveAgentView } from '@she/protocol'
import { handleTeamRoutes, type TeamManagementHandlers } from '../src/routes/teams.js'

function member(): TeamMemberView {
  return {
    teamId: 'team-1',
    agentId: 'agent-a',
    capabilities: { canExecute: true, canDelegate: true, canReadTeamResults: true, canCancelOwnChildren: false },
    allowedDelegateTargets: ['agent-b'],
    createdAt: 1,
    updatedAt: 2,
  }
}

function team(): TeamView {
  return { id: 'team-1', name: 'Team One', members: [member()], createdAt: 1, updatedAt: 2 }
}

function handlers(): TeamManagementHandlers {
  return {
    listTeams: async () => [team()],
    getTeam: async teamId => teamId === 'team-1' ? team() : undefined,
    createTeam: async () => team(),
    addMember: async () => team(),
    updateMember: async () => team(),
    removeMember: async () => team(),
    listLeaders: async (): Promise<readonly TeamLeaderCandidateView[]> => [],
    assignTopicTeam: async topicId => ({ topicId, teamId: 'team-1', activeAgentId: 'agent-a' }),
    setActiveAgent: async topicId => ({ topicId, teamId: 'team-1', activeAgentId: 'agent-a' }),
    listMembers: async teamId => teamId === 'team-1' ? [member()] : undefined,
    getActiveAgent: async (topicId): Promise<TopicActiveAgentView> => ({ topicId, teamId: 'team-1', activeAgentId: 'agent-a' }),
  }
}

async function invoke(method: string, path: string, body?: unknown) {
  let status = 0
  let payload: unknown
  const response = {
    writeHead(value: number) { status = value },
    end(value: string) { payload = JSON.parse(value) },
  } as unknown as ServerResponse
  const request = { method } as IncomingMessage
  const handled = await handleTeamRoutes({
    request,
    response,
    url: new URL(path, 'http://localhost'),
    readJson: async () => body,
  }, handlers())
  return { handled, status, payload }
}

describe('team HTTP routes', () => {
  it('serves team members and topic active-agent reads', async () => {
    const members = await invoke('GET', '/v1/teams/team-1/members')
    expect(members).toMatchObject({
      handled: true,
      status: 200,
      payload: { ok: true, value: [{ agentId: 'agent-a', allowedDelegateTargets: ['agent-b'] }] },
    })
    const active = await invoke('GET', '/v1/topics/topic-1/active-agent')
    expect(active).toMatchObject({
      handled: true,
      status: 200,
      payload: { ok: true, value: { topicId: 'topic-1', teamId: 'team-1', activeAgentId: 'agent-a' } },
    })
  })

  it('returns 404 for unknown teams and 400 for malformed active-agent writes', async () => {
    const missing = await invoke('GET', '/v1/teams/missing/members')
    expect(missing).toMatchObject({ status: 404, payload: { ok: false, error: { code: 'not_found' } } })
    const malformed = await invoke('POST', '/v1/topics/topic-1/active-agent', { agentId: '' })
    expect(malformed).toMatchObject({ status: 400, payload: { ok: false, error: { code: 'invalid_request' } } })
  })
})
