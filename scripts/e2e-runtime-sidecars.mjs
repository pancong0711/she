#!/usr/bin/env node
/**
 * Real-Docker smoke for the four SHE runtime-sidecar images.
 *
 * Each available image is started on its production entrypoint, then checked
 * through she-agent-runtime.v1 health + session create/dispose. Missing images
 * are skipped unless SHE_E2E_REQUIRE_ALL=1.
 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const keep = process.env.SHE_E2E_KEEP === '1'
const requireAll = process.env.SHE_E2E_REQUIRE_ALL === '1'
const promptProbe = process.env.SHE_E2E_PROMPT === '1'
const results = []

const RUNTIMES = [
  {
    id: 'qoder',
    image: process.env.SHE_QODER_WORKER_IMAGE?.trim() || 'she-qoder-worker:0.1.0',
    port: 4100,
    command: ['she-qoder-bridge'],
  },
  {
    id: 'opencode',
    image: process.env.SHE_OPENCODE_WORKER_IMAGE?.trim() || 'she-opencode-worker:0.1.0',
    port: 4101,
    command: ['she-opencode-start'],
  },
  {
    id: 'qwen-code-0',
    image: process.env.SHE_QWEN_CODE0_WORKER_IMAGE?.trim() || 'she-qwen-code0-worker:0.1.0',
    port: 4102,
    qwenMock: true,
  },
  {
    id: 'dsh',
    image: process.env.SHE_DSH_WORKER_IMAGE?.trim() || 'she-dsh-worker:0.1.0',
    port: 4103,
    command: ['she-dsh-start'],
  },
]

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

async function configureQwenMock(name) {
  await docker(['exec', name, 'sh', '-lc', `mkdir -p /home/agent/.qwen
cat > /home/agent/.qwen/settings.json <<'JSON'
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
cat > /tmp/she-e2e-mock-provider.mjs <<'JS'
import { createServer } from 'node:http'
createServer(async (request, response) => {
  for await (const _chunk of request) { /* drain */ }
  if (request.method === 'GET') {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model', object: 'model' }] }))
    return
  }
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(JSON.stringify({ id: 'chatcmpl-mock', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }))
}).listen(9999, '127.0.0.1')
JS
nohup node /tmp/she-e2e-mock-provider.mjs >/tmp/she-e2e-mock-provider.log 2>&1 &
`])
  await docker(['exec', '-d', name, 'sh', '-lc', 'export HOME=/home/agent; export SHE_MODEL_PROXY_API_KEY=she-e2e; she-qwen-code0-start'])
}

async function exercise(runtime) {
  if (!await imageAvailable(runtime.image)) {
    if (requireAll) throw new Error(`required runtime image is missing: ${runtime.image}`)
    return { id: runtime.id, image: runtime.image, status: 'skipped', detail: 'image not present' }
  }
  const name = `she-e2e-runtime-${runtime.id.replace(/[^a-z0-9]+/g, '-')}-${randomUUID().slice(0, 8)}`
  let started = false
  try {
    const args = ['run', '-d', '--name', name, '-p', `127.0.0.1::${String(runtime.port)}`]
    if (runtime.qwenMock === true) args.push('--entrypoint', 'sleep', runtime.image, 'infinity')
    else args.push(runtime.image, ...runtime.command)
    await docker(args)
    started = true
    if (runtime.qwenMock === true) await configureQwenMock(name)
    const port = await waitFor(() => publishedPort(name, runtime.port), `${runtime.id} published port`)
    const baseUrl = `http://127.0.0.1:${String(port)}`
    const health = await waitFor(() => jsonRequest(`${baseUrl}/v1/health`, { method: 'GET' }), `${runtime.id} health`)
    if (health.protocolVersion !== 'she-agent-runtime.v1') throw new Error(`unexpected protocol: ${JSON.stringify(health)}`)
    const capabilities = await jsonRequest(`${baseUrl}/v1/capabilities`, { method: 'GET' })
    if (!capabilities.capabilities.includes('session.create') || !capabilities.capabilities.includes('prompt.stream')) {
      throw new Error(`required capabilities missing: ${JSON.stringify(capabilities)}`)
    }
    const session = await jsonRequest(`${baseUrl}/v1/sessions`, {
      method: 'POST',
      body: JSON.stringify({ sessionKey: `${runtime.id}-e2e`, workspace: { key: 'workspace', path: '/workspace' } }),
    })
    if (typeof session.sessionId !== 'string' || session.sessionId === '') throw new Error('session/create returned no sessionId')
    await jsonRequest(`${baseUrl}/v1/sessions/${encodeURIComponent(session.sessionId)}`, { method: 'GET' })
    await jsonRequest(`${baseUrl}/v1/sessions/${encodeURIComponent(session.sessionId)}/resume`, { method: 'POST', body: '{}' })
    let prompted = false
    if (promptProbe) {
      const lines = await ndjsonRequest(
        `${baseUrl}/v1/sessions/${encodeURIComponent(session.sessionId)}/prompt`,
        { promptId: `${runtime.id}-e2e-prompt`, text: 'Reply with OK. Do not use tools.' },
      )
      const events = lines.flatMap(line => line.type === 'event' ? [line.event] : [])
      const error = events.find(event => event.kind === 'error')
      const terminal = events.find(event => event.kind === 'turn-end')
      if (error !== undefined) throw new Error(`prompt returned error: ${JSON.stringify(error)}`)
      if (terminal?.reason !== 'completed') throw new Error(`prompt did not complete: ${JSON.stringify(terminal)}`)
      prompted = true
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
    }
  } catch (error) {
    let logs = ''
    if (started) logs = await docker(['logs', name]).then(output => `${output.stdout}\n${output.stderr}`).catch(() => '')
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
  for (const runtime of RUNTIMES) results.push(await exercise(runtime))
  const failed = results.filter(item => item.status === 'failed')
  process.stdout.write(`${JSON.stringify({ ok: failed.length === 0, results }, null, 2)}\n`)
  if (failed.length > 0) process.exitCode = 1
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
  process.exitCode = 1
}
