import { describe, expect, it } from 'vitest'
import { InMemoryAgentGroupRepository, InMemoryAgentSessionRepository } from '@she/control'
import type { AgentDiagnosticsView, AgentInstanceView } from '@she/protocol'
import { ModelControlService } from '../src/model-control-service.js'

function agent(id: string, model?: { providerId: string; modelId: string }): AgentInstanceView {
  return {
    id,
    displayName: id,
    kind: 'dsh',
    adapterId: 'dsh',
    runtime: 'sandbox',
    health: 'healthy',
    enabled: true,
    capabilities: ['agent.prompt'],
    ...(model === undefined ? {} : { model }),
  }
}

async function setup() {
  const groups = new InMemoryAgentGroupRepository()
  const sessions = new InMemoryAgentSessionRepository()
  const agents = new Map<string, AgentInstanceView>([
    ['agent-a', agent('agent-a', { providerId: 'openai', modelId: 'gpt-a' })],
    ['agent-b', agent('agent-b')],
    ['agent-c', agent('agent-c')],
  ])
  const models = new Map<string, AgentDiagnosticsView>([
    ['agent-a', {
      agent: agents.get('agent-a')!, credentialAvailable: true, checkedAt: 1,
      models: [{ providerId: 'openai', modelId: 'gpt-a' }, { providerId: 'openai', modelId: 'gpt-b' }],
      checks: [],
    }],
    ['agent-b', {
      agent: agents.get('agent-b')!, credentialAvailable: true, checkedAt: 1,
      models: [{ providerId: 'openai', modelId: 'gpt-b' }], checks: [],
    }],
    ['agent-c', {
      agent: agents.get('agent-c')!, credentialAvailable: false, checkedAt: 1,
      models: [], checks: [],
    }],
  ])
  let now = 10_000
  await groups.save({
    id: 'team-a', schema: 1, name: 'Team A', kind: 'team', scope: { kind: 'owner' },
    visibility: 'private', capabilities: [], enabled: true, createdBy: 'owner', createdAt: 1, updatedAt: 1,
  })
  for (const agentId of ['agent-a', 'agent-b']) {
    await groups.saveMember({ groupId: 'team-a', agentId, enabled: true, addedBy: 'owner', addedAt: 1 })
  }
  await sessions.save({
    id: 'session-a', topicId: 'topic-a', agentId: 'agent-a', adapterId: 'dsh', workspaceKey: 'workspace',
    state: 'idle', createdAt: 1, updatedAt: 1,
  })
  const service = new ModelControlService({
    groups,
    sessions,
    getAgent: agentId => agents.get(agentId),
    diagnostics: agentId => models.get(agentId),
    updateAgent: async (agentId, input) => {
      const current = agents.get(agentId)
      if (current === undefined) return undefined
      const updated = { ...current, ...(input.model === undefined ? {} : input.model === null ? { model: undefined } : { model: input.model }) }
      agents.set(agentId, updated)
      const diagnostics = models.get(agentId)
      if (diagnostics !== undefined) models.set(agentId, { ...diagnostics, agent: updated })
      return updated
    },
    selectRuntimeSessionModel: async () => true,
    clock: { now: () => now },
  })
  return { service, sessions, groups, advance: (ms: number) => { now += ms } }
}

describe('ModelControlService', () => {
  it('validates and updates Agent and AgentSession models through one path', async () => {
    const { service, sessions } = await setup()
    await expect(service.setAgentModel('agent-a', { providerId: 'openai', modelId: 'gpt-b' })).resolves.toMatchObject({
      agentId: 'agent-a', current: { providerId: 'openai', modelId: 'gpt-b' },
    })
    await expect(service.setAgentModel('agent-a', { providerId: 'openai', modelId: 'missing' })).rejects.toMatchObject({
      code: 'invalid_request',
    })
    const session = await service.setSessionModel('session-a', {
      providerId: 'openai', modelId: 'gpt-a', effort: 'high',
    })
    expect(session).toMatchObject({
      id: 'session-a', metadata: { modelProvider: 'openai', modelId: 'gpt-a', modelEffort: 'high' },
    })
    expect((await sessions.get('session-a'))?.metadata).toMatchObject({ modelId: 'gpt-a', modelEffort: 'high' })
  })

  it('applies group model changes per Agent and returns partial failures', async () => {
    const { service } = await setup()
    await expect(service.setGroupModels('team-a', {
      items: [
        { agentId: 'agent-a', model: { providerId: 'openai', modelId: 'gpt-b' } },
        { agentId: 'agent-b', model: { providerId: 'openai', modelId: 'missing' } },
        { agentId: 'agent-c', model: { providerId: 'openai', modelId: 'gpt-b' } },
      ],
    })).resolves.toMatchObject({
      groupId: 'team-a',
      results: [
        { agentId: 'agent-a', ok: true },
        { agentId: 'agent-b', ok: false },
        { agentId: 'agent-c', ok: false },
      ],
    })
    expect(await service.groupCatalogs('team-a')).toHaveLength(2)
  })
})
