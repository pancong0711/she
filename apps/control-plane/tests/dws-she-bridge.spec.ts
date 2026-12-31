import { spawn } from 'node:child_process'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const BRIDGE = fileURLToPath(new URL('../../../scripts/dws-she-bridge.mjs', import.meta.url))
const cleanup: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

interface MockRequest {
  readonly method: string
  readonly path: string
  readonly headers: IncomingMessage['headers']
  readonly body: Record<string, unknown> | undefined
}

interface MockRoute {
  readonly method: string
  readonly pathPrefix: string
  readonly respond: (request: MockRequest, callIndex: number) => { readonly status?: number; readonly body: unknown }
}

async function startMockShe(routes: readonly MockRoute[]) {
  const dir = await mkdtemp(join(tmpdir(), 'she-dws-bridge-'))
  const socketPath = join(dir, 'control.sock')
  const tokenPath = join(dir, 'dingtalk-dws.token')
  await writeFile(tokenPath, 'scoped-token\n', { mode: 0o600 })
  const requests: MockRequest[] = []
  const counts = new Map<string, number>()
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const raw = Buffer.concat(chunks).toString('utf8')
    let body: Record<string, unknown> | undefined
    if (raw.trim() !== '') body = JSON.parse(raw) as Record<string, unknown>
    const url = new URL(req.url ?? '/', 'http://localhost')
    const request: MockRequest = {
      method: req.method ?? 'GET',
      path: `${url.pathname}${url.search}`,
      headers: req.headers,
      body,
    }
    requests.push(request)
    const route = routes.find(item => item.method === request.method && url.pathname.startsWith(item.pathPrefix))
    if (route === undefined) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: { code: 'not_found', message: `no mock route: ${request.method} ${request.path}`, retryable: false } }))
      return
    }
    const key = `${route.method}:${route.pathPrefix}`
    const callIndex = counts.get(key) ?? 0
    counts.set(key, callIndex + 1)
    const response = route.respond(request, callIndex)
    res.writeHead(response.status ?? 200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(response.body))
  })
  await new Promise<void>(resolve => server.listen(socketPath, () => resolve()))
  cleanup.push(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  })
  return { socketPath, tokenPath, requests }
}

function runBridge(args: readonly string[], env: NodeJS.ProcessEnv): Promise<{
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
}> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BRIDGE, ...args], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += String(chunk) })
    child.stderr.on('data', chunk => { stderr += String(chunk) })
    child.once('error', reject)
    child.once('close', code => resolve({ code, stdout, stderr }))
  })
}

function bridgeEnv(socketPath: string, tokenPath: string, overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    SHE_CONTROL_SOCKET: socketPath,
    SHE_CONNECTOR_TOKEN_FILE: tokenPath,
    SHE_DWS_CONNECTOR_ID: 'dingtalk-dws',
    SHE_DWS_ACTOR_ID: 'owner-staff',
    SHE_DWS_CONVERSATION_KEY: 'dws:fixed-chat',
    SHE_DWS_WAIT_TIMEOUT_MS: '1000',
    SHE_DWS_TIMEOUT_MS: '5000',
    SHE_DWS_MAX_REPLY_CHARS: '256',
    DWS_CONVERSATION_ID: '',
    DWS_OPEN_CONVERSATION_ID: '',
    DWS_CHAT_ID: '',
    DWS_SENDER_STAFF_ID: '',
    DWS_CONVERSATION_TYPE: '',
    DWS_MESSAGE_ID: '',
    ...overrides,
  }
}

describe('dws-she-bridge', () => {
  it('submits a message, polls the bounded wait endpoint and prints the final reply', async () => {
    const mock = await startMockShe([
      {
        method: 'POST',
        pathPrefix: '/v1/messages',
        respond: request => ({
          body: {
            ok: true,
            value: {
              accepted: true,
              requestId: (request.body?.message as { requestId?: string } | undefined)?.requestId,
              taskId: 'task-42',
              topicId: 'topic-42',
              conversationKey: 'dws:fixed-chat',
            },
          },
        }),
      },
      {
        method: 'GET',
        pathPrefix: '/v1/tasks/task-42/wait',
        respond: (_request, callIndex) => callIndex === 0
          ? { body: { ok: true, value: { task: { taskId: 'task-42', status: 'running' }, terminal: false, timedOut: true } } }
          : {
              body: {
                ok: true,
                value: {
                  task: { taskId: 'task-42', status: 'succeeded' },
                  terminal: true,
                  timedOut: false,
                  replyText: '  final answer  ',
                  replyTruncated: false,
                },
              },
            },
      },
    ])
    const result = await runBridge(['你好，钉钉'], bridgeEnv(mock.socketPath, mock.tokenPath))
    expect(result.code).toBe(0)
    expect(result.stdout).toBe('final answer\n')
    expect(result.stderr).toBe('')
    const message = mock.requests.find(request => request.path === '/v1/messages')
    expect(message?.headers.authorization).toBe('Bearer scoped-token')
    expect(message?.body).toMatchObject({
      protocolVersion: 'gateway.v1',
      message: {
        kind: 'message',
        connectorId: 'dingtalk-dws',
        actor: { id: 'owner-staff', kind: 'user' },
        conversation: { id: 'dws:fixed-chat', kind: 'dm' },
        text: '你好，钉钉',
      },
    })
    const waits = mock.requests.filter(request => request.path.startsWith('/v1/tasks/task-42/wait'))
    expect(waits).toHaveLength(2)
    expect(waits[0]?.path).toBe('/v1/tasks/task-42/wait?timeoutMs=1000')
  })

  it('uses inbound DingTalk context when a dws build exposes it', async () => {
    const mock = await startMockShe([
      {
        method: 'POST',
        pathPrefix: '/v1/messages',
        respond: () => ({ body: { ok: true, value: { accepted: true, requestId: 'r', taskId: 'task-7' } } }),
      },
      {
        method: 'GET',
        pathPrefix: '/v1/tasks/task-7/wait',
        respond: () => ({
          body: { ok: true, value: { task: { taskId: 'task-7', status: 'succeeded' }, terminal: true, timedOut: false, replyText: 'ok' } },
        }),
      },
    ])
    const result = await runBridge(['群里的问题'], bridgeEnv(mock.socketPath, mock.tokenPath, {
      DWS_CONVERSATION_ID: 'cid-group-1',
      DWS_SENDER_STAFF_ID: 'staff-9',
      DWS_CONVERSATION_TYPE: '2',
      DWS_MESSAGE_ID: 'msg-1',
    }))
    expect(result.stdout).toBe('ok\n')
    const message = mock.requests.find(request => request.path === '/v1/messages')
    expect(message?.body).toMatchObject({
      message: {
        actor: { id: 'staff-9', kind: 'user' },
        conversation: { id: 'cid-group-1', kind: 'group' },
        idempotencyKey: 'dws:msg-1',
      },
    })
  })

  it('forwards leading-slash input to gateway commands and renders text intents', async () => {
    const mock = await startMockShe([
      {
        method: 'POST',
        pathPrefix: '/v1/commands',
        respond: () => ({
          body: {
            ok: true,
            value: {
              accepted: true,
              requestId: 'r',
              commandResult: { renderIntents: [{ kind: 'text', format: 'plain', text: '当前没有活动任务。', renderId: 'r:0', sequence: 0 }] },
            },
          },
        }),
      },
    ])
    const result = await runBridge(['/status'], bridgeEnv(mock.socketPath, mock.tokenPath))
    expect(result.stdout).toBe('当前没有活动任务。\n')
    expect(mock.requests.some(request => request.path === '/v1/messages')).toBe(false)
    const command = mock.requests.find(request => request.path === '/v1/commands')
    expect(command?.body).toMatchObject({
      protocolVersion: 'gateway.v1',
      command: {
        kind: 'command',
        rawCommand: '/status',
        connectorId: 'dingtalk-dws',
        conversation: { id: 'dws:fixed-chat', kind: 'dm' },
      },
    })
  })

  it('renders semantic card intents as plain text for read-only commands', async () => {
    const mock = await startMockShe([
      {
        method: 'POST',
        pathPrefix: '/v1/commands',
        respond: () => ({
          body: {
            ok: true,
            value: {
              accepted: true,
              requestId: 'r-card',
              commandResult: {
                renderIntents: [{
                  kind: 'card',
                  renderId: 'r-card:0',
                  sequence: 1,
                  title: 'SHE task status',
                  subtitle: '当前会话',
                  blocks: [
                    { type: 'fields', fields: [{ label: 'Status', value: 'running' }, { label: 'Task ID', value: 'task-9' }] },
                    { type: 'text', text: '最近任务如下：', format: 'markdown' },
                    { type: 'list', items: [{ id: 'task-9', primary: 'task-9 · running', secondary: 'seq 1 · agent codex' }] },
                    { type: 'divider' },
                    { type: 'text', text: '使用 /status <task-id> 查看详情。', format: 'plain' },
                  ],
                }],
              },
            },
          },
        }),
      },
    ])
    const result = await runBridge(['/status'], bridgeEnv(mock.socketPath, mock.tokenPath))
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('SHE task status')
    expect(result.stdout).toContain('当前会话')
    expect(result.stdout).toContain('Status: running')
    expect(result.stdout).toContain('Task ID: task-9')
    expect(result.stdout).toContain('- task-9 · running')
    expect(result.stdout).toContain('  seq 1 · agent codex')
    expect(result.stdout).toContain('---')
    expect(result.stdout).toContain('使用 /status <task-id> 查看详情。')
  })

  it('truncates oversized replies and reports a missing connector token without crashing', async () => {
    const longReply = 'x'.repeat(400)
    const mock = await startMockShe([
      {
        method: 'POST',
        pathPrefix: '/v1/messages',
        respond: () => ({ body: { ok: true, value: { accepted: true, requestId: 'r', taskId: 'task-long' } } }),
      },
      {
        method: 'GET',
        pathPrefix: '/v1/tasks/task-long/wait',
        respond: () => ({
          body: { ok: true, value: { task: { taskId: 'task-long', status: 'succeeded' }, terminal: true, timedOut: false, replyText: longReply } },
        }),
      },
    ])
    const truncated = await runBridge(['long'], bridgeEnv(mock.socketPath, mock.tokenPath))
    expect(truncated.code).toBe(0)
    expect(truncated.stdout).toContain('…（内容过长已截断）')
    expect(truncated.stdout).toContain('task-long')

    const missing = await runBridge(['hello'], bridgeEnv(mock.socketPath, join(mock.tokenPath, 'does-not-exist')))
    expect(missing.code).toBe(0)
    expect(missing.stdout).toContain('SHE 桥接配置错误')
    expect(missing.stderr).toContain('[dws-she-bridge]')
  })

  it('forwards /compact through the command channel and waits on the handover task', async () => {
    const mock = await startMockShe([
      {
        method: 'POST',
        pathPrefix: '/v1/commands',
        respond: () => ({
          body: {
            ok: true,
            value: {
              accepted: true,
              requestId: 'r-compact',
              taskId: 'task-opener',
              commandResult: { renderIntents: [{ kind: 'text', format: 'plain', text: '已压缩并开启新会话。', renderId: 'r-compact:0', sequence: 0 }] },
            },
          },
        }),
      },
      {
        method: 'GET',
        pathPrefix: '/v1/tasks/task-opener/wait',
        respond: () => ({
          body: {
            ok: true,
            value: {
              task: { taskId: 'task-opener', status: 'succeeded' },
              terminal: true,
              timedOut: false,
              replyText: '新会话的回答',
            },
          },
        }),
      },
    ])
    const result = await runBridge(['/compact 2 下一步？'], bridgeEnv(mock.socketPath, mock.tokenPath, {
      SHE_DWS_COMPACT_TIMEOUT_MS: '60000',
      DWS_CONVERSATION_ID: 'cid-group-1',
      DWS_CONVERSATION_TYPE: '2',
    }))
    expect(result.code).toBe(0)
    expect(result.stdout).toBe('新会话的回答\n')
    const command = mock.requests.find(request => request.path === '/v1/commands')
    expect(command?.body).toMatchObject({
      command: {
        rawCommand: '/compact 2 下一步？',
        conversation: { id: 'cid-group-1', kind: 'group' },
      },
    })
    expect(mock.requests.some(request => request.path === '/v1/tasks/task-opener/wait?timeoutMs=1000')).toBe(true)
  })

  it('prints the compact receipt when /compact completes without a follow-up task', async () => {
    const mock = await startMockShe([
      {
        method: 'POST',
        pathPrefix: '/v1/commands',
        respond: () => ({
          body: {
            ok: true,
            value: {
              accepted: true,
              requestId: 'r-compact-2',
              commandResult: {
                renderIntents: [{
                  kind: 'text',
                  format: 'plain',
                  text: '已压缩并开启新会话。摘要文件：/workspace/.she/compact/s1.md',
                  renderId: 'r-compact-2:0',
                  sequence: 0,
                }],
              },
            },
          },
        }),
      },
    ])
    const result = await runBridge(['/compact'], bridgeEnv(mock.socketPath, mock.tokenPath))
    expect(result.stdout).toBe('已压缩并开启新会话。摘要文件：/workspace/.she/compact/s1.md\n')
    expect(mock.requests.some(request => request.path === '/v1/tasks/')).toBe(false)
  })

  it('formats non-text terminal states when the task produced no assistant text', async () => {
    const mock = await startMockShe([
      {
        method: 'POST',
        pathPrefix: '/v1/messages',
        respond: () => ({ body: { ok: true, value: { accepted: true, requestId: 'r', taskId: 'task-fail' } } }),
      },
      {
        method: 'GET',
        pathPrefix: '/v1/tasks/task-fail/wait',
        respond: () => ({
          body: {
            ok: true,
            value: {
              task: { taskId: 'task-fail', status: 'failed', error: { code: 'internal', message: 'model unavailable', retryable: true } },
              terminal: true,
              timedOut: false,
            },
          },
        }),
      },
    ])
    const result = await runBridge(['do it'], bridgeEnv(mock.socketPath, mock.tokenPath))
    expect(result.stdout).toBe('任务执行失败：model unavailable（taskId: task-fail）\n')
  })
})
