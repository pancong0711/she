/** TaskProposal management API for the PWA. */

import type {
  ExecuteWorkTaskRequest,
  ExecuteWorkTaskResponse,
  ProposalListItemView,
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
  /** Optional legacy Topic label filter. */
  readonly topicId?: string
  /** Primary hard project/file scope filter. */
  readonly workspaceId?: string
  /** Primary Team collaboration scope filter. */
  readonly teamGroupId?: string
  readonly query?: string
  readonly statuses?: readonly WorkTaskStatusView[]
  readonly includeChildTasks?: boolean
}

export interface ProposalListQuery {
  readonly topicId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
  readonly query?: string
  readonly statuses?: readonly string[]
}

/** List TaskProposals by Workspace/Team hard scopes (Topic is an optional label). */
export async function loadProposals(
  query: ProposalListQuery = {},
  signal?: AbortSignal,
): Promise<readonly ProposalListItemView[]> {
  const params = new URLSearchParams()
  if (query.topicId !== undefined && query.topicId.trim() !== '') params.set('topicId', query.topicId)
  if (query.workspaceId !== undefined && query.workspaceId.trim() !== '') params.set('workspaceId', query.workspaceId)
  if (query.teamGroupId !== undefined && query.teamGroupId.trim() !== '') params.set('teamGroupId', query.teamGroupId)
  if (query.query !== undefined && query.query.trim() !== '') params.set('query', query.query)
  for (const status of query.statuses ?? []) params.append('status', status)
  const suffix = params.size === 0 ? '' : `?${params.toString()}`
  return await getResult<readonly ProposalListItemView[]>(`/v1/proposals${suffix}`, signal)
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
  const params = new URLSearchParams()
  if (query.topicId !== undefined && query.topicId.trim() !== '') params.set('topicId', query.topicId)
  if (query.workspaceId !== undefined && query.workspaceId.trim() !== '') params.set('workspaceId', query.workspaceId)
  if (query.teamGroupId !== undefined && query.teamGroupId.trim() !== '') params.set('teamGroupId', query.teamGroupId)
  if (query.query !== undefined && query.query.trim() !== '') params.set('query', query.query)
  for (const status of query.statuses ?? []) params.append('status', status)
  if (query.includeChildTasks === true) params.set('includeChildTasks', '1')
  return await getResult<readonly WorkTaskResultItemView[]>(`/v1/work-tasks?${params.toString()}`, signal)
}
