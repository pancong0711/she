import { describe, expect, it } from 'vitest'
import { ApprovalPrincipalUnavailableError, resolveApprovalPrincipal } from '../src/approval-principal.js'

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
