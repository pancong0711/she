/** TaskProposal design and execution-approval HTTP routes. */

import type { ApprovalPrincipal } from '@she/approval'
import type {
  CreateTaskProposalRequest,
  ProposalListItemView,
  CreateWorkTasksFromProposalRequest,
  RequestTaskExecutionApprovalRequest,
  TaskProposalApprovalResultView,
  TaskProposalView,
  WorkTaskMaterializationView,
} from '@she/protocol'
import { sheError } from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface ProposalRouteHandlers {
  /** Resolve the authenticated actor for approval-request actions. */
  resolvePrincipal(request: RouteContext['request']): ApprovalPrincipal
  listProposals(query: {
    readonly topicId?: string
    readonly workspaceId?: string
    readonly teamGroupId?: string
    readonly query?: string
    readonly statuses?: readonly string[]
  }): Promise<readonly ProposalListItemView[]>
  getProposal(proposalId: string): Promise<TaskProposalView | undefined>
  createProposal(input: CreateTaskProposalRequest): Promise<TaskProposalView>
  requestApproval(proposalId: string, input: RequestTaskExecutionApprovalRequest, principal: ApprovalPrincipal): Promise<TaskProposalApprovalResultView>
  createWorkTasks(proposalId: string, input: CreateWorkTasksFromProposalRequest): Promise<WorkTaskMaterializationView>
  retryMaterialization(proposalId: string): Promise<TaskProposalView>
}

function isCreateTaskProposalRequest(value: unknown): value is CreateTaskProposalRequest {
  if (typeof value !== 'object' || value === null) return false
  const input = value as Partial<CreateTaskProposalRequest>
  return (input.topicId === undefined || typeof input.topicId === 'string')
    && (input.workspaceId === undefined || typeof input.workspaceId === 'string')
    && (input.teamGroupId === undefined || typeof input.teamGroupId === 'string')
    && (input.parentTaskId === undefined || typeof input.parentTaskId === 'string')
    && (input.rootTaskId === undefined || typeof input.rootTaskId === 'string')
    && typeof input.title === 'string'
    && typeof input.motivation === 'string'
    && typeof input.goal === 'string'
    && typeof input.scope === 'string'
    && typeof input.risk === 'string'
    && Array.isArray(input.acceptanceCriteria)
    && Array.isArray(input.expectedOutputs)
    && Array.isArray(input.plan)
}

function isCreateWorkTasksInput(value: unknown): value is CreateWorkTasksFromProposalRequest {
  if (typeof value !== 'object' || value === null) return false
  const input = value as CreateWorkTasksFromProposalRequest
  return (input.workTaskIds === undefined || (Array.isArray(input.workTaskIds) && input.workTaskIds.every(item => typeof item === 'string')))
    && (input.title === undefined || typeof input.title === 'string')
    && (input.role === undefined || input.role === 'implements' || input.role === 'contributes' || input.role === 'supports' || input.role === 'tracks')
}

function isRequestApprovalInput(value: unknown): value is RequestTaskExecutionApprovalRequest {
  if (typeof value !== 'object' || value === null) return false
  const input = value as RequestTaskExecutionApprovalRequest
  return (input.expiresAt === undefined || typeof input.expiresAt === 'number')
    && (input.summary === undefined || typeof input.summary === 'string')
    && (input.workTaskIds === undefined || (Array.isArray(input.workTaskIds) && input.workTaskIds.every(item => typeof item === 'string')))
    && (input.taskId === undefined || typeof input.taskId === 'string')
    && (input.teamGroupId === undefined || typeof input.teamGroupId === 'string')
    && (input.extensions === undefined
      || (typeof input.extensions === 'object'
        && input.extensions !== null
        && Object.values(input.extensions).every(value => typeof value === 'string')))
}

export async function handleProposalRoutes(context: RouteContext, handlers: ProposalRouteHandlers | undefined): Promise<boolean> {
  const { request, response, url, readJson } = context
  const notConfigured = (): void => {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'proposal management is not configured')))
  }
  const writeError = (error: unknown): void => {
    const mapped = domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
  }

  if (request.method === 'GET' && url.pathname === '/v1/proposals') {
    if (handlers === undefined) { notConfigured(); return true }
    try {
      const statuses = url.searchParams.getAll('status').flatMap(value => value.split(',')).map(value => value.trim()).filter(value => value !== '')
      const topicId = url.searchParams.get('topicId')?.trim() || undefined
      const workspaceId = url.searchParams.get('workspaceId')?.trim() || undefined
      const teamGroupId = url.searchParams.get('teamGroupId')?.trim() || undefined
      const query = url.searchParams.get('query')?.trim() || undefined
      jsonWrite(response, 200, resultOk(await handlers.listProposals({
        ...(topicId === undefined ? {} : { topicId }),
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(teamGroupId === undefined ? {} : { teamGroupId }),
        ...(query === undefined ? {} : { query }),
        ...(statuses.length === 0 ? {} : { statuses }),
      })))
    } catch (error) { writeError(error) }
    return true
  }

  if (request.method === 'POST' && url.pathname === '/v1/proposals') {
    if (handlers === undefined) { notConfigured(); return true }
    const body = await readJson()
    if (!isCreateTaskProposalRequest(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid proposal request')))
      return true
    }
    try {
      jsonWrite(response, 201, resultOk(await handlers.createProposal(body)))
    } catch (error) { writeError(error) }
    return true
  }

  const proposalMatch = /^\/v1\/proposals\/([^/]+)$/.exec(url.pathname)
  if (request.method === 'GET' && proposalMatch !== null) {
    if (handlers === undefined) { notConfigured(); return true }
    try {
      const proposalId = decodeURIComponent(proposalMatch[1] ?? '')
      const proposal = await handlers.getProposal(proposalId)
      if (proposal === undefined) {
        jsonWrite(response, 404, resultErr(sheError('not_found', `proposal not found: ${proposalId}`)))
        return true
      }
      jsonWrite(response, 200, resultOk(proposal))
    } catch (error) { writeError(error) }
    return true
  }

  const approvalMatch = /^\/v1\/proposals\/([^/]+)\/request-approval$/.exec(url.pathname)
  if (request.method === 'POST' && approvalMatch !== null) {
    if (handlers === undefined) { notConfigured(); return true }
    const body = await readJson()
    if (!isRequestApprovalInput(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid task execution approval request')))
      return true
    }
    try {
      const proposalId = decodeURIComponent(approvalMatch[1] ?? '')
      const principal = handlers.resolvePrincipal(request)
      jsonWrite(response, 200, resultOk(await handlers.requestApproval(proposalId, body, principal)))
    } catch (error) { writeError(error) }
    return true
  }

  const materializeMatch = /^\/v1\/proposals\/([^/]+)\/materialize$/.exec(url.pathname)
  if (request.method === 'POST' && materializeMatch !== null) {
    if (handlers === undefined) { notConfigured(); return true }
    try {
      const proposalId = decodeURIComponent(materializeMatch[1] ?? '')
      jsonWrite(response, 200, resultOk(await handlers.retryMaterialization(proposalId)))
    } catch (error) { writeError(error) }
    return true
  }

  const workTasksMatch = /^\/v1\/proposals\/([^/]+)\/work-tasks$/.exec(url.pathname)
  if (request.method === 'POST' && workTasksMatch !== null) {
    if (handlers === undefined) { notConfigured(); return true }
    const body = await readJson()
    if (!isCreateWorkTasksInput(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid work task creation request')))
      return true
    }
    try {
      const proposalId = decodeURIComponent(workTasksMatch[1] ?? '')
      jsonWrite(response, 201, resultOk(await handlers.createWorkTasks(proposalId, body)))
    } catch (error) { writeError(error) }
    return true
  }

  return false
}
