import { describe, expect, it } from 'vitest'
import { AGENT_PERMISSION_REQUEST_FIXTURE, type AgentEvent } from '@she/protocol'

describe('agent permission event', () => {
  it('is a structured permission-request rather than a generic interaction request', () => {
    const event: AgentEvent = AGENT_PERMISSION_REQUEST_FIXTURE
    expect(event.kind).toBe('permission-request')
    expect(event).toMatchObject({
      requestId: 'permission-fixture-1',
      action: { kind: 'network', hosts: ['example.com'] },
    })
    expect(event.options.map(option => option.effect)).toEqual(['approve', 'reject'])
  })
})
