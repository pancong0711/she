/** Idempotent execution handoff from an approved WorkTask to an Agent Task. */

import { TASK_TERMINAL_STATUSES, type Task, type TaskRepository, type WorkTask, type WorkTaskRepository } from '@she/core'
import { TopicManagementError, workTaskView, type WorkTaskService } from '@she/control'
import type { ProposalTaskLinkRepository } from '@she/core'
import type {
  ExecuteWorkTaskRequest,
  ExecuteWorkTaskResponse,
  SubmitTaskRequest,
  SubmitTaskResponse,
} from '@she/protocol'

/** Structural port so tests and callers do not need the full TaskSubmissionService. */
export interface WorkTaskSubmissionGateway {
  submit(
    input: SubmitTaskRequest,
    internal?: { readonly teamGroupId?: string; readonly rootTaskId?: string },
  ): Promise<SubmitTaskResponse>
}

export interface WorkTaskExecutionServiceOptions {
  readonly workTasks: WorkTaskRepository
  readonly tasks: TaskRepository
  readonly proposalTaskLinks: ProposalTaskLinkRepository
  readonly workTaskService: WorkTaskService
  readonly getSubmission: () => WorkTaskSubmissionGateway | undefined
}

/**
 * Derive a stable default idempotency key.
 *
 * The first execution is keyed by the WorkTask itself. A needs_attention
 * re-execution is keyed by the previous Agent Task so concurrent retries share
 * one new execution, while the first retry is not deduplicated into the old
 * terminal task.
 */
export function workTaskExecutionIdempotencyKey(workTask: WorkTask): string {
  const previous = workTask.executionTaskId?.trim()
  return `work-task-execute:${workTask.taskId}:${previous === undefined || previous === '' ? 'initial' : previous}`
}

function executionIsActive(task: Task | undefined): boolean {
  return task !== undefined && !TASK_TERMINAL_STATUSES.has(task.status)
}

export class WorkTaskExecutionService {
  constructor(private readonly options: WorkTaskExecutionServiceOptions) {}

  async execute(taskId: string, input: ExecuteWorkTaskRequest): Promise<ExecuteWorkTaskResponse> {
    const workTask = await this.options.workTasks.get(taskId)
    if (workTask === undefined) throw new TopicManagementError('not_found', `WorkTask not found: ${taskId}`)
    if (workTask.status !== 'approved' && workTask.status !== 'queued' && workTask.status !== 'needs_attention') {
      throw new TopicManagementError('conflict', `WorkTask ${taskId} cannot execute from status ${workTask.status}`)
    }
    const submission = this.options.getSubmission()
    if (submission === undefined) throw new TopicManagementError('conflict', 'task submission is not configured')

    if (workTask.executionTaskId !== undefined && workTask.executionTaskId.trim() !== '') {
      const active = await this.options.tasks.get(workTask.executionTaskId)
      if (executionIsActive(active)) {
        throw new TopicManagementError('conflict', `WorkTask ${taskId} already has an active execution: ${workTask.executionTaskId}`)
      }
    }

    const idempotencyKey = input.idempotencyKey?.trim() || workTaskExecutionIdempotencyKey(workTask)
    const execution = await submission.submit({
      ...(workTask.topicId === undefined ? {} : { topicId: workTask.topicId }),
      ...(workTask.workspaceId === undefined ? {} : { workspaceId: workTask.workspaceId }),
      request: input.request?.trim() || `Execute approved WorkTask: ${workTask.title}`,
      workTaskId: workTask.taskId,
      ...(input.agentId === undefined ? {} : { agentId: input.agentId }),
      ...(input.sessionMode === undefined ? {} : { sessionMode: input.sessionMode }),
      idempotencyKey,
    }, {
      ...(workTask.teamGroupId === undefined ? {} : { teamGroupId: workTask.teamGroupId }),
      ...(workTask.rootTaskId === undefined ? {} : { rootTaskId: workTask.rootTaskId }),
    })
    const updated = await this.options.workTaskService.markExecutionSubmitted(workTask.taskId, execution.task.taskId)
    return {
      task: workTaskView(updated, await this.options.proposalTaskLinks.listByTask(workTask.taskId)),
      execution,
    }
  }
}
