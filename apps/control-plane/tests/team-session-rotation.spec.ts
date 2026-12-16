import { describe, expect, it } from 'vitest'
import type { AgentGroup, AgentSession } from '@she/core'
import {
  isSessionStaleForTeam,
  markSessionStaleForTeam,
  teamRoleEpochMetadataKey,
  teamSessionEpochMetadata,
} from '../src/team-session-rotation.js'

function group(overrides: Partial<AgentGroup> = {}): AgentGroup {
  return {
    id: 'team-a',
    schema: 1,
    name: 'Team A',
    kind: 'team',
    scope: { kind: 'owner' },
    visibility: 'private',
    capabilities: [],
    enabled: true,
    coordinatorAgentId: 'agent-a',
    coordinatorEpoch: 2,
    createdBy: 'owner',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

function session(metadata?: Readonly<Record<string, string>>): AgentSession {
  return {
    id: 'session-a',
    topicId: 'topic-a',
    agentId: 'agent-a',
    adapterId: 'opencode',
    workspaceKey: 'workspace',
    state: 'idle',
    createdAt: 1,
    updatedAt: 1,
    ...(metadata === undefined ? {} : { metadata }),
  }
}

describe('team session rotation', () => {
  it('marks a live session stale without deleting its metadata', () => {
    const marked = markSessionStaleForTeam(session({ agentPreset: 'standard' }), 'team-a', 99)
    expect(marked.metadata).toMatchObject({
      agentPreset: 'standard',
      'teamRoleStale:team-a': 'true',
    })
    expect(marked.updatedAt).toBe(99)
    expect(isSessionStaleForTeam(marked, group())).toBe(true)
  })

  it('treats an older recorded epoch as stale and a current epoch as reusable', () => {
    const epochKey = teamRoleEpochMetadataKey('team-a')
    expect(isSessionStaleForTeam(session({ [epochKey]: '1' }), group({ coordinatorEpoch: 2 }))).toBe(true)
    expect(isSessionStaleForTeam(session({ [epochKey]: '2' }), group({ coordinatorEpoch: 2 }))).toBe(false)
    // Legacy sessions without epoch metadata only rotate when explicitly
    // marked stale by a switch, avoiding migration-wide session churn.
    expect(isSessionStaleForTeam(session(), group({ coordinatorEpoch: 2 }))).toBe(false)
  })

  it('stamps newly created team sessions with the current epoch', () => {
    expect(teamSessionEpochMetadata([group({ coordinatorEpoch: 3 }), group({ id: 'wg', kind: 'worker' })])).toEqual({
      'teamRoleEpoch:team-a': '3',
    })
  })
})
