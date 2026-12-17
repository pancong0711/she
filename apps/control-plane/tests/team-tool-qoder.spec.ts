import { afterEach, describe, expect, it } from 'vitest'
import { QoderAgentAdapter, QoderBridgeServer } from '@she/agent-qoder'
import type { QoderBridgeTeamToolFactory } from '@she/agent-qoder'
import type { QoderSdkQuery, QoderSdkQueryFn } from '@she/agent-qoder'
import {
  InMemoryAgentGroupRepository,
  InMemoryAgentSessionRepository,
  InMemoryCommunicationRepository,
  InMemoryEventStore,
  InMemoryTaskRepository,
  InMemoryTeamLeadGrantRepository,
  SequentialIdGenerator,
} from '@she/control'
import type { AgentInstanceView } from '@she/protocol'
import { CoordinationService } from '../src/coordination-service.js'
import { TeamToolService } from '../src/team-tool-service.js'
import { TeamLeadGrantService } from '../src/team-lead-grant-service.js'

const secretary: AgentInstanceView = {
  id: 'secretary-a', displayName: 'Secretary A', kind: 'dsh', adapterId: 'dsh', runtime: 'sandbox',
  sandboxName: 'sbx-secretary-a', health: 'healthy', enabled: true, agentRole: 'secretary', capabilities: ['agent.prompt'],
}
const worker: AgentInstanceView = {
  id: 'worker-a', displayName: 'Worker A', kind: 'qoder', adapterId: 'qoder', runtime: 'sandbox',
  sandboxName: 'sbx-worker-a', health: 'healthy', enabled: true, agentRole: 'worker', capabilities: ['agent.prompt'],
}

const servers: QoderBridgeServer[] = []
afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.close()
})

describe('Qoder Team MCP integration', () => {
  it('executes a worker MCP send through SHE TeamToolService and persists the communication', async () => {
    const groups = new InMemoryAgentGroupRepository()
    const sessions = new InMemoryAgentSessionRepository()
    const communications = new InMemoryCommunicationRepository()
    const events = new InMemoryEventStore()
    const ids = new SequentialIdGenerator()
    const agents = new Map([secretary, worker].map(agent => [agent.id, agent]))
    await groups.save({
      id: 'team-alpha', schema: 1, name: 'Team Alpha', kind: 'team', scope: { kind: 'owner' },
      visibility: 'private', capabilities: ['coordination.notice'], enabled: true, topicId: 'topic-alpha',
      createdBy: 'owner', createdAt: 1_000, updatedAt: 1_000,
    })
    for (const [index, agentId] of [secretary.id, worker.id].entries()) {
      await groups.saveMember({ groupId: 'team-alpha', agentId, enabled: true, addedBy: 'owner', addedAt: 1_001 + index })
      await sessions.save({
        id: `session-${agentId}`, topicId: 'topic-alpha', agentId, adapterId: 'fake', workspaceKey: 'workspace',
        externalSessionId: `external-${agentId}`, state: 'idle', createdAt: 1_000, updatedAt: 1_000,
      })
    }
    const teamLeadGrantService = new TeamLeadGrantService({
      grants: new InMemoryTeamLeadGrantRepository(),
      groups,
      tasks: new InMemoryTaskRepository(),
      getAgent: async agentId => agents.get(agentId),
      clock: { now: () => 1_000 },
      ids,
      events,
    })
    await teamLeadGrantService.create({ scope: { kind: 'team', teamGroupId: 'team-alpha' }, leaderAgentId: secretary.id }, 'owner')
    const coordinations = new CoordinationService({
      clock: { now: () => 1_000 },
      ids,
      groups,
      sessions,
      communications,
      events,
      getAgent: async agentId => agents.get(agentId),
    })
    const teamTools = new TeamToolService({
      clock: { now: () => 1_000 },
      ids,
      groups,
      sessions,
      communications,
      coordinations,
      teamLeadGrants: teamLeadGrantService,
      events,
      getAgent: async agentId => agents.get(agentId),
    })

    let invokeTool: ((name: string, input: Record<string, unknown>) => Promise<unknown>) | undefined
    const createTeamToolServer: QoderBridgeTeamToolFactory = async context => {
      invokeTool = async (name, input) => await context.requestTool(name as never, input)
      return { server: { name: 'fake-team-server' }, toolNames: ['mcp__she_team__team_send_message'] }
    }
    const queryFn: QoderSdkQueryFn = () => {
      const iterator = (async function* (): AsyncGenerator<unknown> {
        const result = await invokeTool!('team_send_message', {
          teamId: 'team-alpha',
          recipient: { kind: 'agent', agentId: secretary.id },
          kind: 'coordination.notice',
          text: 'Worker status is green.',
        })
        yield {
          type: 'assistant',
          session_id: 'qoder-worker',
          message: { id: 'msg-tool', content: [{ type: 'text', text: JSON.stringify(result) }] },
        }
        yield { type: 'result', subtype: 'success', session_id: 'qoder-worker' }
      })()
      return Object.assign(iterator, { interrupt: async () => undefined }) as QoderSdkQuery
    }
    const bridge = new QoderBridgeServer({ queryFn, createTeamToolServer, now: () => 1_000 })
    servers.push(bridge)
    const started = await bridge.start('127.0.0.1', 0)
    const adapter = new QoderAgentAdapter({
      baseUrl: started.endpoint,
      agentId: worker.id,
      hostTools: {
        enabled: true,
        handleToolRequest: async (request, context) => await teamTools.execute(
          request.toolName as never,
          {
            requestId: context.requestId,
            agentId: context.agentId,
            sessionId: context.sessionId,
            promptId: context.promptId,
          },
          request.input,
        ),
      },
    })
    const session = await adapter.createSession({
      adapterId: 'qoder',
      sessionKey: 'topic-alpha',
      workspace: { key: 'workspace', path: '/workspace' },
    })
    const agentEvents = []
    for await (const envelope of adapter.prompt({ promptId: 'prompt-team', sessionId: session.sessionId, text: 'send status' })) {
      agentEvents.push(envelope.event)
    }

    const rows = await communications.list({ recipientGroupId: 'team-alpha', limit: 10 })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      kind: 'coordination.notice',
      sender: { agentId: worker.id, role: 'worker' },
      recipient: { agentId: secretary.id, role: 'secretary', groupId: 'team-alpha' },
      correlation: { topicId: 'topic-alpha' },
    })
    expect(agentEvents.some(event => event.kind === 'text-delta' && event.text.includes('communication-'))).toBe(true)
    const audit = (await events.readAfter(null)).events.filter(item => item.event.aggregateType === 'agent_group' && item.event.type === 'team_tool.invoked')
    expect(audit).toHaveLength(1)
    expect(audit[0]?.event).toMatchObject({
      type: 'team_tool.invoked',
      payload: { toolName: 'team_send_message', actorAgentId: worker.id, teamId: 'team-alpha', ok: true },
    })
  })
})
