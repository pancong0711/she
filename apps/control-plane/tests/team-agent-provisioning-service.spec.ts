import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentGroupRepository,
  InMemoryEventStore,
  InMemoryTaskRepository,
  InMemoryTeamLeadGrantRepository,
  InMemoryWorkerGrantRepository,
  SequentialIdGenerator,
} from '@she/control'
import type { SandboxSharedMount, SandboxSpec, SandboxView, AgentInstanceView } from '@she/protocol'
import { AgentGroupService } from '../src/agent-group-service.js'
import { TeamAgentProvisioningService } from '../src/team-agent-provisioning-service.js'
import { TeamLeadGrantService } from '../src/team-lead-grant-service.js'

function sandboxSpec(overrides: Partial<SandboxSpec> = {}): SandboxSpec {
  return {
    name: 'sbx-team-a',
    role: 'utility',
    agentId: 'dsh-acp-minimal',
    image: 'she-agent-dsh-acp-minimal:0.3.0-rc.2',
    networkMode: 'model-proxy',
    labels: { 'she.recipe.id': 'dsh-acp-minimal' },
    agentRuntime: {
      kind: 'dsh',
      mode: 'http',
      containerPort: 4103,
      healthPath: '/v1/health',
      teamToolsPolicy: 'coordinator',
    },
    ...overrides,
  }
}

function agentView(agentId: string, policy: 'worker' | 'coordinator'): AgentInstanceView {
  return {
    id: agentId,
    displayName: 'Team Agent',
    kind: 'dsh',
    adapterId: 'dsh',
    runtime: 'sandbox',
    sandboxName: 'sbx-team-a',
    health: 'healthy',
    enabled: true,
    capabilities: ['agent.prompt'],
    capabilityProfile: {
      canExecute: true,
      canBeEntry: true,
      canCoordinate: policy === 'coordinator',
      teamTools: policy === 'coordinator' ? 'full' : 'readonly',
      teamToolsPolicy: policy,
      source: 'probe',
    },
  }
}

async function setup(options: {
  readonly policy?: 'worker' | 'coordinator'
  readonly probe?: (agentId: string) => Promise<AgentInstanceView | undefined>
  readonly setCoordinator?: (teamId: string, agentId: string, actorId: string) => Promise<{ teamGroupId: string; coordinatorAgentId: string }>
  readonly prepareSharedMounts?: (input: { readonly teamGroupId: string; readonly agentId: string; readonly existingMounts: readonly SandboxSharedMount[] }) => Promise<readonly SandboxSharedMount[]>
} = {}) {
  const groups = new InMemoryAgentGroupRepository()
  const tasks = new InMemoryTaskRepository()
  const grants = new InMemoryTeamLeadGrantRepository()
  const events = new InMemoryEventStore()
  const ids = new SequentialIdGenerator()
  let now = 10_000
  const clock = { now: () => now }
  const agents = new Map<string, AgentInstanceView>()
  await groups.save({
    id: 'team-a', schema: 1, name: 'Team A', kind: 'team', scope: { kind: 'owner' },
    visibility: 'private', capabilities: [], enabled: true, createdBy: 'owner', createdAt: 1_000, updatedAt: 1_000,
  })
  const groupService = new AgentGroupService({
    clock,
    ids,
    groups,
    workerGrants: new InMemoryWorkerGrantRepository(),
    events,
    getAgent: agentId => agents.get(agentId),
    getTopic: async () => undefined,
  })
  const teamLeadGrants = new TeamLeadGrantService({
    grants,
    groups,
    tasks,
    getAgent: agentId => agents.get(agentId),
    clock,
    ids,
    events,
    hasActiveWork: async () => ({ active: false }),
  })
  const created: SandboxSpec[] = []
  const destroyed: { readonly name: string; readonly preserveData: boolean }[] = []
  let probeCalls = 0
  const policy = options.policy ?? 'coordinator'
  const service = new TeamAgentProvisioningService({
    ...(options.prepareSharedMounts === undefined ? {} : { prepareSharedMounts: options.prepareSharedMounts }),
    broker: {
      create: async spec => {
        created.push(spec)
        const view: SandboxView = {
          name: spec.name,
          role: spec.role,
          agentId: spec.agentId,
          status: 'running',
          networkMode: spec.networkMode,
          labels: spec.labels,
          ...(spec.agentRuntime === undefined ? {} : {
            agentRuntime: {
              kind: spec.agentRuntime.kind,
              mode: spec.agentRuntime.mode ?? 'http',
              state: 'running',
              ...(spec.agentRuntime.teamToolsPolicy === undefined ? {} : { teamToolsPolicy: spec.agentRuntime.teamToolsPolicy }),
            },
          }),
        }
        return view
      },
      destroy: async (name, opts) => { destroyed.push({ name, preserveData: opts?.preserveData ?? true }) },
    },
    probeAgent: async agentId => {
      probeCalls += 1
      if (options.probe !== undefined) return await options.probe(agentId)
      if (probeCalls < 2) return undefined
      const agent = agentView(agentId, policy)
      agents.set(agentId, agent)
      return agent
    },
    groups,
    groupService,
    teamLeadGrants: options.setCoordinator === undefined
      ? teamLeadGrants
      : { setTeamCoordinator: options.setCoordinator },
    clock,
    sleep: async ms => { now += ms },
    healthTimeoutMs: 5_000,
    healthPollIntervalMs: 1_000,
  })
  return { service, groups, created, destroyed, agents }
}

describe('TeamAgentProvisioningService', () => {
  it('creates a labeled sandbox, waits for health, adds the member and assigns the first coordinator', async () => {
    const { service, groups, created } = await setup()
    const result = await service.createTeamAgent('team-a', {
      sandbox: sandboxSpec(),
      makeCoordinator: true,
      displayName: 'Coordinator',
    }, 'owner')

    const agentId = 'sandbox:sbx-team-a:dsh'
    expect(created).toHaveLength(1)
    expect(created[0]?.labels).toMatchObject({
      'she.recipe.id': 'dsh-acp-minimal',
      'she.team.groupId': 'team-a',
      'she.team.managed': 'true',
    })
    expect(result.agent.id).toBe(agentId)
    expect(result.member.agentId).toBe(agentId)
    expect(result.coordinatorAgentId).toBe(agentId)
    expect((await groups.get('team-a'))?.coordinatorAgentId).toBe(agentId)
    expect(await groups.listMembers('team-a')).toEqual([
      expect.objectContaining({ agentId, enabled: true }),
    ])
  })

  it('creates a worker-only agent without assigning a coordinator', async () => {
    const { service, groups } = await setup({ policy: 'worker' })
    const result = await service.createTeamAgent('team-a', {
      sandbox: sandboxSpec({
        agentRuntime: { kind: 'dsh', mode: 'http', containerPort: 4103, healthPath: '/v1/health', teamToolsPolicy: 'worker' },
      }),
    }, 'owner')
    expect(result.coordinatorAgentId).toBeUndefined()
    expect((await groups.get('team-a'))?.coordinatorAgentId).toBeUndefined()
    expect(await groups.listMembers('team-a')).toHaveLength(1)
  })

  it('rejects a coordinator request when the sandbox policy is worker-only', async () => {
    const { service, created } = await setup({ policy: 'worker' })
    await expect(service.createTeamAgent('team-a', {
      sandbox: sandboxSpec({
        agentRuntime: { kind: 'dsh', mode: 'http', containerPort: 4103, healthPath: '/v1/health', teamToolsPolicy: 'worker' },
      }),
      makeCoordinator: true,
    }, 'owner')).rejects.toMatchObject({ code: 'conflict' })
    expect(created).toHaveLength(0)
  })

  it('rolls back the sandbox when the runtime never becomes healthy', async () => {
    const { service, groups, destroyed } = await setup({ probe: async () => undefined })
    await expect(service.createTeamAgent('team-a', {
      sandbox: sandboxSpec(),
      makeCoordinator: true,
    }, 'owner')).rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/did not become healthy/) })
    expect(destroyed).toEqual([{ name: 'sbx-team-a', preserveData: true }])
    expect(await groups.listMembers('team-a')).toEqual([])
  })

  it('rolls back membership and sandbox when coordinator assignment fails', async () => {
    const { service, groups, destroyed } = await setup({
      setCoordinator: async () => { throw new Error('active team task blocks switch') },
    })
    await expect(service.createTeamAgent('team-a', {
      sandbox: sandboxSpec(),
      makeCoordinator: true,
    }, 'owner')).rejects.toThrow('active team task blocks switch')
    expect(await groups.listMembers('team-a')).toEqual([])
    expect(destroyed).toEqual([{ name: 'sbx-team-a', preserveData: true }])
  })

  it('creates the team Agent sandbox with the shared-folder mount plan', async () => {
    const prepareCalls: Array<{ readonly teamGroupId: string; readonly agentId: string; readonly existingMounts: readonly SandboxSharedMount[] }> = []
    const prepared: readonly SandboxSharedMount[] = [
      { resourceId: 'agent-aaaaaaaaaaaaaaaa-shared', readOnly: false },
      { resourceId: 'agent-bbbbbbbbbbbbbbbb-shared', readOnly: true },
    ]
    const { service, created } = await setup({
      prepareSharedMounts: async input => {
        prepareCalls.push(input)
        return prepared
      },
    })

    await service.createTeamAgent('team-a', {
      sandbox: sandboxSpec({ sharedMounts: [{ resourceId: 'user-shared', readOnly: true }] }),
      makeCoordinator: true,
    }, 'owner')

    expect(prepareCalls).toEqual([{
      teamGroupId: 'team-a',
      agentId: 'sandbox:sbx-team-a:dsh',
      existingMounts: [{ resourceId: 'user-shared', readOnly: true }],
    }])
    expect(created[0]?.sharedMounts).toEqual(prepared)
    expect(created[0]?.labels).toMatchObject({
      'she.team.groupId': 'team-a',
      'she.team.managed': 'true',
    })
  })
})
