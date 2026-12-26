#!/usr/bin/env node
/**
 * Real-Docker smoke test for model-proxy sidecar, UDS mount, token rotation and health.
 *
 * Prerequisites:
 *   pnpm build
 *   pnpm model-proxy:sidecar-image
 *   a local sandbox image such as she-sandbox-node:24.04
 */

import { createServer, request as httpRequest } from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { FileCredentialStore } from '../packages/credential-store/dist/index.js'
import { HostModelProxy, ModelProxyCapabilityManager, ModelProxyPriceTable } from '../packages/model-proxy/dist/index.js'
import { DockerCliRuntime, SandboxBrokerService } from '../apps/broker/dist/index.js'

const execFileAsync = promisify(execFile)
const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
let sandboxImage = process.env.SHE_E2E_SANDBOX_IMAGE?.trim() || 'she-sandbox-node:24.04'
const sidecarImage = process.env.SHE_E2E_SIDECAR_IMAGE?.trim() || 'she-model-proxy-sidecar:0.3.0'
const keep = process.env.SHE_E2E_KEEP === '1'
const sandboxName = `sbx-e2e-${randomUUID().slice(0, 8)}`
const longSocketPathCase = process.env.SHE_E2E_LONG_SOCKET_PATH === '1'
const root = await mkdtemp(join(ROOT, longSocketPathCase ? `.e2e-${'x'.repeat(120)}-` : '.e2e-'))
const shortRuntimeBase = process.env.SHE_E2E_RUNTIME_DIR?.trim()
  || process.env.XDG_RUNTIME_DIR?.trim()
  || ROOT
const shortRuntimeRoot = longSocketPathCase
  ? join(shortRuntimeBase, '.s', `r-${randomUUID().slice(0, 8)}`)
  : join(root, 'run')
let proxy
let service
let upstream
let conversionSandboxName
let migrationSandboxName

async function docker(args) {
  try {
    return await execFileAsync('docker', args, { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 })
  } catch (error) {
    const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : ''
    throw new Error(`docker ${args[0] ?? ''} failed${stderr === '' ? '' : `: ${stderr}`}`)
  }
}

/**
 * On rootful Docker the container UID does not map to the invoking host user.
 * The sandbox main container has no `--user`, so a fallback image running as
 * root without CAP_DAC_OVERRIDE cannot traverse the broker's 0700 host home.
 * Derive a tiny test-only image with the host UID/GID so bind-mounted configs
 * and writes behave the same as in the supported rootless baseline.
 */
async function adaptSandboxImageForRootful(baseImage) {
  let securityOptions
  try {
    securityOptions = JSON.parse((await docker(['info', '--format', '{{json .SecurityOptions}}'])).stdout)
  } catch {
    return baseImage
  }
  const rootless = Array.isArray(securityOptions)
    && securityOptions.some(option => typeof option === 'string' && option.includes('rootless'))
  if (rootless) return baseImage
  const uid = process.getuid?.()
  const gid = process.getgid?.()
  if (uid === undefined || gid === undefined || uid === 0) return baseImage
  const tag = `she-e2e-sandbox-uid-${String(uid)}-${String(gid)}:24.04`
  const context = await mkdtemp(join(root, 'sandbox-user-'))
  await writeFile(join(context, 'Dockerfile'), `FROM ${baseImage}\nUSER ${String(uid)}:${String(gid)}\n`)
  await docker(['build', '--pull=false', '-t', tag, context])
  return tag
}

function unixHttpGet(socketPath, requestPath) {
  return new Promise((resolvePromise, rejectPromise) => {
    const request = httpRequest({ socketPath, path: requestPath, method: 'GET', headers: { accept: 'application/json' } }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(Buffer.from(chunk)))
      response.on('end', () => resolvePromise({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
    })
    request.on('error', rejectPromise)
    request.end()
  })
}

async function waitForAgentTunnel(service, name) {
  let last
  for (let attempt = 0; attempt < 40; attempt += 1) {
    last = await service.inspect(name)
    const runtime = last?.agentRuntime
    if (runtime?.transport === 'unix' && runtime.socketPath !== undefined && runtime.state === 'running') return runtime
    await new Promise(resolvePromise => setTimeout(resolvePromise, 250))
  }
  throw new Error(`Agent Unix tunnel did not become ready: ${JSON.stringify(last?.agentRuntime)}`)
}

try {
  await docker(['image', 'inspect', sandboxImage])
  sandboxImage = await adaptSandboxImageForRootful(sandboxImage)
  const sidecarWasCached = await docker(['image', 'inspect', sidecarImage]).then(() => true).catch(() => false)

  const upstreamPaths = []
  const upstreamSessionHeaders = []
  upstream = createServer(async (request, response) => {
    upstreamPaths.push(new URL(request.url ?? '/', 'http://upstream.invalid').pathname)
    upstreamSessionHeaders.push(String(request.headers['x-opencode-session'] ?? ''))
    for await (const _chunk of request) { /* drain */ }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({
      ok: true,
      auth: request.headers.authorization,
      usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
    }))
  })
  await new Promise((resolvePromise, rejectPromise) => {
    upstream.once('error', rejectPromise)
    upstream.listen(0, '127.0.0.1', () => resolvePromise())
  })
  const address = upstream.address()
  if (address === null || typeof address === 'string') throw new Error('upstream did not bind')

  const credentials = new FileCredentialStore(join(root, 'credentials'))
  await credentials.set({ id: 'openai-main', provider: 'openai', secret: 'sk-e2e-provider-key' })
  await credentials.set({ id: 'openrouter-team', provider: 'openrouter', secret: 'sk-e2e-openrouter-key' })
  await credentials.set({ id: 'opencode-go-main', provider: 'opencode-go', secret: 'sk-e2e-opencode-go-key' })
  const priceTable = ModelProxyPriceTable.fromJson({
    schema: 1,
    prices: [
      { provider: 'openai', model: 'gpt-test', inputUsdPerMillionTokens: 1, outputUsdPerMillionTokens: 2 },
      { provider: '*', model: 'gpt-test', inputUsdPerMillionTokens: 1, outputUsdPerMillionTokens: 2 },
    ],
  })
  const manager = new ModelProxyCapabilityManager({
    filePath: join(root, 'state', 'capabilities.json'),
    priceTable,
  })
  await mkdir(shortRuntimeRoot, { recursive: true, mode: 0o700 })
  const socketPath = join(shortRuntimeRoot, 'model-proxy.sock')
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
    async rebind(capabilityId, input) {
      manager.rebind(capabilityId, input)
    },
    async revoke(capabilityId) {
      manager.revoke(capabilityId)
    },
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
      sidecarBaseImage: sandboxImage,
      sidecarPort: 8080,
      bridgePath: join(ROOT, 'apps', 'broker', 'sidecar', 'model-proxy-bridge.mjs'),
      ...(longSocketPathCase ? { agentSocketRoot: join(shortRuntimeRoot, 'agent-sockets') } : {}),
    },
    modelProxyProvisioner: provisioner,
  })
  await service.init()
  const agentImageProbe = await service.checkAgentImage({ image: sandboxImage, binary: 'node' })
  const missingBinaryProbe = await service.checkAgentImage({ image: sandboxImage, binary: 'definitely-not-installed-she-probe' })
  if (!agentImageProbe.available || missingBinaryProbe.available) throw new Error('agent image binary probe did not report expected availability')
  await service.create({
    name: sandboxName,
    role: 'utility',
    agentId: 'opencode',
    image: sandboxImage,
    networkMode: 'model-proxy',
    command: ['sh', '-lc', `echo boot-ok; exec node -e 'require("http").createServer((q,s)=>{s.setHeader("content-type","application/json");s.end(q.url==="/api/info"?JSON.stringify({version:"e2e"}):JSON.stringify({data:[]}))}).listen(4096,"0.0.0.0")'`],
    agentRuntime: { kind: 'opencode', mode: 'http', containerPort: 4096, healthPath: '/api/info' },
    modelProxy: {
      provider: 'opencode-go',
      credentialId: 'opencode-go-main',
      upstreamBaseUrl: `http://127.0.0.1:${String(address.port)}/inference/go/openai/v1`,
      allowedModels: ['gpt-test'],
      upstreamHeaders: { 'x-opencode-session': 'session-e2e-stable' },
      maxTotalTokens: 100,
      maxEstimatedCostUsd: 0.001,
    },
  })

  const sandboxLogs = await service.logs(sandboxName, 20)
  if (!sandboxLogs.lines.some(line => line.includes('boot-ok'))) throw new Error('sandbox log diagnostics did not return the container startup log')
  const agentTunnel = await waitForAgentTunnel(service, sandboxName)
  if (longSocketPathCase && Buffer.byteLength(agentTunnel.socketPath, 'utf8') > 100) {
    throw new Error(`long-root Agent tunnel socket path still exceeds the Unix limit: ${agentTunnel.socketPath}`)
  }
  const agentInfo = await unixHttpGet(agentTunnel.socketPath, '/api/info')
  if (agentInfo.status !== 200 || JSON.parse(agentInfo.body).version !== 'e2e') {
    throw new Error(`Agent HTTP Unix tunnel failed: HTTP ${String(agentInfo.status)} ${agentInfo.body}`)
  }
  const openCodeConfig = await service.exec(sandboxName, {
    command: ['cat', '/home/agent/.config/opencode/opencode.jsonc'],
    cwd: '/tmp',
    timeoutMs: 5_000,
  })
  if (openCodeConfig.exitCode !== 0
    || !openCodeConfig.stdout.includes('SHE_MODEL_PROXY_API_KEY')
    || !openCodeConfig.stdout.includes('/inference/go/openai/v1')) {
    throw new Error(`OpenCode provider config was not generated with the provider base path (exit=${String(openCodeConfig.exitCode)}, stdout=${JSON.stringify(openCodeConfig.stdout.slice(-500))}, stderr=${JSON.stringify(openCodeConfig.stderr.slice(-500))})`)
  }

  // Simulate provider-side expiry/revocation, then prove the broker health path
  // reissues a capability and atomically rotates the sidecar-only token.
  const capabilityBeforeRecovery = (await service.inspect(sandboxName))?.modelProxy?.capabilityId
  if (capabilityBeforeRecovery === undefined) throw new Error('sandbox has no model proxy capability before recovery test')
  manager.revoke(capabilityBeforeRecovery)
  const recoveryHealth = await service.modelProxyHealth(sandboxName)
  if (!recoveryHealth.ok) throw new Error(`capability recovery health probe failed: ${recoveryHealth.detail ?? ''}`)
  const capabilityAfterRecovery = (await service.inspect(sandboxName))?.modelProxy?.capabilityId
  if (capabilityAfterRecovery === undefined || capabilityAfterRecovery === capabilityBeforeRecovery) {
    throw new Error('model proxy capability was not reissued after simulated expiry')
  }

  const userJsonc = `{
  // user comment
  "custom": true,
  "providers": {
    // existing provider comment
    "other": { "name": "Other" },
  },
}
`
  const writeJsonc = await service.exec(sandboxName, {
    command: [
      'node', '-e',
      `require('node:fs').writeFileSync('/home/agent/.config/opencode/opencode.jsonc', Buffer.from('${Buffer.from(userJsonc).toString('base64')}', 'base64'))`,
    ],
    cwd: '/tmp',
    timeoutMs: 5_000,
  })
  if (writeJsonc.exitCode !== 0) throw new Error(`could not stage commented OpenCode JSONC: ${writeJsonc.stderr.trim()}`)

  const callSidecar = async () => {
    const result = await service.exec(sandboxName, {
      command: [
        'curl', '-sS', '--max-time', '5',
        '-H', 'authorization: Bearer sandbox-placeholder',
        '-H', 'content-type: application/json',
        '-d', '{"model":"gpt-test"}',
        `http://she-${sandboxName}-model-proxy:8080/__she/routes/default/inference/go/openai/v1/chat/completions`,
      ],
      cwd: '/tmp',
      timeoutMs: 10_000,
    })
    if (result.exitCode !== 0) throw new Error(`sandbox curl failed: ${result.stderr.trim()}`)
    return JSON.parse(result.stdout)
  }

  const first = await callSidecar()
  const usageBeforeRotate = manager.list()[0]?.totalTokens
  await service.rotateModelProxy(sandboxName)
  const second = await callSidecar()
  const usageAfterRotate = manager.list()[0]?.totalTokens
  const tokenPath = join(root, 'sandboxes', sandboxName, 'model-proxy', 'token')
  const tokenBeforeAssign = (await readFile(tokenPath, 'utf8')).trim()
  const assigned = await service.assignModelProxyCredential(sandboxName, {
    provider: 'openrouter',
    credentialId: 'openrouter-team',
  })
  const mergedJsonc = await service.exec(sandboxName, {
    command: ['cat', '/home/agent/.config/opencode/opencode.jsonc'],
    cwd: '/tmp',
    timeoutMs: 5_000,
  })
  if (mergedJsonc.exitCode !== 0) throw new Error(`could not read merged OpenCode JSONC: ${mergedJsonc.stderr.trim()}`)
  if (!mergedJsonc.stdout.includes('// user comment')
    || !mergedJsonc.stdout.includes('// existing provider comment')
    || !mergedJsonc.stdout.includes('"other"')
    || !mergedJsonc.stdout.includes('"she-proxy"')
    || !mergedJsonc.stdout.includes('http://she-' + sandboxName + '-model-proxy:8080/__she/routes/default/inference/go/openai/v1')) {
    throw new Error('OpenCode JSONC merge did not preserve comments or the managed provider')
  }
  const tokenAfterAssign = (await readFile(tokenPath, 'utf8')).trim()
  const third = await callSidecar()
  const usageAfterAssign = manager.list()[0]?.totalTokens
  await rm(tokenPath, { force: true })
  await service.stop(sandboxName)
  const restarted = await service.start(sandboxName)
  const repairedTokenExists = await readFile(tokenPath, 'utf8').then(value => value.trim() !== '').catch(() => false)
  const fourth = await callSidecar()
  const usageAfterRepair = manager.list()[0]?.totalTokens
  const estimatedCostBeforeDetach = manager.list()[0]?.estimatedCostUsd
  const detached = await service.detachModelProxyCredential(sandboxName)
  const detachedTokenRemoved = await readFile(tokenPath, 'utf8').then(() => false).catch(() => true)
  const reattached = await service.assignModelProxyCredential(sandboxName, {
    provider: 'openrouter',
    credentialId: 'openrouter-team',
  })
  const fifth = await callSidecar()
  const usageAfterReattach = manager.list()[0]?.totalTokens
  const estimatedCostUsd = manager.list()[0]?.estimatedCostUsd
  const health = await service.modelProxyHealth(sandboxName)
  const audit = await service.modelProxyAudit(sandboxName, 20)
  const centralAudit = await service.modelProxyAuditAll(20)

  if (upstreamPaths.some(path => path !== '/inference/go/openai/v1/chat/completions')) {
    throw new Error(`provider base path was not preserved: ${upstreamPaths.join(', ')}`)
  }
  if (upstreamSessionHeaders.some(header => header !== 'session-e2e-stable')) {
    throw new Error(`opencode-go session header was not preserved: ${upstreamSessionHeaders.join(', ')}`)
  }
  if (first.auth !== 'Bearer sk-e2e-opencode-go-key') throw new Error('first request did not inject provider key')
  if (second.auth !== 'Bearer sk-e2e-opencode-go-key') throw new Error('rotated request did not inject provider key')
  if (third.auth !== 'Bearer sk-e2e-openrouter-key') throw new Error('rebind request did not inject the assigned provider key')
  if (fourth.auth !== 'Bearer sk-e2e-openrouter-key') throw new Error('repaired sidecar token did not inject the assigned provider key')
  if (fifth.auth !== 'Bearer sk-e2e-openrouter-key') throw new Error('reattached capability did not inject the assigned provider key')
  if (restarted.status !== 'running' || !repairedTokenExists) throw new Error('stopped model-proxy sandbox did not restart with a repaired capability token')
  if (!detached.modelProxy?.detached || !detachedTokenRemoved) throw new Error('model proxy detach did not revoke the active capability/token')
  if (reattached.modelProxy?.detached !== false && reattached.modelProxy?.capabilityId === undefined) throw new Error('model proxy reattach did not create a capability')
  if (usageBeforeRotate !== 5 || usageAfterRotate !== 10 || usageAfterAssign !== 15 || usageAfterRepair !== 20 || usageAfterReattach !== 5) throw new Error('token usage accounting failed')
  if (typeof estimatedCostBeforeDetach !== 'number' || Math.abs(estimatedCostBeforeDetach - 0.000032) > 1e-9) throw new Error(`pre-detach cost accounting failed: ${String(estimatedCostBeforeDetach)}`)
  if (typeof estimatedCostUsd !== 'number' || Math.abs(estimatedCostUsd - 0.000008) > 1e-9) throw new Error(`post-reattach cost accounting failed: ${String(estimatedCostUsd)}`)
  if (tokenBeforeAssign !== tokenAfterAssign) throw new Error('credential assignment unexpectedly changed the sidecar capability token')
  if (assigned.modelProxy?.credentialId !== 'openrouter-team') throw new Error('sandbox view did not reflect the assigned credential')
  if (health.ok !== true) throw new Error('sidecar health probe failed')
  const auditTypes = audit.map(event => event.type)
  for (const expected of ['sandbox.created', 'sandbox.model_proxy_rotated', 'sandbox.model_proxy_credential_assigned', 'sandbox.model_proxy_token_repaired', 'sandbox.model_proxy_detached']) {
    if (!auditTypes.includes(expected)) throw new Error(`model proxy audit history is missing ${expected}`)
    if (!centralAudit.some(event => event.sandboxName === sandboxName && event.type === expected)) {
      throw new Error(`central model proxy audit feed is missing ${expected}`)
    }
  }

  conversionSandboxName = `sbx-e2e-convert-${randomUUID().slice(0, 8)}`
  await service.create({
    name: conversionSandboxName,
    role: 'utility',
    agentId: 'opencode',
    image: sandboxImage,
    networkMode: 'egress',
    command: ['sh', '-lc', 'echo conversion-boot; exec sleep infinity'],
  })
  const installProbe = await service.exec(conversionSandboxName, {
    command: ['sh', '-lc', 'mkdir -p /home/agent/.local/bin && printf "#!/bin/sh\nprintf converted-agent-binary\n" > /home/agent/.local/bin/convert-probe && chmod +x /home/agent/.local/bin/convert-probe'],
    cwd: '/home/agent',
    timeoutMs: 10_000,
  })
  if (installProbe.exitCode !== 0) throw new Error(`could not install conversion probe binary: ${installProbe.stderr.trim()}`)
  await service.stop(conversionSandboxName)
  const converted = await service.convertToModelProxy(conversionSandboxName, {
    expectedBinary: 'convert-probe',
    modelProxy: {
      provider: 'openai',
      credentialId: 'openai-main',
      upstreamBaseUrl: `http://127.0.0.1:${String(address.port)}/v1`,
      allowedModels: ['gpt-test'],
    },
  })
  if (converted.networkMode !== 'model-proxy' || converted.status !== 'stopped') {
    throw new Error(`conversion did not commit a stopped model-proxy sandbox: ${JSON.stringify(converted)}`)
  }
  const conversionTokenPath = join(root, 'sandboxes', conversionSandboxName, 'model-proxy', 'token')
  if (!(await readFile(conversionTokenPath, 'utf8').then(value => value.trim() !== '').catch(() => false))) {
    throw new Error('conversion did not create a sidecar capability token')
  }
  await service.start(conversionSandboxName)
  const preservedProbe = await service.exec(conversionSandboxName, {
    command: ['sh', '-lc', 'command -v convert-probe && convert-probe'],
    cwd: '/home/agent',
    timeoutMs: 10_000,
  })
  if (preservedProbe.exitCode !== 0 || !preservedProbe.stdout.includes('converted-agent-binary')) {
    throw new Error('conversion did not preserve the installed Agent binary in home')
  }
  const conversionCall = await service.exec(conversionSandboxName, {
    command: [
      'curl', '-sS', '--max-time', '5',
      '-H', 'authorization: Bearer sandbox-placeholder',
      '-H', 'content-type: application/json',
      '-d', '{"model":"gpt-test"}',
      `http://she-${conversionSandboxName}-model-proxy:8080/__she/routes/default/v1/chat/completions`,
    ],
    cwd: '/tmp',
    timeoutMs: 10_000,
  })
  if (conversionCall.exitCode !== 0) throw new Error(`converted sandbox sidecar call failed: ${conversionCall.stderr.trim()}`)
  const conversionPayload = JSON.parse(conversionCall.stdout)
  if (conversionPayload.auth !== 'Bearer sk-e2e-provider-key') {
    throw new Error('converted sandbox sidecar did not inject the selected host credential')
  }
  const conversionAudit = await service.modelProxyAudit(conversionSandboxName, 20)
  if (!conversionAudit.some(event => event.type === 'sandbox.model_proxy_converted')) {
    throw new Error('conversion audit event is missing')
  }

  // Real-Docker network-family migration round trip, fault injection and
  // rollback. The sandbox starts on egress, enters model-proxy, moves to
  // egress-proxy while preserving the proxy config, rolls back a deliberately
  // failed exit, then leaves the proxy family for egress and none.
  migrationSandboxName = `sbx-e2e-migrate-${randomUUID().slice(0, 8)}`
  const migrationProxySpec = {
    provider: 'openai',
    credentialId: 'openai-main',
    upstreamBaseUrl: `http://127.0.0.1:${String(address.port)}/v1`,
    allowedModels: ['gpt-test'],
  }
  const migrationSidecarName = `she-${migrationSandboxName}-model-proxy`
  const migrationTokenPath = join(root, 'sandboxes', migrationSandboxName, 'model-proxy', 'token')
  const callMigrationSidecar = async () => {
    const result = await service.exec(migrationSandboxName, {
      command: [
        'curl', '-sS', '--max-time', '5',
        '-H', 'authorization: Bearer sandbox-placeholder',
        '-H', 'content-type: application/json',
        '-d', '{"model":"gpt-test"}',
        `http://${migrationSidecarName}:8080/__she/routes/default/v1/chat/completions`,
      ],
      cwd: '/tmp',
      timeoutMs: 10_000,
    })
    if (result.exitCode !== 0) throw new Error(`migration sandbox sidecar call failed: ${result.stderr.trim()}`)
    return JSON.parse(result.stdout)
  }
  const migrationProbe = 'migrate-agent-ok'
  const migrationProbeScript = `#!/bin/sh\nprintf ${migrationProbe}\n`
  const migrationUserJsonc = `{
  // user migration comment
  "theme": "dark",
  "providers": {
    "other": { "name": "Other" }
  }
}
`
  await service.create({
    name: migrationSandboxName,
    role: 'utility',
    agentId: 'opencode',
    image: sandboxImage,
    networkMode: 'egress',
    command: ['sh', '-lc', 'echo migration-boot; exec sleep infinity'],
  })
  const seedMigrationHome = await service.exec(migrationSandboxName, {
    command: ['sh', '-lc', [
      'mkdir -p /home/agent/.local/bin /home/agent/.config/opencode',
      `printf %s ${Buffer.from(migrationProbeScript).toString('base64')} | base64 -d > /home/agent/.local/bin/migrate-probe`,
      'chmod +x /home/agent/.local/bin/migrate-probe',
      `printf %s ${Buffer.from(migrationUserJsonc).toString('base64')} | base64 -d > /home/agent/.config/opencode/opencode.jsonc`,
    ].join(' && ')],
    cwd: '/home/agent',
    timeoutMs: 10_000,
  })
  if (seedMigrationHome.exitCode !== 0) throw new Error(`could not seed migration sandbox home: ${seedMigrationHome.stderr.trim()}`)

  const intoModelProxy = await service.migrateNetworkMode(migrationSandboxName, {
    networkMode: 'model-proxy',
    modelProxy: migrationProxySpec,
    expectedBinary: 'migrate-probe',
  })
  if (intoModelProxy.status !== 'migrated'
    || intoModelProxy.modeBefore !== 'egress'
    || intoModelProxy.modeAfter !== 'model-proxy'
    || intoModelProxy.sandbox.networkMode !== 'model-proxy') {
    throw new Error(`egress -> model-proxy migration failed: ${JSON.stringify(intoModelProxy)}`)
  }
  const migrationJsonc = await service.exec(migrationSandboxName, {
    command: ['cat', '/home/agent/.config/opencode/opencode.jsonc'],
    cwd: '/tmp',
    timeoutMs: 5_000,
  })
  if (migrationJsonc.exitCode !== 0
    || !migrationJsonc.stdout.includes('// user migration comment')
    || !migrationJsonc.stdout.includes('"other"')
    || !migrationJsonc.stdout.includes('"she-proxy"')) {
    throw new Error('migration into model-proxy did not merge the managed OpenCode provider while preserving user config')
  }
  const intoModelProxyCall = await callMigrationSidecar()
  if (intoModelProxyCall.auth !== 'Bearer sk-e2e-provider-key') {
    throw new Error('migrated model-proxy sidecar did not inject the selected host credential')
  }

  const intoEgressProxy = await service.migrateNetworkMode(migrationSandboxName, {
    networkMode: 'egress-proxy',
    expectedBinary: 'migrate-probe',
  })
  if (intoEgressProxy.status !== 'migrated'
    || intoEgressProxy.modeAfter !== 'egress-proxy'
    || intoEgressProxy.sandbox.networkMode !== 'egress-proxy') {
    throw new Error(`model-proxy -> egress-proxy migration failed: ${JSON.stringify(intoEgressProxy)}`)
  }
  const capabilityBeforeRollback = intoEgressProxy.sandbox.modelProxy?.capabilityId
  if (capabilityBeforeRollback === undefined) throw new Error('egress-proxy migration did not expose a capability id')

  let rollbackError = ''
  try {
    await service.migrateNetworkMode(migrationSandboxName, {
      networkMode: 'egress',
      expectedBinary: 'definitely-missing-migration-probe',
    })
  } catch (error) {
    rollbackError = error instanceof Error ? error.message : String(error)
  }
  if (rollbackError === '') throw new Error('deliberately failing migration unexpectedly succeeded')
  const afterRollback = await service.inspect(migrationSandboxName)
  if (afterRollback?.networkMode !== 'egress-proxy'
    || afterRollback.status !== 'running'
    || afterRollback.modelProxy?.capabilityId !== capabilityBeforeRollback) {
    throw new Error(`failed migration did not restore the previous topology/capability: ${JSON.stringify(afterRollback)}`)
  }
  const afterRollbackCall = await callMigrationSidecar()
  if (afterRollbackCall.auth !== 'Bearer sk-e2e-provider-key') {
    throw new Error('rolled-back model-proxy sidecar did not keep injecting the selected host credential')
  }
  const afterRollbackProbe = await service.exec(migrationSandboxName, {
    command: ['sh', '-lc', 'migrate-probe'],
    cwd: '/home/agent',
    timeoutMs: 10_000,
  })
  if (afterRollbackProbe.exitCode !== 0 || afterRollbackProbe.stdout.trim() !== migrationProbe) {
    throw new Error('rolled-back sandbox lost the preserved Agent binary')
  }

  // Read the audit feed while the sandbox is still in a proxy mode: broker
  // audit queries intentionally reject non-proxy sandboxes.
  const migrationAudit = await service.modelProxyAudit(migrationSandboxName, 50)
  const migrationAuditTypes = migrationAudit.map(event => event.type)
  for (const expected of ['sandbox.network_migrated', 'sandbox.network_migration_failed', 'sandbox.rollback']) {
    if (!migrationAuditTypes.includes(expected)) throw new Error(`network migration audit is missing ${expected}`)
  }

  const intoEgress = await service.migrateNetworkMode(migrationSandboxName, {
    networkMode: 'egress',
    expectedBinary: 'migrate-probe',
  })
  if (intoEgress.status !== 'migrated' || intoEgress.sandbox.networkMode !== 'egress') {
    throw new Error(`egress-proxy -> egress migration failed: ${JSON.stringify(intoEgress)}`)
  }
  const sidecarRemoved = await docker(['container', 'inspect', migrationSidecarName]).then(() => false).catch(() => true)
  const tokenRemoved = await readFile(migrationTokenPath, 'utf8').then(() => false).catch(() => true)
  if (!sidecarRemoved || !tokenRemoved) throw new Error('leaving the proxy family left sidecar/token artifacts behind')
  const cleanedJsonc = await service.exec(migrationSandboxName, {
    command: ['cat', '/home/agent/.config/opencode/opencode.jsonc'],
    cwd: '/tmp',
    timeoutMs: 5_000,
  })
  if (cleanedJsonc.exitCode !== 0
    || !cleanedJsonc.stdout.includes('// user migration comment')
    || !cleanedJsonc.stdout.includes('"other"')
    || cleanedJsonc.stdout.includes('she-proxy')) {
    throw new Error('leaving the proxy family corrupted user OpenCode config or left SHE provider behind')
  }

  const intoNone = await service.migrateNetworkMode(migrationSandboxName, {
    networkMode: 'none',
    expectedBinary: 'migrate-probe',
  })
  if (intoNone.status !== 'migrated' || intoNone.sandbox.networkMode !== 'none') {
    throw new Error(`egress -> none migration failed: ${JSON.stringify(intoNone)}`)
  }
  const tokenPathBeforeRecreate = join(root, 'sandboxes', sandboxName, 'model-proxy', 'token')
  const capabilityBeforeRecreate = (await service.inspect(sandboxName))?.modelProxy?.capabilityId
  const tokenBeforeRecreate = await readFile(tokenPathBeforeRecreate, 'utf8')
  await service.stop(sandboxName)
  const recreated = await service.recreate(sandboxName, { expectedBinary: 'node' })
  const tokenAfterRecreate = await readFile(tokenPathBeforeRecreate, 'utf8')
  const capabilityAfterRecreate = recreated.modelProxy?.capabilityId
  if (recreated.status !== 'stopped' || recreated.image !== sandboxImage) {
    throw new Error(`container recreate did not preserve the stopped sandbox/image: ${JSON.stringify(recreated)}`)
  }
  if (tokenBeforeRecreate !== tokenAfterRecreate || capabilityBeforeRecreate !== capabilityAfterRecreate) {
    throw new Error('container recreate unexpectedly rotated the model-proxy capability/token')
  }
  const recreateAudit = await service.modelProxyAudit(sandboxName, 30)
  if (!recreateAudit.some(event => event.type === 'sandbox.container_recreated')) {
    throw new Error('container recreate audit event is missing')
  }
  const restartedAfterRecreate = await service.start(sandboxName)
  if (restartedAfterRecreate.status !== 'running') throw new Error('sandbox did not start after container recreate')
  const recreatedTunnel = await waitForAgentTunnel(service, sandboxName)
  const recreatedAgentInfo = await unixHttpGet(recreatedTunnel.socketPath, '/api/info')
  if (recreatedAgentInfo.status !== 200 || JSON.parse(recreatedAgentInfo.body).version !== 'e2e') {
    throw new Error('Agent HTTP Unix tunnel did not survive container recreate')
  }

  process.stdout.write(`${JSON.stringify({
    ok: true,
    sandboxName,
    sidecarImage,
    sidecarWasCached,
    agentImageProbe: { node: agentImageProbe.available, missingBinary: missingBinaryProbe.available },
    logDiagnostics: 'boot-ok',
    usageBeforeRotate,
    usageAfterRotate,
    usageAfterAssign,
    usageAfterRepair,
    usageAfterReattach,
    estimatedCostBeforeDetach,
    estimatedCostUsd,
    tokenRepairOnStart: repairedTokenExists,
    detachReattach: { detached: detached.modelProxy?.detached === true, tokenRemoved: detachedTokenRemoved, reattachedCapability: reattached.modelProxy?.capabilityId },
    credentialAssign: { provider: 'openrouter', credentialId: 'openrouter-team', tokenPreserved: true },
    openCodeConfig: 'generated',
    capabilityRecovery: {
      previousCapabilityId: capabilityBeforeRecovery,
      currentCapabilityId: capabilityAfterRecovery,
      autoReissued: true,
    },
    openCodeJsoncMerge: 'comments-preserved',
    providerPath: '/inference/go/openai/v1',
    openCodeGoSessionHeader: 'session-e2e-stable',
    modelProxyAuditEvents: auditTypes,
    centralModelProxyAuditEvents: centralAudit.filter(event => event.sandboxName === sandboxName).map(event => event.type),
    health,
    agentTunnel: {
      transport: agentTunnel.transport,
      socketPath: agentTunnel.socketPath,
      socketPathBytes: Buffer.byteLength(agentTunnel.socketPath, 'utf8'),
      longSocketPathFallback: longSocketPathCase,
      httpStatus: agentInfo.status,
      version: JSON.parse(agentInfo.body).version,
    },
    containerRecreate: {
      status: recreated.status,
      image: recreated.image,
      capabilityPreserved: capabilityBeforeRecreate === capabilityAfterRecreate,
      tokenPreserved: tokenBeforeRecreate === tokenAfterRecreate,
      restarted: restartedAfterRecreate.status,
      auditEvent: 'sandbox.container_recreated',
    },
    conversion: {
      sandboxName: conversionSandboxName,
      status: converted.status,
      networkMode: converted.networkMode,
      agentBinaryPreserved: true,
      sidecarCredentialInjected: true,
      auditEvent: 'sandbox.model_proxy_converted',
    },
    networkMigration: {
      sandboxName: migrationSandboxName,
      roundTrip: ['egress', intoModelProxy.modeAfter, intoEgressProxy.modeAfter, intoEgress.modeAfter, intoNone.modeAfter],
      sidecarCredentialInjected: true,
      rollbackError: rollbackError.slice(0, 120),
      capabilityPreservedOnRollback: afterRollback.modelProxy?.capabilityId === capabilityBeforeRollback,
      sidecarRemovedOnExit: sidecarRemoved,
      tokenRemovedOnExit: tokenRemoved,
      userConfigPreserved: true,
      auditTypes: migrationAuditTypes,
    },
  }, null, 2)}\n`)
} finally {
  if (!keep) {
    if (service !== undefined) {
      if (migrationSandboxName !== undefined) {
        await service.destroy(migrationSandboxName, { preserveData: false }).catch(() => undefined)
      }
      if (conversionSandboxName !== undefined) {
        await service.destroy(conversionSandboxName, { preserveData: false }).catch(() => undefined)
      }
      await service.destroy(sandboxName, { preserveData: false }).catch(() => undefined)
    } else {
      await docker(['rm', '-f', `she-${sandboxName}`, `she-${sandboxName}-model-proxy`]).catch(() => undefined)
      await docker(['network', 'rm', `she-${sandboxName}`]).catch(() => undefined)
    }
    if (longSocketPathCase) await rm(shortRuntimeRoot, { recursive: true, force: true }).catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  } else {
    process.stdout.write(`kept E2E data at ${root}\n`)
    if (longSocketPathCase) process.stdout.write(`kept short runtime at ${shortRuntimeRoot}\n`)
  }
  await proxy?.close().catch(() => undefined)
  if (upstream !== undefined) await new Promise(resolvePromise => upstream.close(() => resolvePromise()))
}
