import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error dependency-free companion ESM helper
import { connectorStatuses, parseConnectorRegistry } from '../connectors.mjs'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(fn => fn())) })

describe('connector status aggregation', () => {
  it('probes configured loopback connectors and exposes only redacted status fields', async () => {
    const server = createServer((request, response) => {
      if (request.url !== '/status') { response.writeHead(404); response.end(); return }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        schema: 1,
        ok: true,
        connectorInfo: { id: 'feishu-owner', channel: 'feishu', version: '0.24.0' },
        process: { state: 'running' },
        platform: { connected: true, lastEventAt: 123 },
        she: { connected: true, capabilities: ['text.inbound'] },
        reconnecting: false,
        capabilities: ['text.inbound', 'text.outbound'],
        secret: 'must-not-be-returned',
      }))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    cleanup.push(async () => { server.close(); await once(server, 'close').catch(() => undefined) })
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('no address')
    const dir = await mkdtemp(join(tmpdir(), 'she-connectors-status-'))
    cleanup.push(async () => rm(dir, { recursive: true, force: true }))
    const path = join(dir, 'connectors.json')
    await writeFile(path, JSON.stringify({
      schema: 1,
      connectors: [{
        id: 'feishu-owner', channel: 'feishu', label: 'Owner', statusEndpoint: `http://127.0.0.1:${String(address.port)}/status`,
        capabilities: ['text.inbound'], enabled: true,
      }],
    }))
    const result = await connectorStatuses(path)
    expect(result.connectors[0]).toMatchObject({
      id: 'feishu-owner', reachable: true, ready: true, connectorId: 'feishu-owner', version: '0.24.0',
      platformConnected: true, sheConnected: true, reconnecting: false, processState: 'running',
    })
    expect(JSON.stringify(result)).not.toContain('must-not-be-returned')
  })

  it('rejects non-loopback status endpoints', () => {
    expect(() => parseConnectorRegistry({
      schema: 1,
      connectors: [{ id: 'remote', channel: 'feishu', statusEndpoint: 'http://10.0.0.2/status', capabilities: [] }],
    })).toThrow(/loopback/)
  })
  it('rejects duplicate status endpoints and env files', () => {
    expect(() => parseConnectorRegistry({
      schema: 1,
      connectors: [
        { id: 'one', channel: 'feishu', statusEndpoint: 'http://127.0.0.1:9090/status', envFile: '/tmp/one.env', capabilities: [] },
        { id: 'two', channel: 'feishu', statusEndpoint: 'http://127.0.0.1:9090/status', envFile: '/tmp/two.env', capabilities: [] },
      ],
    })).toThrow(/duplicate connector statusEndpoint/)
    expect(() => parseConnectorRegistry({
      schema: 1,
      connectors: [
        { id: 'one', channel: 'feishu', envFile: '/tmp/same.env', capabilities: [] },
        { id: 'two', channel: 'feishu', envFile: '/tmp/same.env', capabilities: [] },
      ],
    })).toThrow(/duplicate connector envFile/)
  })
})
