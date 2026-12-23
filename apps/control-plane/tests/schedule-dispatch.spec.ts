import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentSessionRepository,
  InMemoryArtifactRepository,
  InMemoryConversationBindingRepository,
  InMemoryEventStore,
  InMemoryScheduleRepository,
  InMemoryScheduleRunRepository,
  InMemoryTaskRepository,
  InMemoryTaskRequestStore,
  InMemoryTopicRepository,
  ScheduleService,
  SequentialIdGenerator,
  TaskService,
  TopicManagementService,
} from '@she/control'
import type { AgentInstanceView } from '@she/protocol'
import { TaskSubmissionService } from '../src/task-submission-service.js'
import { ensureUnfiledTopic } from '../src/unfiled-topic.js'

class FixedClock {
  constructor(private value: number) {}
  now(): number { return this.value }
  advance(ms: number): void { this.value += ms }
}

async function harness() {
  const clock = new FixedClock(1_700_000_000_000)
  const ids = new SequentialIdGenerator()
  const topics = new InMemoryTopicRepository()
  const tasks = new InMemoryTaskRepository()
  const artifacts = new InMemoryArtifactRepository()
  const requests = new InMemoryTaskRequestStore()
  const events = new InMemoryEventStore()
  const bindings = new InMemoryConversationBindingRepository()
  const sessions = new InMemoryAgentSessionRepository()
  const schedules = new InMemoryScheduleRepository()
  const runs = new InMemoryScheduleRunRepository()
  const agent: AgentInstanceView = {
    id: 'host:opencode-default', displayName: 'Local OpenCode', kind: 'opencode', adapterId: 'opencode',
    runtime: 'host', workspaceKey: 'default', health: 'healthy', enabled: true,
    capabilities: ['agent.prompt'], lastCheckedAt: clock.now(),
  }
  const commands = new TaskService({ clock, ids, topics, tasks, artifacts, requests, events })
  const topicManagement = new TopicManagementService({ clock, ids, topics, tasks, bindings, sessions, events })
  const taskSubmission = new TaskSubmissionService({
    commands,
    topics,
    tasks,
    sessions,
    topicManagement,
    getAgent: async agentId => agentId === agent.id ? agent : undefined,
    now: () => clock.now(),
  })
  const service = new ScheduleService({
    clock,
    ids,
    topics,
    schedules,
    runs,
    tasks,
    events,
    dispatcher: taskSubmission,
    ensureUnfiledTopicId: async () => (await ensureUnfiledTopic({ clock, ids, topics, events })).id,
  })
  return { clock, topics, tasks, requests, events, sessions, schedules, runs, topicManagement, service, agent }
}

describe('Schedule -> standard Task integration', () => {
  it('dispatches through the normal TaskService lane/session/event path', async () => {
    const { clock, tasks, requests, events, runs, topicManagement, service, agent } = await harness()
    const topic = await topicManagement.createTopic({
      title: 'Scheduled project', workspaceKey: 'default', defaultAgentId: agent.id, concurrencyPolicy: 'per-session',
    })
    const detail = await service.create({
      topicId: topic.id,
      title: 'Hourly report',
      request: 'produce the report',
      trigger: { type: 'interval', everyMs: 3_600_000 },
      agentId: agent.id,
    })
    clock.advance(detail.schedule.nextRunAt! - clock.now())
    const tick = await service.tickDue()
    expect(tick.dispatched).toBe(1)
    const run = (await runs.listBySchedule(detail.schedule.id))[0]
    expect(run).toMatchObject({ status: 'dispatched' })
    expect((await service.get(detail.schedule.id))?.runs[0]).toMatchObject({ taskStatus: 'queued' })
    const task = await tasks.get(run!.taskId!)
    expect(task).toMatchObject({
      scheduleId: detail.schedule.id,
      agentId: agent.id,
      topicId: topic.id,
      status: 'queued',
    })
    expect(task?.agentSessionId).not.toBeNull()
    expect(task?.laneKey).toBe(`session:${task?.agentSessionId}`)
    expect(await requests.get(task!.id)).toBe('produce the report')
    const taskEvents = await events.listByAggregate('task', task!.id)
    expect(taskEvents.map(item => item.event.type)).toEqual(['task.enqueued'])
  })

  it('dispatches a Workspace/Team scoped schedule without any Topic label', async () => {
    const { clock, tasks, sessions, runs, events, service, agent } = await harness()
    const detail = await service.create({
      workspaceId: 'workspace-1',
      teamGroupId: 'team-1',
      title: 'Workspace scoped report',
      request: 'produce scoped report',
      trigger: { type: 'interval', everyMs: 3_600_000 },
      agentId: agent.id,
    })
    expect(detail.schedule).toMatchObject({
      topicId: 'topic-system-unfiled',
      workspaceId: 'workspace-1',
      teamGroupId: 'team-1',
    })
    clock.advance(detail.schedule.nextRunAt! - clock.now())
    expect((await service.tickDue()).dispatched).toBe(1)
    const run = (await runs.listBySchedule(detail.schedule.id))[0]
    const task = await tasks.get(run!.taskId!)
    expect(task).toMatchObject({
      topicId: 'topic-system-unfiled',
      workspaceId: 'workspace-1',
      teamGroupId: 'team-1',
      scheduleId: detail.schedule.id,
    })
    expect((await sessions.get(task!.agentSessionId!))?.workspaceId).toBe('workspace-1')
    const enqueued = await events.listByAggregate('task', task!.id)
    expect(enqueued[0]?.event).toMatchObject({
      type: 'task.enqueued',
      payload: { workspaceId: 'workspace-1', topicId: 'topic-system-unfiled' },
    })
  })

  it('dispatches an archived-Topic schedule and keeps the Topic only as a label', async () => {
    const { clock, topics, tasks, runs, topicManagement, service, agent } = await harness()
    const topic = await topicManagement.createTopic({
      title: 'Archived label', workspaceKey: 'default', defaultAgentId: agent.id, concurrencyPolicy: 'per-session',
    })
    await topics.save({ ...topic, status: 'archived' })
    const detail = await service.create({
      topicId: topic.id,
      title: 'Still scheduled',
      request: 'run despite archived label',
      trigger: { type: 'interval', everyMs: 3_600_000 },
      agentId: agent.id,
    })
    clock.advance(detail.schedule.nextRunAt! - clock.now())
    expect((await service.tickDue()).dispatched).toBe(1)
    const run = (await runs.listBySchedule(detail.schedule.id))[0]
    expect(await tasks.get(run!.taskId!)).toMatchObject({
      topicId: topic.id,
      scheduleId: detail.schedule.id,
      status: 'queued',
    })
  })
})
