import { createServer } from 'node:http'
import { describe, expect, it } from 'vitest'

// @ts-expect-error dependency-free companion ESM helper
import { probeGatewayAdapter, validateGatewayConfig, validateGatewayHealthUrl } from '../gateway.mjs'

describe('gateway config safety', () => {
  it('only allows loopback adapter health URLs', () => {
    expect(validateGatewayHealthUrl('http://127.0.0.1:9090/health')).toContain('127.0.0.1')
    expect(validateGatewayHealthUrl('http://localhost:9090/health')).toContain('localhost')
    expect(() => validateGatewayHealthUrl('https://example.com/health')).toThrow(/loopback/)
    expect(() => validateGatewayHealthUrl('http://user:pass@127.0.0.1/health')).toThrow(/credentials/)
  })

  it('enforces the external secret boundary and requires a URL when enabled', () => {
    const config = validateGatewayConfig({ enabled: true, adapterHealthUrl: 'http://127.0.0.1:9090/health', token: 'must-not-be-stored' })
    expect(config).toEqual({
      schema: 1,
      channel: 'feishu4dsh',
      enabled: true,
      adapterHealthUrl: 'http://127.0.0.1:9090/health',
      secretBoundary: 'external-only',
    })
    expect(JSON.stringify(config)).not.toContain('must-not-be-stored')
    expect(() => validateGatewayConfig({ enabled: true, adapterHealthUrl: '' })).toThrow(/health URL/)
  })
})


describe('gateway connector readiness', () => {
  it('does not treat HTTP 200 from /status with body.ok=false as ready', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ schema: 1, ok: false, connector: 'feishu4dsh', she: { state: 'unavailable' } }))
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const address = server.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0
    try {
      const result = await probeGatewayAdapter(`http://127.0.0.1:${String(port)}/status`)
      expect(result).toMatchObject({ configured: true, reachable: true, ready: false, httpStatus: 200 })
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
})
