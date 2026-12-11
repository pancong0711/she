import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PermissionPolicy, type PermissionPolicyInput } from '../src/policy.js'

interface PolicyCase {
  readonly name: string
  readonly action: PermissionPolicyInput['action']
  readonly workspaceRoots: readonly string[]
  readonly expected: {
    readonly decision: 'allow' | 'deny' | 'ask'
    readonly risk: 'low' | 'medium' | 'high' | 'critical'
    readonly ruleId: string
  }
}

const cases = JSON.parse(
  readFileSync(new URL('../fixtures/permission-policy-cases.json', import.meta.url), 'utf8'),
) as readonly PolicyCase[]

describe('PermissionPolicy', () => {
  for (const item of cases) {
    it(item.name, () => {
      const result = new PermissionPolicy().evaluate({
        action: item.action,
        workspaceRoots: item.workspaceRoots,
      })
      expect(result).toMatchObject(item.expected)
      expect(result.version).toBe('2026-12-10.v1')
    })
  }

  it('asks for find -exec and git branch -D', () => {
    const policy = new PermissionPolicy()
    expect(policy.evaluate({
      action: { kind: 'shell', toolName: 'Bash', command: 'find . -exec rm {} \\;' },
      workspaceRoots: ['/workspace'],
    })).toMatchObject({ decision: 'ask', ruleId: 'permission.ask.shell-unknown' })
    expect(policy.evaluate({
      action: { kind: 'shell', toolName: 'Bash', command: 'git branch -D feature' },
      workspaceRoots: ['/workspace'],
    })).toMatchObject({ decision: 'ask', ruleId: 'permission.ask.git-other' })
  })

  it('denies relative path escapes', () => {
    const result = new PermissionPolicy().evaluate({
      action: { kind: 'file-read', toolName: 'Read', path: '../outside.txt' },
      workspaceRoots: ['/workspace'],
    })
    expect(result).toMatchObject({ decision: 'deny', risk: 'high', ruleId: 'permission.deny.outside-workspace' })
  })

  it('denies shell commands that reference credential-like files', () => {
    const result = new PermissionPolicy().evaluate({
      action: { kind: 'shell', toolName: 'Bash', command: 'cat /workspace/.env.production' },
      workspaceRoots: ['/workspace'],
    })
    expect(result).toMatchObject({ decision: 'deny', risk: 'critical', ruleId: 'permission.deny.sensitive-file' })
  })
})
