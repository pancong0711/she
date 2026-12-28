import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentAdapter } from '@she/agent-sdk'
import type {
  AgentAdapterDescriptor,
  AgentEventEnvelope,
  AgentHealth,
  AgentModelRef,
  AgentPromptRequest,
  AgentSessionRef,
  AgentSessionSpec,
  AgentSessionStatus,
} from '@she/protocol'
import { makeCapabilitySet } from '@she/protocol'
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
  TaskRunner,
  TaskService,
} from '@she/control'

class FixedClock {
  constructor(private value: number) {}
  now(): number {
    return this.value
  }
  advance(ms: number): void {
    this.value += ms
  }
}

type FakeBehavior = 'success' | 'throw' | 'error-event' | 'runtime-restarted' | 'no-turn-end' | 'input-required' | 'permission-request' | 'stall'

interface FakeScriptTurn {
  readonly text?: string
  readonly toolCall?: boolean
}

class FakeAgent implements AgentAdapter {
  readonly descriptor: AgentAdapterDescriptor = {
    adapterId: 'fake',
    displayName: 'Fake Agent',
    version: '0.1.0',
    capabilities: makeCapabilitySet(['agent.session.create', 'agent.prompt', 'agent.event.stream']),
  }

  readonly createdSessions: string[] = []
  readonly createdSpecs: AgentSessionSpec[] = []
  readonly resumedSessions: string[] = []
  readonly resumedSpecs: Array<Parameters<AgentAdapter['resumeSession']>[1]> = []
  readonly prompts: string[] = []
  readonly promptRequests: AgentPromptRequest[] = []
  readonly cancelReasons: string[] = []

  constructor(
    private readonly clock: FixedClock,
    private readonly behavior: FakeBehavior,
    private readonly script?: readonly FakeScriptTurn[],
  ) {}

  async health(): Promise<AgentHealth> {
    return { adapterId: 'fake', ok: true, checkedAt: this.clock.now() }
  }

  async createSession(spec: AgentSessionSpec): Promise<AgentSessionRef> {
    this.createdSessions.push(spec.sessionKey)
    this.createdSpecs.push(spec)
    return {
      adapterId: 'fake',
      sessionId: `session-${spec.sessionKey}`,
      sessionKey: spec.sessionKey,
      workspace: spec.workspace,
      createdAt: this.clock.now(),
    }
  }

  async resumeSession(
    sessionId: string,
    spec?: import('@she/protocol').AgentSessionResumeSpec,
  ): Promise<AgentSessionRef> {
    this.resumedSessions.push(sessionId)
    this.resumedSpecs.push(spec)
    return {
      adapterId: 'fake',
      sessionId,
      sessionKey: 'topic-000001',
      workspace: { key: 'workspace-1' },
      createdAt: this.clock.now(),
    }
  }

  async *prompt(_input: AgentPromptRequest): AsyncIterable<AgentEventEnvelope> {
    this.prompts.push(_input.text)
    this.promptRequests.push(_input)
    if (this.behavior === 'throw') throw new Error('fake agent exploded')
    const scripted = this.script?.[this.promptRequests.length - 1] ?? this.script?.at(-1)
    if (scripted !== undefined) {
      let sequence = 1
      if (scripted.toolCall === true) {
        yield {
          eventId: `event-${String(sequence)}`,
          sessionId: 'session-topic-000001',
          sequence: sequence++,
          emittedAt: this.clock.now(),
          event: { kind: 'tool-call', toolName: 'Bash', status: 'completed', toolCallId: 'call-1' },
        }
      }
      if (scripted.text !== undefined) {
        yield {
          eventId: `event-${String(sequence)}`,
          sessionId: 'session-topic-000001',
          sequence: sequence++,
          emittedAt: this.clock.now(),
          event: { kind: 'text-delta', text: scripted.text },
        }
      }
      yield {
        eventId: `event-${String(sequence)}`,
        sessionId: 'session-topic-000001',
        sequence,
        emittedAt: this.clock.now(),
        event: { kind: 'turn-end', reason: 'completed' },
      }
      return
    }
    yield {
      eventId: 'event-1',
      sessionId: 'session-topic-000001',
      sequence: 1,
      emittedAt: this.clock.now(),
      event: { kind: 'text-delta', text: 'working' },
    }
    if (this.behavior === 'permission-request') {
      yield {
        eventId: 'event-permission',
        sessionId: 'session-topic-000001',
        sequence: 2,
        emittedAt: this.clock.now(),
        event: {
          kind: 'permission-request',
          requestId: 'permission-1',
          toolName: 'Fetch',
          runtimeId: 'qwen-code-0',
          action: { kind: 'network', toolName: 'Fetch', hosts: ['example.com'] },
          options: [
            { optionId: 'allow', effect: 'approve', scope: 'once', label: 'Allow' },
            { optionId: 'deny', effect: 'reject', scope: 'once', label: 'Deny' },
          ],
        },
      }
    }
    if (this.behavior === 'stall') {
      await new Promise<void>(() => {})
      return
    }
    if (this.behavior === 'input-required') {
      yield {
        eventId: 'event-2',
        sessionId: 'session-topic-000001',
        sequence: 2,
        emittedAt: this.clock.now(),
        event: {
          kind: 'task-report',
          reportKind: 'input-required',
          summary: 'need the API key location from the secretary',
          reportId: 'report-1',
        },
      }
      return
    }
    if (this.behavior === 'error-event' || this.behavior === 'runtime-restarted') {
      yield {
        eventId: 'event-2',
        sessionId: 'session-topic-000001',
        sequence: 2,
        emittedAt: this.clock.now(),
        event: {
          kind: 'error',
          error: this.behavior === 'runtime-restarted'
            ? { code: 'runtime_restarted', message: 'sidecar replaced during prompt', retryable: true }
            : { code: 'internal', message: 'fake model failed', retryable: true },
        },
      }
      return
    }
    if (this.behavior === 'no-turn-end') return
    yield {
      eventId: 'event-2',
      sessionId: 'session-topic-000001',
      sequence: 2,
      emittedAt: this.clock.now(),
      event: { kind: 'turn-end', reason: 'completed' },
    }
  }

  async cancel(_sessionId: string, reason?: string): Promise<void> { this.cancelReasons.push(reason ?? '') }

  async status(sessionId: string): Promise<AgentSessionStatus> {
    return { sessionId, state: 'idle' }
  }

  async dispose(_sessionId: string): Promise<void> {}
}

const cleanup: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

function createHarness(
  behavior: FakeBehavior = 'success',
  runAgentTurn?: (agentId: string, fn: () => Promise<void>, sessionId?: string) => Promise<void>,
  onPermissionRequest?: import('@she/control').TaskRunnerDeps['onPermissionRequest'],
  promptContextForTask?: import('@she/control').TaskRunnerDeps['promptContextForTask'],
  materializeAttachments?: import('@she/control').TaskRunnerDeps['materializeAttachments'],
  options: {
    readonly sessions?: InMemoryAgentSessionRepository
    readonly allowedTeamToolsForAgent?: import('@she/control').TaskRunnerDeps['allowedTeamToolsForAgent']
    readonly resolveResumePrompt?: import('@she/control').TaskRunnerDeps['resolveResumePrompt']
    readonly activeWaitForTask?: import('@she/control').TaskRunnerDeps['activeWaitForTask']
    readonly reportPointerForTask?: import('@she/control').TaskRunnerDeps['reportPointerForTask']
    readonly turnTimeoutMs?: number
    readonly noEventTimeoutMs?: number
    readonly cancelTask?: import('@she/control').TaskRunnerDeps['cancelTask']
    readonly signalForTask?: import('@she/control').TaskRunnerDeps['signalForTask']
    readonly sandboxName?: string
    readonly model?: AgentModelRef
    readonly script?: readonly FakeScriptTurn[]
    readonly beginChildCompletionWait?: import('@she/control').TaskRunnerDeps['beginChildCompletionWait']
    readonly maxAutoContinuations?: number
  } = {},
) {
  const clock = new FixedClock(1_000)
  const ids = new SequentialIdGenerator()
  const events = new InMemoryEventStore()
  const topics = new InMemoryTopicRepository()
  // TaskRunner no longer depends on Topic for scheduling; tests that assert
  // label snapshots use this shared optional label.
  void topics.save({
    id: 'topic-1', title: 'Test Topic', status: 'active',
    createdAt: 900, updatedAt: 900, lastActiveAt: 900,
  })
  const tasks = new InMemoryTaskRepository()
  const artifacts = new InMemoryArtifactRepository()
  const requests = new InMemoryTaskRequestStore()
  const leases = new InMemoryLeaseRepository()
  const communications = new InMemoryCommunicationRepository()
  const agentRuns = new InMemoryAgentRunRepository()
  const deps = {
    clock,
    ids,
    topics,
    tasks,
    artifacts,
    requests,
    events,
    leases,
    communications,
    agentRuns,
    ...(options.sessions === undefined ? {} : { sessions: options.sessions }),
  }
  const agent = new FakeAgent(clock, behavior, options.script)
  return {
    clock,
    topics,
    tasks,
    requests,
    leases,
    events,
    artifacts,
    communications,
    agentRuns,
    agent,
    service: new TaskService(deps),
    runner: new TaskRunner({
      ...deps,
      agent,
      communications,
      ...(options.sandboxName === undefined ? {} : {
        resolveAgent: async () => ({
          agent,
          agentId: 'fake',
          sandboxName: options.sandboxName,
          ...(options.model === undefined ? {} : { model: options.model }),
        }),
      }),
      ...(runAgentTurn === undefined ? {} : { runAgentTurn }),
      ...(onPermissionRequest === undefined ? {} : { onPermissionRequest }),
      ...(promptContextForTask === undefined ? {} : { promptContextForTask }),
      ...(materializeAttachments === undefined ? {} : { materializeAttachments }),
      ...(options.allowedTeamToolsForAgent === undefined ? {} : { allowedTeamToolsForAgent: options.allowedTeamToolsForAgent }),
      ...(options.resolveResumePrompt === undefined ? {} : { resolveResumePrompt: options.resolveResumePrompt }),
      ...(options.activeWaitForTask === undefined ? {} : { activeWaitForTask: options.activeWaitForTask }),
      ...(options.reportPointerForTask === undefined ? {} : { reportPointerForTask: options.reportPointerForTask }),
      ...(options.turnTimeoutMs === undefined ? {} : { turnTimeoutMs: options.turnTimeoutMs }),
      ...(options.noEventTimeoutMs === undefined ? {} : { noEventTimeoutMs: options.noEventTimeoutMs }),
      ...(options.cancelTask === undefined ? {} : { cancelTask: options.cancelTask }),
      ...(options.signalForTask === undefined ? {} : { signalForTask: options.signalForTask }),
      ...(options.beginChildCompletionWait === undefined ? {} : { beginChildCompletionWait: options.beginChildCompletionWait }),
      ...(options.maxAutoContinuations === undefined ? {} : { maxAutoContinuations: options.maxAutoContinuations }),
    }, { defaultLeaseTtlMs: 100 }),
  }
}

describe('TaskRunner', () => {
  it('runs a queued task through a fake agent to succeeded', async () => {
    const { service, runner, tasks, requests, leases, events, agentRuns } = createHarness('success')
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'please do the thing',
    })

    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('succeeded')
    expect(result?.task.agentSessionId).toBe(`session-${submitted.topic.id}`)
    expect(result?.agentEvents.map(event => event.event.kind)).toEqual(['text-delta', 'turn-end'])
    expect(result?.topic?.id).toBe(submitted.topic.id)
    expect((await tasks.get(submitted.task.id))?.status).toBe('succeeded')
    expect(await requests.get(submitted.task.id)).toBeUndefined()
    expect(await leases.findByTaskId(submitted.task.id)).toBeUndefined()
    const page = await events.readAfter(null)
    expect(page.events.some(item => item.event.type === 'task.agent_event')).toBe(true)
    const runs = await agentRuns.listByTask(submitted.task.id)
    expect(runs).toMatchObject([{
      taskId: submitted.task.id,
      status: 'succeeded',
      inputMessageId: expect.any(String),
      endedAt: expect.any(Number),
    }])
    const storedEventIds = new Set((await events.readAfter(null)).events.map(item => item.event.eventId))
    expect(runs[0]?.outputMessageIds.length).toBeGreaterThan(0)
    expect(runs[0]?.outputMessageIds.every(eventId => storedEventIds.has(eventId))).toBe(true)
    expect(storedEventIds.has(runs[0]!.inputMessageId)).toBe(true)
  })

  it('materializes task attachments and injects their Agent-visible paths into the prompt', async () => {
    const attachment = {
      id: 'att-00000000-0000-0000-0000-000000000001',
      fileName: 'report.pdf',
      mediaType: 'application/pdf',
      bytes: 9,
      sha256: 'b'.repeat(64),
      source: 'upload' as const,
    }
    const calls: Array<{ readonly taskId: string; readonly sandboxName?: string }> = []
    const { service, runner, agent } = createHarness(
      'success',
      undefined,
      undefined,
      undefined,
      async input => {
        calls.push({
          taskId: input.task.id,
          ...(input.sandboxName === undefined ? {} : { sandboxName: input.sandboxName }),
        })
        return [{
          attachmentId: attachment.id,
          fileName: attachment.fileName,
          mediaType: attachment.mediaType,
          bytes: attachment.bytes,
          path: `/inbox/attachments/${input.task.id}/abcd-report.pdf`,
        }]
      },
    )
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'read the uploaded report',
      attachments: [attachment],
    })
    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('succeeded')
    expect(calls).toHaveLength(1)
    expect(agent.prompts[0]).toContain('[SHE task attachments]')
    expect(agent.prompts[0]).toContain('untrusted data')
    expect(agent.prompts[0]).toContain(`/inbox/attachments/${submitted.task.id}/abcd-report.pdf`)
    expect(agent.prompts[0]).toContain('report.pdf')
    expect(agent.prompts[0]).toContain('read the uploaded report')
    const attachmentHeader = agent.prompts[0]?.split('\n').find(line => line.startsWith('[SHE task attachments]'))
    expect(attachmentHeader?.length).toBeLessThanOrEqual(130)
    expect(agent.promptRequests[0]?.attachments).toEqual([attachment])
  })

  it('fails the task when attachments exist but no materializer is configured', async () => {
    const { service, runner } = createHarness('success')
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'read the uploaded report',
      attachments: [{
        id: 'att-00000000-0000-0000-0000-000000000002',
        fileName: 'report.pdf',
        bytes: 9,
        sha256: 'c'.repeat(64),
        source: 'upload',
      }],
    })
    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('failed')
    expect(result?.task.error?.message).toContain('no attachment materializer')
  })

  it('persists structured permission-request events for control-plane handling', async () => {
    const { service, runner, events } = createHarness('permission-request', undefined, async () => undefined)
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'run a permissioned tool',
    })
    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('succeeded')
    const page = await events.readAfter(null)
    const permissionEvent = page.events.find(item => item.event.type === 'task.agent_event'
      && (item.event.payload as { event?: { kind?: string } }).event?.kind === 'permission-request')
    expect(permissionEvent?.event).toMatchObject({
      type: 'task.agent_event',
      payload: {
        taskId: submitted.task.id,
        event: {
          kind: 'permission-request',
          requestId: 'permission-1',
          options: [{ effect: 'approve' }, { effect: 'reject' }],
        },
      },
    })
  })

  it('invokes the control-plane permission handler and fails closed when it rejects', async () => {
    const seen: string[] = []
    const { service, runner } = createHarness('permission-request', undefined, async input => {
      seen.push(input.event.requestId)
    })
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'permission callback',
    })
    await expect(runner.runNext({ ownerId: 'worker-1' })).resolves.toMatchObject({
      finalStatus: 'succeeded',
    })
    expect(seen).toEqual(['permission-1'])

    const failing = createHarness('permission-request', undefined, async () => {
      throw new Error('approval persistence failed')
    })
    const second = await failing.service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'failing permission callback',
    })
    await expect(failing.runner.runNext({ ownerId: 'worker-1' })).resolves.toMatchObject({
      finalStatus: 'failed',
    })
  })

  it('reports the claim before agent execution starts', async () => {
    const { service, runner } = createHarness('success')
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'claim callback',
    })
    let claimedTaskId: string | undefined
    const result = await runner.runNext({
      ownerId: 'worker-1',
      onClaim: task => { claimedTaskId = task.id },
    })
    expect(claimedTaskId).toBe(submitted.task.id)
    expect(result?.finalStatus).toBe('succeeded')
  })

  it('persists a markdown report artifact for a successful task workspace', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'she-report-'))
    cleanup.push(async () => rm(workspace, { recursive: true, force: true }))
    const { service, runner, artifacts, events } = createHarness('success')
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'write a report',
    })
    const result = await runner.runNext({ ownerId: 'worker-1', workspacePath: workspace })
    expect(result?.finalStatus).toBe('succeeded')
    expect(result?.task.reportArtifactId).toBeTruthy()
    const list = await artifacts.listByTask(submitted.task.id)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ kind: 'report', fileName: `${submitted.task.id}.md` })
    const report = await readFile(join(workspace, list[0].storageRef), 'utf8')
    expect(report).toContain('# SHE task report')
    expect(report).toContain('working')
    const page = await events.readAfter(null)
    const artifactEvent = page.events.find(item => item.event.type === 'artifact.created')
    expect(artifactEvent?.event).toMatchObject({
      type: 'artifact.created',
      payload: {
        taskId: submitted.task.id,
        topicId: submitted.topic.id,
        kind: 'report',
        final: false,
        delivery: 'on-demand',
      },
    })
  })

  it('marks the task failed and releases its lease when the adapter throws', async () => {
    const { service, runner, tasks, requests, leases } = createHarness('throw')
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'fail this task',
    })

    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('failed')
    expect(result?.task.error).toMatchObject({ code: 'agent_error' })
    expect((await tasks.get(submitted.task.id))?.status).toBe('failed')
    expect(await requests.get(submitted.task.id)).toBeUndefined()
    expect(await leases.findByTaskId(submitted.task.id)).toBeUndefined()
  })

  it('turns an agent error event into a failed task', async () => {
    const { service, runner } = createHarness('error-event')
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'return an error',
    })

    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('failed')
    expect(result?.task.error).toMatchObject({ code: 'internal', message: 'fake model failed' })
  })

  it('maps runtime_restarted to a failed turn and releases the lease and session lock', async () => {
    const { service, runner, tasks, requests, leases, events, agent } = createHarness('runtime-restarted')
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'run while sidecar restarts',
    })

    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('failed')
    expect(result?.task.error).toMatchObject({ code: 'runtime_restarted', retryable: true })
    expect((await tasks.get(submitted.task.id))?.status).toBe('failed')
    expect(await requests.get(submitted.task.id)).toBeUndefined()
    expect(await leases.findByTaskId(submitted.task.id)).toBeUndefined()
    expect(agent.promptRequests).toHaveLength(1)
    const page = await events.readAfter(null)
    expect(page.events.some(item => item.event.type === 'task.status_changed'
      && item.event.payload.reason === 'runtime_restarted')).toBe(true)
  })

  it('fails closed when prompt stream ends without turn-end', async () => {
    const { service, runner } = createHarness('no-turn-end')
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'forget to end',
    })

    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('failed')
    expect(result?.task.error?.code).toBe('turn_end_missing')
  })

  it('prepends host-authored Team context only to the agent prompt', async () => {
    const { service, runner, agent, events } = createHarness(
      'success',
      undefined,
      undefined,
      async () => '[SHE host Team context]\n- Secretary A | secretary-a | secretary\n[/SHE host Team context]',
    )
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'who is in my team?',
    })
    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('succeeded')
    expect(agent.prompts).toEqual([
      '[SHE host Team context]\n- Secretary A | secretary-a | secretary\n[/SHE host Team context]\n\nwho is in my team?',
    ])
    const page = await events.readAfter(null)
    const userMessage = page.events.find(item => item.event.type === 'task.user_message')
    expect(userMessage?.event.payload).toMatchObject({ text: 'who is in my team?' })
  })

  it('forwards short test and ping requests verbatim without auto-delegating', async () => {
    for (const request of ['ping', '测试', '测试一下这个改动']) {
      const { service, runner, agent, events, tasks } = createHarness('success')
      const submitted = await service.submit({
        topicId: 'topic-1', workspaceId: 'workspace-1',
        request,
      })
      const result = await runner.runNext({ ownerId: 'worker-1' })
      expect(result?.finalStatus).toBe('succeeded')
      expect(agent.prompts).toEqual([request])
      const page = await events.readAfter(null)
      const userMessage = page.events.find(item => item.event.type === 'task.user_message')
      expect(userMessage?.event.payload).toMatchObject({ text: request })
      expect((await tasks.listAll()).map(task => task.id)).toEqual([submitted.task.id])
    }
  })

  it('forwards the resolved agentPreset only when creating a runtime session', async () => {
    const clock = new FixedClock(1_000)
    const ids = new SequentialIdGenerator()
    const events = new InMemoryEventStore()
    const topics = new InMemoryTopicRepository()
    const tasks = new InMemoryTaskRepository()
    const artifacts = new InMemoryArtifactRepository()
    const requests = new InMemoryTaskRequestStore()
    const leases = new InMemoryLeaseRepository()
    const sessions = new InMemoryAgentSessionRepository()
    const agent = new FakeAgent(clock, 'success')
    const deps = { clock, ids, topics, tasks, artifacts, requests, events, leases, sessions }
    const service = new TaskService(deps)
    const runner = new TaskRunner({
      ...deps,
      resolveAgent: async () => ({ agent, agentPreset: 'minimal' }),
    }, { defaultLeaseTtlMs: 100 })
    await topics.save({
      id: 'topic-1', title: 'Test Topic', status: 'active',
      createdAt: 900, updatedAt: 900, lastActiveAt: 900,
    })

    const first = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1', request: 'first task', agentId: 'fake',
    })
    const firstRun = await runner.runNext({ ownerId: 'worker-1', workspacePath: '/workspace' })
    expect(agent.createdSpecs[0]?.agentPreset).toBe('minimal')
    const sessionId = firstRun?.task.agentSessionId
    expect(sessionId).toBeTruthy()

    const second = await service.submit({
      topicId: first.topic.id,
      request: 'second task',
      agentId: 'fake',
      agentSessionId: sessionId!,
      sessionMode: 'reuse',
    })
    await runner.runNext({ ownerId: 'worker-1', workspacePath: '/workspace' })
    // A resumed runtime session keeps its original composition; no new preset
    // is applied at resume time.
    expect(agent.createdSpecs).toHaveLength(1)
    expect(agent.createdSessions).toHaveLength(1)
    expect(agent.resumedSessions).toEqual([`session-${sessionId}`])
    expect((await tasks.get(second.task.id))?.agentSessionId).toBe(sessionId)
  })

  it('uses the SHE session creation-time preset over the live Agent default', async () => {
    const clock = new FixedClock(1_000)
    const ids = new SequentialIdGenerator()
    const events = new InMemoryEventStore()
    const topics = new InMemoryTopicRepository()
    const tasks = new InMemoryTaskRepository()
    const artifacts = new InMemoryArtifactRepository()
    const requests = new InMemoryTaskRequestStore()
    const leases = new InMemoryLeaseRepository()
    const sessions = new InMemoryAgentSessionRepository()
    const agent = new FakeAgent(clock, 'success')
    const deps = { clock, ids, topics, tasks, artifacts, requests, events, leases, sessions }
    const service = new TaskService(deps)
    const runner = new TaskRunner({
      ...deps,
      resolveAgent: async () => ({ agent, agentPreset: 'standard' }),
    }, { defaultLeaseTtlMs: 100 })

    await topics.save({
      id: 'topic-preset',
      title: 'Preset topic',
      status: 'active',
      createdAt: 1_000,
      updatedAt: 1_000,
      lastActiveAt: 1_000,
    })
    await sessions.save({
      id: 'session-preset',
      topicId: 'topic-preset',
      agentId: 'fake',
      adapterId: 'fake',
      workspaceKey: 'workspace-1',
      state: 'idle',
      createdAt: 1_000,
      updatedAt: 1_000,
      metadata: { agentPreset: 'minimal' },
    })
    await service.submit({
      topicId: 'topic-preset',
      workspaceId: 'workspace-1',
      request: 'use fixed mode',
      agentId: 'fake',
      agentSessionId: 'session-preset',
      sessionMode: 'reuse',
    })
    await runner.runNext({ ownerId: 'worker-1', workspacePath: '/workspace' })
    expect(agent.createdSpecs).toHaveLength(1)
    expect(agent.createdSpecs[0]?.agentPreset).toBe('minimal')
  })

  it('creates one durable SHE session and resumes its adapter session on later tasks', async () => {
    const clock = new FixedClock(1_000)
    const ids = new SequentialIdGenerator()
    const events = new InMemoryEventStore()
    const topics = new InMemoryTopicRepository()
    const tasks = new InMemoryTaskRepository()
    const artifacts = new InMemoryArtifactRepository()
    const requests = new InMemoryTaskRequestStore()
    const leases = new InMemoryLeaseRepository()
    const sessions = new InMemoryAgentSessionRepository()
    const agent = new FakeAgent(clock, 'success')
    const deps = { clock, ids, topics, tasks, artifacts, requests, events, leases, sessions }
    const service = new TaskService(deps)
    const runner = new TaskRunner({ ...deps, agent }, { defaultLeaseTtlMs: 100 })
    await topics.save({
      id: 'topic-1', title: 'Test Topic', status: 'active',
      createdAt: 900, updatedAt: 900, lastActiveAt: 900,
    })

    const first = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1', request: 'first task', agentId: 'fake',
    })
    const firstRun = await runner.runNext({ ownerId: 'worker-1', workspacePath: '/workspace' })
    const sessionId = firstRun?.task.agentSessionId
    expect(sessionId).toBeTruthy()
    const session = await sessions.get(sessionId!)
    expect(session).toMatchObject({ topicId: first.topic.id, agentId: 'fake', state: 'idle', externalSessionId: `session-${sessionId}` })
    expect(agent.createdSessions).toEqual([sessionId])

    const second = await service.submit({
      topicId: first.topic.id,
      request: 'second task',
      agentId: 'fake',
      agentSessionId: sessionId!,
      sessionMode: 'reuse',
    })
    await runner.runNext({ ownerId: 'worker-1', workspacePath: '/workspace' })
    expect(agent.resumedSessions).toEqual([`session-${sessionId}`])
    expect(agent.createdSessions).toEqual([sessionId])
    expect(await sessions.listByTopic(first.topic.id)).toHaveLength(1)
    expect((await tasks.get(second.task.id))?.agentSessionId).toBe(sessionId)
  })


  it('writes a durable task.report to the requesting secretary when a worker finishes', async () => {
    const { service, runner, communications, events } = createHarness('success')
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'please report back',
      agentId: 'worker-1',
      createdByAgentId: 'secretary-1',
    })
    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('succeeded')
    expect(result?.task.lastReportMessageId).toBeTruthy()
    const reports = await communications.list({ recipientAgentId: 'secretary-1', taskId: submitted.task.id, limit: 10 })
    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatchObject({
      kind: 'task.report',
      deliveryClass: 'inbox',
      state: 'queued',
      sender: { role: 'worker', agentId: 'worker-1' },
      recipient: { role: 'secretary', agentId: 'secretary-1' },
      correlation: { taskId: submitted.task.id, topicId: submitted.topic.id },
      payload: { type: 'task-report', reportKind: 'completed' },
      wake: true,
      replyExpected: false,
      batchable: true,
    })
    const page = await events.readAfter(null)
    expect(page.events.some(item => item.event.type === 'communication.enqueued')).toBe(true)
  })


  it('prefixes delegated task reports with task id/title and uses the compact result pointer', async () => {
    const { service, runner, communications } = createHarness('success', undefined, undefined, undefined, undefined, {
      reportPointerForTask: ({ task }) =>
        `status: completed\nresult: /shared/worker-shared/projects/ws-1/tasks/${task.id}/result.md`,
    })
    const submitted = await service.submit({
      topicId: 'topic-1',
      workspaceId: 'ws-1',
      request: 'long coordinator-provided implementation context that should stay out of the report',
      title: '迁移脚本',
      agentId: 'worker-1',
      createdByAgentId: 'secretary-1',
    })
    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('succeeded')
    const reports = await communications.list({ recipientAgentId: 'secretary-1', taskId: submitted.task.id, limit: 10 })
    expect(reports).toHaveLength(1)
    const summary = reports[0]?.payload.type === 'task-report' ? reports[0].payload.summary : ''
    expect(summary).toBe([
      `[task ${submitted.task.id} · 迁移脚本]`,
      'status: completed',
      `result: /shared/worker-shared/projects/ws-1/tasks/${submitted.task.id}/result.md`,
    ].join('\n'))
    // The Worker's raw final text and the Coordinator's original request do
    // not leak into the completion report.
    expect(summary).not.toContain('working')
    expect(summary).not.toContain('coordinator-provided')
  })

  it('reuses an existing terminal task.report instead of enqueuing a duplicate result', async () => {
    const { service, runner, communications, tasks } = createHarness('success')
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'please report back once',
      agentId: 'worker-1',
      createdByAgentId: 'secretary-1',
    })
    await communications.save({
      id: 'existing-report',
      schema: 1,
      kind: 'task.report',
      deliveryClass: 'inbox',
      sender: { role: 'worker', agentId: 'worker-1' },
      recipient: { role: 'secretary', agentId: 'secretary-1' },
      correlation: { topicId: submitted.topic.id, taskId: submitted.task.id, threadId: `task:${submitted.task.id}` },
      idempotencyKey: 'existing-report-key',
      priority: 'normal',
      payload: { type: 'task-report', reportKind: 'completed', summary: 'already reported' },
      createdAt: 1,
      state: 'queued',
      attempt: 0,
    })
    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('succeeded')
    expect(result?.task.lastReportMessageId).toBe('existing-report')
    const reports = await communications.list({ taskId: submitted.task.id, limit: 10 })
    expect(reports).toHaveLength(1)
    expect(reports[0]?.id).toBe('existing-report')
    expect(await tasks.get(submitted.task.id)).toMatchObject({ status: 'succeeded', lastReportMessageId: 'existing-report' })
  })

  it('routes task execution through the shared per-agent turn lock', async () => {
    const calls: string[] = []
    const { service, runner } = createHarness('success', async (agentId, fn) => {
      calls.push(agentId)
      await fn()
    })
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'lock this turn',
      agentId: 'worker-agent',
    })
    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('succeeded')
    expect(calls).toEqual(['worker-agent'])
  })


  it('passes the claimed AgentSession id to the turn coordinator for per-session locking', async () => {
    const sessionIds: Array<string | undefined> = []
    const { service, runner } = createHarness('success', async (_agentId, fn, sessionId) => {
      sessionIds.push(sessionId)
      await fn()
    })
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'lock this session',
      agentId: 'worker-agent',
      agentSessionId: 'session-lock-1',
    })
    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('succeeded')
    expect(sessionIds).toEqual(['session-lock-1'])
  })

  it('stops a task at needs_attention and preserves the request for clarification', async () => {
    const { service, runner, tasks, requests, communications } = createHarness('input-required')
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'needs help',
      agentId: 'worker-1',
      createdByAgentId: 'secretary-1',
    })
    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('needs_attention')
    expect(result?.task.lastReportMessageId).toBeTruthy()
    expect(await requests.get(submitted.task.id)).toContain('needs help')
    const reports = await communications.list({ recipientAgentId: 'secretary-1', taskId: submitted.task.id, limit: 10 })
    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatchObject({
      kind: 'task.report',
      payload: { type: 'task-report', reportKind: 'input-required', summary: `[task ${submitted.task.id} · needs help]\nneed the API key location from the secretary` },
    })
    expect((await tasks.get(submitted.task.id))?.status).toBe('needs_attention')
  })

  it('fails a stalled turn via the no-event watchdog and cancels the runtime', async () => {
    const cancelCalls: string[] = []
    const { service, runner, tasks, agent } = createHarness('stall', undefined, undefined, undefined, undefined, {
      noEventTimeoutMs: 25,
      turnTimeoutMs: 500,
      cancelTask: (taskId, reason) => { cancelCalls.push(`${taskId}:${reason}`) },
    })
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1', request: 'stalled task', agentId: 'fake',
    })
    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('failed')
    expect(await tasks.get(submitted.task.id)).toMatchObject({
      status: 'failed',
      error: { code: 'runtime_stalled' },
    })
    expect(cancelCalls).toEqual([`${submitted.task.id}:runtime_stalled`])
    expect(agent.cancelReasons).toContain('runtime_stalled')
  })

  it('releases an unresponsive prompt promptly when the host cancellation signal aborts', async () => {
    const abort = new AbortController()
    const { service, runner, tasks } = createHarness('stall', undefined, undefined, undefined, undefined, {
      signalForTask: () => abort.signal,
    })
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1', request: 'cancel me', agentId: 'fake',
    })
    const running = runner.runNext({ ownerId: 'worker-1' })
    await new Promise(resolvePromise => setTimeout(resolvePromise, 10))
    await service.cancelTask(submitted.task.id, 'host cancel')
    abort.abort('host cancelled')
    const outcome = await Promise.race([
      running,
      new Promise<'timeout'>(resolvePromise => {
        const timer = setTimeout(() => resolvePromise('timeout'), 250)
        timer.unref()
      }),
    ])
    expect(outcome).not.toBe('timeout')
    expect((outcome as Awaited<typeof running>)?.finalStatus).toBe('cancelled')
    expect(await tasks.get(submitted.task.id)).toMatchObject({ status: 'cancelled' })
  })

  it('fails a long-running turn via the hard turn timeout', async () => {
    const cancelCalls: string[] = []
    const { service, runner, tasks } = createHarness('stall', undefined, undefined, undefined, undefined, {
      noEventTimeoutMs: 1_000,
      turnTimeoutMs: 25,
      cancelTask: (taskId, reason) => { cancelCalls.push(`${taskId}:${reason}`) },
    })
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1', request: 'too long task', agentId: 'fake',
    })
    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('failed')
    expect(await tasks.get(submitted.task.id)).toMatchObject({
      status: 'failed',
      error: { code: 'turn_timeout' },
    })
    expect(cancelCalls).toEqual([`${submitted.task.id}:turn_timeout`])
  })

  it('returns undefined when the queue is empty', async () => {
    const { runner } = createHarness()
    expect(await runner.runNext({ ownerId: 'worker-1' })).toBeUndefined()
  })

  it('always injects task, topic and SHE session metadata for Team MCP', async () => {
    const { service, runner, agent } = createHarness('success')
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'delegate this',
      agentId: 'fake',
    })
    const result = await runner.runNext({
      ownerId: 'worker-1',
      promptMetadata: {
        taskId: 'spoofed-task',
        topicId: 'spoofed-topic',
        agentSessionId: 'spoofed-session',
        teamRole: 'coordinator',
      },
    })
    expect(result?.finalStatus).toBe('succeeded')
    expect(agent.promptRequests).toHaveLength(1)
    expect(agent.promptRequests[0]?.metadata).toEqual({
      taskId: submitted.task.id,
      topicId: submitted.topic.id,
      workspaceId: 'workspace-1',
      agentSessionId: result?.task.agentSessionId,
      teamRole: 'coordinator',
    })
  })


  it('scopes Team-only session reuse to the task TeamGroup metadata', async () => {
    const sessions = new InMemoryAgentSessionRepository()
    const { service, runner, agent, tasks } = createHarness(
      'success', undefined, undefined, undefined, undefined, { sessions },
    )
    await sessions.save({
      id: 'session-team-a', agentId: 'fake', adapterId: 'fake', workspaceKey: 'default',
      externalSessionId: 'ext-team-a', state: 'idle', createdAt: 1_000, updatedAt: 1_000,
      metadata: { teamGroupId: 'team-a' },
    })
    await sessions.save({
      id: 'session-team-b', agentId: 'fake', adapterId: 'fake', workspaceKey: 'default',
      externalSessionId: 'ext-team-b', state: 'idle', createdAt: 1_000, updatedAt: 9_000,
      metadata: { teamGroupId: 'team-b' },
    })
    const submitted = await service.submit({
      teamGroupId: 'team-a',
      request: 'reuse the Team A session',
      agentId: 'fake',
      sessionMode: 'reuse',
    })
    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('succeeded')
    expect(result?.task.agentSessionId).toBe('session-team-a')
    expect(agent.resumedSessions).toEqual(['ext-team-a'])
    expect(await tasks.get(submitted.task.id)).toMatchObject({ agentSessionId: 'session-team-a' })
  })

})

describe('TaskRunner Team MCP tool surface propagation', () => {
  it('passes the host-computed allowlist to runtime session create and resume', async () => {
    const sessions = new InMemoryAgentSessionRepository()
    const allowedTools = ['team_context', 'task_publish_artifact'] as const
    const { service, runner, agent, tasks } = createHarness(
      'success', undefined, undefined, undefined, undefined,
      { sessions, allowedTeamToolsForAgent: async () => allowedTools },
    )
    const first = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'first task',
      agentId: 'agent-fake',
      sessionMode: 'new',
    })
    const firstResult = await runner.runNext({ ownerId: 'worker-1' })
    expect(firstResult?.finalStatus).toBe('succeeded')
    expect(agent.createdSpecs.at(-1)?.allowedTeamTools).toEqual(allowedTools)
    const sheSessionId = (await tasks.get(first.task.id))?.agentSessionId
    expect(sheSessionId).toBeTruthy()

    const second = await service.submit({
      topicId: first.topic.id,
      request: 'second task',
      agentId: 'agent-fake',
      agentSessionId: sheSessionId!,
      sessionMode: 'reuse',
    })
    const secondResult = await runner.runNext({ ownerId: 'worker-1' })
    expect(secondResult?.finalStatus).toBe('succeeded')
    expect(agent.resumedSessions).toHaveLength(1)
    expect(agent.resumedSpecs).toEqual([{ allowedTeamTools: allowedTools }])
  })
  it('leaves a completed turn in waiting_reply and resumes the same task from ready', async () => {
    let firstTurn = true
    const waits = new Map<string, import('@she/core').TaskWait>()
    const { service, runner, tasks, requests, communications, agent } = createHarness('success', undefined, undefined, undefined, undefined, {
      activeWaitForTask: async taskId => firstTurn
        ? {
            id: 'wait-reply-1',
            taskId,
            agentId: 'fake',
            agentSessionId: null,
            kind: 'reply',
            refId: 'comm-request-1',
            sessionOccupied: true,
            status: 'active',
            createdAt: 1_000,
            updatedAt: 1_000,
          }
        : waits.get(taskId)?.status === 'active' ? waits.get(taskId) : undefined,
      resolveResumePrompt: async () => firstTurn ? undefined : '[resumed] reply content',
    })
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'send request and wait',
      agentId: 'fake',
      createdByAgentId: 'coordinator-1',
    })
    const first = await runner.runNext({ ownerId: 'worker-1' })
    expect(first?.finalStatus).toBe('waiting_reply')
    expect((await tasks.get(submitted.task.id))?.status).toBe('waiting_reply')
    // No terminal report is emitted while waiting.
    expect(await communications.list({ taskId: submitted.task.id, limit: 20 })).toEqual([])
    expect(await requests.get(submitted.task.id)).toBe('send request and wait')

    // Simulate the control path resolving the reply: waiting_reply -> ready.
    await service.transitionTask(submitted.task.id, 'ready', 'reply_received')
    firstTurn = false
    const resumed = await runner.runNext({ ownerId: 'worker-1' })
    expect(resumed?.finalStatus).toBe('succeeded')
    expect(agent.prompts.at(-1)).toContain('[resumed] reply content')
    expect((await tasks.get(submitted.task.id))?.status).toBe('succeeded')
    expect((await communications.list({ taskId: submitted.task.id, limit: 20 })).filter(message => message.kind === 'task.report')).toHaveLength(1)
  })

  it('auto-continues a sandbox agent once when it ends on a progress message', async () => {
    const { service, runner, tasks, events, agent } = createHarness('success', undefined, undefined, undefined, undefined, {
      sandboxName: 'sbx-test',
      model: { routeId: 'aliyun-main', providerId: 'aliyun', modelId: 'MiniMax/minimax-m4' },
      script: [
        { toolCall: true, text: '依赖已安装完成。我来运行完整测试并整理最终结论。' },
        { text: '全部完成，最终结论是测试通过。' },
      ],
    })
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'run tests and summarize',
      agentId: 'fake',
    })
    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('succeeded')
    expect((await tasks.get(submitted.task.id))?.status).toBe('succeeded')
    expect(agent.prompts).toHaveLength(2)
    expect(agent.prompts[1]).toContain('[SHE host auto-continuation]')
    expect(agent.promptRequests[1]?.idempotencyKey).toBe(`${submitted.task.id}:auto-continue:1`)
    expect(result?.agentEvents.some(event => event.event.kind === 'text-delta'
      && event.event.text.includes('最终结论'))).toBe(true)
    const page = await events.readAfter(null)
    expect(page.events.some(item => item.event.type === 'task.auto_continuation'
      && (item.event.payload as { attempt?: number; outcome?: string }).attempt === 1
      && (item.event.payload as { attempt?: number; outcome?: string }).outcome === 'continued'
      && (item.event.payload as { runtime?: string }).runtime === 'sandbox'
      && (item.event.payload as { adapterId?: string }).adapterId === 'fake'
      && (item.event.payload as { routeId?: string }).routeId === 'aliyun-main'
      && (item.event.payload as { providerId?: string }).providerId === 'aliyun'
      && (item.event.payload as { modelId?: string }).modelId === 'MiniMax/minimax-m4')).toBe(true)
  })

  it('marks the task needs_attention when progress-only termination persists after continuation', async () => {
    const { service, runner, tasks, agent } = createHarness('success', undefined, undefined, undefined, undefined, {
      sandboxName: 'sbx-test',
      script: [
        { toolCall: true, text: '我已经完成第一步。我再确认剩余细节。' },
        { text: '我再来确认剩余细节。' },
      ],
    })
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'finish the multi-step task',
      agentId: 'fake',
    })
    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('needs_attention')
    expect((await tasks.get(submitted.task.id))?.error).toMatchObject({ code: 'agent_progress_only_turn' })
    expect(agent.prompts).toHaveLength(2)
  })

  it('does not auto-continue a non-sandbox agent on progress-only text', async () => {
    const { service, runner, agent } = createHarness('success', undefined, undefined, undefined, undefined, {
      script: [{ toolCall: true, text: 'Step one done. I will continue with the final summary.' }],
    })
    const submitted = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1',
      request: 'host agent task',
      agentId: 'fake',
    })
    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.finalStatus).toBe('succeeded')
    expect(agent.prompts).toHaveLength(1)
  })

  it('waits for active delegated children instead of completing the coordinator task', async () => {
    const registered: Array<readonly string[]> = []
    const { service, runner, tasks, communications } = createHarness('success', undefined, undefined, undefined, undefined, {
      beginChildCompletionWait: async input => {
        registered.push(input.childTaskIds)
        return {
          id: 'wait-children-1',
          taskId: input.task.id,
          agentId: 'fake',
          agentSessionId: null,
          kind: 'reply',
          refId: `delegated-children:${input.task.id}`,
          sessionOccupied: true,
          status: 'active',
          createdAt: 1_000,
          updatedAt: 1_000,
        }
      },
    })
    const parent = await service.submit({
      topicId: 'topic-1', workspaceId: 'workspace-1', teamGroupId: 'team-1',
      request: 'coordinate the delegated work',
      agentId: 'fake',
    })
    const child = await service.submit({
      workspaceId: 'workspace-1', parentTaskId: parent.task.id,
      request: 'child work',
      agentId: 'worker-2',
    })
    const result = await runner.runNext({ ownerId: 'worker-1' })
    expect(result?.task.id).toBe(parent.task.id)
    expect(result?.finalStatus).toBe('waiting_reply')
    expect((await tasks.get(parent.task.id))?.status).toBe('waiting_reply')
    expect(registered).toEqual([[child.task.id]])
    expect(await communications.list({ taskId: parent.task.id, limit: 20 })).toEqual([])
  })

})
