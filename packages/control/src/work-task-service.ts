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

export class WorkTaskService {
  constructor(private readonly options: WorkTaskServiceOptions) {}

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
