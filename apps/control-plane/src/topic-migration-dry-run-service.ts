/** Read-only Topic -> Workspace/Tag migration preflight. */

import type {
  AgentGroupRepository,
  AgentSessionRepository,
  Clock,
  ConversationBindingRepository,
  ConversationRouteRepository,
  ScheduleRepository,
  TaskExecutionGrant,
  TaskExecutionGrantRepository,
  TaskProposal,
  TaskProposalRepository,
  TaskRepository,
  Topic,
  TopicRepository,
  WorkTask,
  WorkTaskRepository,
} from '@she/core'
import type {
  TopicMigrationDiagnosticMetricView,
  TopicMigrationDryRunReportView,
  TopicMigrationDryRunTopicView,
} from '@she/protocol'
import { UNFILED_TOPIC_ID } from './unfiled-topic.js'

export interface TopicMigrationDryRunDeps {
  readonly clock: Clock
  readonly topics: TopicRepository
  readonly bindings: ConversationBindingRepository
  readonly routes: ConversationRouteRepository
  readonly sessions: AgentSessionRepository
  readonly tasks: TaskRepository
  readonly schedules: ScheduleRepository
  readonly proposals?: Pick<TaskProposalRepository, 'listAll'>
  readonly workTasks?: Pick<WorkTaskRepository, 'listAll'>
  readonly executionGrants?: Pick<TaskExecutionGrantRepository, 'listAll'>
  readonly groups: AgentGroupRepository
  readonly runtimeDiagnostics?: () => Readonly<Record<string, number>>
}

function isSystemUnfiledTopic(topic: Topic): boolean {
  return topic.id === UNFILED_TOPIC_ID || topic.conversationKey === '__unfiled__'
}

function derivedWorkspaceId(topicId: string): string {
  return `workspace-legacy-${topicId}`
}

function topicWarnings(topic: Topic): readonly string[] {
  const warnings: string[] = []
  if (isSystemUnfiledTopic(topic)) {
    warnings.push('system unfiled placeholder; exclude from user-facing Topic labels after Contract phase')
  }
  if (topic.workspaceKey !== 'default') {
    warnings.push(`legacy workspaceKey "${topic.workspaceKey}" requires explicit host-workspace/shared-folder mapping`)
  }
  if (topic.activeTaskId !== null) {
    warnings.push('legacy activeTaskId is not carried into Workspace/Project; queue state moves to Scheduler')
  }
  return warnings
}

function metric(name: string, count: number, description: string): TopicMigrationDiagnosticMetricView {
  return { name, count, description }
}

export class TopicMigrationDryRunService {
  constructor(private readonly deps: TopicMigrationDryRunDeps) {}

  async run(): Promise<TopicMigrationDryRunReportView> {
    const [topics, groups, proposals, workTasks, executionGrants] = await Promise.all([
      this.deps.topics.listAll(),
      this.deps.groups.listAll(),
      this.deps.proposals?.listAll() ?? Promise.resolve<readonly TaskProposal[]>([]),
      this.deps.workTasks?.listAll() ?? Promise.resolve<readonly WorkTask[]>([]),
      this.deps.executionGrants?.listAll() ?? Promise.resolve<readonly TaskExecutionGrant[]>([]),
    ])

    const teamGroups = groups.filter(group => group.kind === 'team')
    const topicsById = new Map(topics.map(topic => [topic.id, topic]))
    const proposalsByTopic = countByTopic(proposals)
    const workTasksByTopic = countByTopic(workTasks)
    const grantsByTopic = countByTopic(executionGrants)
    const teamGroupsByTopic = countByTopic(teamGroups)

    const views: TopicMigrationDryRunTopicView[] = []
    let missingWorkspaceId = 0
    for (const topic of [...topics].sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))) {
      const [bindings, routes, sessions, tasks, schedules] = await Promise.all([
        this.deps.bindings.listByTopic(topic.id),
        this.deps.routes.listByTopic(topic.id),
        this.deps.sessions.listByTopic(topic.id),
        this.deps.tasks.listByTopic(topic.id),
        this.deps.schedules.listByTopic(topic.id),
      ])
      missingWorkspaceId += sessions.filter(item => item.workspaceId === undefined).length
        + tasks.filter(item => item.workspaceId === undefined).length
        + schedules.filter(item => item.workspaceId === undefined).length
      views.push({
        topicId: topic.id,
        title: topic.title,
        status: topic.status,
        conversationKey: topic.conversationKey,
        workspaceKey: topic.workspaceKey,
        system: isSystemUnfiledTopic(topic),
        derivedWorkspaceId: derivedWorkspaceId(topic.id),
        derivedWorkspaceName: topic.title,
        derivedWorkspaceRootKind: 'virtual',
        counts: {
          bindings: bindings.length,
          routes: routes.length,
          sessions: sessions.length,
          tasks: tasks.length,
          schedules: schedules.length,
          proposals: proposalsByTopic.get(topic.id) ?? 0,
          workTasks: workTasksByTopic.get(topic.id) ?? 0,
          executionGrants: grantsByTopic.get(topic.id) ?? 0,
          teamGroups: teamGroupsByTopic.get(topic.id) ?? 0,
        },
        warnings: topicWarnings(topic),
      })
    }

    const sum = (pick: (view: TopicMigrationDryRunTopicView) => number): number =>
      views.reduce((total, view) => total + pick(view), 0)
    const systemUnfiledTopics = views.filter(view => view.system).length
    const conversationBindings = sum(view => view.counts.bindings)
    const conversationRoutes = sum(view => view.counts.routes)
    const sessions = sum(view => view.counts.sessions)
    const tasks = sum(view => view.counts.tasks)
    const schedules = sum(view => view.counts.schedules)
    const proposalCount = sum(view => view.counts.proposals)
    const workTaskCount = sum(view => view.counts.workTasks)
    const grantCount = sum(view => view.counts.executionGrants)
    missingWorkspaceId += proposals.filter(item => item.workspaceId === undefined).length
      + workTasks.filter(item => item.workspaceId === undefined).length
      + executionGrants.filter(item => item.workspaceId === undefined).length
    const teamGroupsWithTopic = teamGroups.filter(group => group.topicId !== undefined && topicsById.has(group.topicId)).length
    const teamGroupsWithoutTopic = teamGroups.length - teamGroupsWithTopic
    const legacyTopicReferences = conversationBindings + conversationRoutes + sessions + tasks + schedules
      + proposalCount + workTaskCount + grantCount + teamGroupsWithTopic
    const runtime = this.deps.runtimeDiagnostics?.() ?? {}
    const legacyTopicReads = runtime.legacy_topic_reads ?? 0
    const legacyQueueClaims = runtime.legacy_queue_claims ?? 0
    const v2QueueClaims = runtime.v2_queue_claims ?? 0

    return {
      schema: 1,
      generatedAt: this.deps.clock.now(),
      phase: 'expand-preflight',
      summary: {
        topics: views.length,
        userVisibleTopics: views.length - systemUnfiledTopics,
        systemUnfiledTopics,
        derivedWorkspaces: views.length,
        conversationBindings,
        conversationRoutes,
        sessions,
        tasks,
        schedules,
        proposals: proposalCount,
        workTasks: workTaskCount,
        executionGrants: grantCount,
        teamGroups: teamGroups.length,
        teamGroupsWithTopic,
        teamGroupsWithoutTopic,
        missingWorkspaceId,
        legacyTopicReferences,
      },
      diagnostics: [
        metric('legacy_topic_reads', legacyTopicReads, 'In-process reads through legacy Topic entry points since control-plane start.'),
        metric('missing_workspace_id', missingWorkspaceId, 'Session/Task/Schedule/Proposal/WorkTask/TaskExecutionGrant rows still needing workspaceId backfill.'),
        metric('legacy_queue_claims', legacyQueueClaims, 'Claims dispatched through the legacy per-Topic queue since control-plane start.'),
        metric('v2_queue_claims', v2QueueClaims, 'Claims dispatched through the scope-based TaskQueue v2 since control-plane start.'),
        metric('legacy_topic_references', legacyTopicReferences, 'Stored records still carrying a Topic reference.'),
        metric('team_groups_without_topic', teamGroupsWithoutTopic, 'TeamGroups that no longer need a Topic after Phase 1 decoupling.'),
      ],
      topics: views,
    }
  }
}

function countByTopic(items: readonly { readonly topicId?: string }[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const item of items) {
    if (item.topicId === undefined || item.topicId === '') continue
    counts.set(item.topicId, (counts.get(item.topicId) ?? 0) + 1)
  }
  return counts
}
