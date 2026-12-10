import { describe, expect, it } from 'vitest'
import { resolveApprovalPrincipal } from '../src/principal.js'

describe('resolveApprovalPrincipal', () => {
  it('prefers authenticated user identity', () => {
    expect(resolveApprovalPrincipal({
      authenticatedUser: { id: 'user-1' },
      leader: { id: 'leader-1', grantId: 'grant-1' },
      localTrusted: true,
    })).toEqual({ kind: 'user', id: 'user-1' })
  })

  it('supports explicit leader and system principals', () => {
    expect(resolveApprovalPrincipal({ leader: { id: 'leader-1', grantId: 'grant-1' } }))
      .toEqual({ kind: 'leader', id: 'leader-1', grantId: 'grant-1' })
    expect(resolveApprovalPrincipal({ system: { id: 'task-runner' } }))
      .toEqual({ kind: 'system', id: 'task-runner' })
  })

  it('allows local user only when local-trust is explicit', () => {
    expect(resolveApprovalPrincipal({ localTrusted: true }))
      .toEqual({ kind: 'user', id: 'pwa:local-user' })
  })

  it('fails closed when no principal is available', () => {
    expect(() => resolveApprovalPrincipal({})).toThrow(expect.objectContaining({ code: 'forbidden' }))
    expect(() => resolveApprovalPrincipal({ localTrusted: false })).toThrow(expect.objectContaining({ code: 'forbidden' }))
  })
})
