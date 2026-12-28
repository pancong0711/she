import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FileCredentialStore } from '@she/credential-store'
import { MODEL_PROXY_PROTOCOL_ADAPTATIONS } from '@she/protocol'
import { HostModelProxy, ModelProxyCapabilityManager } from '../src/index.js'
import {
  mapOpenAiResponsesPathToChat,
  translateOpenAiResponsesRequestToChat,
  type ToolNameIdentity,
} from '../src/protocols/openai-responses-chat/request.js'
import {
  createChatToResponsesResponseTransform,
  translateOpenAiChatResponseToResponses,
} from '../src/protocols/openai-responses-chat/response.js'
import { selectModelProxyProtocolAdapter } from '../src/protocols/registry.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

async function chatUpstream(handler: (request: IncomingMessage, body: Record<string, unknown>, response: ServerResponse) => void): Promise<{
  url: string
  seenPaths: string[]
  seenBodies: Array<Record<string, unknown>>
  close: () => Promise<void>
}> {
  const seenPaths: string[] = []
  const seenBodies: Array<Record<string, unknown>> = []
  const server = createServer(async (request, response) => {
    seenPaths.push(new URL(request.url ?? '/', 'http://upstream.invalid').pathname)
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    const raw = Buffer.concat(chunks).toString('utf8')
    const body = raw === '' ? {} : JSON.parse(raw) as Record<string, unknown>
    seenBodies.push(body)
    handler(request, body, response)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('upstream did not bind')
  return {
    url: `http://127.0.0.1:${String(address.port)}`,
    seenPaths,
    seenBodies,
    close: () => new Promise<void>((resolve, reject) => server.close(error => error === undefined ? resolve() : reject(error))),
  }
}

function sseEvents(text: string): Array<Record<string, unknown>> {
  return text
    .split('\n\n')
    .map(block => block.split('\n').find(line => line.startsWith('data:'))?.slice(5).trim())
    .filter((data): data is string => data !== undefined && data !== '')
    .map(data => JSON.parse(data) as Record<string, unknown>)
}

function writeSse(response: ServerResponse, payload: unknown): void {
  response.write(`data: ${JSON.stringify(payload)}\n\n`)
}

async function transformChatResponse(
  input: string,
  options: {
    readonly requestStream?: boolean
    readonly upstreamIsSse?: boolean
    readonly toolNames?: ReadonlyMap<string, ToolNameIdentity>
  } = {},
): Promise<{ readonly text: string; readonly events: Array<Record<string, unknown>> }> {
  const transform = createChatToResponsesResponseTransform({
    requestStream: options.requestStream ?? true,
    upstreamIsSse: options.upstreamIsSse ?? true,
    toolNames: options.toolNames ?? new Map(),
  })
  const chunks: Buffer[] = []
  const completed = new Promise<string>((resolve, reject) => {
    transform.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))))
    transform.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    transform.on('error', reject)
  })
  transform.end(input)
  const text = await completed
  return { text, events: sseEvents(text) }
}

describe('OpenAI Responses -> Chat protocol adapter', () => {
  it('implements every adaptation direction declared by the shared protocol policy', () => {
    for (const adaptation of MODEL_PROXY_PROTOCOL_ADAPTATIONS) {
      expect(selectModelProxyProtocolAdapter(adaptation.clientProtocol, [adaptation.upstreamProtocol])).toMatchObject({
        clientProtocol: adaptation.clientProtocol,
        upstreamProtocol: adaptation.upstreamProtocol,
      })
    }
  })

  it('keeps upstream base paths when mapping /responses to /chat/completions', () => {
    expect(mapOpenAiResponsesPathToChat('/compatible-mode/v1/responses')).toBe('/compatible-mode/v1/chat/completions')
    expect(mapOpenAiResponsesPathToChat('/responses')).toBe('/chat/completions')
    expect(mapOpenAiResponsesPathToChat('/v1/chat/completions')).toBe('/v1/chat/completions')
  })

  it('translates Responses input, tools, namespaces and unsupported fields to Chat', () => {
    const translated = translateOpenAiResponsesRequestToChat({
      model: 'MiniMax/minimax-m4',
      instructions: 'Be concise.',
      input: [
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'run the tool' }] },
        { type: 'function_call', call_id: 'call_1', namespace: 'mcp__she_team', name: 'team_context', arguments: '{}' },
        { type: 'function_call_output', call_id: 'call_1', output: '{"ok":true}' },
      ],
      tools: [
        { type: 'function', name: 'plain_tool', description: 'Plain', parameters: { type: 'object' }, strict: true },
        {
          type: 'namespace',
          name: 'mcp__she_team',
          tools: [{ type: 'function', name: 'team_context', description: 'Team', parameters: { type: 'object' } }],
        },
      ],
      tool_choice: { type: 'function', namespace: 'mcp__she_team', name: 'team_context' },
      max_output_tokens: 2048,
      stream: true,
      store: false,
      include: ['reasoning.encrypted_content'],
      reasoning: { effort: 'medium' },
      text: { format: { type: 'json_schema', name: 'answer', schema: { type: 'object' }, strict: true } },
    })

    expect(translated.stream).toBe(true)
    expect(translated.body).toMatchObject({
      model: 'MiniMax/minimax-m4',
      stream: true,
      max_tokens: 2048,
      reasoning_effort: 'medium',
      tool_choice: { type: 'function', function: { name: 'mcp__she_team__team_context' } },
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'answer', schema: { type: 'object' }, strict: true },
      },
    })
    expect(translated.body).not.toHaveProperty('store')
    expect(translated.body).not.toHaveProperty('include')
    expect(translated.body).not.toHaveProperty('max_output_tokens')
    expect(translated.body.messages).toEqual([
      { role: 'system', content: 'Be concise.' },
      { role: 'user', content: 'run the tool' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'mcp__she_team__team_context', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'call_1', content: '{"ok":true}' },
    ])
    expect((translated.body.tools as Array<Record<string, unknown>>).map(tool => (tool.function as Record<string, unknown>).name))
      .toEqual(['plain_tool', 'mcp__she_team__team_context'])
    expect(translated.toolNames.get('mcp__she_team__team_context')).toEqual({
      name: 'team_context',
      namespace: 'mcp__she_team',
    })
  })

  it('merges adjacent system and developer messages without crossing conversation turns', () => {
    const translated = translateOpenAiResponsesRequestToChat({
      model: 'chat-model',
      instructions: 'Base instructions.',
      input: [
        { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'Developer one.' }] },
        { role: 'developer', content: 'Developer two.' },
        { type: 'message', role: 'user', content: 'Hello' },
        { role: 'system', content: 'Late system.' },
        { role: 'developer', content: 'Late developer.' },
      ],
    })
    expect(translated.body.messages).toEqual([
      { role: 'system', content: 'Base instructions.\n\nDeveloper one.\n\nDeveloper two.' },
      { role: 'user', content: 'Hello' },
      { role: 'system', content: 'Late system.\n\nLate developer.' },
    ])

    const withoutInstructions = translateOpenAiResponsesRequestToChat({
      model: 'chat-model',
      input: [
        { role: 'developer', content: 'One' },
        { role: 'developer', content: 'Two' },
      ],
    })
    expect(withoutInstructions.body.messages).toEqual([
      { role: 'system', content: 'One\n\nTwo' },
    ])
  })

  it('maps Chat finish_reason to Responses terminal status', () => {
    const makeChat = (finishReason?: string): Record<string, unknown> => ({
      id: 'chatcmpl-finish',
      object: 'chat.completion',
      model: 'chat-model',
      choices: [{
        index: 0,
        ...(finishReason === undefined ? {} : { finish_reason: finishReason }),
        message: { role: 'assistant', content: 'partial answer' },
      }],
    })

    for (const finishReason of ['stop', 'tool_calls', 'function_call', undefined]) {
      const response = translateOpenAiChatResponseToResponses(
        makeChat(finishReason),
        new Map(),
        'chat-model',
      )
      expect(response).toMatchObject({ status: 'completed' })
      expect(response).not.toHaveProperty('incomplete_details')
      expect(response).not.toHaveProperty('error')
    }

    const length = translateOpenAiChatResponseToResponses(makeChat('length'), new Map(), 'chat-model')
    expect(length).toMatchObject({
      status: 'incomplete',
      incomplete_details: { reason: 'max_output_tokens' },
      output: [expect.objectContaining({
        type: 'message',
        content: [{ type: 'output_text', text: 'partial answer', annotations: [] }],
      })],
    })

    const filtered = translateOpenAiChatResponseToResponses(makeChat('content_filter'), new Map(), 'chat-model')
    expect(filtered).toMatchObject({
      status: 'failed',
      error: { code: 'content_filter' },
    })

    const unknown = translateOpenAiChatResponseToResponses(makeChat('safety_hold'), new Map(), 'chat-model')
    expect(unknown).toMatchObject({
      status: 'failed',
      error: { code: 'upstream_finish_reason' },
    })
  })

  it('streams response.incomplete with accumulated output when upstream ends with length', async () => {
    const chunk = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`
    const { events } = await transformChatResponse([
      chunk({
        id: 'chatcmpl-length',
        model: 'chat-model',
        choices: [{ index: 0, delta: { content: 'partial' }, finish_reason: null }],
      }),
      chunk({
        id: 'chatcmpl-length',
        model: 'chat-model',
        choices: [{ index: 0, delta: {}, finish_reason: 'length' }],
      }),
      'data: [DONE]\n\n',
    ].join(''))
    expect(events.some(event => event.type === 'response.output_text.done')).toBe(true)
    expect(events.some(event => event.type === 'response.completed')).toBe(false)
    expect(events.at(-1)).toMatchObject({
      type: 'response.incomplete',
      response: {
        status: 'incomplete',
        incomplete_details: { reason: 'max_output_tokens' },
        output: [expect.objectContaining({
          type: 'message',
          content: [{ type: 'output_text', text: 'partial', annotations: [] }],
        })],
      },
    })
  })

  it('streams response.failed when upstream ends with content_filter or an unknown reason', async () => {
    const chunk = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`
    for (const [finishReason, code] of [['content_filter', 'content_filter'], ['mystery', 'upstream_finish_reason']] as const) {
      const { events } = await transformChatResponse([
        chunk({
          id: 'chatcmpl-filter',
          model: 'chat-model',
          choices: [{ index: 0, delta: { content: 'blocked' }, finish_reason: null }],
        }),
        chunk({
          id: 'chatcmpl-filter',
          model: 'chat-model',
          choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
        }),
        'data: [DONE]\n\n',
      ].join(''))
      expect(events.some(event => event.type === 'response.completed')).toBe(false)
      expect(events.at(-1)).toMatchObject({
        type: 'response.failed',
        response: {
          status: 'failed',
          error: { code },
        },
      })
    }
  })

  it('translates legacy non-streaming function_call into a Responses function_call item', () => {
    const response = translateOpenAiChatResponseToResponses({
      id: 'chatcmpl-legacy',
      model: 'legacy-model',
      choices: [{
        index: 0,
        finish_reason: 'function_call',
        message: {
          role: 'assistant',
          content: null,
          function_call: { name: 'mcp__she_team__team_context', arguments: '{"q":"x"}' },
        },
      }],
    }, new Map([['mcp__she_team__team_context', { name: 'team_context', namespace: 'mcp__she_team' }]]), 'legacy-model')
    expect(response).toMatchObject({
      status: 'completed',
      output: [expect.objectContaining({
        type: 'function_call',
        status: 'completed',
        call_id: expect.stringMatching(/^call_generated_\d+$/),
        namespace: 'mcp__she_team',
        name: 'team_context',
        arguments: '{"q":"x"}',
      })],
    })
  })

  it('streams legacy delta.function_call with a generated call id and restored namespace', async () => {
    const chunk = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`
    const toolNames = new Map<string, ToolNameIdentity>([[
      'mcp__she_team__team_context',
      { name: 'team_context', namespace: 'mcp__she_team' },
    ]])
    const { events } = await transformChatResponse([
      chunk({
        id: 'chatcmpl-legacy-stream',
        model: 'legacy-model',
        choices: [{
          index: 0,
          delta: { function_call: { name: 'mcp__she_team__team_context', arguments: '{"q":' } },
          finish_reason: null,
        }],
      }),
      chunk({
        id: 'chatcmpl-legacy-stream',
        model: 'legacy-model',
        choices: [{
          index: 0,
          delta: { function_call: { arguments: '"x"}' } },
          finish_reason: 'function_call',
        }],
      }),
      'data: [DONE]\n\n',
    ].join(''), { toolNames })
    const added = events.find(event => event.type === 'response.output_item.added'
      && (event.item as Record<string, unknown>).type === 'function_call')
    expect(added?.item).toMatchObject({
      type: 'function_call',
      call_id: expect.stringMatching(/^call_generated_\d+$/),
      namespace: 'mcp__she_team',
      name: 'team_context',
    })
    expect(events.filter(event => event.type === 'response.function_call_arguments.delta').map(event => event.delta).join(''))
      .toBe('{"q":"x"}')
    const completed = events.find(event => event.type === 'response.completed')
    expect(completed?.response).toMatchObject({
      status: 'completed',
      output: [expect.objectContaining({
        type: 'function_call',
        call_id: expect.stringMatching(/^call_generated_\d+$/),
        namespace: 'mcp__she_team',
        name: 'team_context',
        arguments: '{"q":"x"}',
      })],
    })
  })

  it('translates a complete Chat completion and restores namespaced tool identities', () => {
    const toolNames = new Map([[
      'mcp__she_team__team_context',
      { name: 'team_context', namespace: 'mcp__she_team' },
    ]])
    const response = translateOpenAiChatResponseToResponses({
      id: 'chatcmpl-1',
      object: 'chat.completion',
      created: 1_700_000_000,
      model: 'MiniMax/minimax-m4',
      choices: [{
        index: 0,
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: 'checking',
          tool_calls: [{
            id: 'call_1',
            type: 'function',
            function: { name: 'mcp__she_team__team_context', arguments: '{"q":"x"}' },
          }],
        },
      }],
      usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
    }, toolNames, 'MiniMax/minimax-m4')

    expect(response).toMatchObject({
      object: 'response',
      status: 'completed',
      model: 'MiniMax/minimax-m4',
      usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 },
    })
    expect(response.output).toEqual([
      {
        id: expect.any(String),
        type: 'message',
        status: 'completed',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'checking', annotations: [] }],
      },
      {
        id: expect.any(String),
        type: 'function_call',
        status: 'completed',
        call_id: 'call_1',
        namespace: 'mcp__she_team',
        name: 'team_context',
        arguments: '{"q":"x"}',
      },
    ])
  })

  it('streams Responses events from a Chat-only Aliyun-compatible upstream', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-adapter-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const credentials = new FileCredentialStore(root)
    await credentials.set({ id: 'aliyun-main', provider: 'aliyun', secret: 'sk-aliyun' })
    const upstream = await chatUpstream((_request, _body, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream', 'set-cookie': 'must-not-leak' })
      writeSse(response, {
        id: 'chatcmpl-stream-1',
        object: 'chat.completion.chunk',
        created: 1_700_000_000,
        model: 'MiniMax/minimax-m4',
        choices: [{ index: 0, delta: { role: 'assistant', content: 'hello ' }, finish_reason: null }],
      })
      // Split one SSE frame across two writes to exercise line buffering.
      const second = `data: ${JSON.stringify({
        id: 'chatcmpl-stream-1',
        model: 'MiniMax/minimax-m4',
        choices: [{ index: 0, delta: { content: 'world' }, finish_reason: null }],
      })}\n\n`
      response.write(second.slice(0, 18))
      response.write(second.slice(18))
      writeSse(response, {
        id: 'chatcmpl-stream-1',
        model: 'MiniMax/minimax-m4',
        choices: [{
          index: 0,
          delta: {
            tool_calls: [{
              index: 0,
              id: 'call_1',
              type: 'function',
              function: { name: 'mcp__she_team__team_context', arguments: '{"q":' },
            }],
          },
          finish_reason: null,
        }],
      })
      writeSse(response, {
        id: 'chatcmpl-stream-1',
        model: 'MiniMax/minimax-m4',
        choices: [{
          index: 0,
          delta: { tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] },
          finish_reason: 'tool_calls',
        }],
      })
      writeSse(response, {
        id: 'chatcmpl-stream-1',
        model: 'MiniMax/minimax-m4',
        choices: [],
        usage: { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 },
      })
      response.end('data: [DONE]\n\n')
    })
    cleanup.push(upstream.close)

    const manager = new ModelProxyCapabilityManager()
    const proxy = new HostModelProxy({ manager, credentials, host: '127.0.0.1' })
    await proxy.start()
    cleanup.push(() => proxy.close())
    const capability = manager.issue({
      sandboxName: 'sbx-codex-aliyun',
      provider: 'aliyun',
      credentialId: 'aliyun-main',
      upstreamBaseUrl: `${upstream.url}/compatible-mode/v1`,
      allowedModels: ['MiniMax/minimax-m4'],
      apiProtocols: ['openai-chat'],
    })

    const response = await fetch(`${proxy.url}/compatible-mode/v1/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${capability.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'MiniMax/minimax-m4',
        instructions: 'You are Codex.',
        input: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'hello' }] }],
        tools: [{
          type: 'namespace',
          name: 'mcp__she_team',
          tools: [{ type: 'function', name: 'team_context', description: 'Team context', parameters: { type: 'object' }, strict: true }],
        }],
        max_output_tokens: 1024,
        reasoning: { effort: 'high' },
        store: false,
        stream: true,
      }),
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(upstream.seenPaths).toEqual(['/compatible-mode/v1/chat/completions'])
    expect(upstream.seenBodies[0]).toMatchObject({
      model: 'MiniMax/minimax-m4',
      stream: true,
      max_tokens: 1024,
      messages: [
        { role: 'system', content: 'You are Codex.\n\nhello' },
      ],
      tools: [{
        type: 'function',
        function: { name: 'mcp__she_team__team_context', description: 'Team context' },
      }],
    })
    expect(upstream.seenBodies[0]).not.toHaveProperty('store')
    expect(upstream.seenBodies[0]).not.toHaveProperty('reasoning_effort')
    expect(((upstream.seenBodies[0]!.tools as Array<{ function: Record<string, unknown> }>)[0]!).function)
      .not.toHaveProperty('strict')

    const events = sseEvents(await response.text())
    expect(events[0]).toMatchObject({ type: 'response.created' })
    expect(events.filter(event => event.type === 'response.output_text.delta').map(event => event.delta))
      .toEqual(['hello ', 'world'])
    const addedTool = events.find(event => event.type === 'response.output_item.added'
      && (event.item as Record<string, unknown>).type === 'function_call')
    expect(addedTool?.item).toMatchObject({
      type: 'function_call',
      call_id: 'call_1',
      namespace: 'mcp__she_team',
      name: 'team_context',
    })
    expect(events.filter(event => event.type === 'response.function_call_arguments.delta').map(event => event.delta).join(''))
      .toBe('{"q":"x"}')
    const completed = events.find(event => event.type === 'response.completed')
    expect(completed?.response).toMatchObject({
      status: 'completed',
      model: 'MiniMax/minimax-m4',
      usage: { input_tokens: 11, output_tokens: 4, total_tokens: 15 },
    })
    expect((completed?.response as { output: Array<Record<string, unknown>> }).output).toHaveLength(2)
    expect(manager.get(capability.capability.id)).toMatchObject({
      promptTokens: 11,
      completionTokens: 4,
      totalTokens: 15,
    })
  })

  it('translates a non-streaming Chat JSON response back to Responses JSON', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-adapter-json-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const credentials = new FileCredentialStore(root)
    await credentials.set({ id: 'deepseek-main', provider: 'deepseek', secret: 'sk-deepseek' })
    const upstream = await chatUpstream((_request, _body, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        id: 'chatcmpl-json-1',
        object: 'chat.completion',
        created: 1_700_000_001,
        model: 'deepseek-chat',
        choices: [{
          index: 0,
          finish_reason: 'stop',
          message: { role: 'assistant', content: 'translated' },
        }],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
      }))
    })
    cleanup.push(upstream.close)

    const manager = new ModelProxyCapabilityManager()
    const proxy = new HostModelProxy({ manager, credentials, host: '127.0.0.1' })
    await proxy.start()
    cleanup.push(() => proxy.close())
    const capability = manager.issue({
      sandboxName: 'sbx-codex-deepseek',
      provider: 'deepseek',
      credentialId: 'deepseek-main',
      upstreamBaseUrl: `${upstream.url}/v1`,
      allowedModels: ['deepseek-chat'],
      apiProtocols: ['openai-chat'],
    })

    const response = await fetch(`${proxy.url}/v1/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${capability.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek-chat', input: 'hello', stream: false }),
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(upstream.seenPaths).toEqual(['/v1/chat/completions'])
    const payload = await response.json() as Record<string, unknown>
    expect(payload).toMatchObject({
      object: 'response',
      status: 'completed',
      output: [{
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'translated', annotations: [] }],
      }],
      usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 },
    })
  })

  it('keeps native Responses routes on byte-for-byte passthrough', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-model-proxy-adapter-native-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const credentials = new FileCredentialStore(root)
    await credentials.set({ id: 'openai-main', provider: 'openai', secret: 'sk-openai' })
    const upstream = await chatUpstream((_request, _body, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ id: 'resp_native', object: 'response', status: 'completed', output: [] }))
    })
    cleanup.push(upstream.close)

    const manager = new ModelProxyCapabilityManager()
    const proxy = new HostModelProxy({ manager, credentials, host: '127.0.0.1' })
    await proxy.start()
    cleanup.push(() => proxy.close())
    const capability = manager.issue({
      sandboxName: 'sbx-codex-native',
      provider: 'openai',
      credentialId: 'openai-main',
      upstreamBaseUrl: `${upstream.url}/v1`,
      allowedModels: ['gpt-test'],
      apiProtocols: ['openai-chat', 'openai-responses'],
    })

    const response = await fetch(`${proxy.url}/v1/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${capability.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-test', input: 'hello' }),
    })
    expect(response.status).toBe(200)
    expect(upstream.seenPaths).toEqual(['/v1/responses'])
    expect(upstream.seenBodies[0]).toEqual({ model: 'gpt-test', input: 'hello' })
  })
})
