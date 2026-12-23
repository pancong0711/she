/** Read-only Topic/Session views used by the PWA, CLI and AI clients. */

import type {
  AgentSession,
  AgentSessionRepository,
  ConversationBinding,
  ConversationBindingRepository,
  Task,
  TaskRepository,
  Topic,
  TopicAgentSessionPreferenceRepository,
  TopicRepository,
} from '@she/core'
import type {
  AgentSessionView,
  ConversationBindingView,
  GatewayTaskSnapshot,
  TopicAgentSessionPreferenceView,
  TopicDetailView,
  TopicSummaryView,
} from '@she/protocol'
import { sheError } from '@she/protocol'

export interface TopicQueryDeps {
  readonly topics: TopicRepository
  readonly tasks: TaskRepository
  readonly bindings: ConversationBindingRepository
  readonly sessions: AgentSessionRepository
  readonly topicSessionPreferences?: TopicAgentSessionPreferenceRepository
  readonly diagnostics?: { increment(name: string, by?: number): void }
}

const RUNNING_TASK_STATUSES = new Set(['dispatching', 'submitted', 'running'])

export function topicTaskView(task: Task): GatewayTaskSnapshot {
  return {
    taskId: task.id,
    ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
    ...(task.workspaceId === undefined ? {} : { workspaceId: task.workspaceId }),
    ...(task.workspaceWriteIntent === undefined ? {} : { workspaceWriteIntent: task.workspaceWriteIntent }),
    seq: task.seq,
    status: task.status,
    priority: task.priority,
    risk: task.risk,
    excerpt: task.requestExcerpt,
    ...(task.attachments.length === 0 ? {} : { attachments: task.attachments }),
    ...(task.agentSessionId === null ? {} : { agentSessionId: task.agentSessionId }),
    ...(task.agentId === undefined ? {} : { agentId: task.agentId }),
    ...(task.sandboxName === null ? {} : { sandboxName: task.sandboxName }),
    ...(task.scheduleId === undefined ? {} : { scheduleId: task.scheduleId }),
    ...(task.parentTaskId === undefined ? {} : { parentTaskId: task.parentTaskId }),
    ...(task.rootTaskId === undefined ? {} : { rootTaskId: task.rootTaskId }),
    ...(task.coordinatorAgentId === undefined ? {} : { coordinatorAgentId: task.coordinatorAgentId }),
    ...(task.workTaskId === undefined ? {} : { workTaskId: task.workTaskId }),
    ...(task.targetGroupId === undefined ? {} : { targetGroupId: task.targetGroupId }),
    ...(task.teamGroupId === undefined ? {} : { teamGroupId: task.teamGroupId }),
    ...(task.delegationDepth === undefined ? {} : { delegationDepth: task.delegationDepth }),
    ...(task.laneKey === undefined ? {} : { laneKey: task.laneKey }),
    ...(task.sessionMode === undefined ? {} : { sessionMode: task.sessionMode }),
    ...(task.error === null ? {} : {
      error: sheError('internal', task.error.message, {
        retryable: task.error.retryable,
        details: { domainCode: task.error.code },
      }),
    }),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    ...(task.startedAt === null ? {} : { startedAt: task.startedAt }),
    ...(task.finishedAt === null ? {} : { finishedAt: task.finishedAt }),
  }
}

export function topicBindingView(binding: ConversationBinding): ConversationBindingView {
  return {
    id: binding.id,
    topicId: binding.topicId,
    conversationKey: binding.conversationKey,
    channel: binding.channel,
    ...(binding.externalChatId === undefined ? {} : { externalChatId: binding.externalChatId }),
    ...(binding.externalThreadId === undefined ? {} : { externalThreadId: binding.externalThreadId }),
    ...(binding.displayName === undefined ? {} : { displayName: binding.displayName }),
    active: binding.active,
    createdAt: binding.createdAt,
    lastSeenAt: binding.lastSeenAt,
  }
}

export function topicSessionView(session: AgentSession): AgentSessionView {
  return {
    id: session.id,
    ...(session.topicId === undefined ? {} : { topicId: session.topicId }),
    ...(session.workspaceId === undefined ? {} : { workspaceId: session.workspaceId }),
    agentId: session.agentId,
    adapterId: session.adapterId,
    ...(session.sandboxName === undefined ? {} : { sandboxName: session.sandboxName }),
    workspaceKey: session.workspaceKey,
    ...(session.externalSessionId === undefined ? {} : { externalSessionId: session.externalSessionId }),
    state: session.state,
    ...(session.lastTaskId === undefined ? {} : { lastTaskId: session.lastTaskId }),
    ...(session.lastActivityAt === undefined ? {} : { lastActivityAt: session.lastActivityAt }),
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    ...(() => {
      const clearedAt = Number(session.metadata?.historyClearedAt)
      return Number.isSafeInteger(clearedAt) && clearedAt > 0 ? { historyClearedAt: clearedAt } : {}
    })(),
    ...(session.metadata?.agentPreset?.trim() ? { agentPreset: session.metadata.agentPreset.trim() } : {}),
    ...(session.metadata === undefined ? {} : { metadata: session.metadata }),
  }
}

export function topicSummaryView(topic: Topic, sessions: readonly AgentSession[], tasks: readonly Task[]): TopicSummaryView {
  return {
    id: topic.id,
    title: topic.title,
    ...(topic.description === undefined ? {} : { description: topic.description }),
    status: topic.status,
    workspaceKey: topic.workspaceKey,
    ...(topic.defaultAgentId === undefined ? {} : { defaultAgentId: topic.defaultAgentId }),
    concurrencyPolicy: topic.concurrencyPolicy ?? 'serial',
    ...(topic.tags === undefined ? {} : { tags: topic.tags }),
    counts: {
      agents: new Set(sessions.map(session => session.agentId)).size,
      sessions: sessions.length,
      tasks: tasks.length,
      runningTasks: tasks.filter(task => RUNNING_TASK_STATUSES.has(task.status)).length,
    },
    createdAt: topic.createdAt,
    updatedAt: topic.updatedAt,
    lastActiveAt: topic.lastActiveAt,
  }
}

/** Compose topic-centric read models from the core repositories. */
export class TopicQueryService {
  constructor(private readonly deps: TopicQueryDeps) {}

  async listTopics(): Promise<readonly TopicSummaryView[]> {
    this.deps.diagnostics?.increment('legacy_topic_reads')
    const [topics, sessionSummaries, taskSummaries] = await Promise.all([
      this.deps.topics.listAll(),
      this.deps.sessions.summarizeByTopic(),
      this.deps.tasks.summarizeByTopic(),
    ])
    const sessionsByTopic = new Map(sessionSummaries.map(item => [item.topicId, item]))
    const tasksByTopic = new Map(taskSummaries.map(item => [item.topicId, item]))
    return topics.map(topic => {
      const sessionSummary = sessionsByTopic.get(topic.id)
      const taskSummary = tasksByTopic.get(topic.id)
      return {
        id: topic.id,
        ...(topic.description === undefined ? {} : { description: topic.description }),
        title: topic.title,
        status: topic.status,
        workspaceKey: topic.workspaceKey,
        ...(topic.defaultAgentId === undefined ? {} : { defaultAgentId: topic.defaultAgentId }),
        concurrencyPolicy: topic.concurrencyPolicy ?? 'serial',
        ...(topic.tags === undefined ? {} : { tags: topic.tags }),
        counts: {
          agents: sessionSummary?.agents ?? 0,
          sessions: sessionSummary?.sessions ?? 0,
          tasks: taskSummary?.total ?? 0,
          runningTasks: taskSummary?.running ?? 0,
        },
        createdAt: topic.createdAt,
        updatedAt: topic.updatedAt,
        lastActiveAt: topic.lastActiveAt,
      }
    })
  }

  async getTopic(topicId: string): Promise<TopicDetailView | undefined> {
    this.deps.diagnostics?.increment('legacy_topic_reads')
    const topic = await this.deps.topics.get(topicId)
    if (topic === undefined) return undefined
    const [bindings, sessions, tasks, preferences] = await Promise.all([
      this.deps.bindings.listByTopic(topic.id),
      this.deps.sessions.listByTopic(topic.id),
      this.deps.tasks.listByTopic(topic.id),
      this.deps.topicSessionPreferences?.listByTopic(topic.id) ?? Promise.resolve([]),
    ])
    return {
      ...topicSummaryView(topic, sessions, tasks),
      bindings: bindings.map(topicBindingView),
      sessions: sessions.map(topicSessionView),
      tasks: tasks.slice(-200).map(topicTaskView),
      ...(preferences.length === 0 ? {} : {
        preferredSessions: preferences.map((preference): TopicAgentSessionPreferenceView => ({
          topicId: preference.topicId,
          agentId: preference.agentId,
          sessionId: preference.sessionId,
          updatedAt: preference.updatedAt,
        })),
      }),
    }
  }

  async listBindings(topicId: string): Promise<readonly ConversationBindingView[]> {
    this.deps.diagnostics?.increment('legacy_topic_reads')
    return (await this.deps.bindings.listByTopic(topicId)).map(topicBindingView)
  }

  async listSessions(topicId: string): Promise<readonly AgentSessionView[]> {
    this.deps.diagnostics?.increment('legacy_topic_reads')
    return (await this.deps.sessions.listByTopic(topicId)).map(topicSessionView)
  }
}
