import { describe, expect, it } from 'vitest'
import { InMemoryAgentGroupRepository } from '@she/control'
import type { AgentInstanceView } from '@she/protocol'
import { resolveAgentTeamToolSurface } from '../src/team-tool-surface.js'

function agent(
  id: string,
  options: { readonly canCoordinate?: boolean } = {},
): AgentInstanceView {
  return {
    id,
    displayName: id,
    kind: 'qoder',
    adapterId: 'qoder',
    runtime: 'sandbox',
    sandboxName: `sbx-${id}`,
    health: 'healthy',
    enabled: true,
    agentRole: options.canCoordinate === true ? 'secretary' : 'worker',
    capabilities: ['agent.prompt'],
    ...(options.canCoordinate === undefined
      ? {}
      : {
          capabilityProfile: {
            canExecute: true,
            canBeEntry: true,
            canCoordinate: options.canCoordinate,
            teamTools: options.canCoordinate ? 'full' as const : 'worker' as const,
            teamToolsPolicy: options.canCoordinate ? 'coordinator' as const : 'worker' as const,
            source: 'probe' as const,
          },
        }),
  }
}

describe('resolveAgentTeamToolSurface', () => {
  it('returns coordinator, worker and publish-only surfaces from live Team membership', async () => {
    const groups = new InMemoryAgentGroupRepository()
    const coordinator = agent('coord-1', { canCoordinate: true })
    const worker = agent('worker-1', { canCoordinate: false })
    const capableWorker = agent('capable-worker-1', { canCoordinate: true })
    const solo = agent('solo-1', { canCoordinate: false })
    const agents = new Map([coordinator, worker, capableWorker, solo].map(item => [item.id, item]))
    await groups.save({
      id: 'team-1',
      schema: 1,
      name: 'Team 1',
      kind: 'team',
      scope: { kind: 'owner' },
      visibility: 'private',
      capabilities: ['coordination.notice'],
      enabled: true,
      coordinatorAgentId: coordinator.id,
      createdBy: 'owner',
      createdAt: 1,
      updatedAt: 1,
    })
    for (const [index, item] of [coordinator, worker, capableWorker].entries()) {
      await groups.saveMember({
        groupId: 'team-1',
        agentId: item.id,
        enabled: true,
        addedBy: 'owner',
        addedAt: index + 1,
      })
    }
    const deps = {
      groups,
      getAgent: async (agentId: string) => agents.get(agentId),
      coordinatorAgentId: async (groupId: string) => groupId === 'team-1' ? coordinator.id : undefined,
    }

    await expect(resolveAgentTeamToolSurface(coordinator.id, deps)).resolves.toMatchObject({
      kind: 'coordinator',
      tools: expect.arrayContaining(['team_delegate_task', 'team_decide_permission', 'task_publish_artifact']),
    })
    await expect(resolveAgentTeamToolSurface(worker.id, deps)).resolves.toMatchObject({
      kind: 'worker',
      tools: expect.arrayContaining(['team_context', 'team_list_messages', 'team_get_message', 'team_escalate_to_coordinator']),
    })
    const workerSurface = await resolveAgentTeamToolSurface(worker.id, deps)
    expect(workerSurface.tools).toHaveLength(10)
    expect(workerSurface.tools).not.toContain('team_list_members')
    expect(workerSurface.tools).not.toContain('team_decide_permission')

    const capableWorkerSurface = await resolveAgentTeamToolSurface(capableWorker.id, deps)
    expect(capableWorkerSurface.kind).toBe('worker')

    await expect(resolveAgentTeamToolSurface(solo.id, deps)).resolves.toEqual({
      kind: 'unassigned',
      tools: ['task_publish_artifact'],
    })
  })

  it('returns publish-only for disabled agents or disabled memberships', async () => {
    const groups = new InMemoryAgentGroupRepository()
    const disabled = { ...agent('disabled-1'), enabled: false }
    const removed = agent('removed-1')
    await groups.save({
      id: 'team-2',
      schema: 1,
      name: 'Team 2',
      kind: 'team',
      scope: { kind: 'owner' },
      visibility: 'private',
      capabilities: [],
      enabled: true,
      coordinatorAgentId: removed.id,
      createdBy: 'owner',
      createdAt: 1,
      updatedAt: 1,
    })
    await groups.saveMember({ groupId: 'team-2', agentId: removed.id, enabled: false, addedBy: 'owner', addedAt: 1 })
    const agents = new Map([disabled, removed].map(item => [item.id, item]))
    const deps = { groups, getAgent: async (agentId: string) => agents.get(agentId) }
    await expect(resolveAgentTeamToolSurface('disabled-1', deps)).resolves.toEqual({
      kind: 'unassigned',
      tools: ['task_publish_artifact'],
    })
    await expect(resolveAgentTeamToolSurface('removed-1', deps)).resolves.toEqual({
      kind: 'unassigned',
      tools: ['task_publish_artifact'],
    })
  })
})
