import { describe, expect, it } from 'vitest'
import {
  FlatTeamError,
  FlatTeamService,
  InMemoryEventStore,
  InMemoryTeamRepository,
  InMemoryTopicRepository,
  SequentialIdGenerator,
  SystemClock,
  type FlatTeamAgentLookup,
} from '@she/control'

const agents: Readonly<Record<string, FlatTeamAgentLookup>> = {
  'sbx-a:qoder': { id: 'sbx-a:qoder', displayName: 'Qoder A', enabled: true, health: 'healthy', capabilities: ['agent.prompt'] },
  'sbx-b:qwen': { id: 'sbx-b:qwen', displayName: 'Qwen B', enabled: true, health: 'healthy', capabilities: ['agent.prompt'] },
  'sbx-c:dsh': { id: 'sbx-c:dsh', displayName: 'dsh C', enabled: false, health: 'unhealthy', capabilities: ['agent.prompt'] },
}

function harness() {
  const topics = new InMemoryTopicRepository()
  const teams = new InMemoryTeamRepository()
  const events = new InMemoryEventStore()
  const service = new FlatTeamService({
    clock: new SystemClock(),
    ids: new SequentialIdGenerator(),
    topics,
    teams,
    events,
    getAgent: async agentId => agents[agentId],
  })
  return { service, topics, teams, events }
}

describe('FlatTeamService', () => {
  it('creates a peer team and exposes executable leader candidates', async () => {
    const { service, events } = harness()
    const team = await service.createTeam({ name: ' Product Team ' })
    await service.addMember(team.id, { agentId: 'sbx-a:qoder', canDelegate: true })
    await service.addMember(team.id, { agentId: 'sbx-b:qwen' })
    await service.addMember(team.id, { agentId: 'sbx-c:dsh' })
    const view = await service.getTeamView(team.id)
    expect(view).toMatchObject({
      id: team.id,
      name: 'Product Team',
      members: [
        { agentId: 'sbx-a:qoder', capabilities: { canExecute: true, canDelegate: true } },
        { agentId: 'sbx-b:qwen', capabilities: { canExecute: true, canDelegate: false } },
        { agentId: 'sbx-c:dsh' },
      ],
    })
    const leaders = await service.listLeaderCandidates(team.id)
    expect(leaders.map(item => item.agentId)).toEqual(['sbx-a:qoder', 'sbx-b:qwen'])
    expect((await events.readAfter(null)).events.map(event => event.event.type)).toContain('team.created')
  })

  it('attaches a topic to a team and switches active agent only within executable members', async () => {
    const { service, topics } = harness()
    const team = await service.createTeam({ name: 'Team' })
    await service.addMember(team.id, { agentId: 'sbx-a:qoder', canDelegate: true })
    await service.addMember(team.id, { agentId: 'sbx-b:qwen' })
    const topic = await topics.save({
      id: 'topic-1', conversationKey: 'local:topic-1', displayNo: null,
      title: 'Project', workspaceKey: 'default', status: 'active', activeTaskId: null,
      createdAt: 1, updatedAt: 1, lastActiveAt: 1,
    }).then(async () => (await topics.get('topic-1'))!)
    const assigned = await service.assignTopicTeam(topic.id, { teamId: team.id, activeAgentId: 'sbx-a:qoder' })
    expect(assigned).toEqual({ teamId: team.id, activeAgentId: 'sbx-a:qoder' })
    expect(await topics.get(topic.id)).toMatchObject({ teamId: team.id, defaultAgentId: 'sbx-a:qoder' })
    const switched = await service.setActiveAgent(topic.id, { agentId: 'sbx-b:qwen' })
    expect(switched.activeAgentId).toBe('sbx-b:qwen')
    expect(await topics.get(topic.id)).toMatchObject({ defaultAgentId: 'sbx-b:qwen' })
    await expect(service.setActiveAgent(topic.id, { agentId: 'not-a-member' })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('rejects dangling, self and non-executable delegate targets', async () => {
    const { service } = harness()
    const team = await service.createTeam({ name: 'Delegation Team' })
    await service.addMember(team.id, { agentId: 'sbx-a:qoder' })
    await service.addMember(team.id, { agentId: 'sbx-b:qwen' })
    await expect(service.updateMember(team.id, 'sbx-a:qoder', {
      canDelegate: true,
      allowedDelegateTargets: ['sbx-b:qwen', 'sbx-b:qwen'],
    })).resolves.toMatchObject({ allowedDelegateTargets: ['sbx-b:qwen'] })
    await expect(service.updateMember(team.id, 'sbx-a:qoder', { allowedDelegateTargets: ['missing'] }))
      .rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.updateMember(team.id, 'sbx-a:qoder', { allowedDelegateTargets: ['sbx-a:qoder'] }))
      .rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('keeps delegate targets referentially valid and protects the active lead', async () => {
    const { service, topics } = harness()
    const team = await service.createTeam({ name: 'Lifecycle Team' })
    await service.addMember(team.id, { agentId: 'sbx-a:qoder' })
    await service.addMember(team.id, { agentId: 'sbx-b:qwen' })
    await service.updateMember(team.id, 'sbx-a:qoder', {
      canDelegate: true,
      allowedDelegateTargets: ['sbx-b:qwen'],
    })
    await topics.save({
      id: 'topic-lifecycle', conversationKey: 'local:topic-lifecycle', displayNo: null,
      title: 'Lifecycle', workspaceKey: 'default', status: 'active', activeTaskId: null,
      createdAt: 1, updatedAt: 1, lastActiveAt: 1,
    })
    await service.assignTopicTeam('topic-lifecycle', { teamId: team.id, activeAgentId: 'sbx-b:qwen' })
    await expect(service.removeMember(team.id, 'sbx-b:qwen')).rejects.toMatchObject({ code: 'conflict' })
    await expect(service.updateMember(team.id, 'sbx-b:qwen', { canExecute: false })).rejects.toMatchObject({ code: 'conflict' })

    await service.setActiveAgent('topic-lifecycle', { agentId: 'sbx-a:qoder' })
    await expect(service.removeMember(team.id, 'sbx-b:qwen')).resolves.toBe(true)
    expect((await service.getTeamView(team.id))?.members[0]?.allowedDelegateTargets).toEqual([])
    await expect(service.getTopicActiveAgent('topic-lifecycle')).resolves.toEqual({
      topicId: 'topic-lifecycle', teamId: team.id, activeAgentId: 'sbx-a:qoder',
    })
  })

  it('constrains leader model switches through the user-defined model policy', async () => {
    const { service } = harness()
    const team = await service.createTeam({ name: 'Cost Team' })
    await service.addMember(team.id, {
      agentId: 'sbx-a:qoder',
      canDelegate: true,
      modelPolicy: {
        defaultModel: { providerId: 'qoder', modelId: 'standard' },
        allowedModels: [
          { providerId: 'qoder', modelId: 'standard' },
          { providerId: 'qoder', modelId: 'fast' },
        ],
        maxCreditsPerTask: 20,
      },
    })
    await expect(service.updateMember(team.id, 'sbx-a:qoder', {
      modelPolicy: {
        defaultModel: { providerId: 'qoder', modelId: 'premium' },
        allowedModels: [{ providerId: 'qoder', modelId: 'standard' }],
      },
    })).rejects.toBeInstanceOf(FlatTeamError)
  })
})
