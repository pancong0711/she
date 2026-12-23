import { describe, expect, it } from 'vitest'
import { SHE_OPENCODE_PERMISSION_RULES } from '../src/permissions.js'

describe('OpenCode SHE permission baseline', () => {
  it('allows file tools to use broker-managed shared and handoff mounts after the external-directory deny', () => {
    const external = SHE_OPENCODE_PERMISSION_RULES
      .map((rule, index) => ({ ...rule, index }))
      .filter(rule => rule.action === 'external_directory')
    const wildcardDeny = external.find(rule => rule.resource === '*' && rule.effect === 'deny')
    expect(wildcardDeny).toBeDefined()
    for (const path of ['/shared', '/shared/*', '/outbox', '/outbox/*', '/inbox', '/inbox/*']) {
      const allow = external.find(rule => rule.resource === path && rule.effect === 'allow')
      expect(allow, `expected allow rule for ${path}`).toBeDefined()
      expect(allow!.index).toBeGreaterThan(wildcardDeny!.index)
    }
  })

  it('keeps arbitrary external directories denied and sensitive file rules intact', () => {
    const external = SHE_OPENCODE_PERMISSION_RULES.filter(rule => rule.action === 'external_directory')
    expect(external.filter(rule => rule.effect === 'deny').map(rule => rule.resource)).toEqual(['*'])
    expect(SHE_OPENCODE_PERMISSION_RULES).toContainEqual({ action: 'read', resource: '*.env', effect: 'deny' })
  })
})
