import { describe, expect, it } from 'vitest'
import { parseQwenCode0Backend, qwenCode0BackendDeprecationNotice } from '../src/index.js'

describe('Qwen Code 0 backend policy', () => {
  it('defaults to ACP and keeps daemon-http as an explicit compatibility alias', () => {
    expect(parseQwenCode0Backend(undefined)).toBe('acp')
    expect(parseQwenCode0Backend('')).toBe('acp')
    expect(parseQwenCode0Backend(' ACP ')).toBe('acp')
    expect(parseQwenCode0Backend('daemon-http')).toBe('daemon-http')
    expect(parseQwenCode0Backend('http')).toBe('daemon-http')
    expect(parseQwenCode0Backend('unknown')).toBeUndefined()
  })

  it('warns only for the deprecated compatibility backend', () => {
    expect(qwenCode0BackendDeprecationNotice('acp')).toBeUndefined()
    expect(qwenCode0BackendDeprecationNotice('daemon-http')).toContain('compatibility-only')
    expect(qwenCode0BackendDeprecationNotice('daemon-http')).toContain('serial')
  })
})
