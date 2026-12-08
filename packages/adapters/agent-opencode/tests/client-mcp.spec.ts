import { describe, expect, it } from 'vitest'
import {
  connectOpenCodeClientMcp,
  type OpenCodeClientMcpTool,
  type OpenCodeWebSocketConstructor,
} from '../src/index.js'

class FakeWebSocket {
  static latest: FakeWebSocket | undefined
  static latestUrl: string | undefined
  readyState = 1
  readonly sent: string[] = []
  private readonly listeners = new Map<string, Array<(event?: { readonly data?: unknown }) => void>>()

  constructor(url: string, _init?: unknown) {
    FakeWebSocket.latestUrl = url
    FakeWebSocket.latest = this
  }

  addEventListener(type: 'message' | 'close', listener: (event?: { readonly data?: unknown }) => void): void {
    const rows = this.listeners.get(type) ?? []
    rows.push(listener)
    this.listeners.set(type, rows)
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    this.readyState = 3
    for (const listener of this.listeners.get('close') ?? []) listener()
  }

  emit(payload: unknown): void {
    const data = JSON.stringify(payload)
    for (const listener of this.listeners.get('message') ?? []) listener({ data })
  }
}

describe('OpenCode client MCP bridge', () => {
  it('answers initialize/list/call JSON-RPC frames and routes session ids', async () => {
    const calls: Array<{ readonly name: string; readonly args: Readonly<Record<string, unknown>>; readonly sessionID?: string }> = []
    const tool: OpenCodeClientMcpTool = {
      name: 'team_context',
      description: 'Team context',
      inputSchema: { properties: {} },
      handler: async (args, context) => {
        calls.push({ name: 'team_context', args, ...(context.sessionID === undefined ? {} : { sessionID: context.sessionID }) })
        return { content: [{ type: 'text', text: '{"teamId":"team-1"}' }] }
      },
    }
    const connection = connectOpenCodeClientMcp({
      url: 'http://127.0.0.1:4096',
      name: 'she_team',
      directory: '/workspace',
      tools: [tool],
      WebSocketImpl: FakeWebSocket as unknown as OpenCodeWebSocketConstructor,
      fetchImpl: async () => new Response(JSON.stringify({ data: { ticket: 'ticket-1', expires_in: 60 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    })
    await new Promise(resolve => setTimeout(resolve, 0))
    const socket = FakeWebSocket.latest!
    expect(FakeWebSocket.latestUrl).toContain('ticket=ticket-1')
    socket.emit({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(JSON.parse(socket.sent[0]!)).toMatchObject({ id: 1, result: { protocolVersion: '2025-11-25' } })
    await expect(connection.ready).resolves.toBeUndefined()
    socket.emit({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(JSON.parse(socket.sent[1]!)).toMatchObject({ id: 2, result: { tools: [{ name: 'team_context', inputSchema: { type: 'object' } }] } })
    socket.emit({
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'team_context', arguments: { teamId: 'team-1' }, _meta: { 'ai.opencode/sessionID': 'ses-1' } },
    })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(calls).toEqual([{ name: 'team_context', args: { teamId: 'team-1' }, sessionID: 'ses-1' }])
    expect(JSON.parse(socket.sent[2]!)).toMatchObject({ id: 3, result: { content: [{ type: 'text', text: '{"teamId":"team-1"}' }] } })
    await connection.close()
  })
})
