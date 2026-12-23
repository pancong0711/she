import { afterEach, describe, expect, it } from 'vitest'
import {
  RuntimeHttpAdapter,
  RuntimeSidecarServer,
  type RuntimeBackend,
  type RuntimeBackendPromptContext,
  type RuntimePromptRequest,
  type RuntimeSessionCreateRequest,
  type RuntimeSessionView,
} from '@she/agent-runtime'
import type { AgentEvent } from '@she/protocol'
import type { TeamToolActorContext } from '@she/protocol'
import {
  InMemoryAgentRunRepository,
  InMemoryAgentSessionRepository,
  InMemoryArtifactRepository,
  InMemoryCommunicationRepository,
  InMemoryEventStore,
  InMemoryLeaseRepository,
  InMemoryTaskRepository,
  InMemoryTaskRequestStore,
  InMemoryTopicRepository,
  SequentialIdGenerator,
  SystemClock,
  TaskService,
} from '@she/control'
import { TaskWorker } from '../src/worker.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

class TeamToolBackend implements RuntimeBackend {
  readonly sessions = new Map<string, RuntimeSessionView>()
  lastPrompt: RuntimePromptRequest | undefined
  private sequence = 0

  capabilities() {
    return {
      protocolVersion: 'she-agent-runtime.v1' as const,
      adapterId: 'fake-team-runtime',
      displayName: 'Fake Team Runtime',
      capabilities: [
        'session.create', 'session.resume', 'session.dispose', 'prompt.stream', 'prompt.cancel',
        'tools.host-mediated',
      ] as const,
    }
  }

  health() {
    return { ok: true, adapterId: 'fake-team-runtime', protocolVersion: 'she-agent-runtime.v1' as const, checkedAt: 1 }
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

  async *prompt(_sessionId: string, input: RuntimePromptRequest, context: RuntimeBackendPromptContext): AsyncIterable<AgentEvent> {
    this.lastPrompt = input
    const toolResult = await context.requestTool('team_context', {})
    yield { kind: 'text-delta', text: JSON.stringify(toolResult) }
    yield { kind: 'turn-end', reason: 'completed' }
  }

  async cancel(): Promise<void> {}
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 3_000): Promise<void> {
  const started = Date.now()
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for task worker')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

describe('TaskWorker Team MCP actor context integration', () => {
  it('injects task/topic/session metadata, invokes host-mediated Team MCP and delivers task.report', async () => {
    const backend = new TeamToolBackend()
    const sidecar = new RuntimeSidecarServer({ backend, toolRequestTimeoutMs: 5_000 })
    const started = await sidecar.start()
    cleanup.push(async () => await sidecar.close())

    let hostToolContext: TeamToolActorContext | undefined
    let childTask: Awaited<ReturnType<TaskService['submit']>>['task'] | undefined

    const clock = new SystemClock()
    const ids = new SequentialIdGenerator()
    const events = new InMemoryEventStore()
    const topics = new InMemoryTopicRepository()
    const tasks = new InMemoryTaskRepository()
    const artifacts = new InMemoryArtifactRepository()
    const requests = new InMemoryTaskRequestStore()
    const leases = new InMemoryLeaseRepository()
    const sessions = new InMemoryAgentSessionRepository()
    const agentRuns = new InMemoryAgentRunRepository()
    const communications = new InMemoryCommunicationRepository()
    const commands = new TaskService({ clock, ids, topics, tasks, artifacts, requests, events })

    const submitted = await commands.submit({
      conversationKey: 'chat-team',
      workspaceKey: 'workspace-1',
      workspaceId: 'workspace-team',
      request: 'delegate work to the team',
      agentId: 'worker-agent',
      createdByAgentId: 'coordinator-1',
      createdByAgentSessionId: 'coordinator-session-1',
    })

    const adapter = new RuntimeHttpAdapter({
      baseUrl: started.endpoint,
      agentId: 'worker-agent',
      hostTools: {
        enabled: true,
        handleToolRequest: async (_request, context) => {
          hostToolContext = context
          if (context.taskId !== undefined && context.topicId !== undefined) {
            const child = await commands.submit({
              topicId: context.topicId,
              ...(context.workspaceId === undefined ? {} : { workspaceId: context.workspaceId }),
              request: 'delegated child task',
              agentId: 'worker-agent',
              parentTaskId: context.taskId,
              createdByAgentId: context.agentId,
              createdByAgentSessionId: context.sessionId,
              coordinatorAgentId: 'coordinator-1',
              teamGroupId: 'team-1',
            })
            childTask = child.task
            await commands.cancelTask(child.task.id, 'integration test cleanup')
          }
          return { ok: true, parentTaskId: context.taskId, topicId: context.topicId, sessionId: context.sessionId }
        },
      },
    })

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
      resolveAgent: async () => ({
        agent: adapter,
        agentId: 'worker-agent',
        workspacePath: '/workspace',
      }),
      workspacePath: '/workspace',
      pollIntervalMs: 10,
    })
    worker.start()
    cleanup.push(async () => await worker.stop())

    await waitFor(async () => (await tasks.get(submitted.task.id))?.status === 'succeeded')
    const finalTask = await tasks.get(submitted.task.id)
    expect(finalTask?.agentSessionId).toBeTruthy()
    expect(backend.lastPrompt?.metadata).toMatchObject({
      taskId: submitted.task.id,
      topicId: submitted.topic.id,
      workspaceId: 'workspace-team',
      agentSessionId: finalTask?.agentSessionId,
    })
    expect(hostToolContext).toMatchObject({
      agentId: 'worker-agent',
      taskId: submitted.task.id,
      topicId: submitted.topic.id,
      workspaceId: 'workspace-team',
      sessionId: finalTask?.agentSessionId,
    })
    expect(childTask).toMatchObject({
      workspaceId: 'workspace-team',
      parentTaskId: submitted.task.id,
      rootTaskId: submitted.task.id,
      coordinatorAgentId: 'coordinator-1',
      createdByAgentId: 'worker-agent',
      createdByAgentSessionId: finalTask?.agentSessionId,
      teamGroupId: 'team-1',
    })

    const reports = await communications.list({
      recipientAgentId: 'coordinator-1',
      taskId: submitted.task.id,
      limit: 10,
    })
    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatchObject({
      kind: 'task.report',
      deliveryClass: 'inbox',
      recipient: {
        agentId: 'coordinator-1',
        sessionId: 'coordinator-session-1',
      },
      correlation: {
        taskId: submitted.task.id,
        topicId: submitted.topic.id,
      },
    })
  })
})
