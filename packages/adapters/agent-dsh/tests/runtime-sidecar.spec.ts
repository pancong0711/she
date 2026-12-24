import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import { RuntimeHttpClient } from '@she/agent-runtime'
import type { AgentEvent } from '@she/protocol'
import { DshRuntimeSidecar, type DshAcpSpawn } from '../src/index.js'

class FakeAcpProcess extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly received: Record<string, unknown>[] = []
  toolResult: string | undefined
  toolsListDuringCreateStatus: number | undefined

  constructor() {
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
        this.received.push(message)
        void this.handle(message)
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

  private async handle(message: Record<string, unknown>): Promise<void> {
    if (message.method === 'initialize') {
      this.send({
        jsonrpc: '2.0', id: message.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'dsh-test', version: '0.0.1' },
          agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { close: {} } },
        },
      })
      return
    }
    if (message.method === 'session/new') {
      const params = message.params as { mcpServers?: readonly { url?: string; headers?: readonly { name?: string; value?: string }[] }[] }
      const mcpUrl = params.mcpServers?.[0]?.url
      const auth = params.mcpServers?.[0]?.headers?.find(header => header.name?.toLowerCase() === 'authorization')?.value
      if (mcpUrl !== undefined && auth !== undefined) {
        const listed = await fetch(mcpUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: auth },
          body: JSON.stringify({ jsonrpc: '2.0', id: 98, method: 'tools/list' }),
        })
        this.toolsListDuringCreateStatus = listed.status
      }
      this.send({ jsonrpc: '2.0', id: message.id, result: { sessionId: 'dsh-sidecar-session', configOptions: [] } })
      return
    }
    if (message.method === 'session/prompt') {
      const newSession = this.received.find(item => item.method === 'session/new')
      const params = newSession?.params as { mcpServers?: readonly { url?: string; headers?: readonly { name?: string; value?: string }[] }[] } | undefined
      const mcpUrl = params?.mcpServers?.[0]?.url
      if (mcpUrl !== undefined) {
        const unauthenticated = await fetch(mcpUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/list' }),
        })
        if (unauthenticated.status !== 401) throw new Error(`unauthenticated MCP request returned ${String(unauthenticated.status)}`)
        const invalid = await fetch(mcpUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer invalid-token' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 100, method: 'tools/list' }),
        })
        if (invalid.status !== 401) throw new Error(`invalid-token MCP request returned ${String(invalid.status)}`)
        const auth = params?.mcpServers?.[0]?.headers?.find(header => header.name?.toLowerCase() === 'authorization')?.value
        const response = await fetch(mcpUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            ...(auth === undefined ? {} : { authorization: auth }),
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'team_context', arguments: {} } }),
        })
        const body = await response.json() as { result?: { content?: readonly { text?: string }[] } }
        this.toolResult = body.result?.content?.[0]?.text
      }
      const sessionId = String((message.params as Record<string, unknown>).sessionId)
      this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `team:${this.toolResult ?? 'missing'}` } } } })
      this.send({ jsonrpc: '2.0', id: message.id, result: { stopReason: 'end_turn' } })
      return
    }
    if (message.method === 'session/close') {
      this.send({ jsonrpc: '2.0', id: message.id, result: {} })
    }
  }
}

function spawnFake(process: FakeAcpProcess): DshAcpSpawn {
  return () => process as unknown as ReturnType<DshAcpSpawn>
}

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

describe('dsh runtime sidecar', () => {
  it('bridges host-mediated Team MCP calls through ACP session/prompt', async () => {
    const child = new FakeAcpProcess()
    const sidecar = new DshRuntimeSidecar({ spawnImpl: spawnFake(child), defaultWorkspacePath: '/workspace' })
    cleanup.push(async () => await sidecar.close())
    const started = await sidecar.start('127.0.0.1', 0)
    const client = new RuntimeHttpClient({ baseUrl: started.endpoint, timeoutMs: 5_000 })
    await expect(client.health()).resolves.toMatchObject({ ok: true, adapterId: 'dsh' })
    await expect(client.capabilities()).resolves.toMatchObject({
      adapterId: 'dsh',
      capabilities: expect.arrayContaining(['session.create', 'prompt.stream', 'prompt.cancel', 'tools.host-mediated', 'models.list']),
    })
    const session = await client.createSession({
      sessionKey: 'topic-team',
      workspace: { key: 'workspace', path: '/workspace' },
    })
    const events: AgentEvent[] = []
    const toolRequests: string[] = []
    for await (const line of client.prompt(session.sessionId, { promptId: 'prompt-1', text: 'coordinate' })) {
      if (line.type === 'event') events.push(line.event)
      if (line.type === 'tool-request') {
        toolRequests.push(line.request.toolName)
        await client.replyToolRequest(session.sessionId, line.request.requestId, {
          ok: true,
          result: { teams: [{ id: 'team-1' }] },
        })
      }
    }
    expect(toolRequests).toEqual(['team_context'])
    expect(child.toolsListDuringCreateStatus).toBe(200)
    expect(child.toolResult).toContain('team-1')
    const mcpServers = (child.received.find(item => item.method === 'session/new')?.params as { mcpServers?: readonly { headers?: readonly { name?: string; value?: string }[] }[] })?.mcpServers
    expect(mcpServers?.[0]?.headers).toEqual([
      { name: 'Authorization', value: expect.stringMatching(/^Bearer /) },
    ])
    expect(events).toContainEqual({ kind: 'text-delta', text: 'team:{"teams":[{"id":"team-1"}]}' })
    expect(events.at(-1)).toEqual({ kind: 'turn-end', reason: 'completed' })
    await client.disposeSession(session.sessionId)
  })
})

describe('dsh patch overlay precedence', () => {
  it('keeps the required writable-roots overlay last and treats legacy env as extras', async () => {
    const { resolveDshPatchPaths, composeDshPatchPaths, DEFAULT_DSH_REQUIRED_PATCH_PATH } = await import('../src/patch-paths.js')
    const resolved = resolveDshPatchPaths({
      SHE_DSH_PATCH_FILES: '/tmp/user-a.yml:/tmp/user-b.yml',
      SHE_DSH_EXTRA_PATCH_FILES: '/tmp/extra.yml',
    })
    expect(resolved.extra).toEqual(['/tmp/extra.yml', '/tmp/user-a.yml', '/tmp/user-b.yml'])
    expect(resolved.required).toEqual([DEFAULT_DSH_REQUIRED_PATCH_PATH])
    expect(resolved.extra).not.toContain(DEFAULT_DSH_REQUIRED_PATCH_PATH)

    expect(composeDshPatchPaths({
      configured: ['/tmp/user.yml'],
      minimal: ['/opt/she/dsh-acp/acp-minimal.cordis.patch.yml'],
      required: [DEFAULT_DSH_REQUIRED_PATCH_PATH],
    })).toEqual([
      '/tmp/user.yml',
      '/opt/she/dsh-acp/acp-minimal.cordis.patch.yml',
      DEFAULT_DSH_REQUIRED_PATCH_PATH,
    ])
  })
})
