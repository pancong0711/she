#!/usr/bin/env node
/**
 * Real-Docker smoke test for dsh headless + managed model-proxy profile patch.
 *
 * Prerequisites:
 *   pnpm build
 *   bash scripts/build-model-proxy-sidecar.sh
 *   SHE_E2E_DSH_IMAGE=she-agent-dsh:e2e-latest (built by e2e-agent-images.mjs)
 *
 * This test proves that:
 * - broker writes only the managed llm-pi-ai.providers.she-proxy entry;
 * - dsh composes the generated cordis.patch.yml;
 * - dsh headless performs a real OpenAI-compatible Chat Completions request
 *   through the sidecar, which injects the host provider key;
 * - no provider key or capability token enters the sandbox.
 */

import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { FileCredentialStore } from '../packages/credential-store/dist/index.js'
import { HostModelProxy, ModelProxyCapabilityManager } from '../packages/model-proxy/dist/index.js'
import { DockerCliRuntime, SandboxBrokerService } from '../apps/broker/dist/index.js'

const execFileAsync = promisify(execFile)
const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const dshImage = process.env.SHE_E2E_DSH_IMAGE?.trim() || 'she-agent-dsh:e2e-latest'
const sidecarImage = process.env.SHE_E2E_SIDECAR_IMAGE?.trim() || 'she-model-proxy-sidecar:0.3.0'
const keep = process.env.SHE_E2E_KEEP === '1'
const sandboxName = `sbx-e2e-dsh-${randomUUID().slice(0, 8)}`
const root = await mkdtemp(join(ROOT, '.e2e-dsh-'))
let proxy
let service
let upstream

async function docker(args) {
  try {
    return await execFileAsync('docker', args, { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 })
  } catch (error) {
    const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : ''
    throw new Error(`docker ${args[0] ?? ''} failed${stderr === '' ? '' : `: ${stderr}`}`)
  }
}

function sse(response, model, text) {
  response.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
  const base = { id: 'chatcmpl-she-e2e', created: Math.floor(Date.now() / 1000), model }
  response.write(`data: ${JSON.stringify({
    ...base,
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
  })}\n\n`)
  response.write(`data: ${JSON.stringify({
    ...base,
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 },
  })}\n\n`)
  response.end('data: [DONE]\n\n')
}

try {
  await docker(['image', 'inspect', dshImage])
  await docker(['image', 'inspect', sidecarImage])

  const upstreamRequests = []
  upstream = createServer(async (request, response) => {
    if (request.method === 'GET') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ object: 'list', data: [{ id: 'deepseek-test', object: 'model' }] }))
      return
    }
    const chunks = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const body = Buffer.concat(chunks).toString('utf8')
    upstreamRequests.push({
      method: request.method,
      url: request.url,
      authorization: String(request.headers.authorization ?? ''),
      body,
    })
    const parsed = body === '' ? {} : JSON.parse(body)
    sse(response, String(parsed.model ?? 'deepseek-test'), 'OK')
  })
  await new Promise((resolvePromise, rejectPromise) => {
    upstream.once('error', rejectPromise)
    upstream.listen(0, '127.0.0.1', () => resolvePromise())
  })
  const address = upstream.address()
  if (address === null || typeof address === 'string') throw new Error('upstream did not bind')

  const credentials = new FileCredentialStore(join(root, 'credentials'))
  await credentials.set({ id: 'openai-main', provider: 'openai', secret: 'sk-e2e-dsh-provider-key' })
  const manager = new ModelProxyCapabilityManager({ filePath: join(root, 'state', 'capabilities.json') })
  const socketPath = join(root, 'run', 'model-proxy.sock')
  proxy = new HostModelProxy({ manager, credentials, socketPath })
  await proxy.start()

  const provisioner = {
    async issue(input) {
      const issued = manager.issue(input)
      return { capabilityId: issued.capability.id, token: issued.token, expiresAt: issued.capability.expiresAt }
    },
    async inspect(capabilityId) {
      const capability = manager.get(capabilityId)
      return capability === undefined ? undefined : { capabilityId, expiresAt: capability.expiresAt }
    },
    async rotate(capabilityId) {
      const issued = manager.rotate(capabilityId)
      return { capabilityId: issued.capability.id, token: issued.token, expiresAt: issued.capability.expiresAt }
    },
    async rebind(capabilityId, input) { manager.rebind(capabilityId, input) },
    async revoke(capabilityId) { manager.revoke(capabilityId) },
  }

  service = new SandboxBrokerService({
    dataRoot: join(root, 'sandboxes'),
    registryPath: join(root, 'broker', 'registry.json'),
    auditPath: join(root, 'broker', 'audit.jsonl'),
    docker: new DockerCliRuntime(),
    mainActorId: 'main:e2e',
    modelProxy: {
      socketPath,
      sidecarImage,
      sidecarBaseImage: dshImage,
      sidecarPort: 8080,
      bridgePath: join(ROOT, 'apps', 'broker', 'sidecar', 'model-proxy-bridge.mjs'),
    },
    modelProxyProvisioner: provisioner,
  })
  await service.init()

  const created = await service.create({
    name: sandboxName,
    role: 'utility',
    agentId: 'dsh',
    image: dshImage,
    networkMode: 'model-proxy',
    command: ['sleep', 'infinity'],
    agentRuntime: { kind: 'dsh', mode: 'command' },
    modelProxy: {
      provider: 'openai',
      credentialId: 'openai-main',
      upstreamBaseUrl: `http://127.0.0.1:${String(address.port)}/v1`,
      allowedModels: ['deepseek-test'],
      autoConfigureAgent: true,
    },
  })
  if (created.modelProxy?.agentConfig?.status !== 'configured') {
    throw new Error(`dsh profile patch was not configured: ${JSON.stringify(created.modelProxy?.agentConfig)}`)
  }

  const patchPath = join(root, 'sandboxes', sandboxName, 'home', '.dsh', 'profiles', 'headless', 'cordis.patch.yml')
  const patch = await readFile(patchPath, 'utf8')
  if (!patch.includes('provider: she-proxy')
    || !patch.includes('apiKeyEnv: SHE_MODEL_PROXY_API_KEY')
    || !patch.includes(`http://she-${sandboxName}-model-proxy:8080/__she/routes/default/v1`)) {
    throw new Error('generated dsh profile patch is missing the managed model-proxy provider')
  }
  if (patch.includes('sk-e2e-dsh-provider-key') || patch.includes('she-cap-')) {
    throw new Error('generated dsh profile patch contains a secret')
  }

  const dump = await service.exec(sandboxName, {
    command: ['dsh', '--profile', 'headless', '--dump-config'],
    cwd: '/workspace',
    timeoutMs: 60_000,
  })
  if (dump.exitCode !== 0
    || !dump.stdout.includes('id: llm-pi-ai')
    || !dump.stdout.includes('provider: she-proxy')
    || !dump.stdout.includes('model: deepseek-test')) {
    throw new Error(`dsh did not compose the generated profile patch: ${dump.stderr.trim().slice(-2000)}`)
  }

  const prompt = await service.exec(sandboxName, {
    command: ['dsh', '--profile', 'headless', 'Reply with exactly OK and nothing else.'],
    cwd: '/workspace',
    timeoutMs: 180_000,
  })
  if (prompt.exitCode !== 0) {
    const stderr = prompt.stderr.trim()
    const detail = stderr.length <= 4000 ? stderr : `${stderr.slice(0, 2000)}\n...\n${stderr.slice(-2000)}`
    throw new Error(`dsh headless prompt failed: ${detail}`)
  }
  const output = `${prompt.stdout}\n${prompt.stderr}`
  if (!output.includes('OK')) throw new Error(`dsh headless output did not contain OK: ${output.slice(-4000)}`)
  if (upstreamRequests.length === 0) throw new Error('dsh did not send a request through the model proxy')
  if (upstreamRequests.some(item => item.authorization !== 'Bearer sk-e2e-dsh-provider-key')) {
    throw new Error(`model proxy did not inject the host provider key: ${upstreamRequests.map(item => item.authorization).join(', ')}`)
  }
  if (upstreamRequests.some(item => !item.body.includes('deepseek-test'))) {
    throw new Error('dsh request did not use the managed model id')
  }
  const sandboxEnv = await service.exec(sandboxName, {
    command: ['sh', '-lc', 'printf "%s\\n" "$SHE_MODEL_PROXY_API_KEY" "$OPENAI_API_KEY"'],
    cwd: '/tmp',
    timeoutMs: 5_000,
  })
  if (sandboxEnv.stdout.includes('sk-e2e-dsh-provider-key') || sandboxEnv.stdout.includes('she-cap-')) {
    throw new Error('provider key or capability token leaked into the sandbox environment')
  }

  process.stdout.write(`${JSON.stringify({
    ok: true,
    sandboxName,
    dshImage,
    sidecarImage,
    agentConfig: created.modelProxy.agentConfig,
    patchPath,
    dumpedConfig: {
      llmProvider: 'she-proxy',
      defaultModel: 'deepseek-test',
    },
    headless: {
      exitCode: prompt.exitCode,
      outputHasOK: true,
      upstreamRequests: upstreamRequests.length,
      providerKeyInjected: true,
    },
    sandboxEnvironment: {
      providerKeyPresent: false,
      capabilityTokenPresent: false,
    },
  }, null, 2)}\n`)
} finally {
  if (!keep) {
    if (service !== undefined) await service.destroy(sandboxName, { preserveData: false }).catch(() => undefined)
    else {
      await docker(['rm', '-f', `she-${sandboxName}`, `she-${sandboxName}-model-proxy`]).catch(() => undefined)
      await docker(['network', 'rm', `she-${sandboxName}`]).catch(() => undefined)
    }
  } else {
    process.stdout.write(`kept sandbox ${sandboxName}; broker data at ${root}\n`)
  }
  await proxy?.close().catch(() => undefined)
  if (upstream !== undefined) await new Promise(resolvePromise => upstream.close(() => resolvePromise()))
  if (!keep) await rm(root, { recursive: true, force: true })
  else process.stdout.write(`kept E2E data at ${root}\n`)
}
