import { afterEach, describe, expect, it } from 'vitest'
import {
  ApprovalDecisionAuthorizer,
  ApprovalKernel,
  ApprovalService,
  InMemoryApprovalGrantStore,
  InMemoryApprovalStore,
  PermissionPolicy,
  callbackPermissionApprovalRuntime,
  routePermissionApproval,
} from '@she/approval'
import {
  RuntimeHttpAdapter,
  RuntimeSidecarServer,
  type RuntimeBackend,
  type RuntimeBackendPromptContext,
  type RuntimePromptRequest,
  type RuntimeSessionCreateRequest,
  type RuntimeSessionView,
} from '@she/agent-runtime'
import type { AgentEvent, AgentInteractionAnswer, TeamToolActorContext, TeamToolName } from '@she/protocol'
import {
  InMemoryAgentGroupRepository,
  InMemoryAgentRunRepository,
  InMemoryAgentSessionRepository,
  InMemoryArtifactRepository,
  InMemoryCommunicationRepository,
  InMemoryConversationBindingRepository,
  InMemoryEventStore,
  InMemoryLeaseRepository,
  InMemoryTaskRepository,
  InMemoryTaskRequestStore,
  InMemoryTaskWaitRepository,
  InMemoryTeamLeadGrantRepository,
  InMemoryTopicAgentSessionPreferenceRepository,
  InMemoryTopicRepository,
  PermissionApprovalService,
  SequentialIdGenerator,
  SystemClock,
  TaskService,
  TopicManagementService,
} from '@she/control'
import type { AgentInstanceView } from '@she/protocol'
import { queueCoordinatorApprovalNotice } from '../src/approval-routing-notifier.js'
import { CommunicationDeliveryWorker } from '../src/communication-delivery-worker.js'
import { CommunicationService } from '../src/communication-service.js'
import { CoordinationService } from '../src/coordination-service.js'
import { replyPermissionToRuntime } from '../src/permission-runtime-reply.js'
import { TaskLifecycleService } from '../src/task-lifecycle-service.js'
import { TaskSubmissionService } from '../src/task-submission-service.js'
import { TaskWaitService } from '../src/task-wait-service.js'
import { TeamLeadGrantService } from '../src/team-lead-grant-service.js'
import { TeamToolService } from '../src/team-tool-service.js'
import { ensureUnfiledTopic } from '../src/unfiled-topic.js'
import { TaskWorker } from '../src/worker.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run().catch(() => undefined)))
})

const coordinatorAgent: AgentInstanceView = {
  id: 'coordinator-1',
  displayName: 'Coordinator',
  kind: 'dsh',
  adapterId: 'she-runtime',
  runtime: 'sandbox',
  sandboxName: 'sbx-coordinator',
  health: 'healthy',
  enabled: true,
  capabilities: ['agent.prompt'],
  capabilityProfile: {
    canExecute: true,
    canBeEntry: true,
    canCoordinate: true,
    teamTools: 'full',
    teamToolsPolicy: 'coordinator',
    source: 'probe',
  },
}

const workerAgent: AgentInstanceView = {
  id: 'worker-1',
  displayName: 'Worker',
  kind: 'qoder',
  adapterId: 'she-runtime',
  runtime: 'sandbox',
  sandboxName: 'sbx-worker',
  health: 'healthy',
  enabled: true,
  capabilities: ['agent.prompt'],
  capabilityProfile: {
    canExecute: true,
    canBeEntry: false,
    canCoordinate: false,
    teamTools: 'worker',
    teamToolsPolicy: 'worker',
    source: 'probe',
  },
}

type PromptHandler = (
  backend: ScriptedBackend,
  sessionId: string,
  input: RuntimePromptRequest,
  context: RuntimeBackendPromptContext,
) => AsyncIterable<AgentEvent>

class ScriptedBackend implements RuntimeBackend {
  readonly sessions = new Map<string, RuntimeSessionView>()
  readonly prompts: RuntimePromptRequest[] = []
  private readonly pendingInteractions = new Map<string, (answer: AgentInteractionAnswer) => void>()
  private sequence = 0

  constructor(private readonly onPrompt: PromptHandler) {}

  capabilities() {
    return {
      protocolVersion: 'she-agent-runtime.v1' as const,
      adapterId: 'fake-topic-e2e-runtime',
      displayName: 'Fake Topic E2E Runtime',
      capabilities: [
        'session.create', 'session.resume', 'session.dispose', 'prompt.stream', 'prompt.cancel',
        'tools.host-mediated', 'interaction.reply',
      ] as const,
    }
  }

  health() {
    return { ok: true, adapterId: 'fake-topic-e2e-runtime', protocolVersion: 'she-agent-runtime.v1' as const, checkedAt: 1 }
  }

  async createSession(input: RuntimeSessionCreateRequest): Promise<RuntimeSessionView> {
    this.sequence += 1
    const session: RuntimeSessionView = {
      sessionId: `runtime-session-${String(this.sequence)}`,
      sessionKey: input.sessionKey,
      workspace: input.workspace,
      state: 'idle',
      createdAt: 1,
    }
    this.sessions.set(session.sessionId, session)
    return session
  }

  async getSession(sessionId: string): Promise<RuntimeSessionView | undefined> {
    return this.sessions.get(sessionId)
  }

  async resumeSession(sessionId: string): Promise<RuntimeSessionView> {
    const session = this.sessions.get(sessionId)
    if (session === undefined) throw Object.assign(new Error('session not found'), { code: 'not_found' })
    return session
  }

  async disposeSession(sessionId: string): Promise<void> {
    this.sessions.delete(sessionId)
  }

  async *prompt(
    sessionId: string,
    input: RuntimePromptRequest,
    context: RuntimeBackendPromptContext,
  ): AsyncIterable<AgentEvent> {
    this.prompts.push(input)
    yield* this.onPrompt(this, sessionId, input, context)
  }

  async cancel(): Promise<void> {}

  async replyInteraction(
    _sessionId: string,
    interactionId: string,
    answer: AgentInteractionAnswer,
  ): Promise<void> {
    const resolve = this.pendingInteractions.get(interactionId)
    if (resolve === undefined) throw Object.assign(new Error(`unknown interaction: ${interactionId}`), { code: 'not_found' })
    this.pendingInteractions.delete(interactionId)
    resolve(answer)
  }

  waitForInteraction(interactionId: string): Promise<AgentInteractionAnswer> {
    return new Promise(resolve => {
      this.pendingInteractions.set(interactionId, resolve)
    })
  }
}

function waitFor(check: () => Promise<boolean>, timeoutMs = 8_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now()
    const timer = setInterval(() => {
      void check().then(done => {
        if (done) {
          clearInterval(timer)
          resolve()
        } else if (Date.now() - startedAt > timeoutMs) {
          clearInterval(timer)
          reject(new Error('timed out waiting for topic team runtime E2E'))
        }
      }, error => {
        clearInterval(timer)
        reject(error)
      })
    }, 20)
  })
}

describe('Topic-free Team runtime E2E', () => {
  it('delegates from a Topic A Coordinator to an unfiled Worker, routes approval back through Team metadata, and resumes the Worker', async () => {
    const clock = new SystemClock()
    const ids = new SequentialIdGenerator()
    const topics = new InMemoryTopicRepository()
    const tasks = new InMemoryTaskRepository()
    const artifacts = new InMemoryArtifactRepository()
    const requests = new InMemoryTaskRequestStore()
    const events = new InMemoryEventStore()
    const leases = new InMemoryLeaseRepository()
    const sessions = new InMemoryAgentSessionRepository()
    const agentRuns = new InMemoryAgentRunRepository()
    const communications = new InMemoryCommunicationRepository()
    const bindings = new InMemoryConversationBindingRepository()
    const preferences = new InMemoryTopicAgentSessionPreferenceRepository()
    const waits = new InMemoryTaskWaitRepository()
    const groups = new InMemoryAgentGroupRepository()
    const teamLeadGrants = new InMemoryTeamLeadGrantRepository()

    const agents = new Map([coordinatorAgent, workerAgent].map(agent => [agent.id, agent]))
    const getAgent = async (agentId: string) => agents.get(agentId)

    const topicManagement = new TopicManagementService({ clock, ids, topics, tasks, bindings, sessions, events })
    const topicA = await topicManagement.createTopic({
      title: 'Topic A',
      conversationKey: 'pwa:topic-a',
      workspaceKey: 'workspace-a',
    })
    // The reserved placeholder is the only legal Topic for a TeamGroup without
    // a Topic label when delegation has neither a parent Task nor a Team Topic.
    await ensureUnfiledTopic({ clock, ids, topics, events })

    await groups.save({
      id: 'team-alpha',
      schema: 1,
      name: 'Team Alpha',
      kind: 'team',
      scope: { kind: 'owner' },
      visibility: 'private',
      capabilities: [],
      enabled: true,
      coordinatorAgentId: coordinatorAgent.id,
      coordinatorEpoch: 1,
      createdBy: 'owner',
      createdAt: clock.now(),
      updatedAt: clock.now(),
    })
    await groups.saveMember({ groupId: 'team-alpha', agentId: coordinatorAgent.id, enabled: true, addedBy: 'owner', addedAt: clock.now() })
    await groups.saveMember({ groupId: 'team-alpha', agentId: workerAgent.id, enabled: true, addedBy: 'owner', addedAt: clock.now() })

    const coordinatorSession = await topicManagement.createSession(topicA.id, {
      agentId: coordinatorAgent.id,
      adapterId: 'she-runtime',
      workspaceKey: 'workspace-a',
      state: 'idle',
      metadata: { teamGroupId: 'team-alpha' },
    })

    const commands = new TaskService({ clock, ids, topics, tasks, artifacts, requests, events })
    const taskSubmission = new TaskSubmissionService({
      commands,
      topics,
      tasks,
      sessions,
      preferences,
      topicManagement,
      getAgent,
      now: () => clock.now(),
      communications,
      ids,
      events,
      teamSessionMetadata: input => input.teamGroupId === undefined ? undefined : { teamGroupId: input.teamGroupId },
    })
    const taskLifecycle = new TaskLifecycleService({
      commands,
      taskSubmission,
      topics,
      tasks,
      sessions,
      artifacts,
      leases,
      requests,
      events,
      communications,
      ids,
      clock,
    })
    const teamLeadGrantService = new TeamLeadGrantService({
      grants: teamLeadGrants,
      groups,
      tasks,
      getAgent,
      clock,
      ids,
      events,
    })
    const coordinations = new CoordinationService({
      clock,
      ids,
      groups,
      sessions,
      communications,
      events,
      getAgent,
    })

    const approvals = new ApprovalService({
      kernel: new ApprovalKernel({ clock: () => clock.now(), store: new InMemoryApprovalStore() }),
      onSettled: async (record, outcome) => {
        if (record.request.kind !== 'permission') return
        await taskWaitService.resolveApproval(record.request.approvalId, outcome)
      },
    })
    const approvalGrants = new InMemoryApprovalGrantStore()
    const approvalAuthorizer = new ApprovalDecisionAuthorizer({ grants: approvalGrants, clock: { now: () => clock.now() } })
    await approvalGrants.save({
      grantId: 'grant-team-1',
      teamGroupId: 'team-alpha',
      granteeAgentId: coordinatorAgent.id,
      scope: { toolKinds: ['shell'], maxRisk: 'medium', allowNetwork: false },
      expiresAt: clock.now() + 10 * 60_000,
      createdBy: 'owner',
      createdAt: clock.now(),
    })

    const permissionApprovalService = new PermissionApprovalService({
      approvals,
      clock,
      ids,
      policy: new PermissionPolicy(),
      resolveRouting: async ({ request }) => routePermissionApproval({
        request,
        grants: await approvalGrants.listAll(),
        coordinatorAgentId: await teamLeadGrantService.coordinatorAgentId('team-alpha'),
        now: clock.now(),
      }),
    })

    const taskWaitService = new TaskWaitService({
      waits,
      tasks,
      commands,
      events,
      ids,
      clock,
    })

    let resolvePermissionForTeamTool: ((input: {
      readonly approvalId: string
      readonly decision: 'approve' | 'reject'
      readonly optionId: string
      readonly reason?: string
      readonly principal: import('@she/approval').ApprovalPrincipal
    }) => Promise<import('@she/protocol').AnyApprovalView>) | undefined

    const teamToolService = new TeamToolService({
      clock,
      ids,
      groups,
      sessions,
      communications,
      coordinations,
      tasks,
      taskSubmission,
      taskLifecycle,
      teamLeadGrants: teamLeadGrantService,
      events,
      getAgent,
      approvals,
      approvalGrants,
      approvalAuthorizer,
      ensureUnfiledTopicId: async () => 'topic-system-unfiled',
      resolvePermissionApproval: async input => {
        if (resolvePermissionForTeamTool === undefined) throw new Error('permission resolver not configured')
        return await resolvePermissionForTeamTool(input)
      },
    })

    let delegatedTaskId: string | undefined
    const coordinatorToolCalls: Array<{ readonly tool: string; readonly ok: boolean }> = []
    const workerAnswers: AgentInteractionAnswer[] = []

    const workerBackend = new ScriptedBackend(async function* (backend, _sessionId, input) {
      if (!input.text.includes('run build with approval')) {
        yield { kind: 'text-delta', text: 'unexpected worker prompt' }
        yield { kind: 'turn-end', reason: 'completed' }
        return
      }
      const answer = backend.waitForInteraction('permission-build-1')
      yield {
        kind: 'permission-request',
        requestId: 'permission-build-1',
        toolName: 'Bash',
        toolKind: 'shell',
        action: { kind: 'shell', toolName: 'Bash', command: 'python3 build.py' },
        options: [
          { optionId: 'allow-once', effect: 'approve', scope: 'once', label: 'Allow once' },
          { optionId: 'reject-once', effect: 'reject', scope: 'once', label: 'Reject' },
        ],
      }
      workerAnswers.push(await answer)
      yield { kind: 'text-delta', text: 'build finished after coordinator approval' }
      yield { kind: 'turn-end', reason: 'completed' }
    })
    const workerSidecar = new RuntimeSidecarServer({ backend: workerBackend, toolRequestTimeoutMs: 5_000 })
    const workerEndpoint = await workerSidecar.start()
    cleanup.push(async () => await workerSidecar.close())

    const coordinatorBackend = new ScriptedBackend(async function* (_backend, _sessionId, input, context) {
      if (input.text.includes('[SHE approval routed to Coordinator]')) {
        const approvalId = /approvalId:\s*(\S+)/.exec(input.text)?.[1]
        expect(approvalId).toBeTruthy()
        const result = await context.requestTool('team_decide_permission', {
          teamId: 'team-alpha',
          approvalId,
          decision: 'approve',
          reason: 'approved in runtime E2E',
        })
        coordinatorToolCalls.push({ tool: 'team_decide_permission', ok: true })
        expect(result).toMatchObject({ approval: { status: 'approved' } })
        yield { kind: 'text-delta', text: 'Coordinator approved the worker permission.' }
        yield { kind: 'turn-end', reason: 'completed' }
        return
      }
      if (input.text.includes('[SHE mailbox delivery]')) {
        // The Worker's final task.report is delivered to the Coordinator as
        // ordinary mailbox traffic after the approval turn.
        yield { kind: 'text-delta', text: 'Coordinator received the Worker result.' }
        yield { kind: 'turn-end', reason: 'completed' }
        return
      }
      const result = await context.requestTool('team_delegate_task', {
        teamId: 'team-alpha',
        workerAgentId: workerAgent.id,
        request: 'run build with approval',
      }) as { task?: { taskId?: string } }
      coordinatorToolCalls.push({ tool: 'team_delegate_task', ok: true })
      delegatedTaskId = result.task?.taskId
      yield { kind: 'text-delta', text: 'Delegated build work to the Worker.' }
      yield { kind: 'turn-end', reason: 'completed' }
    })
    const coordinatorSidecar = new RuntimeSidecarServer({ backend: coordinatorBackend, toolRequestTimeoutMs: 5_000 })
    const coordinatorEndpoint = await coordinatorSidecar.start()
    cleanup.push(async () => await coordinatorSidecar.close())

    const actorFromToolContext = (context: import('@she/agent-sdk').AgentHostToolInvocationContext): TeamToolActorContext => ({
      requestId: context.requestId,
      agentId: context.agentId,
      sessionId: context.sessionId,
      promptId: context.promptId,
      ...(context.taskId === undefined ? {} : { taskId: context.taskId }),
      ...(context.topicId === undefined ? {} : { topicId: context.topicId }),
    })

    const coordinatorAdapter = new RuntimeHttpAdapter({
      baseUrl: coordinatorEndpoint.endpoint,
      agentId: coordinatorAgent.id,
      hostTools: {
        enabled: true,
        handleToolRequest: async (request, context) => {
          try {
            return await teamToolService.execute(
              request.toolName as TeamToolName,
              actorFromToolContext(context),
              request.input,
            )
          } catch (error) {
            coordinatorToolCalls.push({ tool: request.toolName, ok: false })
            throw error
          }
        },
      },
    })
    const workerAdapter = new RuntimeHttpAdapter({
      baseUrl: workerEndpoint.endpoint,
      agentId: workerAgent.id,
    })

    const resolveAgentAdapter = async (agentId: string) => {
      if (agentId === coordinatorAgent.id) return coordinatorAdapter
      if (agentId === workerAgent.id) return workerAdapter
      throw new Error(`unknown agent: ${agentId}`)
    }

    resolvePermissionForTeamTool = async input => {
      const record = await approvals.get(input.approvalId)
      if (record === undefined) throw new Error(`missing approval: ${input.approvalId}`)
      const result = await approvals.resolveWithReply(input.approvalId, {
        decision: input.decision,
        optionId: input.optionId,
        resolvedBy: input.principal,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
        expectedSubjectVersion: record.request.subject.version,
        ...(record.request.subject.digest === undefined ? {} : { expectedSubjectDigest: record.request.subject.digest }),
      }, async resolved => {
        await replyPermissionToRuntime(resolved, {
          sessions,
          resolveAgent: async agentId => ({ agent: await resolveAgentAdapter(agentId) }),
        })
      })
      return (await import('@she/control')).approvalRecordToView(result.record)
    }

    // Drive the Coordinator through the real runtime protocol. The prompt has
    // no taskId/topicId, so the delegated child has no inherited Topic label;
    // TeamGroup also has no Topic, forcing the reserved unfiled Topic.
    const coordinatorRuntimeSession = await coordinatorAdapter.createSession({
      adapterId: 'she-runtime',
      sessionKey: coordinatorSession.id,
      workspace: { key: 'workspace-a' },
      metadata: { agentSessionId: coordinatorSession.id },
    })
    await sessions.save({ ...coordinatorSession, externalSessionId: coordinatorRuntimeSession.sessionId })
    for await (const envelope of coordinatorAdapter.prompt({
      promptId: 'coordinator-delegate',
      sessionId: coordinatorRuntimeSession.sessionId,
      text: 'Delegate the build to the worker.',
      metadata: { agentSessionId: coordinatorSession.id },
    })) {
      expect(envelope.event.kind).not.toBe('error')
    }
    expect(delegatedTaskId).toBeTruthy()
    const delegatedTask = await tasks.get(delegatedTaskId!)
    expect(delegatedTask).toMatchObject({
      topicId: 'topic-system-unfiled',
      teamGroupId: 'team-alpha',
      createdByAgentId: coordinatorAgent.id,
      createdByAgentSessionId: coordinatorSession.id,
    })
    const workerSession = await sessions.get(delegatedTask!.agentSessionId!)
    expect(workerSession?.metadata?.teamGroupId).toBe('team-alpha')

    const worker = new TaskWorker({
      deps: {
        clock,
        ids,
        topics,
        tasks,
        artifacts,
        requests,
        events,
        leases,
        sessions,
        agentRuns,
        communications,
      },
      resolveAgent: async task => ({
        agent: await resolveAgentAdapter(task.agentId ?? workerAgent.id),
        agentId: task.agentId ?? workerAgent.id,
        workspacePath: '/tmp/she-topic-e2e-workspace',
      }),
      workspacePath: '/tmp/she-topic-e2e-workspace',
      pollIntervalMs: 10,
      onPermissionRequest: async ({ task, agentId, agent, session, event }) => {
        if (task.agentSessionId === null || task.agentSessionId === '') {
          throw new Error('permission request task has no SHE agent session')
        }
        if (agent.replyInteraction === undefined) throw new Error('runtime does not support permission replies')
        const reply = callbackPermissionApprovalRuntime(async input => {
          await agent.replyInteraction!(session.sessionId, input.permissionId, { optionId: input.optionId })
        })
        const expiresAt = clock.now() + 5 * 60_000
        const handled = await permissionApprovalService.handlePermissionRequest({
          event,
          context: {
            agentId,
            agentSessionId: task.agentSessionId,
            runtimeId: event.runtimeId ?? agent.descriptor.adapterId,
            taskId: task.id,
            topicId: task.topicId,
            ...(task.teamGroupId === undefined ? {} : { teamGroupId: task.teamGroupId }),
            ...(task.createdByAgentId === undefined ? {} : { delegatedByAgentId: task.createdByAgentId }),
          },
          reply,
          expiresAt,
          workspaceRoots: ['/tmp/she-topic-e2e-workspace'],
        })
        if (!handled.autoResolved) {
          await taskWaitService.beginApproval({
            taskId: task.id,
            approvalId: handled.approval.request.approvalId,
            deadlineAt: expiresAt,
          })
        }
        await queueCoordinatorApprovalNotice({
          communications,
          sessions,
          events,
          ids,
          clock,
          resolveTeamSession: async (teamGroupId, agentId) => {
            const group = await groups.get(teamGroupId)
            if (group === undefined || group.kind !== 'team') return undefined
            return (await sessions.listByAgent(agentId))
              .filter(candidate => candidate.state !== 'closed' && candidate.metadata?.teamGroupId === group.id)
              .sort((left, right) => right.updatedAt - left.updatedAt)[0]?.id
          },
        }, {
          task: {
            id: task.id,
            topicId: task.topicId,
            ...(task.createdByAgentSessionId === undefined ? {} : { createdByAgentSessionId: task.createdByAgentSessionId }),
          },
          approvalId: handled.approval.request.approvalId,
          request: handled.request,
          autoResolved: handled.autoResolved,
        })
      },
    })
    worker.start()
    cleanup.push(async () => await worker.stop())

    const communicationService = new CommunicationService({
      communications,
      events,
      ids,
      clock,
      sessions,
    })
    const communicationWorker = new CommunicationDeliveryWorker({
      communications,
      sessions,
      service: communicationService,
      events,
      ids,
      clock,
      resolveAgent: async agentId => ({
        agent: await resolveAgentAdapter(agentId),
        workspacePath: '/tmp/she-topic-e2e-workspace',
      }),
      runAgentTurn: async (_agentId, fn) => await fn(),
      pollIntervalMs: 10,
      maxBatchSize: 20,
      batchWindowMs: 0,
      isSessionBlocked: async sessionId => await taskWaitService.isSessionOccupied(sessionId),
    })
    communicationWorker.start()
    cleanup.push(async () => await communicationWorker.stop())

    await waitFor(async () => {
      const current = await tasks.get(delegatedTaskId!)
      return current?.status === 'succeeded'
    })

    expect(coordinatorToolCalls).toEqual([
      { tool: 'team_delegate_task', ok: true },
      { tool: 'team_decide_permission', ok: true },
    ])
    expect(workerAnswers).toEqual([{ optionId: 'allow-once' }])
    const approvalRows = await approvals.list({ taskId: delegatedTaskId!, limit: 10 })
    expect(approvalRows).toHaveLength(1)
    expect(approvalRows[0]).toMatchObject({
      status: 'approved',
      request: {
        context: {
          teamGroupId: 'team-alpha',
          delegatedByAgentId: coordinatorAgent.id,
          topicId: 'topic-system-unfiled',
        },
      },
    })
    await waitFor(async () => {
      const rows = await communications.list({ recipientAgentId: coordinatorAgent.id, limit: 10 })
      return rows.length === 2 && rows.every(row => row.state === 'delivered' || row.state === 'acked')
    })
    const messages = await communications.list({ recipientAgentId: coordinatorAgent.id, limit: 10 })
    expect(messages.map(message => message.kind).sort()).toEqual(['system.notice', 'task.report'])
    expect(messages.find(message => message.kind === 'system.notice')).toMatchObject({
      kind: 'system.notice',
      recipient: { agentId: coordinatorAgent.id, sessionId: coordinatorSession.id },
      correlation: { taskId: delegatedTaskId, topicId: 'topic-system-unfiled' },
    })
    expect(messages.find(message => message.kind === 'task.report')).toMatchObject({
      kind: 'task.report',
      recipient: { agentId: coordinatorAgent.id, sessionId: coordinatorSession.id },
    })
    const finalTask = await tasks.get(delegatedTaskId!)
    expect(finalTask?.status).toBe('succeeded')
    expect(finalTask?.agentSessionId).toBe(workerSession?.id)
  })
})
