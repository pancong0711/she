import { afterEach, describe, expect, it } from 'vitest'
import {
  PromptConcurrencyLimiter,
  TeamMcpServer,
  normalizeSheTeamToolNames,
  sheTeamToolDefinitionsForNames,
  sheTeamToolNamesForSurface,
} from '../src/index.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

async function startServer(options: ConstructorParameters<typeof TeamMcpServer>[0]): Promise<{ endpoint: string; server: TeamMcpServer }> {
  const server = new TeamMcpServer(options)
  const { endpoint } = await server.start('127.0.0.1', 0)
  cleanup.push(() => server.close())
  return { endpoint, server }
}

function rpc(endpoint: string, body: unknown, token?: string): Promise<Response> {
  return fetch(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
  })
}

describe('shared Team MCP server', () => {
  it('accepts an optional query token and passes session-scoped context to tools', async () => {
    const calls: Array<{ toolName: string; token: string | undefined; metadata: unknown }> = []
    const { endpoint } = await startServer({
      authenticate: context => context.sessionToken === 'session-token' ? { sessionToken: context.sessionToken } : undefined,
      requireAuthentication: true,
      allowQueryToken: true,
      callTool: async (toolName, _input, context) => {
        calls.push({ toolName, token: context.sessionToken, metadata: context.metadata })
        return { ok: true }
      },
    })
    const response = await fetch(`${endpoint}?token=session-token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'team_context', arguments: {}, _meta: { source: 'test' } },
      }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ jsonrpc: '2.0', id: 7, result: { content: [{ type: 'text' }] } })
    expect(calls).toEqual([{ toolName: 'team_context', token: 'session-token', metadata: { source: 'test' } }])
  })

  it('exposes task_publish_artifact for user-facing file delivery', async () => {
    const { endpoint } = await startServer({ callTool: async () => ({ ok: true }) })
    const response = await rpc(endpoint, { jsonrpc: '2.0', id: 3, method: 'tools/list' })
    expect(response.status).toBe(200)
    const payload = await response.json() as {
      readonly result: { readonly tools: readonly { readonly name: string; readonly inputSchema: { readonly properties: Record<string, unknown> } }[] }
    }
    const tool = payload.result.tools.find(item => item.name === 'task_publish_artifact')
    expect(tool).toBeDefined()
    expect(Object.keys(tool!.inputSchema.properties)).toEqual(expect.arrayContaining(['files', 'caption', 'delivery']))
  })

  it('exposes the controlled Workspace write intent on team_delegate_task', async () => {
    const { endpoint } = await startServer({ callTool: async () => ({ ok: true }) })
    const response = await rpc(endpoint, { jsonrpc: '2.0', id: 9, method: 'tools/list' })
    const payload = await response.json() as {
      readonly result: { readonly tools: readonly { readonly name: string; readonly inputSchema: { readonly properties: Record<string, unknown> } }[] }
    }
    const delegate = payload.result.tools.find(item => item.name === 'team_delegate_task')
    expect(delegate?.inputSchema.properties.workspaceWriteIntent).toMatchObject({
      type: 'string',
      enum: ['workspace-root', 'personal-shared-folder'],
    })
  })

  it('rejects missing or invalid fixed bearer tokens', async () => {
    const { endpoint } = await startServer({
      authToken: 'fixed-token',
      callTool: async () => ({ ok: true }),
    })
    const missing = await rpc(endpoint, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(missing.status).toBe(401)
    const invalid = await rpc(endpoint, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'invalid')
    expect(invalid.status).toBe(401)
    const valid = await rpc(endpoint, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, 'fixed-token')
    expect(valid.status).toBe(200)
  })

  it('returns a JSON-RPC parse error instead of 500 for malformed JSON', async () => {
    const { endpoint } = await startServer({ callTool: async () => ({ ok: true }) })
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: '{',
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32700 } })
  })

  it('returns tool errors as MCP isError results', async () => {
    const { endpoint } = await startServer({
      callTool: async () => { throw new Error('tool exploded') },
    })
    const response = await rpc(endpoint, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'team_context', arguments: {} },
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      jsonrpc: '2.0',
      id: 3,
      result: { content: [{ type: 'text', text: 'tool exploded' }], isError: true },
    })
  })
})

describe('PromptConcurrencyLimiter', () => {
  it('releaseAll does not over-admit queued waiters or resurrect stale releases', async () => {
    const limiter = new PromptConcurrencyLimiter(1)
    const first = await limiter.acquire()
    const pendingSecond = limiter.acquire()
    limiter.releaseAll()
    const second = await pendingSecond
    // The revoked first slot must not decrement the slot transferred to the
    // waiter when its old release callback fires late.
    first()
    let extraAcquired = false
    const pendingExtra = limiter.acquire().then(release => {
      extraAcquired = true
      return release
    })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(extraAcquired).toBe(false)
    second()
    const extra = await pendingExtra
    extra()
  })

  it('caps concurrency and releases queued work fairly', async () => {
    const limiter = new PromptConcurrencyLimiter(2)
    const order: number[] = []
    const first = await limiter.acquire()
    const second = await limiter.acquire()
    const third = limiter.acquire().then(release => { order.push(3); return release })
    const fourth = limiter.acquire().then(release => { order.push(4); return release })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(order).toEqual([])
    first()
    const thirdRelease = await third
    expect(order).toEqual([3])
    second()
    const fourthRelease = await fourth
    expect(order).toEqual([3, 4])
    thirdRelease()
    fourthRelease()
  })
})

describe('Team MCP role-based tool surface', () => {
  it('documents host tool telemetry as authoritative and exposes read_result activity options', () => {
    const delegate = sheTeamToolDefinitionsForNames(['team_delegate_task'])[0]
    expect(delegate?.description).toContain('toolCallId')
    expect(delegate?.description).toContain('execution_log.md')
    expect(delegate?.description).toContain('tool_call_details.md')
    expect(delegate?.description).toContain('only when the user explicitly asks')
    expect(delegate?.description).toContain('never fan out to every Worker')
    expect(delegate?.description).toContain('call team_wait_for_task')
    expect(delegate?.description).not.toContain('standard first-activation path')
    const send = sheTeamToolDefinitionsForNames(['team_send_message'])[0]
    expect(send?.description).toContain('only for genuinely delegated new work')
    expect(send?.description).not.toContain('To activate a Worker for new work')
    const teamContext = sheTeamToolDefinitionsForNames(['team_context'])[0]
    expect(teamContext?.description).toContain('team_list_members')
    const readResult = sheTeamToolDefinitionsForNames(['team_read_result'])[0]
    expect(readResult?.description).toContain('host-aggregated tool activity summary')
    expect(readResult?.description).toContain('do not need to self-write')
    expect(readResult?.inputSchema).toMatchObject({
      properties: {
        taskId: { type: 'string' },
        includeActivity: { type: 'boolean' },
        activityLimit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      required: ['taskId'],
    })
  })

  it('defines coordinator, worker and publish-only surfaces', () => {
    const surfaces = sheTeamToolNamesForSurface
    expect(surfaces('coordinator')).toHaveLength(17)
    expect(surfaces('worker')).toHaveLength(6)
    expect(surfaces('worker')).toEqual(expect.arrayContaining([
      'team_context',
      'team_send_message',
      'task_publish_artifact',
      'team_list_messages',
      'team_read_result',
      'team_escalate_to_coordinator',
    ]))
    expect(surfaces('coordinator')).not.toContain('team_reply_message')
    expect(surfaces('coordinator')).not.toContain('team_get_message')
    expect(surfaces('coordinator')).not.toContain('team_get_task')
    expect(surfaces('coordinator')).not.toContain('team_backup_list')
    expect(surfaces('coordinator')).not.toContain('team_escalate_to_coordinator')
    expect(surfaces('coordinator')).not.toContain('team_send_file')
    expect(surfaces('worker')).not.toContain('team_send_file')
    expect(surfaces('worker')).not.toContain('team_list_members')
    expect(surfaces('worker')).not.toContain('team_delegate_task')
    expect(surfaces('worker')).not.toContain('team_decide_permission')
    expect(surfaces('unassigned')).toEqual(['task_publish_artifact'])
    expect(normalizeSheTeamToolNames(['team_context', 'unknown-tool', 'team_context'])).toEqual(['team_context'])
    expect(sheTeamToolDefinitionsForNames(['task_publish_artifact']).map(tool => tool.name)).toEqual(['task_publish_artifact'])
  })

  it('filters tools/list per authentication and returns guidance for filtered calls', async () => {
    const { endpoint } = await startServer({
      toolNamesFor: authentication => authentication.sessionToken === 'worker-token'
        ? ['team_context', 'task_publish_artifact']
        : undefined,
      callTool: async () => ({ ok: true }),
    })
    const filtered = await rpc(endpoint, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'worker-token')
    const payload = await filtered.json() as { readonly result: { readonly tools: readonly { readonly name: string }[] } }
    expect(payload.result.tools.map(tool => tool.name)).toEqual(['team_context', 'task_publish_artifact'])

    const rejected = await rpc(endpoint, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'team_send_message', arguments: {} },
    }, 'worker-token')
    expect(await rejected.json()).toMatchObject({
      jsonrpc: '2.0',
      id: 2,
      result: {
        isError: true,
        content: [{ type: 'text', text: expect.stringContaining('not available for this session') }],
      },
    })

    const legacy = await rpc(endpoint, { jsonrpc: '2.0', id: 3, method: 'tools/list' })
    const legacyPayload = await legacy.json() as { readonly result: { readonly tools: readonly unknown[] } }
    expect(legacyPayload.result.tools).toHaveLength(18)
  })
})

describe('Team MCP tool-surface size guard', () => {
  it('keeps role-filtered schemas within the measured bounds', () => {
    const size = (surface: Parameters<typeof sheTeamToolNamesForSurface>[0]) =>
      Buffer.byteLength(JSON.stringify(sheTeamToolDefinitionsForNames(sheTeamToolNamesForSurface(surface))), 'utf8')
    expect(size('worker')).toBeLessThan(6_500)
    expect(size('coordinator')).toBeLessThan(12_000)
    expect(size('unassigned')).toBeLessThan(1_000)
    expect(size('coordinator')).toBeGreaterThan(size('worker'))
  })
})
