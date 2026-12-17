import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { AcpProcessTransport, type AcpProcess, type AcpSpawn } from '../src/acp-transport.js'

class FakeTransportChild extends EventEmitter implements AcpProcess {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly killSignals: (string | number | undefined)[] = []

  constructor(private readonly ignoreTerm = false) {
    super()
    let buffer = ''
    this.stdin.on('data', chunk => {
      buffer += String(chunk)
      while (true) {
        const newline = buffer.indexOf('\n')
        if (newline < 0) break
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (line === '') continue
        const message = JSON.parse(line) as Record<string, unknown>
        this.handle(message)
      }
    })
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killSignals.push(signal)
    if (signal === 'SIGKILL') {
      queueMicrotask(() => this.emit('exit', null, 'SIGKILL'))
    } else if (!this.ignoreTerm) {
      queueMicrotask(() => this.emit('exit', 0, null))
    }
    return true
  }

  private send(message: Record<string, unknown>): void {
    this.stdout.write(`${JSON.stringify(message)}\n`)
  }

  private handle(message: Record<string, unknown>): void {
    if (message.method === 'initialize') {
      this.send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } })
      return
    }
    if (message.method === 'session/error.auth') {
      this.send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'Authentication required' } })
      return
    }
    if (message.method === 'session/error.params') {
      this.send({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: 'Invalid params' } })
      return
    }
    if (message.method === 'session/error.method') {
      this.send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } })
      return
    }
    if (message.method === 'session/error.cancel') {
      this.send({ jsonrpc: '2.0', id: message.id, error: { code: -32800, message: 'Request cancelled' } })
    }
  }
}

function spawnOf(child: FakeTransportChild): AcpSpawn {
  return () => child as unknown as AcpProcess
}

describe('AcpProcessTransport', () => {
  it('maps common JSON-RPC error codes instead of collapsing everything to unavailable', async () => {
    const child = new FakeTransportChild()
    const transport = new AcpProcessTransport({
      label: 'test ACP',
      binaryPath: 'fake',
      args: [],
      cwd: '/workspace',
      controlTimeoutMs: 1_000,
      closeTimeoutMs: 10,
      spawnImpl: spawnOf(child),
      onNotification: () => undefined,
      onRequest: () => undefined,
      onExit: () => undefined,
    })
    await expect(transport.request('session/error.auth', {})).rejects.toMatchObject({ code: 'unauthorized' })
    await expect(transport.request('session/error.params', {})).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(transport.request('session/error.method', {})).rejects.toMatchObject({ code: 'capability_missing' })
    await expect(transport.request('session/error.cancel', {})).rejects.toMatchObject({ code: 'cancelled' })
    await transport.close()
  })

  it('falls back to SIGKILL when a child ignores SIGTERM', async () => {
    const child = new FakeTransportChild(true)
    const transport = new AcpProcessTransport({
      label: 'test ACP',
      binaryPath: 'fake',
      args: [],
      cwd: '/workspace',
      controlTimeoutMs: 1_000,
      closeTimeoutMs: 5,
      spawnImpl: spawnOf(child),
      onNotification: () => undefined,
      onRequest: () => undefined,
      onExit: () => undefined,
    })
    await transport.ensureStarted()
    await transport.close()
    expect(child.killSignals).toEqual(['SIGTERM', 'SIGKILL'])
  })
})
