/** Owner-managed access grants from external principals to entry Agents. */

import type {
  AgentInstanceView,
  CreateUserAgentGrantRequest,
  UpdateUserAgentGrantRequest,
  UserAgentAccessModeView,
  UserAgentGrantView,
} from '@she/protocol'
import type { Clock, IdGenerator, UserAgentGrant, UserAgentGrantRepository } from '@she/core'
import { TopicManagementError } from '@she/control'

export interface UserAgentGrantServiceDeps {
  readonly grants: UserAgentGrantRepository
  readonly clock: Clock
  readonly ids: IdGenerator
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined> | AgentInstanceView | undefined
}

function requiredText(value: string | undefined, field: string, max = 300): string {
  const text = value?.trim() ?? ''
  if (text === '') throw new TopicManagementError('invalid_request', `${field} must not be empty`)
  if (text.length > max) throw new TopicManagementError('invalid_request', `${field} is too long`)
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new TopicManagementError('invalid_request', `${field} must not contain control characters`)
  return text
}

function normalizeModes(value: readonly UserAgentAccessModeView[] | undefined): readonly UserAgentAccessModeView[] {
  const modes: UserAgentAccessModeView[] = value === undefined ? ['direct'] : [...new Set(value)]
  if (modes.length === 0) throw new TopicManagementError('invalid_request', 'allowedModes must not be empty')
  for (const mode of modes) {
    if (mode !== 'direct' && mode !== 'team-coordinator') throw new TopicManagementError('invalid_request', 'invalid allowed mode')
  }
  // Current small-team policy: external users may only have direct access.
  // Coordinator/delegation capability stays owner-gateway or owner-PWA only.
  if (modes.includes('team-coordinator')) {
    throw new TopicManagementError('forbidden', 'external users cannot receive team-coordinator access')
  }
  return ['direct']
}

function view(grant: UserAgentGrant): UserAgentGrantView {
  return {
    id: grant.id,
    schema: 1,
    principalId: grant.principalId,
    agentId: grant.agentId,
    ...(grant.connectorId === undefined ? {} : { connectorId: grant.connectorId }),
    allowedModes: grant.allowedModes,
    ...(grant.exclusive === undefined ? {} : { exclusive: grant.exclusive }),
    ...(grant.teamGroupId === undefined ? {} : { teamGroupId: grant.teamGroupId }),
    ...(grant.maxConcurrentTasks === undefined ? {} : { maxConcurrentTasks: grant.maxConcurrentTasks }),
    ...(grant.expiresAt === undefined ? {} : { expiresAt: grant.expiresAt }),
    enabled: grant.enabled,
    createdBy: grant.createdBy,
    createdAt: grant.createdAt,
    updatedAt: grant.updatedAt,
    ...(grant.revokedAt === undefined ? {} : { revokedAt: grant.revokedAt }),
    ...(grant.revokedBy === undefined ? {} : { revokedBy: grant.revokedBy }),
    ...(grant.revokeReason === undefined ? {} : { revokeReason: grant.revokeReason }),
  }
}

export class UserAgentGrantService {
  constructor(private readonly deps: UserAgentGrantServiceDeps) {}

  async list(query: { readonly principalId?: string; readonly agentId?: string } = {}): Promise<readonly UserAgentGrantView[]> {
    const rows = query.principalId !== undefined && query.principalId.trim() !== ''
      ? await this.deps.grants.listByPrincipal(query.principalId.trim())
      : query.agentId !== undefined && query.agentId.trim() !== ''
        ? await this.deps.grants.listByAgent(query.agentId.trim())
        : await this.deps.grants.listAll()
    return rows.map(view)
  }

  async get(id: string): Promise<UserAgentGrantView | undefined> {
    const grant = await this.deps.grants.get(requiredText(id, 'grantId'))
    return grant === undefined ? undefined : view(grant)
  }

  async create(input: CreateUserAgentGrantRequest, createdBy: string): Promise<UserAgentGrantView> {
    const principalId = requiredText(input.principalId, 'principalId')
    const agentId = requiredText(input.agentId, 'agentId')
    const allowedModes = normalizeModes(input.allowedModes)
    const connectorId = input.connectorId === undefined ? undefined : requiredText(input.connectorId, 'connectorId')
    const teamGroupId = input.teamGroupId === undefined ? undefined : requiredText(input.teamGroupId, 'teamGroupId')
    if (input.maxConcurrentTasks !== undefined && (!Number.isInteger(input.maxConcurrentTasks) || input.maxConcurrentTasks < 1)) {
      throw new TopicManagementError('invalid_request', 'maxConcurrentTasks must be a positive integer')
    }
    if (input.expiresAt !== undefined && (!Number.isSafeInteger(input.expiresAt) || input.expiresAt <= this.deps.clock.now())) {
      throw new TopicManagementError('invalid_request', 'expiresAt must be in the future')
    }
    await this.validateAgent(agentId, allowedModes)
    const activeGrants = (await this.deps.grants.listByPrincipal(principalId)).filter(grant =>
      grant.enabled
      && grant.revokedAt === undefined
      && (grant.expiresAt === undefined || grant.expiresAt > this.deps.clock.now())
      && (grant.connectorId === undefined || grant.connectorId === connectorId),
    )
    const existing = activeGrants.find(grant => grant.agentId === agentId && grant.connectorId === connectorId)
    if (existing !== undefined) throw new TopicManagementError('conflict', `an active user grant already exists: ${existing.id}`)
    if ((input.exclusive ?? true) && activeGrants.some(grant => grant.exclusive !== false)) {
      throw new TopicManagementError('conflict', 'this user already has an active exclusive Agent binding for the connector')
    }
    if ((input.exclusive ?? true) && await this.isAgentExclusive(agentId, connectorId)) {
      throw new TopicManagementError('conflict', `agent is already exclusively bound to an external user: ${agentId}`)
    }
    const now = this.deps.clock.now()
    const grant: UserAgentGrant = {
      id: this.deps.ids.next('user-agent-grant'),
      schema: 1,
      principalId,
      agentId,
      ...(connectorId === undefined ? {} : { connectorId }),
      allowedModes,
      exclusive: input.exclusive ?? true,
      ...(teamGroupId === undefined ? {} : { teamGroupId }),
      ...(input.maxConcurrentTasks === undefined ? {} : { maxConcurrentTasks: input.maxConcurrentTasks }),
      ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
      enabled: true,
      createdBy: requiredText(createdBy, 'createdBy'),
      createdAt: now,
      updatedAt: now,
    }
    await this.deps.grants.save(grant)
    return view(grant)
  }

  async update(id: string, input: UpdateUserAgentGrantRequest): Promise<UserAgentGrantView> {
    const current = await this.deps.grants.get(requiredText(id, 'grantId'))
    if (current === undefined) throw new TopicManagementError('not_found', `user agent grant not found: ${id}`)
    if (Object.keys(input).length === 0) throw new TopicManagementError('invalid_request', 'at least one grant field is required')
    const allowedModes = input.allowedModes === undefined ? current.allowedModes : normalizeModes(input.allowedModes)
    await this.validateAgent(current.agentId, allowedModes)
    if (input.maxConcurrentTasks !== undefined && input.maxConcurrentTasks !== null
      && (!Number.isInteger(input.maxConcurrentTasks) || input.maxConcurrentTasks < 1)) {
      throw new TopicManagementError('invalid_request', 'maxConcurrentTasks must be a positive integer')
    }
    if (input.expiresAt !== undefined && input.expiresAt !== null
      && (!Number.isSafeInteger(input.expiresAt) || input.expiresAt <= this.deps.clock.now())) {
      throw new TopicManagementError('invalid_request', 'expiresAt must be in the future')
    }
    const exclusive = input.exclusive ?? current.exclusive
    const next: UserAgentGrant = {
      ...current,
      allowedModes,
      ...(exclusive === undefined ? {} : { exclusive }),
      enabled: input.enabled ?? current.enabled,
      updatedAt: this.deps.clock.now(),
    }
    if (input.connectorId === null) delete (next as { connectorId?: string }).connectorId
    else if (input.connectorId !== undefined) (next as { connectorId?: string }).connectorId = requiredText(input.connectorId, 'connectorId')
    if (input.teamGroupId === null) delete (next as { teamGroupId?: string }).teamGroupId
    else if (input.teamGroupId !== undefined) (next as { teamGroupId?: string }).teamGroupId = requiredText(input.teamGroupId, 'teamGroupId')
    if (input.maxConcurrentTasks === null) delete (next as { maxConcurrentTasks?: number }).maxConcurrentTasks
    else if (input.maxConcurrentTasks !== undefined) (next as { maxConcurrentTasks?: number }).maxConcurrentTasks = input.maxConcurrentTasks
    if (input.expiresAt === null) delete (next as { expiresAt?: number }).expiresAt
    else if (input.expiresAt !== undefined) (next as { expiresAt?: number }).expiresAt = input.expiresAt
    await this.deps.grants.save(next)
    return view(next)
  }

  async revoke(id: string, revokedBy: string, reason?: string): Promise<UserAgentGrantView> {
    const current = await this.deps.grants.get(requiredText(id, 'grantId'))
    if (current === undefined) throw new TopicManagementError('not_found', `user agent grant not found: ${id}`)
    if (current.revokedAt !== undefined) return view(current)
    const now = this.deps.clock.now()
    const next: UserAgentGrant = {
      ...current,
      enabled: false,
      revokedAt: now,
      revokedBy: requiredText(revokedBy, 'revokedBy'),
      ...(reason === undefined || reason.trim() === '' ? {} : { revokeReason: reason.trim() }),
      updatedAt: now,
    }
    await this.deps.grants.save(next)
    return view(next)
  }

  /** Resolve the single active exclusive Agent binding for a user on a connector. */
  async resolveUserAccess(principalId: string, connectorId: string): Promise<{ readonly agentId: string; readonly grantId: string } | undefined> {
    const now = this.deps.clock.now()
    const grants = (await this.deps.grants.listByPrincipal(requiredText(principalId, 'principalId')))
      .filter(grant =>
        grant.enabled
        && grant.revokedAt === undefined
        && (grant.expiresAt === undefined || grant.expiresAt > now)
        && grant.exclusive !== false
        && (grant.connectorId === undefined || grant.connectorId === connectorId),
      )
    if (grants.length === 0) return undefined
    if (grants.length > 1) {
      throw new TopicManagementError('conflict', 'multiple active exclusive user Agent bindings exist for this connector')
    }
    return { agentId: grants[0]!.agentId, grantId: grants[0]!.id }
  }

  /** Whether an Agent is exclusively bound to any active external user. */
  async isAgentExclusive(agentId: string, connectorId?: string): Promise<boolean> {
    const now = this.deps.clock.now()
    return (await this.deps.grants.listByAgent(requiredText(agentId, 'agentId'))).some(grant =>
      grant.enabled
      && grant.revokedAt === undefined
      && grant.exclusive !== false
      && (grant.expiresAt === undefined || grant.expiresAt > now)
      && (connectorId === undefined || grant.connectorId === undefined || grant.connectorId === connectorId),
    )
  }

  async authorize(input: {
    readonly principalId: string
    readonly agentId: string
    readonly connectorId?: string
    readonly mode: UserAgentAccessModeView
  }): Promise<{ readonly allowed: boolean; readonly reason: string; readonly grantId?: string }> {
    const now = this.deps.clock.now()
    const candidates = await this.deps.grants.listByPrincipal(requiredText(input.principalId, 'principalId'))
    const match = candidates.find(grant =>
      grant.agentId === input.agentId
      && grant.enabled
      && grant.revokedAt === undefined
      && (grant.expiresAt === undefined || grant.expiresAt > now)
      && (grant.connectorId === undefined || grant.connectorId === input.connectorId)
      && grant.allowedModes.includes(input.mode)
      && input.mode === 'direct',
    )
    return match === undefined
      ? { allowed: false, reason: 'no active UserAgentGrant covers this principal/agent/connector/mode' }
      : { allowed: true, reason: 'allowed by UserAgentGrant', grantId: match.id }
  }

  private async validateAgent(agentId: string, modes: readonly UserAgentAccessModeView[]): Promise<void> {
    const agent = await this.deps.getAgent(agentId)
    if (agent === undefined) throw new TopicManagementError('not_found', `agent not found: ${agentId}`)
    if (!agent.enabled) throw new TopicManagementError('conflict', `agent is unavailable: ${agentId}`)
    if (modes.includes('team-coordinator')) {
      throw new TopicManagementError('forbidden', 'external users cannot receive team-coordinator access')
    }
    if (agent.capabilityProfile !== undefined) {
      if (!agent.capabilityProfile.canBeEntry) throw new TopicManagementError('conflict', `agent is not entry-capable: ${agentId}`)
      // A user-facing worker may reply to its coordinator, but must not retain
      // coordinator/delegation power that could bypass the gateway.
      if (agent.capabilityProfile.canCoordinate
        || agent.capabilityProfile.teamTools === 'full'
        || agent.capabilityProfile.teamToolsPolicy === 'coordinator') {
        throw new TopicManagementError('conflict', `agent has coordinator capability and cannot be bound to an external user: ${agentId}`)
      }
      return
    }
    if (agent.agentRole !== undefined && agent.agentRole !== 'worker') {
      throw new TopicManagementError('conflict', `external user target must be a worker Agent: ${agentId}`)
    }
  }
}
