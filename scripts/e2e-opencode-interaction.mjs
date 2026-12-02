#!/usr/bin/env node
/**
 * Real-Docker OpenCode 2.x question/form smoke.
 *
 * Starts OpenCode with a local OpenAI-compatible mock provider, verifies a
 * question tool creates a pending form while the session stays running, replies
 * to the form, and verifies the same turn resumes and completes.
 *
 * Prerequisite:
 *   SHE_E2E_AGENT_IDS=opencode SHE_E2E_AGENT_BASE_IMAGE=... SHE_E2E_KEEP=1 \
 *     node scripts/e2e-agent-images.mjs
 */

import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const image = process.env.SHE_E2E_OPENCODE_IMAGE?.trim() || 'she-agent-opencode:e2e-latest'
const keep = process.env.SHE_E2E_KEEP === '1'
const name = `she-e2e-oc-interaction-${randomUUID().slice(0, 8)}`
let port

async function run(command, args, timeout = 60_000) {
  try {
    return await execFileAsync(command, args, { timeout, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' })
  } catch (error) {
    const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : ''
    throw new Error(`${command} ${args[0] ?? ''} failed${stderr === '' ? '' : `: ${stderr.slice(-4000)}`}`)
  }
}

const docker = (args, timeout) => run('docker', args, timeout)

async function waitFor(predicate, label, attempts = 120) {
  let last
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      last = await predicate()
      if (last !== undefined && last !== false) return last
    } catch {
      // retry
    }
    await new Promise(resolvePromise => setTimeout(resolvePromise, 250))
  }
  throw new Error(`${label} did not become ready: ${String(last)}`)
}

function assistantText(messages) {
  return messages
    .filter(message => message.type === 'assistant')
    .map(message => (message.content ?? []).filter(part => part.type === 'text').map(part => part.text ?? '').join(''))
    .join('\n')
}

try {
  await docker(['image', 'inspect', image])
  await docker(['run', '-d', '--name', name,
    '--publish', '127.0.0.1::4096',
    '--env', 'SHE_MODEL_PROXY_API_KEY=she-sidecar-managed',
    '--read-only', '--tmpfs', '/tmp:rw,exec,nosuid,size=256m', '--tmpfs', '/home/agent:rw,exec,nosuid,size=256m',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--entrypoint', 'sleep', image, 'infinity'])

  await docker(['exec', name, 'sh', '-lc', `mkdir -p /home/agent/.config/opencode
cat > /home/agent/.config/opencode/opencode.jsonc <<'JSON'
{
  "$schema": "https://opencode.ai/config.json",
  "model": "mock/mock-model",
  "providers": {
    "mock": {
      "name": "Mock",
      "env": ["SHE_MODEL_PROXY_API_KEY"],
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": { "baseURL": "http://127.0.0.1:9999/v1" },
      "models": { "mock-model": { "name": "Mock Model" } }
    }
  }
}
JSON
cat > /tmp/mock-provider.mjs <<'JS'
import { createServer } from 'node:http'
let requests = 0
createServer(async (request, response) => {
  for await (const _chunk of request) { /* drain */ }
  if (request.method === 'GET') {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model', object: 'model' }] }))
    return
  }
  requests += 1
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
  const base = { id: 'chatcmpl-mock-' + requests, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'mock-model' }
  if (requests === 1) {
    const args = { questions: [{ question: 'Should I continue with the implementation?', header: 'Confirm', options: [{ label: 'Yes, continue', description: 'Resume the task' }, { label: 'No, stop', description: 'Stop the task' }] }] }
    response.write('data: ' + JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'call_question_1', type: 'function', function: { name: 'question', arguments: JSON.stringify(args) } }] }, finish_reason: null }] }) + '\\n\\n')
    response.write('data: ' + JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 } }) + '\\n\\n')
  } else {
    response.write('data: ' + JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: 'Thanks, continuing with the task.' }, finish_reason: null }] }) + '\\n\\n')
    response.write('data: ' + JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 6, total_tokens: 26 } }) + '\\n\\n')
  }
  response.end('data: [DONE]\\n\\n')
}).listen(9999, '127.0.0.1')
JS
nohup node /tmp/mock-provider.mjs >/tmp/mock-provider.log 2>&1 &
nohup opencode serve --hostname 0.0.0.0 --port 4096 >/tmp/opencode.log 2>&1 &
`])

  port = await waitFor(async () => {
    const output = (await docker(['port', name, '4096/tcp'])).stdout.trim()
    const match = /:([0-9]+)$/.exec(output)
    if (match === null) return undefined
    const response = await fetch(`http://127.0.0.1:${match[1]}/api/info`).catch(() => undefined)
    return response === undefined ? undefined : Number(match[1])
  }, 'OpenCode published port')
  const password = await waitFor(async () => {
    const output = (await docker(['exec', name, 'sh', '-lc', `sed -n 's/^server password //p' /tmp/opencode.log | tail -1`])).stdout.trim()
    return output === '' ? undefined : output
  }, 'OpenCode password')

  const { OpenCodeClient } = await import('../packages/adapters/agent-opencode/dist/index.js')
  const client = new OpenCodeClient({
    baseUrl: `http://127.0.0.1:${String(port)}`,
    username: 'opencode',
    credential: password,
    timeoutMs: 10_000,
  })
  const sessionId = await client.createSession({
    title: 'SHE interaction E2E',
    directory: '/tmp',
    permissions: [{ action: '*', resource: '*', effect: 'allow' }],
  })
  await client.prompt(sessionId, 'Ask me before continuing.')
  const form = await waitFor(async () => (await client.forms(sessionId))[0], 'OpenCode question form')
  const active = await client.getActiveSessions()
  if (active[sessionId]?.type !== 'running') throw new Error('OpenCode did not remain running while the form was pending')
  const messagesBefore = await client.messages(sessionId)
  const questionTool = messagesBefore.flatMap(message => message.content ?? []).find(part => part.type === 'tool' && part.name === 'question')
  if (questionTool === undefined) throw new Error('OpenCode did not record the question tool call')
  if (form.fields[0]?.options?.some(option => option.value === 'Yes, continue') !== true) {
    throw new Error(`question form options were not exposed: ${JSON.stringify(form)}`)
  }
  await client.replyForm(sessionId, form.id, { [form.fields[0].key]: 'Yes, continue' })
  const formsAfter = await waitFor(async () => {
    const forms = await client.forms(sessionId)
    return forms.length === 0 ? [] : undefined
  }, 'question form resolution')
  const session = await waitFor(async () => {
    const current = await client.getSession(sessionId)
    return current.outcome === 'succeeded' ? current : undefined
  }, 'OpenCode turn completion')
  const messagesAfter = await client.messages(sessionId)
  const text = assistantText(messagesAfter)
  if (!text.includes('Thanks, continuing')) throw new Error(`final assistant text was not produced: ${text}`)

  process.stdout.write(`${JSON.stringify({
    ok: true,
    image,
    sessionId,
    form: { id: form.id, title: form.title, fields: form.fields },
    pendingWhileRunning: true,
    formsAfterReply: formsAfter.length,
    outcome: session.outcome,
    finalText: text,
  }, null, 2)}\n`)
} finally {
  if (!keep) await docker(['rm', '-f', name]).catch(() => undefined)
  else process.stdout.write(`kept container ${name} on port ${String(port)}\n`)
}
