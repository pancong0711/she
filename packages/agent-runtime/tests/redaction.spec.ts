import { describe, expect, it } from 'vitest'
import { redactSensitiveText } from '../src/redaction.js'

describe('runtime diagnostic redaction', () => {
  it('redacts bearer headers, assignment forms and URL userinfo', () => {
    const text = [
      'Authorization: Bearer sk-live-example',
      'api_key=plain-value',
      '--token another-value',
      'https://user:password@example.com/v1',
    ].join('\n')
    const redacted = redactSensitiveText(text)
    expect(redacted).not.toContain('sk-live-example')
    expect(redacted).not.toContain('plain-value')
    expect(redacted).not.toContain('another-value')
    expect(redacted).not.toContain('user:password')
    expect(redacted).toContain('[REDACTED]')
  })

  it('redacts exact session-scoped secrets even when their shape is unknown', () => {
    const token = '7f2d3f55-61bc-4c17-9b5a-ff5f5d0d8c42'
    expect(redactSensitiveText(`mcp failed token=${token}`, [token])).toBe('mcp failed token=[REDACTED]')
  })
})
