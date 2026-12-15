import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import { RuntimeHttpClient } from '@she/agent-runtime'
import {
  DshRuntimeSidecar,
  dshMinimalSessionStatePath,
  type DshAcpSpawn,
} from '../src/index.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

class FakeModeAcpProcess extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly received: Record<string, unknown>[] = []
  private readonly sessionId: string

  constructor(readonly args: readonly string[]) {
    super()
    this.sessionId = args.includes('--patch') ? 'dsh-minimal-session' : 'dsh-standard-session'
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
        this.received.push(message)
        this.handle(message)
      }
    })
  }

  kill(): boolean {
    queueMicrotask(() => this.emit('exit', 0, null))
    return true
  }

  private send(message: Record<string, unknown>): void {
    this.stdout.write(`${JSON.stringify(message)}\n`)
  }

  private handle(message: Record<string, unknown>): void {
    if (message.method === 'initialize') {
      this.send({
        jsonrpc: '2.0', id: message.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'dsh-mode-test', version: '0.0.1' },
          agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { close: {}, resume: {} } },
        },
      })
      return
    }
    if (message.method === 'session/new') {
      this.send({ jsonrpc: '2.0', id: message.id, result: { sessionId: this.sessionId, configOptions: [] } })
      return
    }
    if (message.method === 'session/resume') {
      const params = message.params as Record<string, unknown>
      this.send({ jsonrpc: '2.0', id: message.id, result: { sessionId: params.sessionId, configOptions: [] } })
      return
    }
    if (message.method === 'session/prompt') {
      const params = message.params as Record<string, unknown>
      this.send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: this.args.includes('--patch') ? 'minimal-reply' : 'standard-reply' },
          },
        },
      })
      this.send({ jsonrpc: '2.0', id: message.id, result: { stopReason: 'end_turn' } })
      return
    }
    if (message.method === 'session/close') {
      this.send({ jsonrpc: '2.0', id: message.id, result: {} })
    }
  }
}

function spawnRecorder(spawns: { readonly args: readonly string[]; readonly process: FakeModeAcpProcess }[]): DshAcpSpawn {
  return ((_command, args) => {
    const child = new FakeModeAcpProcess(args)
    spawns.push({ args, process: child })
    return child as unknown as ReturnType<DshAcpSpawn>
  }) as DshAcpSpawn
}

async function createSidecar(options: {
  readonly dir: string
  readonly defaultMode?: 'standard' | 'minimal'
  readonly spawns: { readonly args: readonly string[]; readonly process: FakeModeAcpProcess }[]
}): Promise<{ readonly sidecar: DshRuntimeSidecar; readonly endpoint: string }> {
  const sidecar = new DshRuntimeSidecar({
    spawnImpl: spawnRecorder(options.spawns),
    defaultWorkspacePath: '/workspace',
    sessionStatePath: join(options.dir, 'dsh-sessions.json'),
    minimalPatchPaths: ['/opt/she/dsh-acp/acp-minimal.cordis.patch.yml'],
    defaultMode: options.defaultMode ?? 'standard',
    enableTeamTools: false,
  })
  const started = await sidecar.start('127.0.0.1', 0)
  cleanup.push(async () => { await sidecar.close() })
  return { sidecar, endpoint: started.endpoint }
}

describe('dsh ACP multi-mode backend', () => {
  it('routes standard and minimal sessions to separate dsh processes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-dsh-mode-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const spawns: { readonly args: readonly string[]; readonly process: FakeModeAcpProcess }[] = []
    const { sidecar, endpoint } = await createSidecar({ dir, spawns })
    const client = new RuntimeHttpClient({ baseUrl: endpoint, timeoutMs: 5_000 })

    await expect(client.health()).resolves.toMatchObject({ ok: true })
    expect(spawns[0]?.args).toEqual(['--profile', 'acp'])
    await expect(client.capabilities()).resolves.toMatchObject({
      capabilities: expect.arrayContaining(['session.agent-preset']),
    })

    const minimal = await client.createSession({
      sessionKey: 'minimal-key',
      workspace: { key: 'workspace', path: '/workspace' },
      agentPreset: 'minimal',
    })
    expect(minimal).toMatchObject({ sessionId: 'dsh-minimal-session', agentPreset: 'minimal' })
    expect(spawns[1]?.args).toEqual([
      '--profile', 'acp',
      '--patch', '/opt/she/dsh-acp/acp-minimal.cordis.patch.yml',
    ])

    const standard = await client.createSession({
      sessionKey: 'standard-key',
      workspace: { key: 'workspace', path: '/workspace' },
      agentPreset: 'standard',
    })
    expect(standard).toMatchObject({ sessionId: 'dsh-standard-session', agentPreset: 'standard' })
    expect(spawns).toHaveLength(2)

    const readText = async (sessionId: string): Promise<string> => {
      let text = ''
      for await (const line of client.prompt(sessionId, { promptId: `prompt-${sessionId}`, text: 'hi' })) {
        if (line.type === 'event' && line.event.kind === 'text-delta') text += line.event.text
      }
      return text
    }
    await expect(readText(minimal.sessionId)).resolves.toBe('minimal-reply')
    await expect(readText(standard.sessionId)).resolves.toBe('standard-reply')
  })

  it('uses the configured default mode when a session names no preset', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-dsh-mode-default-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const spawns: { readonly args: readonly string[]; readonly process: FakeModeAcpProcess }[] = []
    const { endpoint } = await createSidecar({ dir, spawns, defaultMode: 'minimal' })
    const client = new RuntimeHttpClient({ baseUrl: endpoint, timeoutMs: 5_000 })

    const session = await client.createSession({
      sessionKey: 'default-key',
      workspace: { key: 'workspace', path: '/workspace' },
    })
    expect(session).toMatchObject({ sessionId: 'dsh-minimal-session', agentPreset: 'minimal' })
    expect(spawns[0]?.args).toEqual([
      '--profile', 'acp',
      '--patch', '/opt/she/dsh-acp/acp-minimal.cordis.patch.yml',
    ])
  })

  it('rejects unknown presets and recovers session mode after a sidecar restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-dsh-mode-restart-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const firstSpawns: { readonly args: readonly string[]; readonly process: FakeModeAcpProcess }[] = []
    const first = await createSidecar({ dir, spawns: firstSpawns })
    const firstClient = new RuntimeHttpClient({ baseUrl: first.endpoint, timeoutMs: 5_000 })

    await expect(firstClient.createSession({
      sessionKey: 'bad-key',
      workspace: { key: 'workspace', path: '/workspace' },
      agentPreset: 'turbo',
    })).rejects.toThrow(/unsupported dsh agent preset/)

    const minimal = await firstClient.createSession({
      sessionKey: 'persisted-minimal',
      workspace: { key: 'workspace', path: '/workspace' },
      agentPreset: 'minimal',
    })
    await first.sidecar.close()

    const secondSpawns: { readonly args: readonly string[]; readonly process: FakeModeAcpProcess }[] = []
    const second = await createSidecar({ dir, spawns: secondSpawns })
    const secondClient = new RuntimeHttpClient({ baseUrl: second.endpoint, timeoutMs: 5_000 })
    const resumed = await secondClient.resumeSession(minimal.sessionId)
    expect(resumed).toMatchObject({ sessionId: 'dsh-minimal-session', agentPreset: 'minimal' })
    expect(secondSpawns.some(item => item.args.includes('--patch'))).toBe(true)
    expect(secondSpawns.every(item => item.args.includes('--patch') || item.args.join(' ') === '--profile acp')).toBe(true)
  })

  it('derives the minimal mode session store beside the standard store', () => {
    expect(dshMinimalSessionStatePath('/home/agent/state/dsh-sessions.json')).toBe('/home/agent/state/dsh-sessions.minimal.json')
    expect(dshMinimalSessionStatePath('/home/agent/state/sessions')).toBe('/home/agent/state/sessions.minimal')
    expect(dshMinimalSessionStatePath(undefined)).toBeUndefined()
  })
})
