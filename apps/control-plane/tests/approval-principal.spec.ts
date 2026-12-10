import { describe, expect, it } from 'vitest'
import { APPROVAL_ACTOR_HEADERS, createApprovalActorAssertion } from '@she/approval'
import {
  ApprovalPrincipalUnavailableError,
  resolveApprovalPrincipal,
  resolveRequestApprovalPrincipal,
} from '../src/approval-principal.js'

describe('resolveApprovalPrincipal', () => {
  it('requires an explicit principal instead of defaulting to user', () => {
    expect(() => resolveApprovalPrincipal({})).toThrow(ApprovalPrincipalUnavailableError)
    expect(() => resolveApprovalPrincipal({ approvalPrincipalId: '   ' })).toThrow('explicit authenticated principal')
  })

  it('returns the configured user principal', () => {
    expect(resolveApprovalPrincipal({ approvalPrincipalId: 'pwa:owner' })).toEqual({
      kind: 'user',
      id: 'pwa:owner',
    })
  })
})

describe('resolveRequestApprovalPrincipal', () => {
  it('uses the explicit local principal when no signed actor headers are present', () => {
    expect(resolveRequestApprovalPrincipal({
      headers: {},
      method: 'POST',
      pathname: '/v1/approvals/a/resolve',
    }, { approvalPrincipalId: 'pwa:owner' })).toEqual({ kind: 'user', id: 'pwa:owner' })
  })

  it('uses a valid signed connector actor and fails closed on missing secret', () => {
    const actor = { kind: 'user' as const, id: 'feishu:ou_123' }
    const assertion = createApprovalActorAssertion({
      secret: 'actor-secret',
      actor,
      method: 'POST',
      pathname: '/v1/approvals/a/resolve',
      timestamp: 1_000,
    })
    const headers = {
      [APPROVAL_ACTOR_HEADERS.kind]: 'user',
      [APPROVAL_ACTOR_HEADERS.id]: actor.id,
      [APPROVAL_ACTOR_HEADERS.timestamp]: assertion.timestamp,
      [APPROVAL_ACTOR_HEADERS.signature]: assertion.signature,
    }
    expect(resolveRequestApprovalPrincipal({
      headers,
      method: 'POST',
      pathname: '/v1/approvals/a/resolve',
    }, { actorSecret: 'actor-secret', actorMaxSkewMs: 5_000, now: 1_000 })).toEqual(actor)
    expect(() => resolveRequestApprovalPrincipal({
      headers,
      method: 'POST',
      pathname: '/v1/approvals/a/resolve',
    }, { approvalPrincipalId: 'pwa:owner', actorMaxSkewMs: 5_000, now: 1_000 }))
      .toThrow('signed approval actor support is not configured')
  })

  it('fails closed for an invalid signature instead of falling back', () => {
    const headers = {
      [APPROVAL_ACTOR_HEADERS.kind]: 'user',
      [APPROVAL_ACTOR_HEADERS.id]: 'feishu:ou_123',
      [APPROVAL_ACTOR_HEADERS.timestamp]: '1000',
      [APPROVAL_ACTOR_HEADERS.signature]: 'invalid',
    }
    expect(() => resolveRequestApprovalPrincipal({
      headers,
      method: 'POST',
      pathname: '/v1/approvals/a/resolve',
    }, {
      approvalPrincipalId: 'pwa:owner',
      actorSecret: 'actor-secret',
      actorMaxSkewMs: 5_000,
      now: 1_000,
    })).toThrow('invalid or expired')
  })
})
