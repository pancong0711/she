import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OpenCodeAgentAdapter, OpenCodeClient, OpenCodeError } from '@she/agent-opencode'
import type { AgentEventEnvelope } from '@she/protocol'

type Handler = (request: IncomingMessage, response: ServerResponse, body: string) => void
const cleanup: (() => Promise<void>)[] = []

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    request.on('data', chunk => chunks.push(Buffer.from(chunk)))
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

async function startServer(handler: Handler): Promise<string> {
  const server = createServer((request, response) => {
    void readBody(request).then(body => handler(request, response, body))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no test address')
  cleanup.push(async () => {
    server.close()
    await once(server, 'close').catch(() => undefined)
  })
  return `http://127.0.0.1:${address.port}`
}

async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'she-opencode-'))
  cleanup.push(async () => rm(dir, { recursive: true, force: true }))
  return dir
}

function json(response: ServerResponse, payload: unknown, status = 200): void {
  const text = JSON.stringify(payload)
  response.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) })
  response.end(text)
}

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

async function collect(iterable: AsyncIterable<AgentEventEnvelope>): Promise<AgentEventEnvelope[]> {
  const events: AgentEventEnvelope[] = []
  for await (const event of iterable) events.push(event)
  return events
}

describe('OpenCodeAgentAdapter', () => {
  it('creates a session with model/permissions and maps async prompt polling to events', async () => {
    let createBody: unknown
    let prompted = false
    const baseUrl = await startServer((request, response, body) => {
      if (request.url === '/api/info') {
        json(response, { version: '2.3.2' })
        return
      }
      if (request.url === '/api/session' && request.method === 'POST') {
        createBody = JSON.parse(body)
        json(response, { data: { id: 'ses-1' } })
        return
      }
      if (request.url === '/api/session/ses-1/prompt' && request.method === 'POST') {
        prompted = true
        json(response, { data: { id: 'msg-1' } })
        return
      }
      if (request.url === '/api/session/active') {
        json(response, { data: {} })
        return
      }
      if (request.url === '/api/session/ses-1/message?limit=20&order=desc') {
        json(response, { data: [{ id: 'msg-2', type: 'assistant', content: [{ type: 'text', text: 'done' }] }, { id: 'msg-1', type: 'user', text: 'implement it' }] })
        return
      }
      if (request.url === '/api/session/ses-1') {
        json(response, { data: { id: 'ses-1', ...(prompted ? { outcome: 'succeeded' } : {}) } })
        return
      }
      json(response, { message: 'not found' }, 404)
    })
    const dir = await workspace()
    const adapter = new OpenCodeAgentAdapter({
      baseUrl,
      username: 'opencode',
      credential: 'test-password',
      pollIntervalMs: 1,
      promptTimeoutMs: 1_000,
    })
    expect(await adapter.health()).toMatchObject({ ok: true, version: '2.3.2' })
    const session = await adapter.createSession({
      adapterId: 'opencode',
      sessionKey: 'topic-1',
      workspace: { key: 'workspace-1', path: dir },
      model: { providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash', variant: 'high' },
      metadata: { title: 'SHE 1 test' },
    })
    expect(session.sessionId).toBe('ses-1')
    expect(createBody).toMatchObject({
      title: 'SHE 1 test',
      model: { providerID: 'opencode-go', id: 'deepseek-v4.1-flash', variant: 'high' },
      location: { directory: dir },
    })
    expect((createBody as { permissions: { action: string; resource: string; effect: string }[] }).permissions)
      .toContainEqual({ action: 'shell', resource: '*git commit*', effect: 'deny' })

    await adapter.createSession({
      adapterId: 'opencode',
      sessionKey: 'topic-effort',
      workspace: { key: 'workspace-1', path: dir },
      model: { providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash', effort: 'high' },
    })
    expect(createBody).toMatchObject({ model: { variant: 'high' } })

    const events = await collect(adapter.prompt({
      promptId: 'prompt-1',
      sessionId: 'ses-1',
      text: 'implement it',
    }))
    expect(events.map(event => event.event.kind)).toEqual(['text-delta', 'turn-end'])
    expect(events[0]?.event).toMatchObject({ kind: 'text-delta', text: 'done' })
    expect(events[1]?.event).toMatchObject({ kind: 'turn-end', reason: 'completed' })
  })

  it('surfaces provider/model failure detail from assistant messages', async () => {
    let prompted = false
    const baseUrl = await startServer((request, response) => {
      if (request.url === '/api/session' && request.method === 'POST') {
        json(response, { data: { id: 'ses-fail' } })
        return
      }
      if (request.url === '/api/session/ses-fail/prompt') {
        prompted = true
        json(response, { data: { id: 'msg-fail' } })
        return
      }
      if (request.url === '/api/session/active') {
        json(response, { data: {} })
        return
      }
      if (request.url?.startsWith('/api/session/ses-fail/message')) {
        json(response, { data: [{ id: 'msg-fail-a', type: 'assistant', error: { type: 'provider.no-route', message: 'Model unavailable: opencode-go/demo' } }, { id: 'msg-fail', type: 'user', text: 'fail' }] })
        return
      }
      if (request.url === '/api/session/ses-fail') {
        json(response, { data: { id: 'ses-fail', ...(prompted ? { outcome: 'failed' } : {}) } })
        return
      }
      json(response, { message: 'not found' }, 404)
    })
    const dir = await workspace()
    const adapter = new OpenCodeAgentAdapter({ baseUrl, username: 'opencode', credential: 'pw', pollIntervalMs: 1 })
    await adapter.createSession({ adapterId: 'opencode', sessionKey: 'topic-fail', workspace: { key: 'workspace-1', path: dir } })
    const events = await collect(adapter.prompt({ promptId: 'prompt-fail', sessionId: 'ses-fail', text: 'fail' }))
    expect(events[0]?.event).toMatchObject({
      kind: 'error',
      error: { message: 'Model unavailable: opencode-go/demo' },
    })
  })

  it('does not accept a stale terminal outcome before a reused session accepts the new prompt', async () => {
    let prompted = false
    let messagePolls = 0
    const baseUrl = await startServer((request, response) => {
      if (request.url === '/api/session' && request.method === 'POST') {
        json(response, { data: { id: 'ses-reused' } })
        return
      }
      if (request.url === '/api/session/ses-reused/prompt') {
        prompted = true
        json(response, { data: { id: 'msg-new-user' } })
        return
      }
      if (request.url === '/api/session/active') {
        json(response, { data: messagePolls > 1 ? { 'ses-reused': { type: 'running' } } : {} })
        return
      }
      if (request.url?.startsWith('/api/session/ses-reused/message')) {
        messagePolls += 1
        const stale = [{ id: 'msg-old-assistant', type: 'assistant', content: [{ type: 'text', text: 'old answer' }] }]
        const fresh = [
          { id: 'msg-new-assistant', type: 'assistant', content: [{ type: 'text', text: 'new answer' }] },
          { id: 'msg-new-user', type: 'user', text: 'new question' },
          { id: 'msg-old-assistant', type: 'assistant', content: [{ type: 'text', text: 'old answer' }] },
        ]
        json(response, { data: prompted && messagePolls > 1 ? fresh : stale })
        return
      }
      if (request.url === '/api/session/ses-reused') {
        json(response, { data: { id: 'ses-reused', ...(prompted ? { outcome: 'succeeded' } : {}) } })
        return
      }
      json(response, { message: 'not found' }, 404)
    })
    const dir = await workspace()
    const adapter = new OpenCodeAgentAdapter({ baseUrl, username: 'opencode', credential: 'pw', pollIntervalMs: 1, promptTimeoutMs: 2_000 })
    await adapter.createSession({ adapterId: 'opencode', sessionKey: 'reused', workspace: { key: 'workspace-1', path: dir } })
    const events = await collect(adapter.prompt({ promptId: 'prompt-reused', sessionId: 'ses-reused', text: 'new question' }))
    expect(events[0]?.event).toMatchObject({ kind: 'text-delta', text: 'new answer' })
    expect(events.at(-1)?.event).toMatchObject({ kind: 'turn-end', reason: 'completed' })
    expect(events.some(event => event.event.kind === 'text-delta' && event.event.text.includes('old answer'))).toBe(false)
  })

  it('surfaces OpenCode question forms and replies without ending the turn', async () => {
    let repliedBody: unknown
    const baseUrl = await startServer((request, response, body) => {
      if (request.url === '/api/session' && request.method === 'POST') {
        json(response, { data: { id: 'ses-question' } })
        return
      }
      if (request.url === '/api/session/ses-question/prompt') {
        json(response, { data: { id: 'msg-question-user' } })
        return
      }
      if (request.url === '/api/session/active') {
        json(response, { data: { 'ses-question': { type: 'running' } } })
        return
      }
      if (request.url?.startsWith('/api/session/ses-question/message')) {
        json(response, { data: [
          {
            id: 'msg-question-assistant', type: 'assistant', content: [{
              type: 'tool', id: 'call-question-1', name: 'question',
              state: { status: 'running', input: { questions: [{ question: 'Continue?' }] } },
            }],
          },
          { id: 'msg-question-user', type: 'user', text: 'ask before continuing' },
        ] })
        return
      }
      if (request.url === '/api/session/ses-question/form') {
        json(response, { data: [{
          id: 'frm-question-1', sessionID: 'ses-question', title: 'Questions',
          metadata: { kind: 'question' },
          fields: [{
            key: 'q0', title: 'Confirm', description: 'Should I continue?', type: 'string', custom: true,
            options: [{ value: 'Yes', label: 'Yes' }, { value: 'No', label: 'No' }],
          }],
        }] })
        return
      }
      if (request.url === '/api/session/ses-question/form/frm-question-1/reply' && request.method === 'POST') {
        repliedBody = JSON.parse(body)
        response.writeHead(204)
        response.end()
        return
      }
      if (request.url === '/api/session/ses-question') {
        json(response, { data: { id: 'ses-question', time: { busy: Date.now() } } })
        return
      }
      json(response, { message: 'not found' }, 404)
    })
    const dir = await workspace()
    const adapter = new OpenCodeAgentAdapter({ baseUrl, username: 'opencode', credential: 'pw', pollIntervalMs: 1, promptTimeoutMs: 5_000 })
    await adapter.createSession({ adapterId: 'opencode', sessionKey: 'question', workspace: { key: 'workspace-1', path: dir } })
    const iterator = adapter.prompt({ promptId: 'prompt-question', sessionId: 'ses-question', text: 'ask me' })[Symbol.asyncIterator]()
    const first = await iterator.next()
    expect(first.value.event).toMatchObject({
      kind: 'interaction-request',
      interactionId: 'frm-question-1',
      title: 'Questions',
      fields: [{
        key: 'q0', title: 'Confirm', type: 'select',
        options: [{ value: 'Yes', label: 'Yes' }, { value: 'No', label: 'No' }],
      }],
    })
    await adapter.replyInteraction?.('ses-question', 'frm-question-1', { q0: 'Yes' })
    expect(repliedBody).toEqual({ answer: { q0: 'Yes' } })
    await iterator.return?.()
  })

  it('checks the report file path and size after successful completion', async () => {
    let prompted = false
    const baseUrl = await startServer((request, response) => {
      if (request.url === '/api/session' && request.method === 'POST') {
        json(response, { data: { id: 'ses-report' } })
        return
      }
      if (request.url === '/api/session/ses-report/prompt') {
        prompted = true
        json(response, { data: { id: 'msg-report' } })
        return
      }
      if (request.url === '/api/session/active') {
        json(response, { data: {} })
        return
      }
      if (request.url?.startsWith('/api/session/ses-report/message')) {
        json(response, { data: [{ id: 'msg-report-a', type: 'assistant', content: [{ type: 'text', text: 'report ready' }] }, { id: 'msg-report', type: 'user', text: 'write report' }] })
        return
      }
      if (request.url === '/api/session/ses-report') {
        json(response, { data: { id: 'ses-report', ...(prompted ? { outcome: 'succeeded' } : {}) } })
        return
      }
      json(response, { message: 'not found' }, 404)
    })
    const dir = await workspace()
    const adapter = new OpenCodeAgentAdapter({ baseUrl, username: 'opencode', credential: 'pw', pollIntervalMs: 1 })
    await adapter.createSession({
      adapterId: 'opencode',
      sessionKey: 'topic-report',
      workspace: { key: 'workspace-1', path: dir },
    })
    const reportPath = join(dir, 'report.md')
    await writeFile(reportPath, '# report\n', 'utf8')
    const okEvents = await collect(adapter.prompt({
      promptId: 'prompt-report',
      sessionId: 'ses-report',
      text: 'write report',
      metadata: { reportPath },
    }))
    expect(okEvents.at(-1)?.event).toMatchObject({ kind: 'turn-end', reason: 'completed' })

    const missingPath = join(dir, 'missing.md')
    const missingEvents = await collect(adapter.prompt({
      promptId: 'prompt-missing',
      sessionId: 'ses-report',
      text: 'write missing report',
      metadata: { reportPath: missingPath },
    }))
    expect(missingEvents.map(event => event.event.kind)).toEqual(['text-delta', 'error', 'turn-end'])
    expect(missingEvents[1]?.event).toMatchObject({
      kind: 'error',
      error: { code: 'report_missing' },
    })
  })

  it('maps unauthorized and unreachable errors to stable codes', async () => {
    const baseUrl = await startServer((_request, response) => {
      json(response, { message: 'auth required' }, 401)
    })
    const client = new OpenCodeClient({ baseUrl, username: 'opencode', credential: 'bad' })
    await expect(client.info()).rejects.toMatchObject({ code: 'unauthorized' })
    const adapter = new OpenCodeAgentAdapter({ baseUrl, username: 'opencode', credential: 'bad' })
    expect(await adapter.health()).toMatchObject({ ok: false })
    await expect(client.getSession('missing')).rejects.toBeInstanceOf(OpenCodeError)
  })
})
