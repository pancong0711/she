/** Validation and lifecycle orchestration for leader ApprovalGrants. */

import { ApprovalError } from './errors.js'
import type { ApprovalGrantRepository } from './approval-grant-store.js'
import type { ApprovalGrant, ApprovalGrantScope } from './grants.js'
import type { ApprovalPrincipal } from './types.js'

export interface ApprovalGrantIdGenerator {
  next(prefix: string): string
}

export interface CreateApprovalGrantInput {
  readonly teamGroupId: string
  readonly granteeAgentId: string
  readonly scope: {
    readonly toolKinds: readonly string[]
    readonly maxRisk: 'low' | 'medium'
    readonly allowedPathPrefixes?: readonly string[]
    readonly allowNetwork?: boolean
  }
  readonly maxUses?: number
  readonly expiresAt: number
}

export interface ListApprovalGrantsInput {
  readonly teamGroupId?: string
  readonly includeRevoked?: boolean
}

export interface ApprovalGrantAuditInput {
  readonly type: 'created' | 'revoked'
  readonly grant: ApprovalGrant
  readonly at: number
}

export interface ApprovalGrantServiceOptions {
  readonly grants: ApprovalGrantRepository
  readonly clock: { now(): number }
  readonly ids: ApprovalGrantIdGenerator
  readonly onAudit?: (input: ApprovalGrantAuditInput) => Promise<void> | void
  /** Optional host-level entity/membership validation before persistence. */
  readonly validateGrant?: (input: CreateApprovalGrantInput) => Promise<void> | void
}

function requiredText(value: string | undefined, field: string): string {
  const text = value?.trim() ?? ''
  if (text === '') throw new ApprovalError('invalid_request', `${field} must not be empty`)
  return text
}

function normalizedStrings(values: readonly string[] | undefined, field: string): readonly string[] {
  const normalized = [...new Set((values ?? []).map(value => value.trim()).filter(value => value !== ''))]
  if (normalized.length === 0) throw new ApprovalError('invalid_request', `${field} must contain at least one value`)
  return normalized
}

function normalizeScope(input: CreateApprovalGrantInput['scope']): ApprovalGrantScope {
  const toolKinds = normalizedStrings(input.toolKinds, 'scope.toolKinds').map(value => value.toLowerCase())
  if (input.maxRisk !== 'low' && input.maxRisk !== 'medium') {
    throw new ApprovalError('invalid_request', 'scope.maxRisk must be low or medium')
  }
  const allowedPathPrefixes = input.allowedPathPrefixes === undefined
    ? undefined
    : [...new Set(input.allowedPathPrefixes.map(value => value.trim()).filter(value => value !== ''))]
  if (allowedPathPrefixes !== undefined && allowedPathPrefixes.length === 0) {
    throw new ApprovalError('invalid_request', 'scope.allowedPathPrefixes must not be empty when provided')
  }
  return {
    toolKinds,
    maxRisk: input.maxRisk,
    ...(allowedPathPrefixes === undefined ? {} : { allowedPathPrefixes }),
    ...(input.allowNetwork === undefined ? {} : { allowNetwork: input.allowNetwork }),
  }
}

/** Creates, lists and revokes the leader delegation grants used by approval decisions. */
export class ApprovalGrantService {
  constructor(private readonly options: ApprovalGrantServiceOptions) {}

  async list(input: ListApprovalGrantsInput = {}): Promise<readonly ApprovalGrant[]> {
    const teamGroupId = input.teamGroupId?.trim()
    return (await this.options.grants.listAll())
      .filter(grant => teamGroupId === undefined || teamGroupId === '' || grant.teamGroupId === teamGroupId)
      .filter(grant => input.includeRevoked === true || grant.revokedAt === undefined)
      .sort((left, right) =>
        (right.createdAt ?? 0) - (left.createdAt ?? 0)
        || left.grantId.localeCompare(right.grantId))
  }

  async create(input: CreateApprovalGrantInput, createdBy: ApprovalPrincipal): Promise<ApprovalGrant> {
    if (createdBy.kind !== 'user') {
      throw new ApprovalError('forbidden', 'only a user principal may create an ApprovalGrant')
    }
    const now = this.options.clock.now()
    if (!Number.isSafeInteger(input.expiresAt) || input.expiresAt <= now) {
      throw new ApprovalError('invalid_request', 'expiresAt must be a future unix epoch millisecond value')
    }
    if (input.maxUses !== undefined && (!Number.isSafeInteger(input.maxUses) || input.maxUses < 1)) {
      throw new ApprovalError('invalid_request', 'maxUses must be a positive integer when provided')
    }
    await this.options.validateGrant?.(input)
    const grant: ApprovalGrant = {
      grantId: this.options.ids.next('approval-grant'),
      teamGroupId: requiredText(input.teamGroupId, 'teamGroupId'),
      granteeAgentId: requiredText(input.granteeAgentId, 'granteeAgentId'),
      scope: normalizeScope(input.scope),
      ...(input.maxUses === undefined ? {} : { maxUses: input.maxUses }),
      expiresAt: input.expiresAt,
      createdBy: createdBy.id,
      createdAt: now,
    }
    await this.options.grants.save(grant)
    await this.options.onAudit?.({ type: 'created', grant, at: now })
    return grant
  }

  async revoke(
    grantId: string,
    revokedBy: ApprovalPrincipal,
    reason?: string,
  ): Promise<ApprovalGrant> {
    if (revokedBy.kind !== 'user') {
      throw new ApprovalError('forbidden', 'only a user principal may revoke an ApprovalGrant')
    }
    const id = requiredText(grantId, 'grantId')
    const current = await this.options.grants.get(id)
    if (current === undefined) throw new ApprovalError('not_found', `ApprovalGrant not found: ${id}`)
    if (current.revokedAt !== undefined) return current
    const now = this.options.clock.now()
    const next: ApprovalGrant = {
      ...current,
      revokedAt: now,
      revokedBy: revokedBy.id,
      ...(reason?.trim() === undefined || reason.trim() === '' ? {} : { revokeReason: reason.trim().slice(0, 1_000) }),
    }
    await this.options.grants.save(next)
    await this.options.onAudit?.({ type: 'revoked', grant: next, at: now })
    return next
  }
}
