/** Composition root helper for Workspace storage, dual-write and route handlers. */

import type {
  AgentSessionRepository,
  Clock,
  ConversationRouteRepository,
  IdGenerator,
  ScheduleRepository,
  TaskExecutionGrantRepository,
  TaskProposalRepository,
  TaskRepository,
  Topic,
  TopicRepository,
  WorkTaskRepository,
  WorkspaceRepository,
} from '@she/core'
import type { WorkspaceRouteHandlers } from './routes/workspaces.js'
import { WorkspaceService, workspaceView, type WorkspaceBackfillResult } from './workspace-service.js'

export interface WorkspaceRuntimeDeps {
  readonly clock: Clock
  readonly ids: IdGenerator
  readonly workspaces: WorkspaceRepository
  readonly topics: TopicRepository
  readonly sessions: AgentSessionRepository
  readonly tasks: TaskRepository
  readonly schedules: ScheduleRepository
  readonly proposals: Pick<TaskProposalRepository, 'listAll' | 'save'>
  readonly workTasks: Pick<WorkTaskRepository, 'listAll' | 'save'>
  readonly executionGrants: Pick<TaskExecutionGrantRepository, 'listAll' | 'save'>
  readonly routes: Pick<ConversationRouteRepository, 'listAll' | 'save'>
}

export interface WorkspaceRuntime {
  readonly service: WorkspaceService
  /** Dual-write resolver for Session/Task/Schedule creation paths. */
  readonly workspaceIdForTopic: (topic: Topic) => Promise<string>
  /** Resolve by Topic id for Proposal/Grant creation paths that only carry topicId. */
  readonly resolveWorkspaceIdForTopicId: (topicId: string) => Promise<string | undefined>
  readonly routeHandlers: WorkspaceRouteHandlers
  backfill(): Promise<WorkspaceBackfillResult>
}

export function createWorkspaceRuntime(deps: WorkspaceRuntimeDeps): WorkspaceRuntime {
  const service = new WorkspaceService({
    clock: deps.clock,
    ids: deps.ids,
    workspaces: deps.workspaces,
    topics: deps.topics,
    sessions: deps.sessions,
    tasks: deps.tasks,
    schedules: deps.schedules,
    proposals: deps.proposals,
    workTasks: deps.workTasks,
    executionGrants: deps.executionGrants,
    routes: deps.routes,
  })
  return {
    service,
    workspaceIdForTopic: async topic => await service.workspaceIdForTopic(topic),
    resolveWorkspaceIdForTopicId: async topicId => {
      const topic = await deps.topics.get(topicId)
      return topic === undefined ? undefined : await service.workspaceIdForTopic(topic)
    },
    routeHandlers: {
      list: async () => (await service.list()).map(workspaceView),
      get: async id => {
        const workspace = await service.get(id)
        return workspace === undefined ? undefined : workspaceView(workspace)
      },
      create: async input => workspaceView(await service.create(input)),
      update: async (id, input) => workspaceView(await service.update(id, input)),
      migrationShadow: async () => await service.shadowReport(),
    },
    backfill: async () => await service.backfill(),
  }
}
