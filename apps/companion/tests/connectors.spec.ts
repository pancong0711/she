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
        platform: { connected: true, lastEventAt: 123, reconnecting: false, lastError: { code: 'transport_warning', message: 'last transport warning' } },
        transport: { connected: true },
        she: { reachable: true, connected: true, state: 'ready', protocolVersion: 'v1', serverVersion: '0.3.63-dev.1', capabilities: ['text.inbound'], lastError: { code: 'she_warning', message: 'last SHE warning' } },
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
      platformConnected: true, platformReconnecting: false, transportConnected: true, sheReachable: true, sheConnected: true, sheState: 'ready', sheProtocolVersion: 'v1', sheServerVersion: '0.3.63-dev.1', reconnecting: false, processState: 'running',
      platformError: { code: 'transport_warning', message: 'last transport warning' },
      sheError: { code: 'she_warning', message: 'last SHE warning' },
    })
    expect(JSON.stringify(result)).not.toContain('must-not-be-returned')
  })


  it('aggregates dws connector health from dws dev connect status and falls back to statusEndpoint', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-dws-status-'))
    cleanup.push(async () => rm(dir, { recursive: true, force: true }))
    const path = join(dir, 'connectors.json')
    await writeFile(path, JSON.stringify({
      schema: 1,
      connectors: [{
        id: 'dws-owner', channel: 'dws', label: 'DingTalk (dws)', envFile: '/tmp/dws-owner.env',
        command: '/opt/dws/bin/dws', capabilities: ['text.inbound'], enabled: true,
      }],
    }))
    const healthy = await connectorStatuses(path, {
      probeDws: async () => ({
        state: 'healthy', healthy: true, pid: 99, channel: 'custom', clientId: 'dws-client',
        unifiedAppId: '', appName: '', uptimeSec: 30, connectedAgoSec: 20, lastPushAgoSec: 5,
        lastReplyAgoSec: 2, lastError: '', supervised: true, detail: '', logPath: '/tmp/dws.log',
      }),
    })
    expect(healthy.connectors[0]).toMatchObject({
      id: 'dws-owner', channel: 'dws', configured: true, reachable: true, ready: true,
      platformConnected: true, transportConnected: true, processState: 'healthy',
      dwsState: 'healthy', dwsPid: 99, dwsSupervised: true, dwsLastPushAgoSec: 5,
      dwsLastReplyAgoSec: 2, dwsLogPath: '/tmp/dws.log',
    })

    const degraded = await connectorStatuses(path, {
      probeDws: async () => ({
        state: 'degraded', healthy: false, pid: 100, channel: 'custom', clientId: '',
        unifiedAppId: '', appName: '', uptimeSec: null, connectedAgoSec: null, lastPushAgoSec: null,
        lastReplyAgoSec: null, lastError: '', supervised: true,
        detail: 'process alive but never established a Stream connection', logPath: '',
      }),
    })
    expect(degraded.connectors[0]).toMatchObject({
      ready: false, reachable: true, platformReconnecting: true, dwsState: 'degraded',
      dwsDetail: expect.stringContaining('never established'),
    })

    // Probe failure with a configured fallback status endpoint.
    const server = createServer((request, response) => {
      if (request.url !== '/status') { response.writeHead(404); response.end(); return }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true, connectorInfo: { id: 'dws-owner' }, process: { state: 'running' } }))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    cleanup.push(async () => { server.close(); await once(server, 'close').catch(() => undefined) })
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('no address')
    const fallbackPath = join(dir, 'fallback.json')
    await writeFile(fallbackPath, JSON.stringify({
      schema: 1,
      connectors: [{
        id: 'dws-owner', channel: 'dws', label: 'dws', envFile: '/tmp/dws-owner.env',
        statusEndpoint: `http://127.0.0.1:${String(address.port)}/status`,
        capabilities: ['text.inbound'], enabled: true,
      }],
    }))
    const fallback = await connectorStatuses(fallbackPath, {
      probeDws: async () => { throw new Error('dws status unavailable') },
    })
    expect(fallback.connectors[0]).toMatchObject({
      reachable: true, ready: false, dwsState: 'unknown', dwsError: 'dws status unavailable',
      connectorId: 'dws-owner', processState: 'running',
    })

    const unavailablePath = join(dir, 'unavailable.json')
    await writeFile(unavailablePath, JSON.stringify({
      schema: 1,
      connectors: [{
        id: 'dws-owner', channel: 'dws', label: 'dws', envFile: '/tmp/dws-owner.env',
        capabilities: ['text.inbound'], enabled: true,
      }],
    }))
    const unavailable = await connectorStatuses(unavailablePath, {
      probeDws: async () => { throw new Error('dws CLI was not found') },
    })
    expect(unavailable.connectors[0]).toMatchObject({
      reachable: false, ready: false, dwsState: 'unknown', dwsError: 'dws CLI was not found',
    })
  })

  it('preserves the optional explicit launcher command in the companion registry', () => {
    const parsed = parseConnectorRegistry({
      schema: 1,
      connectors: [{ id: 'dws-owner', channel: 'dws', command: '/opt/dws/bin/dws', capabilities: [] }],
    })
    expect(parsed.connectors[0]).toMatchObject({ id: 'dws-owner', channel: 'dws', command: '/opt/dws/bin/dws' })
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
