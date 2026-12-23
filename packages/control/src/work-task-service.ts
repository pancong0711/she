/** Materialize approved TaskProposal revisions into WorkTask commitments. */

import type {
  Clock,
  IdGenerator,
  ProposalTaskLink,
  ProposalTaskLinkRepository,
  ProposalTaskRole,
  TaskProposal,
  WorkTask,
  WorkTaskRepository,
  WorkTaskStatus,
} from '@she/core'

export interface WorkTaskServiceOptions {
  readonly workTasks: WorkTaskRepository
  readonly links: ProposalTaskLinkRepository
  readonly clock: Clock
  readonly ids: IdGenerator
}

export interface MaterializeWorkTasksInput {
  readonly workTaskIds?: readonly string[]
  readonly title?: string
  readonly role?: ProposalTaskRole
}

export interface MaterializedWorkTasks {
  readonly tasks: readonly WorkTask[]
  readonly links: readonly ProposalTaskLink[]
}

export interface RecordWorkTaskResultInput {
  readonly status?: WorkTaskStatus
  readonly resultSummary?: string
  readonly artifactCount?: number
}

export class WorkTaskServiceError extends Error {
  readonly code: 'invalid_request' | 'conflict'

  constructor(code: 'invalid_request' | 'conflict', message: string) {
    super(message)
    this.name = 'WorkTaskServiceError'
    this.code = code
  }
}

function requiredText(value: string, field: string): string {
  const text = value.trim()
  if (text === '') throw new WorkTaskServiceError('invalid_request', `${field} must not be empty`)
  return text
}

const WORK_TASK_STATUSES = new Set<WorkTaskStatus>([
  'approved',
  'queued',
  'running',
  'needs_attention',
  'succeeded',
  'failed',
  'cancelled',
])

export class WorkTaskService {
  constructor(private readonly options: WorkTaskServiceOptions) {}

  /** Link a WorkTask to the Agent Task submitted for execution. */
  async markExecutionSubmitted(taskId: string, executionTaskId: string): Promise<WorkTask> {
    const id = requiredText(taskId, 'taskId')
    const executionId = requiredText(executionTaskId, 'executionTaskId')
    const current = await this.options.workTasks.get(id)
    if (current === undefined) throw new WorkTaskServiceError('invalid_request', `WorkTask not found: ${id}`)
    if (current.status !== 'approved' && current.status !== 'queued' && current.status !== 'needs_attention') {
      throw new WorkTaskServiceError('conflict', `WorkTask ${id} cannot execute from status ${current.status}`)
    }
    const next: WorkTask = {
      ...current,
      status: 'queued',
      executionTaskId: executionId,
      updatedAt: this.options.clock.now(),
    }
    await this.options.workTasks.save(next)
    return next
  }

  /** Persist execution status/summary fields projected by the result-list read model. */
  async recordResult(taskId: string, input: RecordWorkTaskResultInput): Promise<WorkTask> {
    const id = requiredText(taskId, 'taskId')
    const current = await this.options.workTasks.get(id)
    if (current === undefined) throw new WorkTaskServiceError('invalid_request', `WorkTask not found: ${id}`)
    if (input.status !== undefined && !WORK_TASK_STATUSES.has(input.status)) {
      throw new WorkTaskServiceError('invalid_request', `invalid WorkTask status: ${input.status}`)
    }
    if (input.artifactCount !== undefined && (!Number.isSafeInteger(input.artifactCount) || input.artifactCount < 0)) {
      throw new WorkTaskServiceError('invalid_request', 'artifactCount must be a non-negative integer')
    }
    const resultSummary = input.resultSummary?.trim()
    if (input.status === undefined && input.resultSummary === undefined && input.artifactCount === undefined) {
      throw new WorkTaskServiceError('invalid_request', 'at least one result field is required')
    }
    const { resultSummary: _previousSummary, ...base } = current
    const next: WorkTask = {
      ...base,
      ...(input.status === undefined ? {} : { status: input.status }),
      ...(resultSummary === undefined || resultSummary === '' ? {} : { resultSummary }),
      ...(input.artifactCount === undefined ? {} : { artifactCount: input.artifactCount }),
      updatedAt: this.options.clock.now(),
    }
    await this.options.workTasks.save(next)
    return next
  }

  /**
   * Idempotently creates WorkTasks and ProposalTaskLinks for an approved
   * proposal. Existing tasks are reused only when they belong to the same topic.
   */
  async materializeFromProposal(
    proposal: TaskProposal,
    input: MaterializeWorkTasksInput = {},
  ): Promise<MaterializedWorkTasks> {
    if (proposal.status !== 'approved') {
      throw new WorkTaskServiceError('conflict', `proposal ${proposal.proposalId} is not approved: ${proposal.status}`)
    }
    const requestedIds = (input.workTaskIds ?? []).map(id => requiredText(id, 'workTaskIds[]'))
    const taskIds = requestedIds.length === 0
      ? [this.options.ids.next('worktask')]
      : [...new Set(requestedIds)]
    if (taskIds.length === 0) throw new WorkTaskServiceError('invalid_request', 'at least one WorkTask id is required')
    const now = this.options.clock.now()
    const role = input.role ?? 'implements'
    const title = input.title?.trim() || proposal.title
    const tasks: WorkTask[] = []
    const links: ProposalTaskLink[] = []
    for (const taskId of taskIds) {
      const existing = await this.options.workTasks.get(taskId)
      if (existing !== undefined && existing.topicId !== proposal.topicId) {
        throw new WorkTaskServiceError('conflict', `WorkTask ${taskId} belongs to another topic`)
      }
      const task: WorkTask = existing ?? {
        taskId,
        topicId: proposal.topicId,
        ...(proposal.workspaceId === undefined ? {} : { workspaceId: proposal.workspaceId }),
        title,
        status: 'approved' as WorkTaskStatus,
        ...(proposal.sourceSessionId === undefined ? {} : { createdFromSessionId: proposal.sourceSessionId }),
        createdFromTurnIds: proposal.sourceTurnIds,
        approvedPlanVersion: proposal.planVersion,
        createdAt: now,
        updatedAt: now,
      }
      await this.options.workTasks.save(task)
      const existingLinks = await this.options.links.listByTask(taskId)
      const link = existingLinks.find(item => item.proposalId === proposal.proposalId && item.role === role)
        ?? {
          proposalId: proposal.proposalId,
          taskId,
          role,
          createdAt: now,
        }
      await this.options.links.saveLink(link)
      tasks.push(task)
      links.push(link)
    }
    return { tasks, links }
  }
}
