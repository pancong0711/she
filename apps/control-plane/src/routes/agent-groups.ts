/** Agent group, membership and public-worker grant HTTP routes. */

import { sheError } from '@she/protocol'
import type {
  AddAgentGroupMemberRequest,
  AgentGroupAuditEventView,
  AgentGroupAuditPageView,
  AgentGroupMemberView,
  AgentGroupView,
  AgentGroupWithMembersView,
  ArchiveAgentGroupRequest,
  CreateAgentGroupRequest,
  CreateWorkerGrantRequest,
  AgentModelCatalogView,
  GroupAgentModelUpdateRequest,
  GroupAgentModelUpdateResultView,
  UpdateAgentGroupRequest,
  UpdateWorkerGrantRequest,
  SetAgentGroupCoordinatorRequest,
  CreateTeamAgentRequest,
  TeamAgentCreateResultView,
  TeamAuthorizationSummaryView,
  TeamCoordinatorView,
  WorkerDataPolicyView,
  WorkerGrantView,
} from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { isGroupAgentModelUpdateRequest } from '../http/validation.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface AgentGroupRouteHandlers {
  listGroups(): Promise<readonly AgentGroupView[]> | readonly AgentGroupView[]
  /** Single aggregate read used by the PWA Agents page (groups + members). */
  listGroupMemberships?(): Promise<readonly AgentGroupWithMembersView[]> | readonly AgentGroupWithMembersView[]
  getGroup(groupId: string): Promise<AgentGroupView | undefined>
  createGroup(input: CreateAgentGroupRequest): Promise<AgentGroupView>
  updateGroup(groupId: string, input: UpdateAgentGroupRequest): Promise<AgentGroupView>
  archiveGroup(groupId: string, input: ArchiveAgentGroupRequest): Promise<AgentGroupView>
  restoreGroup(groupId: string): Promise<AgentGroupView>
  listAudit(groupId: string, limit: number): Promise<readonly AgentGroupAuditEventView[]> | readonly AgentGroupAuditEventView[]
  /** Keyset-paginated audit history, newest first. */
  listAuditPage?(groupId: string, cursor: string | null, limit: number): Promise<AgentGroupAuditPageView> | AgentGroupAuditPageView
  authorizationSummary(groupId: string): Promise<TeamAuthorizationSummaryView>
  listMembers(groupId: string): Promise<readonly AgentGroupMemberView[]> | readonly AgentGroupMemberView[]
  addMember(groupId: string, input: AddAgentGroupMemberRequest): Promise<AgentGroupMemberView>
  removeMember(groupId: string, agentId: string): Promise<boolean>
  setCoordinator?(groupId: string, input: SetAgentGroupCoordinatorRequest): Promise<TeamCoordinatorView>
  clearCoordinator?(groupId: string): Promise<TeamCoordinatorView>
  createTeamAgent?(groupId: string, input: CreateTeamAgentRequest): Promise<TeamAgentCreateResultView>
  listWorkerGrants(groupId?: string): Promise<readonly WorkerGrantView[]> | readonly WorkerGrantView[]
  createWorkerGrant(input: CreateWorkerGrantRequest): Promise<WorkerGrantView>
  updateWorkerGrant(grantId: string, input: UpdateWorkerGrantRequest): Promise<WorkerGrantView>
  revokeWorkerGrant(grantId: string): Promise<WorkerGrantView>
  listAgentModels?(groupId: string): Promise<readonly AgentModelCatalogView[]>
  updateAgentModels?(groupId: string, input: GroupAgentModelUpdateRequest): Promise<GroupAgentModelUpdateResultView>
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function stringArray(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) && value.every(item => typeof item === 'string') ? value as readonly string[] : undefined
}

function groupScope(value: unknown): CreateAgentGroupRequest['scope'] | undefined {
  const input = record(value)
  if (input === undefined || typeof input.kind !== 'string') return undefined
  if (input.kind === 'owner' || input.kind === 'shared') return { kind: input.kind }
  if (input.kind === 'tenant' && text(input.tenantId) !== undefined) return { kind: 'tenant', tenantId: text(input.tenantId) as string }
  return undefined
}

function dataPolicy(value: unknown): WorkerDataPolicyView | undefined {
  const input = record(value)
  if (input === undefined) return undefined
  if (input.mode !== 'ephemeral' && input.mode !== 'ttl' && input.mode !== 'persistent') return undefined
  if (typeof input.retentionMs !== 'number') return undefined
  if (!Array.isArray(input.scrubScopes)
    || input.scrubScopes.some(item => item !== 'scratch' && item !== 'cache' && item !== 'outbox' && item !== 'inbox' && item !== 'home')) return undefined
  if (typeof input.restartAfterScrub !== 'boolean') return undefined
  if (typeof input.allowFollowUpWithinTtl !== 'boolean') return undefined
  return {
    mode: input.mode,
    retentionMs: input.retentionMs,
    scrubScopes: input.scrubScopes as WorkerDataPolicyView['scrubScopes'],
    restartAfterScrub: input.restartAfterScrub,
    allowFollowUpWithinTtl: input.allowFollowUpWithinTtl,
  }
}

function schedulingPolicy(value: unknown): NonNullable<CreateAgentGroupRequest['schedulingPolicy']> | undefined {
  const input = record(value)
  if (input === undefined || input.strategy !== 'least-queue') return undefined
  if (input.maxConcurrentTasks !== undefined && typeof input.maxConcurrentTasks !== 'number') return undefined
  return {
    strategy: 'least-queue',
    ...(input.maxConcurrentTasks === undefined ? {} : { maxConcurrentTasks: input.maxConcurrentTasks }),
  }
}

function createGroupRequest(value: unknown): CreateAgentGroupRequest | undefined {
  const input = record(value)
  if (input === undefined) return undefined
  const name = text(input.name)
  const kind = input.kind === 'secretary' || input.kind === 'worker' || input.kind === 'team' ? input.kind : undefined
  const scope = groupScope(input.scope)
  const visibility = input.visibility === 'private' || input.visibility === 'tenant' || input.visibility === 'public'
    ? input.visibility
    : undefined
  if (name === undefined || kind === undefined || scope === undefined) return undefined
  if (input.description !== undefined && typeof input.description !== 'string') return undefined
  if (input.capabilities !== undefined && stringArray(input.capabilities) === undefined) return undefined
  if (input.topicId !== undefined && text(input.topicId) === undefined) return undefined
  if (input.schedulingPolicy !== undefined && schedulingPolicy(input.schedulingPolicy) === undefined && input.schedulingPolicy !== null) return undefined
  if (input.dataPolicy !== undefined && dataPolicy(input.dataPolicy) === undefined) return undefined
  return {
    name,
    kind,
    scope,
    ...(input.description === undefined ? {} : { description: input.description }),
    ...(visibility === undefined ? {} : { visibility }),
    ...(input.capabilities === undefined ? {} : { capabilities: stringArray(input.capabilities) as readonly string[] }),
    ...(input.topicId === undefined ? {} : { topicId: text(input.topicId) as string }),
    ...(input.schedulingPolicy === undefined || input.schedulingPolicy === null
      ? {}
      : { schedulingPolicy: schedulingPolicy(input.schedulingPolicy) as NonNullable<CreateAgentGroupRequest['schedulingPolicy']> }),
    ...(input.dataPolicy === undefined ? {} : { dataPolicy: dataPolicy(input.dataPolicy) as WorkerDataPolicyView }),
  }
}

function updateGroupRequest(value: unknown): UpdateAgentGroupRequest | undefined {
  const input = record(value)
  if (input === undefined) return undefined
  if (input.name !== undefined && text(input.name) === undefined) return undefined
  if (input.description !== undefined && input.description !== null && typeof input.description !== 'string') return undefined
  if (input.visibility !== undefined && input.visibility !== 'private' && input.visibility !== 'tenant' && input.visibility !== 'public') return undefined
  if (input.capabilities !== undefined && stringArray(input.capabilities) === undefined) return undefined
  if (input.topicId !== undefined && input.topicId !== null && text(input.topicId) === undefined) return undefined
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') return undefined
  if (input.schedulingPolicy !== undefined && input.schedulingPolicy !== null && schedulingPolicy(input.schedulingPolicy) === undefined) return undefined
  if (input.dataPolicy !== undefined && input.dataPolicy !== null && dataPolicy(input.dataPolicy) === undefined) return undefined
  return {
    ...(input.name === undefined ? {} : { name: text(input.name) as string }),
    ...(input.description === undefined ? {} : { description: input.description === null ? null : String(input.description) }),
    ...(input.visibility === undefined ? {} : { visibility: input.visibility }),
    ...(input.capabilities === undefined ? {} : { capabilities: stringArray(input.capabilities) as readonly string[] }),
    ...(input.topicId === undefined ? {} : { topicId: input.topicId === null ? null : text(input.topicId) as string }),
    ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
    ...(input.schedulingPolicy === undefined
      ? {}
      : input.schedulingPolicy === null
        ? { schedulingPolicy: null }
        : { schedulingPolicy: schedulingPolicy(input.schedulingPolicy) as NonNullable<UpdateAgentGroupRequest['schedulingPolicy']> }),
    ...(input.dataPolicy === undefined
      ? {}
      : input.dataPolicy === null
        ? { dataPolicy: null }
        : { dataPolicy: dataPolicy(input.dataPolicy) as WorkerDataPolicyView }),
  }
}

function addMemberRequest(value: unknown): AddAgentGroupMemberRequest | undefined {
  const input = record(value)
  if (input === undefined) return undefined
  const agentId = text(input.agentId)
  if (agentId === undefined) return undefined
  if (input.weight !== undefined && typeof input.weight !== 'number') return undefined
  if (input.makeCoordinator !== undefined && typeof input.makeCoordinator !== 'boolean') return undefined
  return {
    agentId,
    ...(input.weight === undefined ? {} : { weight: input.weight }),
    ...(input.makeCoordinator === undefined ? {} : { makeCoordinator: input.makeCoordinator }),
  }
}

function createTeamAgentRequest(value: unknown): CreateTeamAgentRequest | undefined {
  const input = record(value)
  if (input === undefined) return undefined
  const sandbox = record(input.sandbox)
  if (sandbox === undefined) return undefined
  if (input.makeCoordinator !== undefined && typeof input.makeCoordinator !== 'boolean') return undefined
  if (input.displayName !== undefined && typeof input.displayName !== 'string') return undefined
  return {
    sandbox: sandbox as unknown as CreateTeamAgentRequest['sandbox'],
    ...(input.makeCoordinator === undefined ? {} : { makeCoordinator: input.makeCoordinator }),
    ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
  }
}

function createGrantRequest(value: unknown): CreateWorkerGrantRequest | undefined {
  const input = record(value)
  if (input === undefined) return undefined
  const groupId = text(input.groupId)
  const principalId = text(input.principalId)
  const tenantId = text(input.tenantId)
  if (groupId === undefined || principalId === undefined || tenantId === undefined) return undefined
  if (typeof input.maxConcurrentTasks !== 'number' || typeof input.maxQueuedTasks !== 'number') return undefined
  if (input.allowedCapabilities !== undefined && stringArray(input.allowedCapabilities) === undefined) return undefined
  if (input.priority !== undefined && input.priority !== 'normal' && input.priority !== 'high') return undefined
  if (input.expiresAt !== undefined && typeof input.expiresAt !== 'number') return undefined
  return {
    groupId,
    principalId,
    tenantId,
    maxConcurrentTasks: input.maxConcurrentTasks,
    maxQueuedTasks: input.maxQueuedTasks,
    ...(input.allowedCapabilities === undefined ? {} : { allowedCapabilities: stringArray(input.allowedCapabilities) as readonly string[] }),
    ...(input.priority === undefined ? {} : { priority: input.priority }),
    ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
  }
}

function updateGrantRequest(value: unknown): UpdateWorkerGrantRequest | undefined {
  const input = record(value)
  if (input === undefined) return undefined
  if (input.allowedCapabilities !== undefined && stringArray(input.allowedCapabilities) === undefined) return undefined
  if (input.maxConcurrentTasks !== undefined && typeof input.maxConcurrentTasks !== 'number') return undefined
  if (input.maxQueuedTasks !== undefined && typeof input.maxQueuedTasks !== 'number') return undefined
  if (input.priority !== undefined && input.priority !== 'normal' && input.priority !== 'high') return undefined
  if (input.expiresAt !== undefined && input.expiresAt !== null && typeof input.expiresAt !== 'number') return undefined
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') return undefined
  return {
    ...(input.allowedCapabilities === undefined ? {} : { allowedCapabilities: stringArray(input.allowedCapabilities) as readonly string[] }),
    ...(input.maxConcurrentTasks === undefined ? {} : { maxConcurrentTasks: input.maxConcurrentTasks }),
    ...(input.maxQueuedTasks === undefined ? {} : { maxQueuedTasks: input.maxQueuedTasks }),
    ...(input.priority === undefined ? {} : { priority: input.priority }),
    ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt as number | null }),
    ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
  }
}

export async function handleAgentGroupRoutes(
  context: RouteContext,
  handlers: AgentGroupRouteHandlers | undefined,
): Promise<boolean> {
  const { request, response, url, readJson } = context
  const notConfigured = (): void => {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'agent group management is not configured')))
  }
  const writeError = (error: unknown): void => {
    const mapped = domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
  }

  if (url.pathname === '/v1/agent-groups') {
    if (handlers === undefined) { notConfigured(); return true }
    if (request.method === 'GET') {
      jsonWrite(response, 200, resultOk(await handlers.listGroups()))
      return true
    }
    if (request.method === 'POST') {
      const body = createGroupRequest(await readJson())
      if (body === undefined) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid create agent group request')))
        return true
      }
      try {
        jsonWrite(response, 200, resultOk(await handlers.createGroup(body)))
      } catch (error) {
        writeError(error)
      }
      return true
    }
    jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
    return true
  }

  if (url.pathname === '/v1/agent-groups/memberships') {
    if (request.method !== 'GET') {
      jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
      return true
    }
    if (handlers?.listGroupMemberships === undefined) {
      notConfigured()
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.listGroupMemberships()))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const teamAgentMatch = /^\/v1\/agent-groups\/([^/]+)\/agents$/.exec(url.pathname)
  if (teamAgentMatch !== null) {
    if (handlers?.createTeamAgent === undefined) { notConfigured(); return true }
    if (request.method !== 'POST') {
      jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
      return true
    }
    const body = createTeamAgentRequest(await readJson())
    if (body === undefined) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid create team agent request')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.createTeamAgent(
        decodeURIComponent(teamAgentMatch[1] ?? ''),
        body,
      )))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const groupModelsMatch = /^\/v1\/agent-groups\/([^/]+)\/agents\/models$/.exec(url.pathname)
  if (request.method === 'GET' && groupModelsMatch !== null) {
    if (handlers?.listAgentModels === undefined) { notConfigured(); return true }
    try {
      jsonWrite(response, 200, resultOk(await handlers.listAgentModels(decodeURIComponent(groupModelsMatch[1] ?? ''))))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const groupModelMatch = /^\/v1\/agent-groups\/([^/]+)\/agents\/model$/.exec(url.pathname)
  if (request.method === 'PATCH' && groupModelMatch !== null) {
    if (handlers?.updateAgentModels === undefined) { notConfigured(); return true }
    const body = await readJson()
    if (!isGroupAgentModelUpdateRequest(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid group agent model request')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.updateAgentModels(
        decodeURIComponent(groupModelMatch[1] ?? ''),
        body,
      )))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const memberMatch = /^\/v1\/agent-groups\/([^/]+)\/members(?:\/([^/]+))?$/.exec(url.pathname)
  if (memberMatch !== null) {
    if (handlers === undefined) { notConfigured(); return true }
    const groupId = decodeURIComponent(memberMatch[1] ?? '')
    const agentId = memberMatch[2] === undefined ? undefined : decodeURIComponent(memberMatch[2])
    if (request.method === 'GET' && agentId === undefined) {
      try {
        jsonWrite(response, 200, resultOk(await handlers.listMembers(groupId)))
      } catch (error) {
        writeError(error)
      }
      return true
    }
    if (request.method === 'POST' && agentId === undefined) {
      const body = addMemberRequest(await readJson())
      if (body === undefined) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid add agent group member request')))
        return true
      }
      try {
        jsonWrite(response, 200, resultOk(await handlers.addMember(groupId, body)))
      } catch (error) {
        writeError(error)
      }
      return true
    }
    if (request.method === 'DELETE' && agentId !== undefined) {
      try {
        const removed = await handlers.removeMember(groupId, agentId)
        if (!removed) jsonWrite(response, 404, resultErr(sheError('not_found', 'agent group member not found')))
        else jsonWrite(response, 200, resultOk({ removed: true }))
      } catch (error) {
        writeError(error)
      }
      return true
    }
  }

  const coordinatorMatch = /^\/v1\/agent-groups\/([^/]+)\/coordinator$/.exec(url.pathname)
  if (coordinatorMatch !== null) {
    if (handlers === undefined) { notConfigured(); return true }
    const groupId = decodeURIComponent(coordinatorMatch[1] ?? '')
    try {
      if (request.method === 'PUT') {
        if (handlers.setCoordinator === undefined) { notConfigured(); return true }
        const raw = record(await readJson())
        const agentId = raw === undefined ? undefined : text(raw.agentId)
        if (agentId === undefined) {
          jsonWrite(response, 400, resultErr(sheError('invalid_request', 'agentId is required')))
          return true
        }
        jsonWrite(response, 200, resultOk(await handlers.setCoordinator(groupId, { agentId })))
        return true
      }
      if (request.method === 'DELETE') {
        if (handlers.clearCoordinator === undefined) { notConfigured(); return true }
        jsonWrite(response, 200, resultOk(await handlers.clearCoordinator(groupId)))
        return true
      }
      jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const authorizationSummaryMatch = /^\/v1\/agent-groups\/([^/]+)\/authorization-summary$/.exec(url.pathname)
  if (authorizationSummaryMatch !== null) {
    if (handlers === undefined) { notConfigured(); return true }
    if (request.method !== 'GET') {
      jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.authorizationSummary(decodeURIComponent(authorizationSummaryMatch[1] ?? ''))))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const auditPageMatch = /^\/v1\/agent-groups\/([^/]+)\/audit\/page$/.exec(url.pathname)
  if (auditPageMatch !== null) {
    if (handlers === undefined) { notConfigured(); return true }
    if (request.method !== 'GET') {
      jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
      return true
    }
    const rawLimit = url.searchParams.get('limit')
    const limit = rawLimit === null ? 50 : Number(rawLimit)
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'audit limit must be between 1 and 500')))
      return true
    }
    const cursor = url.searchParams.get('cursor')?.trim() || null
    if (handlers.listAuditPage === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'agent group audit pagination is not configured')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.listAuditPage(decodeURIComponent(auditPageMatch[1] ?? ''), cursor, limit)))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const groupActionMatch = /^\/v1\/agent-groups\/([^/]+)\/(audit|archive|restore)$/.exec(url.pathname)
  if (groupActionMatch !== null) {
    if (handlers === undefined) { notConfigured(); return true }
    const groupId = decodeURIComponent(groupActionMatch[1] ?? '')
    const action = groupActionMatch[2]
    if (action === 'audit' && request.method === 'GET') {
      const rawLimit = url.searchParams.get('limit')
      const limit = rawLimit === null ? 100 : Number(rawLimit)
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'audit limit must be between 1 and 500')))
        return true
      }
      try {
        jsonWrite(response, 200, resultOk(await handlers.listAudit(groupId, limit)))
      } catch (error) {
        writeError(error)
      }
      return true
    }
    if (action === 'archive' && request.method === 'POST') {
      const raw = await readJson()
      const input = raw === undefined || raw === null ? {} : record(raw)
      if (input === undefined || (input.reason !== undefined && typeof input.reason !== 'string')) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid archive agent group request')))
        return true
      }
      try {
        jsonWrite(response, 200, resultOk(await handlers.archiveGroup(groupId, {
          ...(input.reason === undefined ? {} : { reason: input.reason }),
        })))
      } catch (error) {
        writeError(error)
      }
      return true
    }
    if (action === 'restore' && request.method === 'POST') {
      try {
        jsonWrite(response, 200, resultOk(await handlers.restoreGroup(groupId)))
      } catch (error) {
        writeError(error)
      }
      return true
    }
  }

  const groupMatch = /^\/v1\/agent-groups\/([^/]+)$/.exec(url.pathname)
  if (groupMatch !== null) {
    if (handlers === undefined) { notConfigured(); return true }
    const groupId = decodeURIComponent(groupMatch[1] ?? '')
    if (request.method === 'GET') {
      try {
        const group = await handlers.getGroup(groupId)
        if (group === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'agent group not found')))
        else jsonWrite(response, 200, resultOk(group))
      } catch (error) {
        writeError(error)
      }
      return true
    }
    if (request.method === 'PATCH') {
      const body = updateGroupRequest(await readJson())
      if (body === undefined) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid update agent group request')))
        return true
      }
      try {
        jsonWrite(response, 200, resultOk(await handlers.updateGroup(groupId, body)))
      } catch (error) {
        writeError(error)
      }
      return true
    }
  }

  if (url.pathname === '/v1/worker-grants') {
    if (handlers === undefined) { notConfigured(); return true }
    if (request.method === 'GET') {
      const groupId = url.searchParams.get('groupId')?.trim() || undefined
      try {
        jsonWrite(response, 200, resultOk(await handlers.listWorkerGrants(groupId)))
      } catch (error) {
        writeError(error)
      }
      return true
    }
    if (request.method === 'POST') {
      const body = createGrantRequest(await readJson())
      if (body === undefined) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid create worker grant request')))
        return true
      }
      try {
        jsonWrite(response, 200, resultOk(await handlers.createWorkerGrant(body)))
      } catch (error) {
        writeError(error)
      }
      return true
    }
    jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
    return true
  }

  const grantRevokeMatch = /^\/v1\/worker-grants\/([^/]+)\/revoke$/.exec(url.pathname)
  if (grantRevokeMatch !== null && request.method === 'POST') {
    if (handlers === undefined) { notConfigured(); return true }
    try {
      jsonWrite(response, 200, resultOk(await handlers.revokeWorkerGrant(decodeURIComponent(grantRevokeMatch[1] ?? ''))))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const grantMatch = /^\/v1\/worker-grants\/([^/]+)$/.exec(url.pathname)
  if (grantMatch !== null && request.method === 'PATCH') {
    if (handlers === undefined) { notConfigured(); return true }
    const body = updateGrantRequest(await readJson())
    if (body === undefined) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid update worker grant request')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.updateWorkerGrant(decodeURIComponent(grantMatch[1] ?? ''), body)))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  return false
}
