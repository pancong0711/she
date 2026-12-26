#!/usr/bin/env node
/**
 * Real-Docker smoke for the SHE runtime-sidecar images.
 *
 * Each available image is started on its production entrypoint, then checked
 * through she-agent-runtime.v1 health + session create/dispose. Missing images
 * are skipped unless SHE_E2E_REQUIRE_ALL=1.
 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { RUNTIME_WORKER_REGISTRY } from '../apps/companion/runtime-worker-registry.mjs'

const execFileAsync = promisify(execFile)
const keep = process.env.SHE_E2E_KEEP === '1'
const requireAll = process.env.SHE_E2E_REQUIRE_ALL === '1'
const promptProbe = process.env.SHE_E2E_PROMPT === '1'
const restartProbe = process.env.SHE_E2E_RESTART === '1'
const runtimeFilter = new Set((process.env.SHE_E2E_RUNTIME ?? '').split(',').map(item => item.trim()).filter(item => item !== ''))
const concurrencyProbeEnabled = process.env.SHE_E2E_CONCURRENCY === '1'
const dshModesProbe = process.env.SHE_E2E_DSH_MODES === '1'
const NATIVE_TOOL_SCHEMA_MARKER = '[SHE_E2E_SCHEMA_PROBE]'
const results = []

const staticRuntimes = [
  {
    id: 'qoder',
    image: process.env.SHE_QODER_WORKER_IMAGE?.trim() || 'she-qoder-worker:0.1.0',
    port: 4100,
    command: ['she-qoder-bridge'],
    // Qoder authenticates with a sandbox-native account. The credential-free
    // nightly still verifies image startup, protocol, session lifecycle and
    // launcher/UID invariants, but only runs a real prompt when explicitly
    // enabled in an environment that has provisioned Qoder login state.
    authGatedPrompt: true,
    supportsRestart: false,
  },
  {
    id: 'opencode',
    image: process.env.SHE_OPENCODE_WORKER_IMAGE?.trim() || 'she-opencode-worker:0.1.0',
    port: 4101,
    command: ['she-opencode-start'],
    sidecarCommand: 'node /opt/she/opencode/opencode-sidecar.mjs',
    mockKind: 'opencode',
    mockModel: { providerId: 'she-proxy', modelId: 'mock-model' },
  },
]
const registryRuntimes = RUNTIME_WORKER_REGISTRY.map(entry => ({
  id: entry.runtimeId,
  image: process.env[entry.imageEnvVar]?.trim() || entry.image,
  port: entry.port,
  command: entry.command,
  sidecarCommand: entry.sidecarCommand,
  mockKind: entry.mockKind,
  ...(entry.mockModel === undefined ? {} : { mockModel: entry.mockModel }),
  ...(entry.skipTeamToolProbe === true ? { skipTeamToolProbe: true } : {}),
  ...(entry.skipConcurrencyProbe === true ? { skipConcurrencyProbe: true } : {}),
  ...(entry.nativeToolSchema === undefined ? {} : { nativeToolSchema: entry.nativeToolSchema }),
}))
const RUNTIMES = [...staticRuntimes, ...registryRuntimes]

async function run(command, args, timeout = 120_000) {
  try {
    return await execFileAsync(command, args, { timeout, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' })
  } catch (error) {
    const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : ''
    const stdout = typeof error?.stdout === 'string' ? error.stdout.trim() : ''
    throw new Error(`${command} ${args.join(' ')} failed${stderr === '' ? '' : `: ${stderr.slice(-4000)}`}${stdout === '' ? '' : `\n${stdout.slice(-4000)}`}`)
  }
}

const docker = (args, timeout) => run('docker', args, timeout)

async function imageAvailable(image) {
  try { await docker(['image', 'inspect', image], 15_000); return true } catch { return false }
}

async function publishedPort(name, containerPort) {
  const output = (await docker(['port', name, `${containerPort}/tcp`])).stdout.trim()
  const match = /:([0-9]+)$/.exec(output)
  return match === null ? undefined : Number(match[1])
}

async function waitFor(predicate, label, attempts = 160) {
  let last
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      last = await predicate()
      if (last !== undefined && last !== false) return last
    } catch { /* retry */ }
    await new Promise(resolvePromise => setTimeout(resolvePromise, 250))
  }
  throw new Error(`${label} did not become ready: ${String(last)}`)
}

async function ndjsonRequest(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { accept: 'application/x-ndjson', 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180_000),
  })
  if (!response.ok || response.body === null) {
    throw new Error(`POST ${url} -> ${String(response.status)} ${await response.text().catch(() => '')}`)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const lines = []
  while (true) {
    const read = await reader.read()
    if (read.done) break
    buffer += decoder.decode(read.value, { stream: true })
    while (true) {
      const newline = buffer.indexOf('\n')
      if (newline < 0) break
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (line !== '') lines.push(JSON.parse(line))
    }
  }
  const tail = buffer.trim()
  if (tail !== '') lines.push(JSON.parse(tail))
  return lines
}

async function jsonRequest(url, init = {}) {
  const response = await fetch(url, {
    ...init,
    headers: { accept: 'application/json', ...(init.body === undefined ? {} : { 'content-type': 'application/json' }), ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(10_000),
  })
  const body = await response.json().catch(() => undefined)
  if (!response.ok || body?.ok !== true) {
    throw new Error(`${init.method ?? 'GET'} ${url} -> ${String(response.status)} ${JSON.stringify(body)}`)
  }
  return body.value
}

function mockProviderScript() {
  return [
    "import { createServer } from 'node:http'",
    "import { appendFileSync } from 'node:fs'",
    "createServer(async (request, response) => {",
    "  let body = ''",
    "  for await (const chunk of request) body += String(chunk)",
    "  if (request.method === 'GET') {",
    "    response.writeHead(200, { 'content-type': 'application/json' })",
    "    response.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model', object: 'model' }] }))",
    "    return",
    "  }",
    "  let payload = {}",
    "  try { payload = JSON.parse(body) } catch {}",
    "  const messages = Array.isArray(payload.messages) ? payload.messages : Array.isArray(payload.input) ? payload.input : []",
    "  const serializedMessages = JSON.stringify(messages)",
    "  const promptText = message => {",
    "    const content = message?.content",
    "    const raw = typeof content === 'string'",
    "      ? content",
    "      : Array.isArray(content)",
    "        ? content.map(part => (part?.type === 'text' || part?.type === 'input_text' || part?.type === 'output_text') && typeof part.text === 'string' ? part.text : '').join('\\n')",
    "        : ''",
    "    return raw.replace(/<system-reminder>[\\s\\S]*?<\\/system-reminder>/g, '').trim()",
    "  }",
    "  const currentPromptMessage = [...messages].reverse().find(message => message?.role === 'user' && promptText(message) !== '')",
    "  const serializedPrompt = promptText(currentPromptMessage)",
    "  const toolProbe = serializedPrompt.includes('[SHE_E2E_TOOL_PROBE]')",
    "  const slowProbe = serializedPrompt.includes('[SHE_E2E_SLOW_PROBE]')",
    "  const concurrencyProbe = serializedPrompt.includes('[SHE_E2E_CONCURRENCY_PROBE]')",
    "  const sawToolResult = messages.some(message => message?.role === 'tool' || message?.type === 'function_call_output')",
    "  const responseTools = Array.isArray(payload.tools) ? payload.tools : []",
    "  const toolNames = responseTools.flatMap(tool => {",
    "    if (typeof tool?.function?.name === 'string') return [tool.function.name]",
    "    if (typeof tool?.name !== 'string') return []",
    "    const nested = Array.isArray(tool.tools)",
    "      ? tool.tools.map(item => typeof item?.name === 'string' ? tool.name + '__' + item.name : null).filter(Boolean)",
    "      : []",
    "    return nested.length > 0 ? [tool.name, ...nested] : [tool.name]",
    "  })",
    "  const isAnthropicRequest = typeof request.url === 'string' && request.url.includes('/v1/messages')",
    "  const anthropicToolResultCount = messages.reduce((count, message) => count + (message?.role === 'user' && Array.isArray(message.content) ? message.content.filter(part => part?.type === 'tool_result').length : 0), 0)",
    "  const teamToolName = toolNames.find(name => String(name).includes('team_context'))",
    "  const toolSearchName = toolNames.find(name => name === 'tool_search')",
    "  const toolCallBridgeName = toolNames.find(name => name === 'tool_call')",
    "  const runCodeName = toolNames.find(name => name === 'run_code')",
    "  const ptcTeamToolName = /(mcp__she_team__team_context)/.exec(serializedMessages)?.[1]",
    "  const classifierToolName = toolNames.find(name => name === 'respond_in_schema')",
    "  const toolResults = messages.filter(message => message?.role === 'tool' || message?.type === 'function_call_output').length",
    "  const isResponsesRequest = typeof request.url === 'string' && request.url.includes('/responses')",
    "  const responseMcpNamespace = responseTools.find(tool => tool?.type === 'namespace' && Array.isArray(tool.tools) && tool.tools.some(item => String(item?.name ?? '').includes('team_context')))",
    "  const responseMcpTool = responseMcpNamespace?.tools?.find(item => String(item?.name ?? '').includes('team_context'))",
    "  appendFileSync('/tmp/she-e2e-mock-requests.jsonl', JSON.stringify({ model: payload.model, stream: payload.stream, url: request.url, toolProbe, sawToolResult, toolNames, toolResults, anthropicToolResultCount, tools: payload.tools, messages }) + '\\n')",
    "  if (isAnthropicRequest) {",
    "    if (typeof request.url === 'string' && request.url.includes('/v1/messages/count_tokens')) {",
    "      response.writeHead(200, { 'content-type': 'application/json' })",
    "      response.end(JSON.stringify({ input_tokens: 10 }))",
    "      return",
    "    }",
    "    if (toolNames.length > 0) {",
    "      if (slowProbe) await new Promise(resolve => setTimeout(resolve, 5000))",
    "      if (concurrencyProbe) await new Promise(resolve => setTimeout(resolve, 2000))",
    "    }",
    "    if (response.destroyed) return",
    "    const anthropicModel = typeof payload.model === 'string' ? payload.model : 'mock-model'",
    "    if (payload.stream !== true) {",
    "      response.writeHead(200, { 'content-type': 'application/json' })",
    "      response.end(JSON.stringify({ id: 'msg_she_e2e', type: 'message', role: 'assistant', model: anthropicModel, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } }))",
    "      return",
    "    }",
    "    let anthropicToolName",
    "    if (toolProbe && anthropicToolResultCount === 0 && toolNames.includes('ToolSearch')) {",
    "      anthropicToolName = 'ToolSearch'",
    "    } else if (toolProbe && anthropicToolResultCount === 1) {",
    "      anthropicToolName = toolNames.find(name => String(name).includes('team_context'))",
    "    }",
    "    const anthropicWrite = (event, data) => response.write('event: ' + event + '\\ndata: ' + JSON.stringify(data) + '\\n\\n')",
    "    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })",
    "    anthropicWrite('message_start', { type: 'message_start', message: { id: 'msg_she_e2e', type: 'message', role: 'assistant', model: anthropicModel, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } })",
    "    if (anthropicToolName !== undefined) {",
    "      const toolInput = anthropicToolName === 'ToolSearch' ? { query: 'team_context', max_results: 5 } : {}",
    "      anthropicWrite('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_she_' + String(anthropicToolResultCount + 1), name: anthropicToolName, input: {} } })",
    "      anthropicWrite('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(toolInput) } })",
    "      anthropicWrite('content_block_stop', { type: 'content_block_stop', index: 0 })",
    "      anthropicWrite('message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 1 } })",
    "    } else {",
    "      anthropicWrite('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })",
    "      anthropicWrite('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: toolProbe && toolNames.length > 0 && anthropicToolResultCount < 2 ? 'missing team_context bridge' : 'ok' } })",
    "      anthropicWrite('content_block_stop', { type: 'content_block_stop', index: 0 })",
    "      anthropicWrite('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } })",
    "    }",
    "    anthropicWrite('message_stop', { type: 'message_stop' })",
    "    response.end()",
    "    return",
    "  }",
    "  if (isResponsesRequest) {",
    "    if (toolNames.length > 0) {",
    "      if (slowProbe) await new Promise(resolve => setTimeout(resolve, 5000))",
    "      if (concurrencyProbe) await new Promise(resolve => setTimeout(resolve, 2000))",
    "    }",
    "    if (response.destroyed) return",
    "    const callMcpTool = toolProbe && !sawToolResult && responseMcpNamespace !== undefined && responseMcpTool !== undefined",
    "    const responseModel = typeof payload.model === 'string' ? payload.model : 'mock-model'",
    "    const writeResponseEvent = (event, data) => response.write('event: ' + event + '\\ndata: ' + JSON.stringify(data) + '\\n\\n')",
    "    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })",
    "    const responseBase = { id: 'resp_she_e2e', object: 'response', created_at: Math.floor(Date.now() / 1000), status: 'in_progress', model: responseModel, output: [] }",
    "    writeResponseEvent('response.created', { type: 'response.created', response: responseBase })",
    "    let doneItem",
    "    if (callMcpTool) {",
    "      const item = { id: 'fc_she_e2e', type: 'function_call', status: 'in_progress', call_id: 'call_she_tool', namespace: responseMcpNamespace.name, name: responseMcpTool.name, arguments: '' }",
    "      writeResponseEvent('response.output_item.added', { type: 'response.output_item.added', output_index: 0, item })",
    "      writeResponseEvent('response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', item_id: item.id, output_index: 0, delta: '{}' })",
    "      writeResponseEvent('response.function_call_arguments.done', { type: 'response.function_call_arguments.done', item_id: item.id, output_index: 0, arguments: '{}' })",
    "      doneItem = { ...item, status: 'completed', arguments: '{}' }",
    "      writeResponseEvent('response.output_item.done', { type: 'response.output_item.done', output_index: 0, item: doneItem })",
    "    } else {",
    "      const text = toolProbe && responseMcpNamespace === undefined ? 'missing team_context bridge' : 'ok'",
    "      const item = { id: 'msg_she_e2e', type: 'message', status: 'in_progress', role: 'assistant', content: [] }",
    "      writeResponseEvent('response.output_item.added', { type: 'response.output_item.added', output_index: 0, item })",
    "      writeResponseEvent('response.content_part.added', { type: 'response.content_part.added', item_id: item.id, output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } })",
    "      writeResponseEvent('response.output_text.delta', { type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: text })",
    "      writeResponseEvent('response.output_text.done', { type: 'response.output_text.done', item_id: item.id, output_index: 0, content_index: 0, text })",
    "      writeResponseEvent('response.content_part.done', { type: 'response.content_part.done', item_id: item.id, output_index: 0, content_index: 0, part: { type: 'output_text', text, annotations: [] } })",
    "      doneItem = { id: item.id, type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] }",
    "      writeResponseEvent('response.output_item.done', { type: 'response.output_item.done', output_index: 0, item: doneItem })",
    "    }",
    "    writeResponseEvent('response.completed', { type: 'response.completed', response: { ...responseBase, status: 'completed', output: [doneItem], usage: { input_tokens: 10, output_tokens: 1, total_tokens: 11 } } })",
    "    response.end()",
    "    return",
    "  }",
    "  let selectedToolName",
    "  let selectedToolArguments = '{}'",
    "  if (classifierToolName !== undefined) {",
    "    selectedToolName = classifierToolName",
    "    selectedToolArguments = JSON.stringify({ shouldBlock: false })",
    "  } else if (toolProbe && typeof teamToolName === 'string' && !sawToolResult) {",
    "    selectedToolName = teamToolName",
    "  } else if (toolProbe && runCodeName !== undefined && ptcTeamToolName !== undefined && !sawToolResult) {",
    "    selectedToolName = runCodeName",
    "    selectedToolArguments = JSON.stringify({ code: `return await tools[\"${ptcTeamToolName}\"]({})`, description: 'Bridge team_context via PTC' })",
    "  } else if (toolProbe && toolSearchName !== undefined && toolResults === 0) {",
    "    selectedToolName = toolSearchName",
    "    selectedToolArguments = JSON.stringify({ query: 'team_context', max_results: 5 })",
    "  } else if (toolProbe && toolCallBridgeName !== undefined && toolResults === 1) {",
    "    const firstToolResult = messages.find(message => message?.role === 'tool')",
    "    const resultText = JSON.stringify(firstToolResult)",
    "    const discovered = /(mcp__[A-Za-z0-9_-]*team_context[A-Za-z0-9_-]*)/.exec(resultText)?.[1] ?? 'mcp__she_team__team_context'",
    "    selectedToolName = toolCallBridgeName",
    "    selectedToolArguments = JSON.stringify({ name: discovered, arguments: {} })",
    "  } else if (toolProbe && runCodeName !== undefined && ptcTeamToolName === undefined && toolResults === 1) {",
    "    const firstToolResult = messages.find(message => message?.role === 'tool')",
    "    const resultText = JSON.stringify(firstToolResult)",
    "    const discovered = /(mcp__[A-Za-z0-9_-]*team_context[A-Za-z0-9_-]*)/.exec(resultText)?.[1] ?? 'mcp__she_team__team_context'",
    "    selectedToolName = runCodeName",
    "    selectedToolArguments = JSON.stringify({ code: `return await tools.${discovered}({})`, description: 'Bridge team_context via PTC' })",
    "  }",
    "  const toolCall = selectedToolName !== undefined",
    "  if (payload.stream === true) {",
    "    if (slowProbe) await new Promise(resolve => setTimeout(resolve, 5000))",
    "    if (concurrencyProbe) await new Promise(resolve => setTimeout(resolve, 2000))",
    "    if (response.destroyed) return",
    "    response.writeHead(200, {",
    "      'content-type': 'text/event-stream',",
    "      'cache-control': 'no-cache',",
    "      connection: 'keep-alive',",
    "    })",
    "    const created = Math.floor(Date.now() / 1000)",
    "    const chunk = (delta, finishReason = null) => JSON.stringify({",
    "      id: 'chatcmpl-mock',",
    "      object: 'chat.completion.chunk',",
    "      created,",
    "      model: payload.model ?? 'mock-model',",
    "      choices: [{ index: 0, delta, finish_reason: finishReason }],",
    "    })",
    "    response.write('data: ' + chunk({ role: 'assistant' }) + '\\n\\n')",
    "    if (toolCall) {",
    "      response.write('data: ' + chunk({ tool_calls: [{ index: 0, id: 'call_she_tool', type: 'function', function: { name: selectedToolName, arguments: selectedToolArguments } }] }) + '\\n\\n')",
    "      response.write('data: ' + chunk({}, 'tool_calls') + '\\n\\n')",
    "    } else {",
    "      response.write('data: ' + chunk({ content: toolProbe && toolResults < 1 ? 'missing team_context bridge' : 'ok' }) + '\\n\\n')",
    "      response.write('data: ' + chunk({}, 'stop') + '\\n\\n')",
    "    }",
    "    response.write('data: [DONE]\\n\\n')",
    "    response.end()",
    "    return",
    "  }",
    "  response.writeHead(200, { 'content-type': 'application/json' })",
    "  response.end(JSON.stringify({",
    "    id: 'chatcmpl-mock',",
    "    object: 'chat.completion',",
    "    choices: [toolCall ? { index: 0, message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_she_tool', type: 'function', function: { name: selectedToolName, arguments: selectedToolArguments } }] }, finish_reason: 'tool_calls' } : { index: 0, message: { role: 'assistant', content: toolProbe && toolResults < 1 ? 'missing team_context bridge' : 'ok' }, finish_reason: 'stop' }],",
    "    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },",
    "  }))",
    "}).listen(9999, '127.0.0.1')",
    '',
  ].join('\n')
}

async function configureMockAgent(name, kind) {
  const runtimeToken = `SHE_MODEL_PROXY_API_KEY=she-e2e`
  await docker(['exec', name, 'sh', '-lc', `mkdir -p /home/agent/.qwen /home/agent/.config/opencode /home/agent/.dsh/profiles/acp /home/agent/.kimi-code /home/agent/.minimax /home/agent/.claude /home/agent/.codex
cat > /tmp/she-e2e-mock-provider.mjs <<'JS'
${mockProviderScript()}
JS
nohup node /tmp/she-e2e-mock-provider.mjs >/tmp/she-e2e-mock-provider.log 2>&1 &
`])
  if (kind === 'qwen') {
    await docker(['exec', name, 'sh', '-lc', `cat > /home/agent/.qwen/settings.json <<'JSON'
{
  "security": { "auth": { "selectedType": "openai" } },
  "modelProviders": {
    "openai": [
      { "id": "mock", "name": "Mock", "envKey": "SHE_MODEL_PROXY_API_KEY", "baseUrl": "http://127.0.0.1:9999/v1" }
    ]
  },
  "model": { "name": "mock-model" }
}
JSON
`])
  } else if (kind === 'opencode') {
    await docker(['exec', name, 'sh', '-lc', `cat > /home/agent/.config/opencode/opencode.jsonc <<'JSON'
{
  "$schema": "https://opencode.ai/config.json",
  "model": "she-proxy/mock-model",
  "providers": {
    "she-proxy": {
      "name": "SHE Test Provider",
      "env": ["SHE_MODEL_PROXY_API_KEY"],
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": { "baseURL": "http://127.0.0.1:9999/v1" },
      "models": { "mock-model": { "name": "mock-model" } }
    }
  }
}
JSON
`])
  } else if (kind === 'dsh') {
    await docker(['exec', name, 'sh', '-lc', `cat > /home/agent/.dsh/profiles/acp/cordis.patch.yml <<'YAML'
- id: llm-pi-ai
  config:
    providers:
      she-proxy:
        displayName: SHE Test Provider
        apiKeyEnv: SHE_MODEL_PROXY_API_KEY
        api: openai-completions
        baseURL: http://127.0.0.1:9999/v1
        compat:
          supportsDeveloperRole: false
          maxTokensField: max_tokens
        models:
          - id: mock-model
            name: mock-model
- id: agent-default-model
  config:
    provider: she-proxy
    model: mock-model
YAML
`])
  } else if (kind === 'kimi') {
    await docker(['exec', name, 'sh', '-lc', `cat > /home/agent/.kimi-code/config.toml <<'TOML'
default_model = "she-proxy/mock-model"
[providers.she-proxy]
type = "openai"
base_url = "http://127.0.0.1:9999/v1"
api_key_env = "SHE_MODEL_PROXY_API_KEY"
[models."she-proxy/mock-model"]
provider = "she-proxy"
model = "mock-model"
max_context_size = 128000
TOML
`])
  } else if (kind === 'mcode') {
    await docker(['exec', name, 'sh', '-lc', `cat > /home/agent/.minimax/config.yaml <<'YAML'
logLevel: info
defaultModel: custom_provider:she-model-proxy/mock-model
custom_provider:
  she-model-proxy:
    name: SHE Model Proxy
    kind: custom
    enabled: true
    api: openai-completions
    options:
      apiKey: "\${SHE_MODEL_PROXY_API_KEY}"
      baseURL: http://127.0.0.1:9999/v1
      authMode: api-key
    models:
      mock-model:
        reasoning: true
        thinking_config:
          mode: switchable
          default_value: "true"
YAML
`])
  } else if (kind === 'claude') {
    await docker(['exec', name, 'sh', '-lc', `cat > /home/agent/.claude/settings.json <<'JSON'
{
  "model": "mock-model",
  "availableModels": ["mock-model", "mock-model-2"],
  "env": {
    "ANTHROPIC_BASE_URL": "http://127.0.0.1:9999",
    "ANTHROPIC_AUTH_TOKEN": "she-e2e",
    "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
    "DISABLE_AUTOUPDATER": "1"
  }
}
JSON
`])
  } else if (kind === 'codex') {
    await docker(['exec', name, 'sh', '-lc', `cat > /home/agent/.codex/she-model-catalog.json <<'JSON'
{
  "models": [
    {
      "slug": "mock-model",
      "display_name": "Mock Model",
      "description": "SHE E2E model",
      "visibility": "list",
      "supported_in_api": true,
      "priority": 1,
      "base_instructions": "You are a helpful coding assistant.",
      "default_reasoning_level": "medium",
      "supported_reasoning_levels": [{"effort": "low", "description": ""}, {"effort": "medium", "description": ""}, {"effort": "high", "description": ""}],
      "shell_type": "unified_exec",
      "additional_speed_tiers": [],
      "service_tiers": [],
      "availability_nux": null,
      "upgrade": null,
      "model_messages": null,
      "include_skills_usage_instructions": false,
      "include_plugin_usage_instructions": false,
      "include_apps_usage_instructions": false,
      "default_reasoning_summary": "auto",
      "support_verbosity": false,
      "default_verbosity": null,
      "apply_patch_tool_type": null,
      "web_search_tool_type": "text",
      "truncation_policy": {"mode": "bytes", "limit": 10000},
      "supports_image_detail_original": false,
      "context_window": 128000,
      "max_context_window": 128000,
      "comp_hash": null,
      "effective_context_window_percent": 95,
      "experimental_supported_tools": [],
      "input_modalities": ["text", "image"],
      "supports_search_tool": false,
      "supports_experimental_context": false,
      "use_responses_lite": false,
      "supports_reasoning_effort_updates": true,
      "node_repl_auto_review_required": false,
      "node_repl_disabled": false
    },
    {
      "slug": "mock-model-2",
      "display_name": "Mock Model 2",
      "description": "SHE E2E model",
      "visibility": "list",
      "supported_in_api": true,
      "priority": 2,
      "base_instructions": "You are a helpful coding assistant.",
      "default_reasoning_level": null,
      "supported_reasoning_levels": [],
      "shell_type": "unified_exec",
      "additional_speed_tiers": [],
      "service_tiers": [],
      "availability_nux": null,
      "upgrade": null,
      "model_messages": null,
      "include_skills_usage_instructions": false,
      "include_plugin_usage_instructions": false,
      "include_apps_usage_instructions": false,
      "default_reasoning_summary": "auto",
      "support_verbosity": false,
      "default_verbosity": null,
      "apply_patch_tool_type": null,
      "web_search_tool_type": "text",
      "truncation_policy": {"mode": "bytes", "limit": 10000},
      "supports_image_detail_original": false,
      "context_window": 128000,
      "max_context_window": 128000,
      "comp_hash": null,
      "effective_context_window_percent": 95,
      "experimental_supported_tools": [],
      "input_modalities": ["text", "image"],
      "supports_search_tool": false,
      "supports_experimental_context": false,
      "use_responses_lite": false,
      "supports_reasoning_effort_updates": false,
      "node_repl_auto_review_required": false,
      "node_repl_disabled": false
    }
  ]
}
JSON
cat > /home/agent/.codex/config.toml <<'TOML'
model_provider = "she-proxy"
model = "mock-model"
model_catalog_json = "/home/agent/.codex/she-model-catalog.json"
review_model = "mock-model"

[model_providers.she-proxy]
name = "SHE Test Provider"
base_url = "http://127.0.0.1:9999/v1"
env_key = "SHE_MODEL_PROXY_API_KEY"
wire_api = "responses"

[analytics]
enabled = false
TOML
`])
  }
  return runtimeToken
}

async function startMockRuntime(name, runtime, runtimeToken) {
  const extraEnv = runtime.mockKind === 'codex' ? ' export INITIAL_AGENT_MODE=agent-full-access;' : ''
  await docker(['exec', '-d', name, 'sh', '-lc', `export HOME=/home/agent; export ${runtimeToken};${extraEnv} exec ${runtime.command.join(' ')} >> /tmp/she-sidecar.log 2>&1`])
}

async function mockNativeToolsFor(name, marker) {
  const raw = (await docker(['exec', name, 'sh', '-lc', 'cat /tmp/she-e2e-mock-requests.jsonl'], 30_000)).stdout
  const requests = raw.split('\n').map(line => line.trim()).filter(line => line !== '').map(line => JSON.parse(line))
  const markerRequests = requests.filter(item => JSON.stringify(item.messages ?? []).includes(marker))
  const match = markerRequests.find(item => Array.isArray(item.toolNames) && item.toolNames.length > 0) ?? markerRequests[0]
  if (match === undefined) throw new Error(`mock provider saw no request for ${marker}`)
  const names = Array.isArray(match.toolNames) ? match.toolNames.map(String) : []
  return names.filter(item => !item.startsWith('mcp__')
    && item !== 'list_mcp_resource_templates'
    && item !== 'list_mcp_resources'
    && item !== 'read_mcp_resource')
}

async function mockModelRequestFor(name, marker, expectedModel) {
  const raw = (await docker(['exec', name, 'sh', '-lc', 'cat /tmp/she-e2e-mock-requests.jsonl'], 30_000)).stdout
  const requests = raw.split('\n').map(line => line.trim()).filter(line => line !== '').map(line => JSON.parse(line))
  const match = requests.find(item => item.model === expectedModel && JSON.stringify(item.messages ?? []).includes(marker))
  if (match === undefined) {
    const observed = requests.filter(item => JSON.stringify(item.messages ?? []).includes(marker)).map(item => item.model)
    throw new Error(`mock provider saw no ${expectedModel} request for model switch marker: ${JSON.stringify(observed)}`)
  }
  return String(match.model)
}

async function runModelListSwitchProbe(name, baseUrl, sessionId, runtime) {
  const models = await jsonRequest(`${baseUrl}/v1/models`, { method: 'GET' })
  const ids = Array.isArray(models) ? models.map(model => `${String(model.providerId)}/${String(model.modelId)}`) : []
  for (const expected of ['acp/mock-model', 'acp/mock-model-2']) {
    if (!ids.includes(expected)) throw new Error(`${runtime.id} model listing is missing ${expected}: ${JSON.stringify(ids)}`)
  }
  const marker = `SHE_E2E_MODEL_SWITCH_${randomUUID()}`
  const lines = await ndjsonRequest(`${baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/prompt`, {
    promptId: `${runtime.id}-model-switch-prompt`,
    text: `Reply with OK. ${marker}`,
    model: { providerId: 'acp', modelId: 'mock-model-2' },
  })
  const events = lines.flatMap(line => line.type === 'event' ? [line.event] : [])
  const error = events.find(event => event.kind === 'error')
  if (error !== undefined) throw new Error(`${runtime.id} model switch prompt returned an error: ${JSON.stringify(error)}`)
  const terminal = events.find(event => event.kind === 'turn-end')
  if (terminal?.reason !== 'completed') throw new Error(`${runtime.id} model switch prompt did not complete: ${JSON.stringify(terminal)}`)
  if (!events.some(event => event.kind === 'text-delta' && typeof event.text === 'string' && event.text.trim() !== '')) {
    throw new Error(`${runtime.id} model switch prompt completed without agent text: ${JSON.stringify(events)}`)
  }
  const upstreamModel = await mockModelRequestFor(name, marker, 'mock-model-2')
  return { models: ids, switchedTo: upstreamModel }
}

function assertNativeToolSchema(tools, expected, label) {
  const names = new Set(tools)
  for (const name of expected.absent ?? []) {
    if (names.has(name)) throw new Error(`${label} native tool schema unexpectedly exposed ${name}: ${JSON.stringify(tools)}`)
  }
  for (const name of expected.present ?? []) {
    if (!names.has(name)) throw new Error(`${label} native tool schema is missing ${name}: ${JSON.stringify(tools)}`)
  }
}

function assertDshModeTools(minimalTools, standardTools, label) {
  if (minimalTools.join(',') !== 'bash') {
    throw new Error(`${label} minimal session exposed unexpected native tools: ${JSON.stringify(minimalTools)}`)
  }
  if (!standardTools.includes('read') || !standardTools.includes('write') || standardTools.length <= minimalTools.length) {
    throw new Error(`${label} standard session did not expose the full tool face: ${JSON.stringify(standardTools)}`)
  }
}

async function promptDshModeSession(baseUrl, runtime, sessionId, label, marker) {
  await ndjsonRequest(`${baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/prompt`, {
    promptId: `${runtime.id}-${label}-${randomUUID()}`,
    text: `Reply with OK. ${marker}`,
  })
}

async function deleteDshModeSessions(baseUrl, modes) {
  await jsonRequest(`${baseUrl}/v1/sessions/${encodeURIComponent(modes.minimalSessionId)}`, { method: 'DELETE' })
  await jsonRequest(`${baseUrl}/v1/sessions/${encodeURIComponent(modes.standardSessionId)}`, { method: 'DELETE' })
}

async function runDshModesProbe(name, baseUrl, runtime) {
  const minimalMarker = `DSH_MODE_MINIMAL_${randomUUID()}`
  const standardMarker = `DSH_MODE_STANDARD_${randomUUID()}`
  const createModeSession = async (preset, key) => await jsonRequest(`${baseUrl}/v1/sessions`, {
    method: 'POST',
    body: JSON.stringify({
      sessionKey: `${runtime.id}-${key}-${randomUUID()}`,
      workspace: { key: 'workspace', path: '/workspace' },
      ...(runtime.mockModel === undefined ? {} : { model: runtime.mockModel }),
      agentPreset: preset,
    }),
  })
  const minimal = await createModeSession('minimal', 'mode-minimal')
  const standard = await createModeSession('standard', 'mode-standard')
  if (minimal.agentPreset !== 'minimal') throw new Error(`minimal session reported preset ${String(minimal.agentPreset)}`)
  if (standard.agentPreset !== 'standard') throw new Error(`standard session reported preset ${String(standard.agentPreset)}`)
  await promptDshModeSession(baseUrl, runtime, minimal.sessionId, 'mode-minimal', minimalMarker)
  await promptDshModeSession(baseUrl, runtime, standard.sessionId, 'mode-standard', standardMarker)
  const minimalTools = await mockNativeToolsFor(name, minimalMarker)
  const standardTools = await mockNativeToolsFor(name, standardMarker)
  assertDshModeTools(minimalTools, standardTools, 'pre-restart')
  return {
    minimalSessionId: minimal.sessionId,
    standardSessionId: standard.sessionId,
    minimalTools,
    standardTools,
  }
}

async function runDshModeRecoveryProbe(name, baseUrl, runtime, modes) {
  const minimalMarker = `DSH_MODE_RECOVERY_MINIMAL_${randomUUID()}`
  const standardMarker = `DSH_MODE_RECOVERY_STANDARD_${randomUUID()}`
  const recoveredMinimal = await jsonRequest(`${baseUrl}/v1/sessions/${encodeURIComponent(modes.minimalSessionId)}`, { method: 'GET' })
  const recoveredStandard = await jsonRequest(`${baseUrl}/v1/sessions/${encodeURIComponent(modes.standardSessionId)}`, { method: 'GET' })
  if (recoveredMinimal.agentPreset !== 'minimal') {
    throw new Error(`minimal session lost its preset across restart: ${String(recoveredMinimal.agentPreset)}`)
  }
  if (recoveredStandard.agentPreset !== 'standard') {
    throw new Error(`standard session lost its preset across restart: ${String(recoveredStandard.agentPreset)}`)
  }
  await promptDshModeSession(baseUrl, runtime, modes.minimalSessionId, 'recovery-minimal', minimalMarker)
  await promptDshModeSession(baseUrl, runtime, modes.standardSessionId, 'recovery-standard', standardMarker)
  const minimalTools = await mockNativeToolsFor(name, minimalMarker)
  const standardTools = await mockNativeToolsFor(name, standardMarker)
  assertDshModeTools(minimalTools, standardTools, 'post-restart')
  return { minimalTools, standardTools }
}

async function runCancelProbe(baseUrl, sessionId) {
  const events = []
  const sendCancel = setTimeout(() => {
    void fetch(`${baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'SHE E2E cancel probe' }),
    })
  }, 500)
  try {
    const response = await fetch(`${baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/prompt`, {
      method: 'POST',
      headers: { accept: 'application/x-ndjson', 'content-type': 'application/json' },
      body: JSON.stringify({
        promptId: `${sessionId}-cancel-prompt`,
        text: '[SHE_E2E_SLOW_PROBE] Wait before answering.',
      }),
      signal: AbortSignal.timeout(30_000),
    })
    if (!response.ok || response.body === null) throw new Error(`cancel prompt HTTP ${String(response.status)}`)
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    const handleLine = line => {
      const textLine = line.trim()
      if (textLine === '') return
      const value = JSON.parse(textLine)
      if (value.type === 'event') events.push(value.event)
    }
    while (true) {
      const read = await reader.read()
      if (read.done) break
      buffer += decoder.decode(read.value, { stream: true })
      while (true) {
        const newline = buffer.indexOf('\n')
        if (newline < 0) break
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        handleLine(line)
      }
    }
    if (buffer.trim() !== '') handleLine(buffer)
  } finally {
    clearTimeout(sendCancel)
  }
  const terminal = events.find(event => event.kind === 'turn-end')
  if (terminal?.reason !== 'cancelled') throw new Error(`cancel probe did not end cancelled: ${JSON.stringify(terminal)}`)
  return terminal
}

function approvalOptionId(event) {
  if (Array.isArray(event?.options)) {
    const approved = event.options.find(option =>
      /approve|allow/i.test(String(option?.effect ?? '') + ' ' + String(option?.optionId ?? '') + ' ' + String(option?.label ?? '')))
    return approved?.optionId ?? event.options[0]?.optionId ?? 'allow-once'
  }
  const options = Array.isArray(event?.fields?.[0]?.options) ? event.fields[0].options : []
  const approved = options.find(option => /allow|approve/i.test(String(option?.value ?? '') + ' ' + String(option?.label ?? '')))
  return approved?.value ?? options[0]?.value ?? 'approve_once'
}

function permissionReplyTarget(event) {
  return event?.kind === 'permission-request' ? event.requestId : event?.interactionId
}

async function runPromptProbe(baseUrl, sessionId, text) {
  const startedAt = Date.now()
  const response = await fetch(`${baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/prompt`, {
    method: 'POST',
    headers: { accept: 'application/x-ndjson', 'content-type': 'application/json' },
    body: JSON.stringify({ promptId: `${sessionId}-${String(Date.now())}`, text }),
    signal: AbortSignal.timeout(180_000),
  })
  if (!response.ok || response.body === null) throw new Error(`prompt HTTP ${String(response.status)}`)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const events = []
  const toolRequests = []
  let buffer = ''
  const handleLine = async line => {
    const textLine = line.trim()
    if (textLine === '') return
    const lineValue = JSON.parse(textLine)
    if (lineValue.type === 'event') events.push(lineValue.event)
    if (lineValue.type === 'event'
      && (lineValue.event?.kind === 'interaction-request' || lineValue.event?.kind === 'permission-request')) {
      const optionId = approvalOptionId(lineValue.event)
      const reply = await fetch(`${baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/interactions/${encodeURIComponent(permissionReplyTarget(lineValue.event))}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ answer: { optionId } }),
      })
      if (!reply.ok) throw new Error(`interaction reply HTTP ${String(reply.status)}`)
    }
    if (lineValue.type === 'tool-request') {
      toolRequests.push(lineValue.request.toolName)
      const reply = await fetch(`${baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/tool-requests/${encodeURIComponent(lineValue.request.requestId)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ok: true, result: { teamId: 'team-e2e', tools: ['team_context'] } }),
      })
      if (!reply.ok) throw new Error(`tool reply HTTP ${String(reply.status)}`)
    }
  }
  while (true) {
    const read = await reader.read()
    if (read.done) break
    buffer += decoder.decode(read.value, { stream: true })
    while (true) {
      const newline = buffer.indexOf('\n')
      if (newline < 0) break
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      await handleLine(line)
    }
  }
  if (buffer.trim() !== '') await handleLine(buffer)
  const error = events.find(event => event.kind === 'error')
  if (error !== undefined) throw new Error(`prompt error: ${JSON.stringify(error)}`)
  const terminal = events.find(event => event.kind === 'turn-end')
  if (terminal?.reason !== 'completed') throw new Error(`prompt did not complete: ${JSON.stringify(terminal)}`)
  return { events, toolRequests, terminal, elapsedMs: Date.now() - startedAt }
}

async function createProbeSession(baseUrl, runtimeId, suffix) {
  return await jsonRequest(`${baseUrl}/v1/sessions`, {
    method: 'POST',
    body: JSON.stringify({
      sessionKey: `${runtimeId}-${suffix}`,
      workspace: { key: 'workspace', path: '/workspace' },
    }),
  })
}

async function runConcurrencyProbe(baseUrl, runtimeId) {
  const text = '[SHE_E2E_TOOL_PROBE] [SHE_E2E_CONCURRENCY_PROBE] Call team_context once, then answer OK.'
  const baselineSession = await createProbeSession(baseUrl, runtimeId, 'concurrency-baseline')
  const baseline = await runPromptProbe(baseUrl, baselineSession.sessionId, text)
  if (!baseline.toolRequests.includes('team_context')) throw new Error(`baseline did not bridge team_context: ${JSON.stringify(baseline.toolRequests)}`)
  await jsonRequest(`${baseUrl}/v1/sessions/${encodeURIComponent(baselineSession.sessionId)}`, { method: 'DELETE' })

  const first = await createProbeSession(baseUrl, runtimeId, 'concurrency-a')
  const second = await createProbeSession(baseUrl, runtimeId, 'concurrency-b')
  const startedAt = Date.now()
  const [firstRun, secondRun] = await Promise.all([
    runPromptProbe(baseUrl, first.sessionId, text),
    runPromptProbe(baseUrl, second.sessionId, text),
  ])
  const elapsedMs = Date.now() - startedAt
  if (!firstRun.toolRequests.includes('team_context') || !secondRun.toolRequests.includes('team_context')) {
    throw new Error(`concurrent prompts did not both bridge team_context: ${JSON.stringify([firstRun.toolRequests, secondRun.toolRequests])}`)
  }
  await Promise.all([
    jsonRequest(`${baseUrl}/v1/sessions/${encodeURIComponent(first.sessionId)}`, { method: 'DELETE' }),
    jsonRequest(`${baseUrl}/v1/sessions/${encodeURIComponent(second.sessionId)}`, { method: 'DELETE' }),
  ])
  const ratio = baseline.elapsedMs === 0 ? 0 : elapsedMs / baseline.elapsedMs
  if (ratio > 1.7) {
    throw new Error(`concurrent prompts did not overlap: baseline=${String(baseline.elapsedMs)}ms concurrent=${String(elapsedMs)}ms ratio=${ratio.toFixed(2)}`)
  }
  return { baselineMs: baseline.elapsedMs, concurrentMs: elapsedMs, ratio: Number(ratio.toFixed(2)) }
}

async function runTeamToolProbe(baseUrl, sessionId, label = 'team-tool') {
  const response = await fetch(`${baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/prompt`, {
    method: 'POST',
    headers: { accept: 'application/x-ndjson', 'content-type': 'application/json' },
    body: JSON.stringify({
      promptId: `${sessionId}-team-tool-prompt`,
      text: '[SHE_E2E_TOOL_PROBE] Call the team_context tool exactly once, then answer with the returned team id.',
    }),
    signal: AbortSignal.timeout(180_000),
  })
  if (!response.ok || response.body === null) throw new Error(`team-tool prompt HTTP ${String(response.status)}`)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const events = []
  const toolRequests = []
  let buffer = ''
  const handleLine = async line => {
    const textLine = line.trim()
    if (textLine === '') return
    const lineValue = JSON.parse(textLine)
    if (lineValue.type === 'event') events.push(lineValue.event)
    if (lineValue.type === 'event'
      && (lineValue.event?.kind === 'interaction-request' || lineValue.event?.kind === 'permission-request')) {
      const optionId = approvalOptionId(lineValue.event)
      const reply = await fetch(`${baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/interactions/${encodeURIComponent(permissionReplyTarget(lineValue.event))}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ answer: { optionId } }),
      })
      if (!reply.ok) throw new Error(`interaction reply HTTP ${String(reply.status)}`)
    }
    if (lineValue.type === 'tool-request') {
      toolRequests.push(lineValue.request.toolName)
      const reply = await fetch(`${baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/tool-requests/${encodeURIComponent(lineValue.request.requestId)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ok: true, result: { teamId: 'team-e2e', tools: ['team_context'] } }),
      })
      if (!reply.ok) throw new Error(`team-tool reply HTTP ${String(reply.status)}`)
    }
  }
  while (true) {
    const read = await reader.read()
    if (read.done) break
    buffer += decoder.decode(read.value, { stream: true })
    while (true) {
      const newline = buffer.indexOf('\n')
      if (newline < 0) break
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      await handleLine(line)
    }
  }
  if (buffer.trim() !== '') await handleLine(buffer)
  const error = events.find(event => event.kind === 'error')
  if (error !== undefined) throw new Error(`team-tool prompt error: ${JSON.stringify(error)}`)
  if (!toolRequests.includes('team_context')) throw new Error(`${label}: team_context was not bridged to the host: ${JSON.stringify(toolRequests)}`)
  const terminal = events.find(event => event.kind === 'turn-end')
  if (terminal?.reason !== 'completed') throw new Error(`team-tool prompt did not complete: ${JSON.stringify(terminal)}`)
  return { toolRequests, terminal }
}

async function restartRuntimeSidecar(name, runtime) {
  if (runtime.sidecarCommand === undefined) throw new Error(`${runtime.id} does not define a restarted sidecar command`)
  const target = runtime.sidecarCommand.replace(/^node\s+/, '')
  const pattern = `^node ${target}$`
  await docker(['exec', name, 'sh', '-lc', `pkill -f '${pattern}' || true`])
  await waitFor(async () => {
    try {
      const result = await docker([
        'exec', name, 'sh', '-lc',
        `if pgrep -f '${pattern}' >/dev/null; then echo running; else echo stopped; fi`,
      ], 5_000)
      return result.stdout.trim() === 'stopped' ? true : undefined
    } catch {
      // Container stopped or exec failed; keep waiting until the sidecar is gone.
      return undefined
    }
  }, `${runtime.id} sidecar shutdown`, 80)
  const extraEnv = runtime.mockKind === 'codex' ? 'export INITIAL_AGENT_MODE=agent-full-access; ' : ''
  await docker(['exec', '-d', name, 'sh', '-lc', `export HOME=/home/agent; export SHE_MODEL_PROXY_API_KEY=she-e2e; ${extraEnv}exec ${runtime.sidecarCommand} >> /tmp/she-sidecar.log 2>&1`])
}

async function exercise(runtime) {
  if (!await imageAvailable(runtime.image)) {
    if (requireAll) throw new Error(`required runtime image is missing: ${runtime.image}`)
    return { id: runtime.id, image: runtime.image, status: 'skipped', detail: 'image not present' }
  }
  const name = `she-e2e-runtime-${runtime.id.replace(/[^a-z0-9]+/g, '-')}-${randomUUID().slice(0, 8)}`
  let started = false
  try {
    const promptAvailable = promptProbe && !(runtime.authGatedPrompt === true && process.env.SHE_E2E_QODER_PROMPT !== '1')
    const useMock = promptAvailable && runtime.mockKind !== undefined
    const args = ['run', '-d', '--name', name, '-p', `127.0.0.1::${String(runtime.port)}`]
    if (useMock) args.push('--entrypoint', 'sleep', runtime.image, 'infinity')
    else args.push(runtime.image, ...runtime.command)
    await docker(args)
    started = true
    if (useMock) {
      const runtimeToken = await configureMockAgent(name, runtime.mockKind)
      await startMockRuntime(name, runtime, runtimeToken)
    }
    const port = await waitFor(() => publishedPort(name, runtime.port), `${runtime.id} published port`)
    const baseUrl = `http://127.0.0.1:${String(port)}`
    const health = await waitFor(() => jsonRequest(`${baseUrl}/v1/health`, { method: 'GET' }), `${runtime.id} health`)
    if (health.protocolVersion !== 'she-agent-runtime.v1') throw new Error(`unexpected protocol: ${JSON.stringify(health)}`)
    if (runtime.id === 'qoder') {
      await docker(['exec', name, 'sh', '-lc',
        'test "$(id -u)" = "1000" && test "$(id -un)" = "agent" && command -v qodercn >/dev/null && command -v qoderclicn >/dev/null',
      ], 15_000)
    }
    const capabilities = await jsonRequest(`${baseUrl}/v1/capabilities`, { method: 'GET' })
    if (!capabilities.capabilities.includes('session.create') || !capabilities.capabilities.includes('prompt.stream')) {
      throw new Error(`required capabilities missing: ${JSON.stringify(capabilities)}`)
    }
    const session = await jsonRequest(`${baseUrl}/v1/sessions`, {
      method: 'POST',
      body: JSON.stringify({
        sessionKey: `${runtime.id}-e2e`,
        workspace: { key: 'workspace', path: '/workspace' },
        ...(promptProbe && runtime.mockModel !== undefined ? { model: runtime.mockModel } : {}),
      }),
    })
    if (typeof session.sessionId !== 'string' || session.sessionId === '') throw new Error('session/create returned no sessionId')
    await jsonRequest(`${baseUrl}/v1/sessions/${encodeURIComponent(session.sessionId)}`, { method: 'GET' })
    await jsonRequest(`${baseUrl}/v1/sessions/${encodeURIComponent(session.sessionId)}/resume`, { method: 'POST', body: '{}' })
    let prompted = false
    let concurrency
    let nativeTools
    let modelSwitch
    if (promptAvailable) {
      const lines = await ndjsonRequest(
        `${baseUrl}/v1/sessions/${encodeURIComponent(session.sessionId)}/prompt`,
        {
          promptId: `${runtime.id}-e2e-prompt`,
          text: useMock
            ? `Reply with OK. Do not use tools. ${NATIVE_TOOL_SCHEMA_MARKER}`
            : 'Reply with OK. Do not use tools.',
        },
      )
      const events = lines.flatMap(line => line.type === 'event' ? [line.event] : [])
      const error = events.find(event => event.kind === 'error')
      const terminal = events.find(event => event.kind === 'turn-end')
      if (error !== undefined) throw new Error(`prompt returned error: ${JSON.stringify(error)}`)
      if (terminal?.reason !== 'completed') throw new Error(`prompt did not complete: ${JSON.stringify(terminal)}`)
      if (!events.some(event => event.kind === 'text-delta' && typeof event.text === 'string' && event.text.trim() !== '')) {
        throw new Error(`prompt completed without agent text: ${JSON.stringify(events)}`)
      }
      if (useMock && runtime.nativeToolSchema !== undefined) {
        nativeTools = await mockNativeToolsFor(name, NATIVE_TOOL_SCHEMA_MARKER)
        assertNativeToolSchema(nativeTools, runtime.nativeToolSchema, runtime.id)
      }
      if (useMock && (runtime.mockKind === 'claude' || runtime.mockKind === 'codex')) {
        modelSwitch = await runModelListSwitchProbe(name, baseUrl, session.sessionId, runtime)
      }
      if (runtime.skipTeamToolProbe !== true) await runTeamToolProbe(baseUrl, session.sessionId, 'pre-restart')
      await runCancelProbe(baseUrl, session.sessionId)
      prompted = true
      if (concurrencyProbeEnabled && runtime.skipConcurrencyProbe !== true && (runtime.id === 'qwen-code-0' || runtime.mockKind === 'kimi' || runtime.mockKind === 'mcode' || runtime.mockKind === 'claude' || runtime.mockKind === 'codex')) {
        concurrency = await runConcurrencyProbe(baseUrl, runtime.id)
      }
    }
    const dshModes = promptProbe && dshModesProbe && runtime.mockKind === 'dsh'
      ? await runDshModesProbe(name, baseUrl, runtime)
      : undefined
    let restartResumed = false
    let teamToolBridgedAfterRestart = false
    if (restartProbe && runtime.supportsRestart !== false) {
      await restartRuntimeSidecar(name, runtime)
      await waitFor(() => jsonRequest(`${baseUrl}/v1/health`, { method: 'GET' }), `${runtime.id} sidecar health after restart`)
      await jsonRequest(`${baseUrl}/v1/sessions/${encodeURIComponent(session.sessionId)}/resume`, { method: 'POST', body: '{}' })
      const resumedLines = await ndjsonRequest(
        `${baseUrl}/v1/sessions/${encodeURIComponent(session.sessionId)}/prompt`,
        { promptId: `${runtime.id}-restart-resume-prompt`, text: 'Reply with OK after restart.' },
      )
      const resumedEvents = resumedLines.flatMap(line => line.type === 'event' ? [line.event] : [])
      if (resumedEvents.find(event => event.kind === 'error') !== undefined) throw new Error('resumed prompt returned an error')
      if (resumedEvents.find(event => event.kind === 'turn-end')?.reason !== 'completed') throw new Error('resumed prompt did not complete')
      if (!resumedEvents.some(event => event.kind === 'text-delta' && typeof event.text === 'string' && event.text.trim() !== '')) {
        throw new Error(`resumed prompt completed without agent text: ${JSON.stringify(resumedEvents)}`)
      }
      restartResumed = true

      const postRestartSession = await jsonRequest(`${baseUrl}/v1/sessions`, {
        method: 'POST',
        body: JSON.stringify({
          sessionKey: `${runtime.id}-e2e-after-restart`,
          workspace: { key: 'workspace', path: '/workspace' },
          ...(runtime.mockModel === undefined ? {} : { model: runtime.mockModel }),
        }),
      })
      if (runtime.skipTeamToolProbe !== true) {
        // Qwen 0.29.5 ACP connects MCP servers asynchronously after session/new.
        // Mirror the initial-session flow with one warmup turn before probing
        // Team MCP so the post-restart probe does not race MCP discovery.
        const warmupLines = await ndjsonRequest(
          `${baseUrl}/v1/sessions/${encodeURIComponent(postRestartSession.sessionId)}/prompt`,
          { promptId: `${runtime.id}-e2e-after-restart-warmup`, text: 'Reply with OK. Do not use tools.' },
        )
        const warmupEvents = warmupLines.flatMap(line => line.type === 'event' ? [line.event] : [])
        if (warmupEvents.find(event => event.kind === 'error') !== undefined) throw new Error('post-restart warmup prompt returned an error')
        if (warmupEvents.find(event => event.kind === 'turn-end')?.reason !== 'completed') throw new Error('post-restart warmup prompt did not complete')
        await runTeamToolProbe(baseUrl, postRestartSession.sessionId, 'post-restart')
        teamToolBridgedAfterRestart = true
      }
      await jsonRequest(`${baseUrl}/v1/sessions/${encodeURIComponent(postRestartSession.sessionId)}`, { method: 'DELETE' })
      if (dshModes !== undefined) {
        const recovered = await runDshModeRecoveryProbe(name, baseUrl, runtime, dshModes)
        dshModes.afterRestart = recovered
        await deleteDshModeSessions(baseUrl, dshModes)
      }
    } else if (dshModes !== undefined) {
      await deleteDshModeSessions(baseUrl, dshModes)
    }
    await jsonRequest(`${baseUrl}/v1/sessions/${encodeURIComponent(session.sessionId)}`, { method: 'DELETE' })
    return {
      id: runtime.id,
      image: runtime.image,
      status: 'ok',
      adapterId: health.adapterId,
      version: health.version ?? null,
      protocolVersion: health.protocolVersion,
      sessionCreated: true,
      sessionResumed: true,
      prompted,
      ...(promptProbe && !promptAvailable ? { promptSkipped: 'qoder-sandbox-login-required' } : {}),
      teamToolBridged: prompted && runtime.skipTeamToolProbe !== true,
      cancelProbe: prompted,
      restartResumed,
      ...(restartProbe && runtime.supportsRestart === false ? { restartSkipped: 'runtime-sidecar-not-separate' } : {}),
      teamToolBridgedAfterRestart,
      ...(concurrency === undefined ? {} : { concurrency }),
      ...(nativeTools === undefined ? {} : { nativeTools }),
      ...(modelSwitch === undefined ? {} : { modelSwitch }),
      ...(dshModes === undefined ? {} : { dshModes }),
    }
  } catch (error) {
    let logs = ''
    if (started) {
      const containerLogs = await docker(['logs', name]).then(output => `${output.stdout}\n${output.stderr}`).catch(() => '')
      const sidecarLogs = await docker(['exec', name, 'sh', '-lc', 'tail -c 6000 /tmp/she-sidecar.log 2>/dev/null || true'], 10_000)
        .then(output => output.stdout)
        .catch(() => '')
      logs = [containerLogs, sidecarLogs].filter(item => item.trim() !== '').join('\n--- sidecar log ---\n')
    }
    return {
      id: runtime.id,
      image: runtime.image,
      status: 'failed',
      detail: error instanceof Error ? error.message : String(error),
      logs: logs.slice(-6000),
    }
  } finally {
    if (started && !keep) await docker(['rm', '-f', name]).catch(() => undefined)
    else if (started) process.stdout.write(`kept container ${name}\n`)
  }
}

try {
  for (const runtime of RUNTIMES) {
    if (runtimeFilter.size > 0 && !runtimeFilter.has(runtime.id)) continue
    results.push(await exercise(runtime))
  }
  const failed = results.filter(item => item.status === 'failed')
  process.stdout.write(`${JSON.stringify({ ok: failed.length === 0, results }, null, 2)}\n`)
  if (failed.length > 0) process.exitCode = 1
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
  process.exitCode = 1
}
