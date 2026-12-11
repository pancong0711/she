import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { permissionApprovalCardView, redactSensitiveText } from '../src/card.js'
import type { ApprovalRecord } from '../src/types.js'

function fixture(name: string): ApprovalRecord {
  const request = JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')) as ApprovalRecord['request']
  return { request, status: 'pending', updatedAt: 1_000 }
}

describe('permissionApprovalCardView', () => {
  it('projects a permission approval into frame and body views', () => {
    const view = permissionApprovalCardView(fixture('approval-permission-high-user.json'))
    expect(view?.frame).toMatchObject({
      approvalId: 'approval-permission-high-1',
      kind: 'permission',
      status: 'pending',
      risk: 'high',
      taskId: 'task-fixture-1',
      topicId: 'topic-fixture-1',
    })
    expect(view?.body).toMatchObject({
      toolName: 'Fetch',
      actionKind: 'network',
      actionPreview: 'example.com',
      options: [
        { optionId: 'allow-once', effect: 'approve' },
        { optionId: 'reject-once', effect: 'reject' },
      ],
    })
  })

  it('returns undefined for task execution approvals', () => {
    const view = permissionApprovalCardView(fixture('approval-task-execution.json'))
    expect(view).toBeUndefined()
  })

  it('redacts common secret forms in previews', () => {
    expect(redactSensitiveText('curl -H "Authorization: Bearer abc123" https://user:pass@example.com')).toBe(
      'curl -H "Authorization: Bearer [REDACTED]" https://[REDACTED]@example.com',
    )
    expect(redactSensitiveText('api_key=secret123 token:abc')).toBe('api_key=[REDACTED] token:[REDACTED]')
  })
})
