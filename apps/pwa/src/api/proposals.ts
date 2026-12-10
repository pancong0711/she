/** TaskProposal management API for the PWA. */

import type {
  ExecuteWorkTaskRequest,
  ExecuteWorkTaskResponse,
  TaskProposalView,
  WorkTaskResultItemView,
  WorkTaskStatusView,
  WorkTaskView,
} from '@she/protocol'
import { getResult, mutateResult } from './http.js'

export async function loadProposal(proposalId: string, signal?: AbortSignal): Promise<TaskProposalView> {
  return await getResult<TaskProposalView>(`/v1/proposals/${encodeURIComponent(proposalId)}`, signal)
}

/** Retry the durable WorkTask materialization intent of an approved proposal. */
export async function retryProposalMaterialization(proposalId: string): Promise<TaskProposalView> {
  return await mutateResult<TaskProposalView>('POST', `/v1/proposals/${encodeURIComponent(proposalId)}/materialize`)
}

export async function executeWorkTask(
  taskId: string,
  input: ExecuteWorkTaskRequest = {},
): Promise<ExecuteWorkTaskResponse> {
  return await mutateResult<ExecuteWorkTaskResponse>('POST', `/v1/work-tasks/${encodeURIComponent(taskId)}/execute`, input)
}

export interface WorkTaskResultQuery {
  readonly topicId: string
  readonly query?: string
  readonly statuses?: readonly WorkTaskStatusView[]
  readonly includeChildTasks?: boolean
}

/** Read the approved WorkTask/result projection for one topic. */
export async function updateWorkTaskResult(
  taskId: string,
  input: {
    readonly status?: WorkTaskStatusView
    readonly resultSummary?: string
    readonly artifactCount?: number
  },
): Promise<WorkTaskView> {
  return await mutateResult<WorkTaskView>('PATCH', `/v1/work-tasks/${encodeURIComponent(taskId)}`, input)
}

export async function loadWorkTaskResults(
  query: WorkTaskResultQuery,
  signal?: AbortSignal,
): Promise<readonly WorkTaskResultItemView[]> {
  const params = new URLSearchParams({ topicId: query.topicId })
  if (query.query !== undefined && query.query.trim() !== '') params.set('query', query.query)
  for (const status of query.statuses ?? []) params.append('status', status)
  if (query.includeChildTasks === true) params.set('includeChildTasks', '1')
  return await getResult<readonly WorkTaskResultItemView[]>(`/v1/work-tasks?${params.toString()}`, signal)
}
