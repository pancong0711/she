import { describe, expect, it } from 'vitest'
import {
  APPROVAL_ACTOR_HEADERS,
  createApprovalActorAssertion,
  hasApprovalActorAssertion,
  verifyApprovalActorAssertion,
} from '../src/index.js'

function headers(input: {
  kind?: string
  id?: string
  grantId?: string
  timestamp: string
  signature: string
}): Record<string, string | undefined> {
  return {
    [APPROVAL_ACTOR_HEADERS.kind]: input.kind,
    [APPROVAL_ACTOR_HEADERS.id]: input.id,
    [APPROVAL_ACTOR_HEADERS.grantId]: input.grantId,
    [APPROVAL_ACTOR_HEADERS.timestamp]: input.timestamp,
    [APPROVAL_ACTOR_HEADERS.signature]: input.signature,
  }
}

describe('approval actor HMAC assertions', () => {
  it('signs and verifies a user actor bound to method and pathname', () => {
    const actor = { kind: 'user' as const, id: 'feishu:ou_123' }
    const assertion = createApprovalActorAssertion({
      secret: 'test-secret',
      actor,
      method: 'post',
      pathname: '/v1/approvals/approval-1/resolve',
      timestamp: 1_000,
    })
    expect(verifyApprovalActorAssertion({
      secret: 'test-secret',
      headers: headers({ kind: 'user', id: actor.id, ...assertion }),
      method: 'POST',
      pathname: '/v1/approvals/approval-1/resolve',
      now: 1_000,
      maxSkewMs: 5_000,
    })).toEqual(actor)
  })

  it('signs and verifies a leader grant', () => {
    const actor = { kind: 'leader' as const, id: 'feishu:ou_leader', grantId: 'grant-1' }
    const assertion = createApprovalActorAssertion({
      secret: 'test-secret',
      actor,
      method: 'POST',
      pathname: '/v1/approvals/approval-1/cancel',
      timestamp: 1_000,
    })
    expect(verifyApprovalActorAssertion({
      secret: 'test-secret',
      headers: headers({ kind: 'leader', id: actor.id, grantId: actor.grantId, ...assertion }),
      method: 'POST',
      pathname: '/v1/approvals/approval-1/cancel',
      now: 1_000,
      maxSkewMs: 5_000,
    })).toEqual(actor)
  })

  it('fails closed for tampering, expiry and partial headers', () => {
    const assertion = createApprovalActorAssertion({
      secret: 'test-secret',
      actor: { kind: 'user', id: 'feishu:ou_123' },
      method: 'POST',
      pathname: '/v1/approvals/approval-1/resolve',
      timestamp: 1_000,
    })
    const validHeaders = headers({ kind: 'user', id: 'feishu:ou_123', ...assertion })
    expect(verifyApprovalActorAssertion({
      secret: 'test-secret',
      headers: validHeaders,
      method: 'POST',
      pathname: '/v1/approvals/approval-2/resolve',
      now: 1_000,
      maxSkewMs: 5_000,
    })).toBeUndefined()
    expect(verifyApprovalActorAssertion({
      secret: 'test-secret',
      headers: validHeaders,
      method: 'POST',
      pathname: '/v1/approvals/approval-1/resolve',
      now: 20_000,
      maxSkewMs: 5_000,
    })).toBeUndefined()
    expect(hasApprovalActorAssertion({ [APPROVAL_ACTOR_HEADERS.id]: 'feishu:ou_123' })).toBe(true)
    expect(verifyApprovalActorAssertion({
      secret: 'test-secret',
      headers: { [APPROVAL_ACTOR_HEADERS.id]: 'feishu:ou_123' },
      method: 'POST',
      pathname: '/v1/approvals/approval-1/resolve',
      now: 1_000,
    })).toBeUndefined()
  })
})
