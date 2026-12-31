#!/usr/bin/env node
/**
 * Stable local SHE companion.
 *
 * Serves a static PWA build, proxies control-plane/broker APIs over local Unix
 * sockets, and runs allowlisted install/diagnostic jobs. It binds 127.0.0.1
 * only. This layer must not import SHE core/control/broker implementation code.
 */

import { createReadStream, existsSync } from 'node:fs'
import { access, chmod, copyFile, mkdir, mkdtemp, open, readFile, readdir, readlink, rename, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { createServer, request as httpRequest } from 'node:http'
import { spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { homedir, tmpdir, userInfo } from 'node:os'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { discoverAndPlan, scanLocalAgents } from './local-agents.mjs'
import { dockerGuidance, summarizePreflight } from './preflight.mjs'
import { authorizeWorkspace, listWorkspaceAuthorizations, removeWorkspaceAuthorization } from './workspaces.mjs'
import { releaseNeedsUpdate, withManifestCacheBuster, companionAssetUrls, releaseMetadataOf, selectChannelManifestUrl, validateCompanionManifest, validateCompanionManifestUrl, validateCoreManifestUrl, validateReleaseAssetUrl, validateReleaseMetadata } from './companion-update.mjs'
import { installCompanionBundle } from './companion-installer.mjs'
import { corsHeadersForOrigin } from './cors.mjs'
import { dockerInstallGuide, readOsRelease } from './docker-install.mjs'
import { autostartOptionsFromEnv, autostartStatus, disableAutostart, enableAutostart } from './autostart.mjs'
import { connectorStatuses, readConnectorRegistry } from './connectors.mjs'
import { ConnectorProcessManager } from './connector-process-manager.mjs'
import { DWS_CLI_PACKAGE, DWS_CLI_VERSION, describeDwsCli, managedDwsBinaryCandidates, managedDwsCurrentMarker } from './dws-connector.mjs'
import { terminateUnixSocketOwner } from './core-process.mjs'
import { SANDBOX_IMAGE_PRESETS, SANDBOX_IMAGE_SOURCES, readSandboxPreferences, writeSandboxPreferences } from './sandbox-preferences.mjs'
import { defaultFeishu4dshPaths, inspectFeishu4dsh, validateFeishu4dshPackageSpec, validateFeishu4dshProfile } from './feishu4dsh.mjs'
import { DEFAULT_FEISHU4DSH_CONNECTOR_VERSION, LATEST_FEISHU4DSH_CONNECTOR_VERSION, SHE_CONNECTOR_CLIENT_VERSION, SHE_CONNECTOR_PROTOCOL_VERSION, connectorInstallMatchesRelease, connectorPackageMismatch, evaluateFeishu4dshLatestRelease, npmResolvedPackageJsonCandidates, resolveFeishu4dshConnectorRelease, verifyFeishu4dshConnectorAsset } from './feishu4dsh-connector-release.mjs'
import { assertManagedConnectorEnvPath, defaultConnectorEnvRoot, healthPortOf, nextConnectorDefaults, parseConnectorEnvText, readManagedConnectorEnv, serializeConnectorEnv, upsertConnectorEnvValue, writeManagedConnectorEnv } from './connector-env.mjs'
import { inspectOpenCodeService, reconcileOpenCodeWorkerConfig } from './opencode-service.mjs'
import { sandboxAgentRecipeCatalog } from './sandbox-agent-recipes.mjs'
import { agentImageBuildLabelMetadata, agentImageDockerfile, agentImageInstallScript, agentImageVerifyArgs, runtimeWorkerSidecarAsset, runtimeWorkerSupportFiles, runtimeWorkerSpec, validateAgentImageBuildInput } from './sandbox-agent-image-build.mjs'
import { runtimeWorkerAssetRevision } from './runtime-worker-asset-files.mjs'
import { installedVersionsFor, readAgentVersionRegistry, recordAgentInstall, resolveSandboxAgentVersion } from './sandbox-agent-versions.mjs'
import { defaultSheHomePointerPath, resolveShePaths } from './paths.mjs'
import { migrateSheHome, planSheHomeMigration } from './home-migration.mjs'
import { relocateSheHome } from './home-relocation.mjs'
import { defaultCredentialRoot, listCredentials, refreshCredentialModels, removeCredential, setCredential, updateCredentialMetadata } from './credentials.mjs'
import { buildOperationalHealth } from './operational-health.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../..')
const distDir = process.env.SHE_PWA_DIST?.trim()
  ? resolve(process.env.SHE_PWA_DIST.trim())
  : resolve(repoRoot, 'apps/pwa/dist')
const companionVersion = JSON.parse(await readFile(join(here, 'package.json'), 'utf8')).version
const sourceCheckout = existsSync(join(repoRoot, 'pnpm-workspace.yaml')) && existsSync(join(repoRoot, 'packages'))
const DEV_JOB_KINDS = new Set(['install', 'build', 'build-all', 'test'])
const paths = resolveShePaths(process.env)
const companionInstallRoot = process.env.SHE_COMPANION_ROOT?.trim() || paths.appRoot
const companionBinDir = process.env.SHE_BIN_DIR?.trim() || paths.binDir
const childEnv = {
  ...process.env,
  SHE_HOME: paths.home,
  SHE_COMPANION_ROOT: companionInstallRoot,
  SHE_BIN_DIR: companionBinDir,
  SHE_CORE_ROOT: paths.coreRoot,
  SHE_CONFIG_HOME: paths.configRoot,
  SHE_STATE_HOME: paths.stateRoot,
  SHE_WORKSPACE_ROOT: paths.workspaceRoot,
  SHE_RUNTIME_DIR: paths.runtimeRoot,
  SHE_SANDBOX_ROOT: paths.sandboxRoot,
  SHE_BROKER_REGISTRY: join(paths.stateRoot, 'broker', 'registry.json'),
  SHE_BROKER_AUDIT: join(paths.stateRoot, 'broker', 'audit.jsonl'),
  PATH: `${companionBinDir}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH ?? ''}`,
}
const host = '127.0.0.1'
const port = Number(process.env.SHE_PWA_PORT ?? 8787)
childEnv.SHE_COMPANION_API_URL = process.env.SHE_COMPANION_API_URL?.trim() || `http://127.0.0.1:${port}`
const coreDbPath = process.env.SHE_DB_PATH?.trim() || join(paths.stateRoot, 'she.db')
const coreRoot = process.env.SHE_CORE_ROOT?.trim() || paths.coreRoot
// Core must outlive an App Shell restart, so its stdout/stderr cannot be a pipe
// owned by this companion process. A durable log file keeps child writes valid
// after companion exits; coreStatus reads the tail on demand.
const coreLogPath = process.env.SHE_CORE_LOG_FILE?.trim() || join(paths.stateRoot, 'core', 'core.log')
const workerConfigPath = process.env.SHE_WORKER_CONFIG_FILE?.trim() || join(paths.configRoot, 'worker.json')
const migrationRecordRoot = process.env.SHE_MIGRATION_RECORD_ROOT?.trim() || paths.migrationRecordRoot
const migrationWorkspaceRoot = process.env.SHE_MIGRATION_WORKSPACE_ROOT?.trim() || paths.workspaceRoot
const workspaceRegistryPath = process.env.SHE_WORKSPACE_REGISTRY?.trim() || join(paths.configRoot, 'workspaces.json')
const credentialStoreRoot = defaultCredentialRoot(paths.configRoot)
const connectorsPath = process.env.SHE_CONNECTORS_FILE?.trim() || join(paths.configRoot, 'connectors.json')
const connectorProcesses = new ConnectorProcessManager({ registryPath: connectorsPath, env: childEnv })
const connectorEnvRoot = defaultConnectorEnvRoot(process.env)
const connectorCursorRoot = join(paths.stateRoot, 'feishu4dsh')
const connectorTokenRoot = join(paths.configRoot, 'connector-tokens')
const connectorTokenRegistryPath = process.env.SHE_CONNECTOR_TOKENS_FILE?.trim() || join(paths.configRoot, 'connector-tokens.json')
const sandboxPreferencesPath = process.env.SHE_SANDBOX_PREFERENCES_FILE?.trim() || join(paths.configRoot, 'sandbox.json')
const agentVersionRegistryPath = process.env.SHE_AGENT_VERSION_REGISTRY?.trim() || join(paths.configRoot, 'agent-versions.json')
const companionSupervised = process.env.SHE_COMPANION_SUPERVISED === '1'
const launcherVersion = process.env.SHE_LAUNCHER_VERSION?.trim() || undefined
const launcherPath = join(companionInstallRoot, 'launcher.mjs')
const COMPANION_RESTART_EXIT_CODE = 75
const STABLE_CORE_MANIFEST_URL = 'https://pancong0711.github.io/she/core-release-manifest.json'
const STABLE_COMPANION_MANIFEST_URL = 'https://pancong0711.github.io/she/companion-release-manifest.json'
const DEV_CORE_MANIFEST_URL = 'https://pancong0711.github.io/she/dev/core-release-manifest.json'
const DEV_COMPANION_MANIFEST_URL = 'https://pancong0711.github.io/she/dev/companion-release-manifest.json'
const updateChannel = process.env.SHE_UPDATE_CHANNEL?.trim() === 'dev' ? 'dev' : 'stable'
const defaultCoreManifestUrl = process.env.SHE_CORE_MANIFEST_URL?.trim()
  || (updateChannel === 'dev' ? DEV_CORE_MANIFEST_URL : STABLE_CORE_MANIFEST_URL)
const defaultCompanionManifestUrl = process.env.SHE_COMPANION_MANIFEST_URL?.trim()
  || (updateChannel === 'dev' ? DEV_COMPANION_MANIFEST_URL : STABLE_COMPANION_MANIFEST_URL)
const companionBuildId = Number.isSafeInteger(Number(process.env.SHE_BUILD_ID)) ? Number(process.env.SHE_BUILD_ID) : undefined
const companionCommit = process.env.SHE_COMMIT?.trim() || undefined
const controlSocketPath = process.env.SHE_CONTROL_SOCKET?.trim() || join(paths.runtimeRoot, 'control.sock')
const controlTokenFile = process.env.SHE_TOKEN_FILE?.trim() || join(paths.configRoot, 'token')
const brokerSocketPath = process.env.SHE_BROKER_SOCKET?.trim() || join(paths.runtimeRoot, 'broker.sock')
const brokerTokenFile = process.env.SHE_BROKER_TOKEN_FILE?.trim() || join(paths.configRoot, 'broker-token')
const pairingTokenFile = process.env.SHE_PAIRING_TOKEN_FILE?.trim() || join(paths.configRoot, 'pairing-token')
const allowedOrigins = new Set(
  (process.env.SHE_ALLOWED_ORIGINS
    ?? 'https://pancong0711.github.io,http://127.0.0.1:8787,http://localhost:8787,http://127.0.0.1:5173,http://localhost:5173')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean),
)

const mime = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.ico', 'image/x-icon'],
  ['.woff2', 'font/woff2'],
])

async function readToken(path) {
  try {
    const value = (await readFile(path, 'utf8')).trim()
    return value === '' ? undefined : value
  } catch {
    return undefined
  }
}

function timingSafeEqualText(left, right) {
  const leftBuffer = Buffer.from(String(left), 'utf8')
  const rightBuffer = Buffer.from(String(right), 'utf8')
  return leftBuffer.byteLength === rightBuffer.byteLength && timingSafeEqual(leftBuffer, rightBuffer)
}

async function expectedPairingToken() {
  const fromEnv = process.env.SHE_PAIRING_TOKEN?.trim()
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv
  return await readToken(pairingTokenFile)
}

async function ensureInstallationPairingToken() {
  const fromEnv = process.env.SHE_PAIRING_TOKEN?.trim()
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv
  let token = await readToken(pairingTokenFile)
  if (token === undefined) {
    await mkdir(dirname(pairingTokenFile), { recursive: true, mode: 0o700 })
    token = randomBytes(32).toString('hex')
    await writeFile(pairingTokenFile, `${token}\n`, { mode: 0o600, flag: 'wx' }).catch(async error => {
      if (error?.code !== 'EEXIST') throw error
      token = await readToken(pairingTokenFile)
    })
    await chmod(pairingTokenFile, 0o600).catch(() => undefined)
  }
  if (token === undefined) throw new Error(`failed to initialize installation pairing token: ${pairingTokenFile}`)
  return token
}

function isLoopbackOrigin(origin) {
  if (origin === undefined || origin === null || origin === '') return true
  try {
    const url = new URL(String(origin))
    return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname.toLowerCase())
  } catch {
    return false
  }
}

/**
 * Every state-changing companion API and control/broker proxy request must
 * carry the local-action header. Requests from a non-loopback browser origin
 * (for example GitHub Pages) additionally require the installation pairing
 * token, so a compromised remote page cannot drive local mutations even
 * though CORS allows the x-she-local-action header.
 */
async function localActionFailure(request) {
  if (request.headers['x-she-local-action'] !== '1') {
    return { status: 400, message: 'missing local action header' }
  }
  if (isLoopbackOrigin(request.headers.origin)) return undefined
  const expected = await expectedPairingToken()
  if (expected === undefined) return { status: 403, message: 'installation pairing token is not configured' }
  const provided = request.headers['x-she-pairing-token']
  if (typeof provided !== 'string' || !timingSafeEqualText(provided, expected)) {
    return { status: 403, message: 'invalid or missing installation pairing token' }
  }
  return undefined
}

async function ensureConnectorScopedToken(connectorId) {
  const safeId = connectorId.replace(/[^A-Za-z0-9._-]/g, '_')
  const tokenFile = join(connectorTokenRoot, `${safeId}.token`)
  await mkdir(connectorTokenRoot, { recursive: true, mode: 0o700 })
  await chmod(connectorTokenRoot, 0o700).catch(() => undefined)
  let token = await readToken(tokenFile)
  if (token === undefined) {
    token = randomBytes(32).toString('hex')
    await writeFile(tokenFile, `${token}\n`, { mode: 0o600, flag: 'wx' }).catch(async error => {
      if (error?.code !== 'EEXIST') throw error
      token = await readToken(tokenFile)
    })
    if (token === undefined) throw new Error(`failed to create connector token: ${tokenFile}`)
    await chmod(tokenFile, 0o600).catch(() => undefined)
  }
  const tokenHash = createHash('sha256').update(token, 'utf8').digest('hex')
  let registry = { schema: 1, tokens: [] }
  try {
    const parsed = JSON.parse(await readFile(connectorTokenRegistryPath, 'utf8'))
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.tokens)) registry = parsed
  } catch {
    // First connector token or unreadable registry starts clean.
  }
  const tokens = registry.tokens.filter(item => item && item.connectorId !== connectorId)
  tokens.push({ connectorId, tokenHash })
  const next = { schema: 1, tokens }
  const temporary = `${connectorTokenRegistryPath}.${String(process.pid)}.${randomUUID()}.tmp`
  await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
  await rename(temporary, connectorTokenRegistryPath)
  await chmod(connectorTokenRegistryPath, 0o600).catch(() => undefined)
  return tokenFile
}

/**
 * Upgrade pre-scoped Connector env files that still authenticate with the full
 * owner control token. Matching is by resolved path *and* token content, so
 * symlinks/copied legacy token files are migrated too. A connector env that
 * omits SHE_TOKEN_FILE is also repaired when it would inherit the owner token
 * from the companion process or the connector's default token location.
 *
 * The scope token file is minted once and only the SHE_TOKEN_FILE reference is
 * rewritten; unrelated connector secrets remain untouched.
 */
async function migrateLegacyConnectorTokens() {
  let registry
  try {
    registry = await readConnectorRegistry(connectorsPath)
  } catch {
    return 0
  }
  const ownerToken = await readToken(controlTokenFile)
  const resolvedControlTokenFile = resolve(controlTokenFile)
  const inheritedTokenFile = process.env.SHE_TOKEN_FILE?.trim()
    || join(homedir(), '.config', 'she', 'token')
  let migrated = 0
  for (const connector of registry.connectors ?? []) {
    if (typeof connector.envFile !== 'string' || connector.envFile.trim() === '') continue
    let envPath
    try {
      envPath = assertManagedConnectorEnvPath(connector.envFile, connectorEnvRoot)
    } catch {
      continue
    }
    let content
    try {
      content = await readFile(envPath, 'utf8')
    } catch {
      continue
    }
    const env = parseConnectorEnvText(content)
    const isDwsEnv = connector.channel === 'dws'
      || typeof env.DWS_CLIENT_ID === 'string'
      || typeof env.DWS_CLIENT_SECRET === 'string'
      || typeof env.DWS_UNIFIED_APP_ID === 'string'
    if (isDwsEnv) {
      const scopedTokenFile = await ensureConnectorScopedToken(connector.id)
      let next = content
      if (env.SHE_CONNECTOR_TOKEN_FILE !== scopedTokenFile) {
        next = upsertConnectorEnvValue(next, 'SHE_CONNECTOR_TOKEN_FILE', scopedTokenFile)
      }
      if (typeof env.SHE_TOKEN_FILE === 'string' && env.SHE_TOKEN_FILE.trim() !== '' && env.SHE_TOKEN_FILE.trim() !== scopedTokenFile) {
        next = upsertConnectorEnvValue(next, 'SHE_TOKEN_FILE', scopedTokenFile)
      }
      if (next !== content) {
        await writeManagedConnectorEnv(envPath, next, connectorEnvRoot)
        migrated += 1
      }
      continue
    }
    const configuredTokenFile = typeof env.SHE_TOKEN_FILE === 'string' && env.SHE_TOKEN_FILE.trim() !== ''
      ? env.SHE_TOKEN_FILE.trim()
      : inheritedTokenFile
    let usesOwnerToken = resolve(configuredTokenFile) === resolvedControlTokenFile
    if (!usesOwnerToken && ownerToken !== undefined) {
      const configuredToken = await readToken(configuredTokenFile)
      if (configuredToken !== undefined && timingSafeEqualText(configuredToken, ownerToken)) usesOwnerToken = true
    }
    if (!usesOwnerToken) continue
    const scopedTokenFile = await ensureConnectorScopedToken(connector.id)
    const next = upsertConnectorEnvValue(content, 'SHE_TOKEN_FILE', scopedTokenFile)
    await writeManagedConnectorEnv(envPath, next, connectorEnvRoot)
    migrated += 1
  }
  return migrated
}

function securityHeaders(response, contentType) {
  response.setHeader('x-content-type-options', 'nosniff')
  response.setHeader('referrer-policy', 'no-referrer')
  response.setHeader('x-frame-options', 'DENY')
  response.setHeader(
    'content-security-policy',
    "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; manifest-src 'self'; worker-src 'self' blob:",
  )
  if (contentType !== undefined) response.setHeader('content-type', contentType)
}

const JOB_KINDS = new Map([
  ['doctor', '环境检查'],
  ['bootstrap', '用户级环境准备'],
  ['install', '安装依赖'],
  ['build', '构建 PWA'],
  ['build-all', '构建全部'],
  ['test', '运行测试'],
  ['core-update', 'Core 更新'],
  ['she-update', 'SHE 更新（Core + App Shell）'],
  ['agent-migrate', 'AI agent 容器化迁移'],
  ['feishu4dsh-install', '安装/更新 feishu4dsh dsh 插件'],
  ['feishu4dsh-connector-install', '安装/更新 feishu4dsh standalone connector'],
  ['dws-cli-install', '安装/更新 dws CLI（宿主侧钉钉连接器）'],
  ['agent-image-build', '构建预装 Agent 的 sandbox 镜像'],
])
const jobs = new Map()
let activeJobId = null
let lastPreflight = null
let coreChild = null
let coreStartedAt = null
let coreLastError = null
let lastUpdate = null
let latestSheUpdateJobId = null
const coreLogs = []

function jobSummary(job) {
  return {
    id: job.id,
    kind: job.kind,
    status: job.status,
    createdAt: job.createdAt,
    startedAt: job.startedAt ?? null,
    finishedAt: job.finishedAt ?? null,
    exitCode: job.exitCode ?? null,
  }
}

function appendJobEvent(job, event) {
  const value = { at: Date.now(), ...event }
  job.events.push(value)
  for (const listener of job.listeners) listener(value)
}

function appendLog(job, stream, text) {
  const lines = String(text).replace(/\r/g, '').split('\n')
  for (const line of lines) {
    if (line === '') continue
    appendJobEvent(job, { type: 'log', stream, text: line })
  }
}

function runCommand(job, command, args, { allowFailure = false, env } = {}) {
  appendJobEvent(job, { type: 'system', text: `$ ${[command, ...args].join(' ')}` })
  return new Promise(resolvePromise => {
    let settled = false
    const child = spawn(command, args, {
      cwd: repoRoot,
      env: { ...childEnv, CI: '1', ...(env ?? {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const finish = result => {
      if (settled) return
      settled = true
      resolvePromise(result)
    }
    child.stdout.on('data', chunk => appendLog(job, 'stdout', chunk.toString('utf8')))
    child.stderr.on('data', chunk => appendLog(job, 'stderr', chunk.toString('utf8')))
    child.on('error', error => {
      appendJobEvent(job, { type: 'system', text: `spawn failed: ${error.message}` })
      if (allowFailure) finish({ code: 127, ok: false })
      else finish({ code: 127, ok: false })
    })
    child.on('close', code => finish({ code: code ?? 1, ok: code === 0 || allowFailure }))
  })
}

function captureCommand(job, command, args) {
  if (job !== undefined) appendJobEvent(job, { type: 'system', text: `$ ${[command, ...args].join(' ')}` })
  return new Promise(resolvePromise => {
    let settled = false
    const stdout = []
    const stderr = []
    const child = spawn(command, args, {
      cwd: repoRoot,
      env: { ...childEnv, CI: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const finish = result => {
      if (settled) return
      settled = true
      resolvePromise(result)
    }
    child.stdout.on('data', chunk => {
      const text = chunk.toString('utf8')
      stdout.push(text)
      if (job !== undefined) appendLog(job, 'stdout', text)
    })
    child.stderr.on('data', chunk => {
      const text = chunk.toString('utf8')
      stderr.push(text)
      if (job !== undefined) appendLog(job, 'stderr', text)
    })
    child.on('error', error => {
      const message = error?.code === 'ENOENT'
        ? `command not found: ${command}`
        : `failed to start ${command}: ${error.message}`
      if (job !== undefined) appendJobEvent(job, { type: 'system', text: message })
      finish({ code: 127, ok: false, stdout: '', stderr: message })
    })
    child.on('close', code => finish({
      code: code ?? 1,
      ok: code === 0,
      stdout: stdout.join('').trim(),
      stderr: stderr.join('').trim(),
    }))
  })
}

function parseMajorMinor(version) {
  const match = /^v?([0-9]+)\.([0-9]+)/.exec(version.trim())
  return match === null ? undefined : { major: Number(match[1]), minor: Number(match[2]) }
}

function nodeVersionSupported(version) {
  const parsed = parseMajorMinor(version)
  if (parsed === undefined) return false
  return parsed.major === 22 ? parsed.minor >= 19 : parsed.major >= 24
}

function pnpmVersionSupported(version) {
  const parsed = parseMajorMinor(version)
  if (parsed === undefined) return false
  return parsed.major > 11 || (parsed.major === 11 && parsed.minor >= 22)
}

async function runPreflight(job) {
  const checks = []
  const add = (status, label, detail, options = {}) => {
    const check = {
      type: 'check',
      status,
      label,
      detail,
      requirement: options.requirement ?? 'recommended',
      ...(options.feature === undefined ? {} : { feature: options.feature }),
      ...(options.remediation === undefined ? {} : { remediation: options.remediation }),
    }
    checks.push(check)
    appendJobEvent(job, check)
  }
  const checkPath = async (label, path, options = {}) => {
    try {
      const info = await stat(path)
      const kind = info.isSocket() ? 'socket' : info.isFile() ? 'file' : info.isDirectory() ? 'directory' : 'path'
      add('ok', label, `${path} (${kind})`, options)
    } catch {
      add('warn', label, `missing: ${path}`, {
        ...options,
        ...(options.remediation === undefined ? { remediation: '启动对应的 SHE core 组件后重新检查。' } : {}),
      })
    }
  }

  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined
  add(
    uid === 0 ? 'fail' : 'ok',
    'user',
    uid === undefined ? 'uid unavailable on this platform' : uid === 0 ? 'SHE companion must not run as root' : `uid=${String(uid)}; no sudo/root execution`,
    { requirement: 'required', remediation: '使用普通用户重新运行 SHE companion；不要使用 sudo 或 root。' },
  )

  const nodeVersion = process.versions.node
  add(
    nodeVersionSupported(nodeVersion) ? 'ok' : 'fail',
    'Node.js',
    `v${nodeVersion}; required ^22.19.0 || >=24.0.0`,
    { requirement: 'required', remediation: '安装 Node.js ^22.19.0 或 >=24.0.0 后重启 companion。' },
  )

  const pnpmCommand = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
  const pnpmResult = await captureCommand(job, pnpmCommand, ['--version'])
  add(
    pnpmResult.ok && pnpmVersionSupported(pnpmResult.stdout) ? 'ok' : 'fail',
    'pnpm',
    pnpmResult.ok ? `${pnpmResult.stdout}; required >=11.22.0` : (pnpmResult.stderr || 'not found'),
    { requirement: 'required', remediation: '点击“用户级环境准备（不请求 root）”，或按文档安装 pnpm >=11.22.0。' },
  )

  const gitResult = await captureCommand(job, 'git', ['--version'])
  add(
    gitResult.ok ? 'ok' : 'warn',
    'git',
    gitResult.ok ? gitResult.stdout : (gitResult.stderr || 'not installed; needed for clone/update'),
    { requirement: 'recommended', remediation: '如需从源码克隆或更新仓库，请由你本人安装 git。' },
  )

  // A sandbox runtime is optional for companion/core/worker basics but
  // required for broker containers, Sandboxes and Agent Migration.
  const dockerResult = await captureCommand(job, 'docker', ['version', '--format', '{{.Server.Version}}'])
  let dockerSecurity
  if (dockerResult.ok) {
    dockerSecurity = await captureCommand(job, 'docker', ['info', '--format', '{{json .SecurityOptions}}'])
    if (dockerSecurity.ok && dockerSecurity.stdout.includes('rootless')) {
      add('ok', 'Docker sandbox runtime', `rootless Docker ${dockerResult.stdout}`, {
        requirement: 'sandbox',
        feature: 'sandbox',
      })
    } else {
      add(
        'warn',
        'Docker sandbox runtime',
        `Docker ${dockerResult.stdout} 可访问，但未检测到 rootless；通过 docker 组访问可能是 root-equivalent。`,
        {
          requirement: 'sandbox',
          feature: 'sandbox',
          remediation: '如需要更强隔离，由你本人改用 rootless Docker；SHE 不会伪装它是 rootless。',
        },
      )
    }
  } else {
    const guidance = dockerGuidance(dockerResult)
    add('warn', 'Docker sandbox runtime', guidance.detail, {
      requirement: 'sandbox',
      feature: 'sandbox',
      remediation: guidance.remediation,
    })
  }

  await checkPath('control-plane build', join(repoRoot, 'apps/control-plane/dist/main.js'), {
    requirement: 'development',
    feature: 'control-plane',
    remediation: '开发态运行 `pnpm build`；安装版应通过 Core 更新安装 core bundle。',
  })
  await checkPath('broker build', join(repoRoot, 'apps/broker/dist/main.js'), {
    requirement: 'development',
    feature: 'broker',
    remediation: '开发态运行 `pnpm build`；安装版应通过 Core 更新安装 core bundle。',
  })
  await checkPath('PWA build', join(distDir, 'index.html'), {
    requirement: 'development',
    feature: 'pwa',
    remediation: '开发态运行 `pnpm pwa:build`。',
  })
  await checkPath('control socket', controlSocketPath, {
    requirement: 'runtime',
    feature: 'control-plane',
    remediation: '在 Install & Doctor 的 Core 版本与更新中安装/启动 core。',
  })
  await checkPath('broker socket', brokerSocketPath, {
    requirement: 'runtime',
    feature: 'broker',
    remediation: '在 Install & Doctor 的 Core 版本与更新中安装/启动 core（broker 随 core 启动）。',
  })

  if (process.platform === 'linux') {
    const userSystemd = await captureCommand(job, 'systemctl', ['--user', 'show-environment'])
    add(
      userSystemd.ok ? 'ok' : 'warn',
      'systemd --user',
      userSystemd.ok ? 'user systemd manager is available' : (userSystemd.stderr || 'systemctl --user unavailable'),
      {
        requirement: 'persistence',
        feature: 'persistence',
        remediation: '无桌面/远程部署需要可用的 user systemd；请由你本人检查登录会话和 systemd 配置。',
      },
    )
    const username = userInfo().username
    const linger = await captureCommand(job, 'loginctl', ['show-user', username, '-p', 'Linger'])
    const lingerEnabled = linger.ok && /(?:^|\n)Linger=yes(?:\n|$)/.test(linger.stdout)
    add(
      lingerEnabled ? 'ok' : 'warn',
      'headless persistence (linger)',
      lingerEnabled ? `Linger=yes for ${username}` : (linger.ok ? linger.stdout.trim() || 'Linger=no' : (linger.stderr || 'loginctl unavailable')),
      {
        requirement: 'persistence',
        feature: 'persistence',
        remediation: `由你本人执行 sudo loginctl enable-linger "${username}"；否则退出 SSH/最后一个登录会话后，rootless Docker 和用户级 companion 服务可能停止。`,
      },
    )
  }

  try {
    const auto = await autostartStatus(autostartOptionsFromEnv())
    add(
      auto.enabled ? 'ok' : 'warn',
      'Companion login autostart',
      `${auto.mode}${auto.path === null ? '' : `: ${auto.path}`}`,
      {
        requirement: 'persistence',
        feature: 'persistence',
        remediation: 'Settings → Companion 版本与生命周期 → 启用登录自启动。',
      },
    )
  } catch (error) {
    add('warn', 'Companion login autostart', error.message, {
      requirement: 'persistence',
      feature: 'persistence',
      remediation: 'Settings → Companion 版本与生命周期 → 启用登录自启动。',
    })
  }

  const controlProbe = await probeSocket(controlSocketPath, controlTokenFile)
  if (controlProbe.reachable) {
    // Host OpenCode is optional/legacy. Agent runtime recommendations live in
    // sandbox recipes, so do not emit a preflight warning when no local
    // OpenCode service is installed.
    try {
      const gateway = await gatewayStatus()
      if (gateway.config.enabled) {
        add(
          gateway.adapter.reachable ? 'ok' : 'warn',
          'feishu4dsh adapter health',
          gateway.adapter.reachable ? `HTTP ${String(gateway.adapter.httpStatus ?? 200)}` : (gateway.adapter.detail ?? 'unreachable'),
          {
            requirement: 'gateway',
            feature: 'gateway',
            remediation: '确认 feishu4dsh 已启动，并在 Gateway 页面配置 loopback health URL。',
          },
        )
      }
    } catch (error) {
      add('warn', 'feishu4dsh adapter health', error.message, {
        requirement: 'gateway',
        feature: 'gateway',
        remediation: '打开 Gateway 页面检查 adapter 配置。',
      })
    }
  }

  const outcome = summarizePreflight(checks, dockerResult.ok)
  const { failures, warnings, ok, sandboxReady, summary } = outcome
  lastPreflight = { at: Date.now(), ok, sandboxReady, checks, warnings, summary }
  if (ok) {
    appendJobEvent(job, { type: 'system', text: 'preflight passed: required toolchain is ready.' })
    if (warnings.length > 0) {
      appendJobEvent(job, { type: 'system', text: `preflight completed with ${String(warnings.length)} warning(s); optional/full capabilities may be unavailable.` })
      for (const warning of warnings) {
        appendJobEvent(job, {
          type: 'system',
          text: `${warning.label} 不可用或有风险：${warning.detail}${warning.remediation === undefined ? '' : ` 修复：${warning.remediation}`}`,
        })
      }
    }
  } else {
    appendJobEvent(job, { type: 'system', text: 'preflight failed; fix required checks before continuing.' })
    for (const failure of failures) {
      appendJobEvent(job, {
        type: 'system',
        text: `${failure.label} 不满足要求：${failure.detail}${failure.remediation === undefined ? '' : ` 修复：${failure.remediation}`}`,
      })
    }
  }
  return { ok, sandboxReady, checks, warnings, failures, summary }
}


function expandHome(path) {
  if (path === '~') return homedir()
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : path
}

function defaultWorkerConfig(openCodeService) {
  const providerId = process.env.SHE_AGENT_MODEL_PROVIDER?.trim() || ''
  const modelId = process.env.SHE_AGENT_MODEL_ID?.trim() || ''
  const variant = process.env.SHE_AGENT_MODEL_VARIANT?.trim() || ''
  const effort = process.env.SHE_AGENT_MODEL_EFFORT?.trim() || ''
  return {
    schema: 1,
    enabled: process.env.SHE_WORKER_ENABLED !== '0',
    opencodeUrl: process.env.SHE_OPENCODE_URL?.trim() || openCodeService?.url || 'http://127.0.0.1:49375',
    opencodeUsername: process.env.SHE_OPENCODE_USERNAME?.trim() || openCodeService?.username || 'opencode',
    opencodePasswordFile: process.env.SHE_OPENCODE_PASSWORD_FILE?.trim() || openCodeService?.credentialFile || expandHome('~/.config/opencode/service.json'),
    workspacePath: process.env.SHE_WORKSPACE_PATH?.trim() || join(paths.workspaceRoot, 'default'),
    pollIntervalMs: Number(process.env.SHE_WORKER_POLL_MS ?? 1_000),
    leaseTtlMs: Number(process.env.SHE_WORKER_LEASE_TTL_MS ?? 300_000),
    concurrency: Number(process.env.SHE_WORKER_CONCURRENCY ?? 2),
    ...(providerId !== '' && modelId !== '' ? { model: { providerId, modelId, ...(variant === '' ? {} : { variant }), ...(effort === '' ? {} : { effort }) } } : {}),
  }
}

async function readWorkerConfig(openCodeService) {
  const detectedOpenCode = openCodeService ?? await inspectOpenCodeService().catch(() => undefined)
  const defaults = defaultWorkerConfig(detectedOpenCode)
  try {
    const parsed = JSON.parse(await readFile(workerConfigPath, 'utf8'))
    if (parsed?.schema !== 1) throw new Error('invalid worker config schema')
    const merged = {
      ...defaults,
      ...parsed,
      pollIntervalMs: Number(parsed.pollIntervalMs ?? defaults.pollIntervalMs),
      leaseTtlMs: Number(parsed.leaseTtlMs ?? defaults.leaseTtlMs),
      concurrency: Number(parsed.concurrency ?? defaults.concurrency),
    }
    // Old versions filled the Settings form with a hard-coded URL/config path.
    // If OpenCode's --service state file advertises a different loopback URL
    // and the user never changed those two legacy defaults, follow the live
    // service instead of sending every task to a stale port.
    const legacyConfigFile = resolve(expandHome('~/.config/opencode/service.json'))
    return reconcileOpenCodeWorkerConfig(merged, detectedOpenCode, legacyConfigFile)
  } catch (error) {
    if (error?.code === 'ENOENT') return defaults
    throw error
  }
}

function validateWorkerConfig(input, defaults = defaultWorkerConfig()) {
  const workspacePath = expandHome(String(input.workspacePath ?? defaults.workspacePath).trim())
  const passwordFile = expandHome(String(input.opencodePasswordFile ?? defaults.opencodePasswordFile).trim())
  if (!resolve(workspacePath).startsWith('/')) throw new Error('workspacePath must be absolute')
  if (!resolve(passwordFile).startsWith('/')) throw new Error('opencodePasswordFile must be absolute')
  const opencodeUrl = String(input.opencodeUrl ?? defaults.opencodeUrl).trim()
  if (!/^https?:\/\//.test(opencodeUrl)) throw new Error('opencodeUrl must be http(s)')
  const pollIntervalMs = Number(input.pollIntervalMs ?? defaults.pollIntervalMs)
  const leaseTtlMs = Number(input.leaseTtlMs ?? defaults.leaseTtlMs)
  const concurrency = Number(input.concurrency ?? defaults.concurrency)
  if (!Number.isInteger(pollIntervalMs) || pollIntervalMs < 100) throw new Error('pollIntervalMs must be >= 100')
  if (!Number.isInteger(leaseTtlMs) || leaseTtlMs < 1_000) throw new Error('leaseTtlMs must be >= 1000')
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32) throw new Error('concurrency must be an integer between 1 and 32')
  const modelInput = input.model
  const model = modelInput !== undefined && modelInput !== null
    ? {
        providerId: String(modelInput.providerId ?? '').trim(),
        modelId: String(modelInput.modelId ?? '').trim(),
        ...(String(modelInput.variant ?? '').trim() === '' ? {} : { variant: String(modelInput.variant).trim() }),
        ...(String(modelInput.effort ?? '').trim() === '' ? {} : { effort: String(modelInput.effort).trim() }),
      }
    : undefined
  if (model !== undefined && (model.providerId === '' || model.modelId === '')) throw new Error('model providerId/modelId are required')
  return {
    schema: 1,
    enabled: input.enabled === true,
    opencodeUrl: opencodeUrl.replace(/\/+$/, ''),
    opencodeUsername: String(input.opencodeUsername ?? defaults.opencodeUsername).trim() || 'opencode',
    opencodePasswordFile: resolve(passwordFile),
    workspacePath: resolve(workspacePath),
    pollIntervalMs,
    leaseTtlMs,
    concurrency,
    ...(model === undefined ? {} : { model }),
  }
}

async function saveWorkerConfig(input) {
  const openCodeService = await inspectOpenCodeService().catch(() => undefined)
  const validated = validateWorkerConfig(input, defaultWorkerConfig(openCodeService))
  const legacyConfigFile = resolve(expandHome('~/.config/opencode/service.json'))
  const config = reconcileOpenCodeWorkerConfig(validated, openCodeService, legacyConfigFile)
  await mkdir(dirname(workerConfigPath), { recursive: true, mode: 0o700 })
  await writeFile(workerConfigPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
  return config
}

function workerEnvFromConfig(config) {
  return {
    SHE_WORKER_ENABLED: config.enabled ? '1' : '0',
    SHE_OPENCODE_URL: config.opencodeUrl,
    SHE_OPENCODE_USERNAME: config.opencodeUsername,
    SHE_OPENCODE_PASSWORD_FILE: config.opencodePasswordFile,
    SHE_BROKER_SOCKET: brokerSocketPath,
    SHE_BROKER_TOKEN_FILE: brokerTokenFile,
    SHE_WORKSPACE_PATH: config.workspacePath,
    SHE_WORKER_POLL_MS: String(config.pollIntervalMs),
    SHE_WORKER_LEASE_TTL_MS: String(config.leaseTtlMs),
    SHE_WORKER_CONCURRENCY: String(config.concurrency ?? 2),
    ...(config.model === undefined ? {} : {
      SHE_AGENT_MODEL_PROVIDER: config.model.providerId,
      SHE_AGENT_MODEL_ID: config.model.modelId,
      ...(config.model.variant === undefined ? {} : { SHE_AGENT_MODEL_VARIANT: config.model.variant }),
      ...(config.model.effort === undefined ? {} : { SHE_AGENT_MODEL_EFFORT: config.model.effort }),
    }),
  }
}

function recordCoreOutput(stream, text, job) {
  for (const line of String(text).replace(/\r/g, '').split('\n')) {
    if (line === '') continue
    coreLogs.push({ at: Date.now(), stream, text: line })
    while (coreLogs.length > 300) coreLogs.shift()
    if (job !== undefined) appendJobEvent(job, { type: 'log', stream, text: line })
  }
}

/** Read the most recent lines from the durable core log without loading it all. */
async function readCoreLogTail(limit = 20) {
  try {
    const info = await stat(coreLogPath)
    if (!info.isFile() || info.size <= 0) return []
    const maxBytes = 64 * 1024
    const start = Math.max(0, info.size - maxBytes)
    const length = info.size - start
    const handle = await open(coreLogPath, 'r')
    try {
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buffer, 0, length, start)
      return buffer.subarray(0, bytesRead).toString('utf8')
        .replace(/\r/g, '')
        .split('\n')
        .filter(line => line !== '')
        .slice(-limit)
        .map(text => ({ at: Date.now(), stream: 'stdout', text }))
    } finally {
      await handle.close()
    }
  } catch {
    return []
  }
}

async function readCurrentCoreVersion() {
  try {
    const target = await readlink(join(coreRoot, 'current'))
    const version = (await readFile(join(coreRoot, 'current', 'VERSION'), 'utf8')).trim()
    return { target, version }
  } catch {
    return undefined
  }
}

async function readPreviousCoreVersion() {
  try {
    const target = await readlink(join(coreRoot, 'previous'))
    const version = (await readFile(join(coreRoot, 'previous', 'VERSION'), 'utf8')).trim()
    return { target, version }
  } catch {
    return undefined
  }
}

async function operationalHealthStatus() {
  const probes = await Promise.all([
    probeSocket(controlSocketPath, controlTokenFile),
    probeSocket(brokerSocketPath, brokerTokenFile),
    listCredentials(credentialStoreRoot).catch(error => error),
  ])
  const controlProbe = probes[0]
  const brokerProbe = probes[1]
  const credentialsResult = probes[2]
  const errors = []
  if (controlProbe.reachable !== true) errors.push(`control plane: ${controlProbe.error ?? 'unreachable'}`)
  if (brokerProbe.reachable !== true) errors.push(`broker: ${brokerProbe.error ?? 'unreachable'}`)
  const credentialCount = Array.isArray(credentialsResult) ? credentialsResult.length : null
  if (!Array.isArray(credentialsResult)) errors.push(`credentials: ${credentialsResult instanceof Error ? credentialsResult.message : String(credentialsResult)}`)

  const [healthResult, snapshotResult, agentsResult, proxyStatusResult, capabilitiesResult, sandboxesResult, connectorsResult] = await Promise.allSettled([
    controlProbe.reachable === true ? requestControlJson('GET', '/v1/health') : Promise.reject(new Error('control plane unreachable')),
    controlProbe.reachable === true ? requestControlJson('GET', '/v1/snapshot') : Promise.reject(new Error('control plane unreachable')),
    controlProbe.reachable === true ? requestControlJson('GET', '/v1/agents') : Promise.reject(new Error('control plane unreachable')),
    controlProbe.reachable === true ? requestControlJson('GET', '/v1/admin/model-proxy/status') : Promise.reject(new Error('control plane unreachable')),
    controlProbe.reachable === true ? requestControlJson('GET', '/v1/admin/model-proxy/capabilities') : Promise.reject(new Error('control plane unreachable')),
    brokerProbe.reachable === true ? requestBrokerJson('GET', '/v1/sandboxes') : Promise.reject(new Error('broker unreachable')),
    connectorStatuses(connectorsPath, { env: childEnv }),
  ])
  const values = [healthResult, snapshotResult, agentsResult, proxyStatusResult, capabilitiesResult, sandboxesResult, connectorsResult]
  const labels = ['control health', 'control snapshot', 'agents', 'model proxy status', 'model proxy capabilities', 'sandboxes', 'connectors']
  for (let index = 0; index < values.length; index += 1) {
    const result = values[index]
    if (result.status === 'rejected') errors.push(`${labels[index]}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`)
  }
  return buildOperationalHealth({
    now: Date.now(),
    companion: { version: companionVersion, supervised: companionSupervised },
    control: {
      reachable: controlProbe.reachable === true,
      ...(controlProbe.error === undefined ? {} : { error: controlProbe.error }),
    },
    controlHealth: healthResult.status === 'fulfilled' ? healthResult.value : null,
    broker: {
      reachable: brokerProbe.reachable === true,
      ...(brokerProbe.error === undefined ? {} : { error: brokerProbe.error }),
    },
    modelProxy: proxyStatusResult.status === 'fulfilled' ? proxyStatusResult.value : null,
    credentialCount,
    capabilityCount: capabilitiesResult.status === 'fulfilled' && Array.isArray(capabilitiesResult.value)
      ? capabilitiesResult.value.length
      : null,
    sandboxes: sandboxesResult.status === 'fulfilled' && Array.isArray(sandboxesResult.value) ? sandboxesResult.value : [],
    agents: agentsResult.status === 'fulfilled' && Array.isArray(agentsResult.value) ? agentsResult.value : [],
    tasks: snapshotResult.status === 'fulfilled' && Array.isArray(snapshotResult.value?.tasks) ? snapshotResult.value.tasks : [],
    connectors: connectorsResult.status === 'fulfilled' && Array.isArray(connectorsResult.value?.connectors) ? connectorsResult.value.connectors : [],
    errors,
  })
}

async function coreStatus() {
  const [current, previous, controlPlane, broker, logTail] = await Promise.all([
    readCurrentCoreVersion(),
    readPreviousCoreVersion(),
    probeSocket(controlSocketPath, controlTokenFile),
    probeSocket(brokerSocketPath, brokerTokenFile),
    readCoreLogTail(20),
  ])
  const externallyRunning = coreChild === null && controlPlane.reachable
  return {
    supervisor: {
      state: coreChild !== null || externallyRunning ? 'running' : 'stopped',
      external: externallyRunning,
      pid: coreChild?.pid ?? null,
      startedAt: coreStartedAt,
      lastError: coreLastError,
      logs: [...logTail, ...coreLogs].slice(-20),
    },
    installed: {
      root: coreRoot,
      current: current?.version ?? null,
      currentTarget: current?.target ?? null,
      previous: previous?.version ?? null,
      previousTarget: previous?.target ?? null,
    },
    controlPlane,
    broker,
    lastUpdate,
  }
}

function feishu4dshConnectorPrefix(version) {
  return join(paths.home, 'tools', 'feishu4dsh', version)
}

function feishu4dshConnectorCacheDir(version) {
  return join(paths.home, 'tools', 'feishu4dsh', '.cache', version)
}

const feishu4dshNpmCacheDir = join(paths.home, 'tools', 'feishu4dsh', '.npm-cache')
const FEISHU4DSH_LATEST_RELEASE_API = 'https://api.github.com/repos/pancong0711/feishu4dsh/releases/latest'
let feishu4dshLatestReleaseCache = { at: 0, value: null }

async function connectorBinaryStatus(job, binary) {
  const result = await captureCommand(job, binary, ['--version'])
  return {
    ok: result.ok,
    version: result.ok ? (result.stdout.split(/\s+/)[0] || result.stdout) : null,
    detail: result.ok ? undefined : result.stderr || `${binary} is not available in PATH`,
  }
}

async function readInstalledPackageVersion(connectorVersion, packageName) {
  if (connectorVersion === null || connectorVersion === '') return null
  const candidates = npmResolvedPackageJsonCandidates(feishu4dshConnectorPrefix(connectorVersion), 'feishu4dsh', packageName)
  for (const packageFile of candidates) {
    try {
      const parsed = JSON.parse(await readFile(packageFile, 'utf8'))
      if (typeof parsed?.version === 'string' && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(parsed.version)) return parsed.version
    } catch {
      // Try the next npm global layout.
    }
  }
  return null
}

async function feishu4dshConnectorStatus(job) {
  const [feishu, dingtalk] = await Promise.all([
    connectorBinaryStatus(job, 'feishu4dsh-gateway'),
    connectorBinaryStatus(job, 'dingtalk4dsh-gateway'),
  ])
  const installed = feishu.ok && dingtalk.ok
  const [sheClientVersion, sheProtocolVersion] = await Promise.all([
    readInstalledPackageVersion(feishu.version, '@she/client'),
    readInstalledPackageVersion(feishu.version, '@she/protocol'),
  ])
  return {
    schema: 1,
    installed,
    binary: 'feishu4dsh-gateway',
    version: feishu.version,
    targetVersion: LATEST_FEISHU4DSH_CONNECTOR_VERSION,
    sheClientVersion,
    sheClientTargetVersion: SHE_CONNECTOR_CLIENT_VERSION,
    sheProtocolVersion,
    sheProtocolTargetVersion: SHE_CONNECTOR_PROTOCOL_VERSION,
    ...(feishu.detail === undefined ? {} : { detail: feishu.detail }),
    dingtalkInstalled: dingtalk.ok,
    dingtalkVersion: dingtalk.version,
    ...(dingtalk.detail === undefined ? {} : { dingtalkDetail: dingtalk.detail }),
    installRoot: join(paths.home, 'tools', 'feishu4dsh'),
    packageName: 'feishu4dsh',
  }
}

async function feishu4dshLatestReleaseStatus(refresh = false) {
  if (!refresh && feishu4dshLatestReleaseCache.value !== null && Date.now() - feishu4dshLatestReleaseCache.at < 60_000) {
    return feishu4dshLatestReleaseCache.value
  }
  try {
    const response = await fetch(FEISHU4DSH_LATEST_RELEASE_API, {
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': `she-companion/${companionVersion}`,
      },
      signal: AbortSignal.timeout(8_000),
    })
    if (!response.ok) throw new Error(`GitHub release check returned HTTP ${String(response.status)}`)
    const value = evaluateFeishu4dshLatestRelease(await response.json())
    feishu4dshLatestReleaseCache = { at: Date.now(), value }
    return value
  } catch (error) {
    const value = {
      status: 'unavailable',
      checkedAt: Date.now(),
      verifiedVersion: LATEST_FEISHU4DSH_CONNECTOR_VERSION,
      installable: false,
      updateAvailable: false,
      error: `无法检查 feishu4dsh 上游最新版：${error instanceof Error ? error.message : String(error)}`,
    }
    feishu4dshLatestReleaseCache = { at: 0, value: null }
    return value
  }
}

async function fetchFeishu4dshConnectorAsset(job, asset) {
  const urls = [...new Set([asset.url, asset.fallbackUrl].filter(url => typeof url === 'string' && url !== ''))]
  let lastError
  for (const url of urls) {
    try {
      appendJobEvent(job, { type: 'system', text: `downloading ${asset.fileName}: ${url}` })
      return await fetchBytesWithCurlFallback(url, 120_000)
    } catch (error) {
      lastError = error
      appendJobEvent(job, {
        type: 'system',
        text: `download failed for ${asset.fileName}: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  }
  throw new Error(`could not download ${asset.packageName} archive: ${lastError instanceof Error ? lastError.message : String(lastError)}`)
}

async function downloadFeishu4dshConnectorRelease(job, release) {
  const cacheDir = feishu4dshConnectorCacheDir(release.version)
  await mkdir(cacheDir, { recursive: true, mode: 0o700 })
  await chmod(cacheDir, 0o700).catch(() => undefined)
  const embeddedDir = join(here, 'connector-assets', release.version)
  return await Promise.all(release.assets.map(async asset => {
    const localCandidates = [
      { path: join(embeddedDir, asset.fileName), label: 'bundled' },
      { path: join(cacheDir, asset.fileName), label: 'cached' },
    ]
    for (const candidate of localCandidates) {
      try {
        const bytes = await readFile(candidate.path)
        verifyFeishu4dshConnectorAsset(bytes, asset)
        appendJobEvent(job, { type: 'system', text: `using ${candidate.label} ${asset.fileName}: sha256 ${asset.sha256}` })
        return candidate.path
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          appendJobEvent(job, { type: 'system', text: `${candidate.label} ${asset.fileName} is invalid; ignoring it` })
          if (candidate.label === 'cached') await rm(candidate.path, { force: true }).catch(() => undefined)
        }
      }
    }
    const bytes = await fetchFeishu4dshConnectorAsset(job, asset)
    verifyFeishu4dshConnectorAsset(bytes, asset)
    const target = join(cacheDir, asset.fileName)
    await writeFile(target, bytes, { mode: 0o600 })
    appendJobEvent(job, { type: 'system', text: `verified ${asset.fileName}: sha256 ${asset.sha256}` })
    return target
  }))
}

async function executeFeishu4dshConnectorInstall(job) {
  const requestedVersion = String(job.input?.version ?? process.env.SHE_FEISHU4DSH_CONNECTOR_VERSION ?? DEFAULT_FEISHU4DSH_CONNECTOR_VERSION).trim()
  const release = resolveFeishu4dshConnectorRelease(requestedVersion)
  const prefix = feishu4dshConnectorPrefix(release.version)
  const registry = process.env.SHE_NPM_REGISTRY?.trim() || 'https://registry.npmmirror.com/'
  const before = await feishu4dshConnectorStatus(job)
  if (job.input?.force !== true && connectorInstallMatchesRelease(release, before)) {
    appendJobEvent(job, {
      type: 'system',
      text: `feishu4dsh connector ${release.version} is already installed and runnable; skipping download and npm install.`,
    })
    job.exitCode = 0
    return
  }
  await mkdir(prefix, { recursive: true, mode: 0o700 })
  await mkdir(feishu4dshNpmCacheDir, { recursive: true, mode: 0o700 })
  await chmod(feishu4dshNpmCacheDir, 0o700).catch(() => undefined)
  try {
    const archives = await downloadFeishu4dshConnectorRelease(job, release)
    // A previous npm layout may have kept an old connector-local @she/client
    // even after the hoisted copy was upgraded. Node resolves the nested copy
    // first, preserving the 30-second event-stream timeout. Remove only that
    // stale nested copy so the explicitly pinned release tarballs are used.
    await Promise.all([
      rm(join(prefix, 'lib', 'node_modules', 'feishu4dsh', 'node_modules', '@she', 'client'), { recursive: true, force: true }),
      rm(join(prefix, 'lib', 'node_modules', 'feishu4dsh', 'node_modules', '@she', 'protocol'), { recursive: true, force: true }),
      rm(join(prefix, 'node_modules', 'feishu4dsh', 'node_modules', '@she', 'client'), { recursive: true, force: true }),
      rm(join(prefix, 'node_modules', 'feishu4dsh', 'node_modules', '@she', 'protocol'), { recursive: true, force: true }),
    ]).catch(() => undefined)
    appendJobEvent(job, { type: 'system', text: `installing feishu4dsh connector ${release.version} into ${prefix}` })
    const install = await runCommand(job, 'npm', [
      'install', '--global', '--prefix', prefix,
      '--no-fund', '--no-audit', '--loglevel=error', '--no-progress',
      '--omit=optional', '--ignore-scripts', '--prefer-offline',
      `--cache=${feishu4dshNpmCacheDir}`,
      `--registry=${registry}`,
      ...archives,
      ...release.npmDependencies.map(dependency => `${dependency.name}@${dependency.version}`),
    ])
    if (!install.ok) {
      job.exitCode = install.code
      throw new Error(`feishu4dsh connector npm install failed with exit code ${String(install.code)}`)
    }
    const rootResult = await captureCommand(job, 'npm', ['root', '--global', '--prefix', prefix])
    if (!rootResult.ok || rootResult.stdout.trim() === '') {
      throw new Error('cannot resolve npm global root for feishu4dsh connector')
    }
    const packageRoot = join(rootResult.stdout.trim(), 'feishu4dsh')
    const entry = join(packageRoot, 'lib', 'gateway', 'main.js')
    const dingtalkEntry = join(packageRoot, 'lib', 'platforms', 'dingtalk', 'main.js')
    await Promise.all([access(entry), access(dingtalkEntry)])
    await mkdir(companionBinDir, { recursive: true, mode: 0o700 })
    const writeWrapper = async (binary, target) => {
      if (process.platform === 'win32') {
        await writeFile(join(companionBinDir, `${binary}.cmd`), `@echo off\r\n"${process.execPath}" "${target}" %*\r\n`, { mode: 0o700 })
      } else {
        const wrapper = join(companionBinDir, binary)
        await writeFile(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${target}" "$@"\n`, { mode: 0o700 })
        await chmod(wrapper, 0o700)
      }
    }
    await Promise.all([
      writeWrapper('feishu4dsh-gateway', entry),
      writeWrapper('dingtalk4dsh-gateway', dingtalkEntry),
    ])
    const status = await feishu4dshConnectorStatus(job)
    if (!status.installed) {
      throw new Error(`installed feishu4dsh connector is not runnable: ${status.detail ?? status.dingtalkDetail ?? 'unknown error'}`)
    }
    if (status.version !== release.version || status.dingtalkVersion !== release.version) {
      throw new Error(`installed feishu4dsh connector reported versions feishu=${String(status.version)}, dingtalk=${String(status.dingtalkVersion)}, expected ${release.version}`)
    }
    const packageMismatch = connectorPackageMismatch(release, status)
    if (packageMismatch !== undefined) throw new Error(packageMismatch)
    appendJobEvent(job, { type: 'system', text: `feishu4dsh connector ${status.version} installed at ${prefix}; feishu4dsh-gateway and dingtalk4dsh-gateway are runnable` })
    await restartRunningConnectors(job, 'feishu4dsh connector update')
    job.exitCode = 0
  } catch (error) {
    appendJobEvent(job, { type: 'system', text: `feishu4dsh connector install failed: ${error instanceof Error ? error.message : String(error)}` })
    throw error
  }
}

function dwsCliVersionPrefix(version) {
  return join(paths.home, 'tools', 'dws', version)
}

async function executeDwsCliInstall(job) {
  const requested = String(job.input?.version ?? DWS_CLI_VERSION).trim()
  if (requested !== DWS_CLI_VERSION) {
    throw new Error(`only the reviewed dws CLI version ${DWS_CLI_VERSION} can be installed (requested ${requested})`)
  }
  const root = join(paths.home, 'tools', 'dws')
  const prefix = dwsCliVersionPrefix(requested)
  const npmCache = join(root, '.npm-cache')
  const registry = process.env.SHE_NPM_REGISTRY?.trim() || 'https://registry.npmmirror.com/'
  await mkdir(prefix, { recursive: true, mode: 0o700 })
  await mkdir(npmCache, { recursive: true, mode: 0o700 })
  appendJobEvent(job, {
    type: 'system',
    text: `installing dws CLI ${DWS_CLI_PACKAGE}@${requested} into ${prefix} (user-level prefix, no sudo)`,
  })
  const npm = 'npm'
  // npm 12 blocks dependency lifecycle scripts unless explicitly allowed.
  // dws needs its postinstall only to extract the platform binary; DWS_NO_SKILLS
  // keeps that script from touching other agents' Skills directories.
  const npmHelp = await captureCommand(undefined, npm, ['install', '--help'])
  const allowScriptsArg = /--allow-scripts/.test(`${npmHelp.stdout}\n${npmHelp.stderr}`)
    ? [`--allow-scripts=${DWS_CLI_PACKAGE}`]
    : []
  const install = await runCommand(job, npm, [
    'install', '--global', '--prefix', prefix,
    '--registry', registry,
    '--cache', npmCache,
    '--no-fund', '--no-audit', '--loglevel=error', '--no-progress',
    ...allowScriptsArg,
    `${DWS_CLI_PACKAGE}@${requested}`,
  ], { env: { DWS_NO_SKILLS: '1' } })
  if (!install.ok) {
    job.exitCode = install.code
    return
  }
  const binary = managedDwsBinaryCandidates(prefix).find(candidate => existsSync(candidate))
  if (binary === undefined) {
    throw new Error(`dws CLI was installed but no executable was found under ${prefix}`)
  }
  const versionResult = await captureCommand(job, binary, ['--version'])
  if (!versionResult.ok) {
    throw new Error(`installed dws CLI is not runnable: ${versionResult.stderr.trim() || `exit ${String(versionResult.code)}`}`)
  }
  const reported = /v?(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?)/.exec(`${versionResult.stdout}\n${versionResult.stderr}`)?.[1]
  if (reported !== undefined && reported !== requested) {
    throw new Error(`installed dws CLI reported version ${reported}, expected ${requested}`)
  }
  const marker = managedDwsCurrentMarker({ env: childEnv })
  const temporary = `${marker}.${randomUUID()}.tmp`
  await writeFile(temporary, `${JSON.stringify({
    schema: 1,
    packageName: DWS_CLI_PACKAGE,
    version: requested,
    ...(reported === undefined ? {} : { reportedVersion: reported }),
    binary,
    installedAt: Date.now(),
  }, null, 2)}\n`, { mode: 0o600 })
  await rename(temporary, marker)
  appendJobEvent(job, {
    type: 'system',
    text: `dws CLI ${reported ?? requested} installed at ${binary}; connector runtime now resolves the companion-managed binary`,
  })
  await restartRunningConnectors(job, 'dws CLI install/update')
  job.exitCode = 0
}

async function connectorRegistryRecord(id) {
  const registry = await readConnectorRegistry(connectorsPath)
  const connector = registry.connectors.find(item => item.id === id)
  if (connector === undefined) throw new Error(`connector not found: ${id}`)
  return connector
}

async function connectorSetupDefaults(channel) {
  const registry = await readConnectorRegistry(connectorsPath)
  return nextConnectorDefaults(registry.connectors, { envRoot: connectorEnvRoot, channel })
}

async function connectorEnvStatus(id) {
  const connector = await connectorRegistryRecord(id)
  if (connector.envFile === undefined || connector.envFile === '') throw new Error(`connector ${id} does not declare an envFile`)
  return await readManagedConnectorEnv(connector.envFile, connectorEnvRoot)
}

async function saveConnectorEnv(id, input) {
  const connector = await connectorRegistryRecord(id)
  if (connector.envFile === undefined || connector.envFile === '') throw new Error(`connector ${id} does not declare an envFile`)
  const isDws = connector.channel === 'dws'
  if (!isDws && connector.statusEndpoint === undefined) throw new Error(`connector ${id} does not declare a statusEndpoint`)
  const healthPort = isDws ? undefined : healthPortOf(connector.statusEndpoint)
  const connectorTokenFile = await ensureConnectorScopedToken(connector.id)
  const content = serializeConnectorEnv({
    ...input,
    channel: connector.channel,
    connectorId: connector.id,
    instanceLabel: connector.label,
    ...(healthPort === undefined ? {} : { healthPort }),
    socketPath: controlSocketPath,
    tokenFile: connectorTokenFile,
    ...(isDws
      ? {
          actorId: (typeof input?.actorId === 'string' && input.actorId.trim() !== ''
            ? input.actorId.trim()
            : connector.ownerPlatformUserId?.trim() || connector.id),
        }
      : {
          cursorFile: join(connectorCursorRoot, `${connector.id}-events.cursor`),
          taskStateDir: join(connectorCursorRoot, `${connector.id}-tasks`),
        }),
  })
  await writeManagedConnectorEnv(connector.envFile, content, connectorEnvRoot)
  return await readManagedConnectorEnv(connector.envFile, connectorEnvRoot)
}

async function packageCatalog() {
  const osRelease = await readOsRelease()
  const current = await readCurrentCoreVersion()
  const previous = await readPreviousCoreVersion()
  const platform = process.platform
  const isWindows = platform === 'win32'
  const isMac = platform === 'darwin'
  const pnpmCommand = isWindows ? 'pnpm.cmd' : 'pnpm'
  const shellCommand = isWindows ? 'powershell' : 'bash'
  const shellArgs = isWindows ? ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'] : ['--version']
  const [pnpmResult, gitResult, dockerVersion, dockerSecurity, shellResult, curlResult, tarResult, sha256sumResult, shasumResult, opencodeResult, npmResult, corepackResult, feishu4dshConnectorResult] = await Promise.all([
    captureCommand(undefined, pnpmCommand, ['--version']),
    captureCommand(undefined, 'git', ['--version']),
    captureCommand(undefined, 'docker', ['version', '--format', '{{.Server.Version}}']),
    captureCommand(undefined, 'docker', ['info', '--format', '{{json .SecurityOptions}}']),
    captureCommand(undefined, shellCommand, shellArgs),
    captureCommand(undefined, 'curl', ['--version']),
    captureCommand(undefined, 'tar', ['--version']),
    captureCommand(undefined, 'sha256sum', ['--version']),
    captureCommand(undefined, 'shasum', ['-a', '256', '/dev/null']),
    captureCommand(undefined, 'opencode', ['--version']),
    captureCommand(undefined, 'npm', ['--version']),
    captureCommand(undefined, 'corepack', ['--version']),
    feishu4dshConnectorStatus(undefined),
  ])
  const dockerRootless = dockerVersion.ok && dockerSecurity.ok && dockerSecurity.stdout.includes('rootless')
  const nodeReady = nodeVersionSupported(process.versions.node)
  const pnpmReady = pnpmResult.ok && pnpmVersionSupported(pnpmResult.stdout)
  const checksumReady = sha256sumResult.ok || shasumResult.ok || (isWindows && shellResult.ok)
  const bootstrapHelperReady = npmResult.ok || corepackResult.ok
  const install = (mode, title, commands, note, url) => ({
    mode,
    title,
    commands,
    ...(url === undefined ? {} : { url }),
    note,
  })
  const dockerGuide = dockerInstallGuide(platform, osRelease)
  const dockerInstall = {
    ...install(
      'instructions-only',
      dockerGuide.title,
      dockerGuide.commands,
      dockerGuide.note,
      dockerGuide.url,
    ),
    steps: dockerGuide.steps,
    ...(dockerGuide.alternatives === undefined ? {} : { alternatives: dockerGuide.alternatives }),
  }

  return [
    {
      id: 'she-companion',
      name: 'SHE Companion',
      kind: 'component',
      installedVersion: companionVersion,
      state: 'installed',
      requirement: 'required',
      requiredFor: ['PWA host', '本地 API', 'core 启停'],
      management: 'launcher',
      note: '稳定层。升级需要运行 checksum-verified companion launcher；PWA 不会在运行中替换 companion。',
      install: install(
        'managed',
        '使用 companion launcher',
        ['# 从 PWA 下载 start.sh / start.command / start.bat 后运行一次', '# 或按 Release 页面说明使用 install-companion.sh'],
        'launcher 会校验 manifest 与 SHA-256，并安装到当前用户目录。',
        'https://github.com/pancong0711/she/releases',
      ),
    },
    {
      id: 'feishu4dsh-connector',
      name: 'feishu4dsh Standalone Connector',
      kind: 'component',
      installedVersion: feishu4dshConnectorResult.installed ? feishu4dshConnectorResult.version : null,
      state: feishu4dshConnectorResult.installed ? 'installed' : 'not-installed',
      requirement: 'recommended',
      requiredFor: ['Feishu/Lark connector', 'Secretary routing'],
      management: 'companion-process',
      note: feishu4dshConnectorResult.installed
        ? `Standalone connector 可执行文件 feishu4dsh-gateway 与 dingtalk4dsh-gateway 已可用。安装目录：${feishu4dshConnectorResult.installRoot}。`
        : '通过 PWA 一键安装固定的 feishu4dsh standalone connector（飞书 + 钉钉 gateway）；env 文件由 connector 持有，SHE 不读取 secret。',
      install: install(
        'managed',
        '在 PWA 中安装/更新 feishu4dsh Connector',
        ['# 点击本页“安装/更新 feishu4dsh Connector”，或到 Gateway 页面执行同一安装任务'],
        '安装固定版本 npm 包并写入用户级 bin 包装器；安装后自动刷新 Packages 状态。不会读取或写入 Feishu secret env 文件。',
        'https://github.com/pancong0711/feishu4dsh',
      ),
    },
    {
      id: 'she-core',
      name: 'SHE Core (control-plane + broker)',
      kind: 'core',
      installedVersion: current?.version ?? null,
      previousVersion: previous?.version ?? null,
      state: current === undefined ? 'not-installed' : 'installed',
      requirement: 'required',
      requiredFor: ['Tasks', 'Chat', 'Control plane', 'sandbox broker'],
      management: 'core-update',
      manifestUrl: defaultCoreManifestUrl,
      note: '首次安装必须完成 Core 更新；之后支持 staging、SHA-256 校验、health check 和自动回滚。',
      install: install(
        'managed',
        '通过 Core 更新安装/启动',
        ['# 打开 Install & Doctor → Core 版本与更新', '# 点击“检查更新”，首次会从“未安装”安装到当前 Release 版本'],
        'core 安装后 control-plane 与 broker 由 companion 监管启动；不执行 sudo。',
        defaultCoreManifestUrl,
      ),
    },
    {
      id: 'node-runtime',
      name: 'Node.js runtime',
      kind: 'runtime',
      installedVersion: process.versions.node,
      state: nodeReady ? 'ready' : 'unsupported',
      requirement: 'required',
      requiredFor: ['companion', 'core', 'worker'],
      management: 'instructions-only',
      note: '要求 ^22.19.0 || >=24.0.0。SHE 不自动安装 Node，也不请求 root。',
      install: install(
        'instructions-only',
        isMac ? '使用官方安装包、nvm/fnm 或 Homebrew' : isWindows ? '使用官方安装包或 winget' : '使用官方安装包、nvm/fnm 或发行版包管理器',
        isMac
          ? ['# 任选一种，由你本人执行', 'brew install node@22', '# 或 https://nodejs.org/en/download', 'node --version']
          : isWindows
            ? ['# 由你本人执行', 'winget install OpenJS.NodeJS.LTS', 'node --version']
            : ['# 任选一种，由你本人执行', 'sudo apt install nodejs npm   # Debian/Ubuntu 示例', '# 或使用 nvm/fnm/官方二进制', 'node --version'],
        '建议使用 Node 24+ 或 22.19+；若使用系统包管理器，请先确认版本满足要求。',
        'https://nodejs.org/en/download',
      ),
    },
    {
      id: 'pnpm-runtime',
      name: 'pnpm',
      kind: 'runtime',
      installedVersion: pnpmResult.ok ? pnpmResult.stdout : null,
      state: pnpmReady ? 'ready' : 'missing',
      requirement: 'required',
      requiredFor: ['源码构建', '依赖安装', '开发/调试'],
      management: 'bootstrap',
      note: '要求 >=11.22.0。可通过“用户级环境准备”安装到当前用户目录，不需要 sudo。',
      install: install(
        'user-local',
        '用户级准备 pnpm',
        ['# 推荐直接点击下方“用户级准备 pnpm”', 'corepack prepare pnpm@11.22.0 --activate', '# 或 npm install --global --prefix "$HOME/.local" pnpm@11.22.0', 'pnpm --version'],
        '该操作只写入当前用户目录；SHE 不执行 sudo。',
        'https://pnpm.io/installation',
      ),
    },
    {
      id: 'git-runtime',
      name: 'git',
      kind: 'tool',
      installedVersion: gitResult.ok ? gitResult.stdout : null,
      state: gitResult.ok ? 'ready' : 'missing',
      requirement: 'recommended',
      requiredFor: ['源码克隆', '开发/更新'],
      management: 'instructions-only',
      note: '安装版 companion/core 可以不需要 git；从源码运行或更新仓库时需要。',
      install: install(
        'instructions-only',
        isMac ? '安装 Xcode Command Line Tools 或 git' : isWindows ? '安装 Git for Windows' : '使用发行版包管理器安装 git',
        isMac
          ? ['xcode-select --install', '# 或 brew install git', 'git --version']
          : isWindows
            ? ['winget install --id Git.Git -e', 'git --version']
            : ['sudo apt install git   # Debian/Ubuntu 示例', 'git --version'],
        'SHE 只显示安装方法，由用户本人执行。',
        isWindows ? 'https://git-scm.com/download/win' : 'https://git-scm.com/downloads',
      ),
    },
    {
      id: 'docker-runtime',
      name: 'Docker / sandbox runtime',
      kind: 'runtime',
      installedVersion: dockerVersion.ok ? dockerVersion.stdout : null,
      state: dockerVersion.ok ? (dockerRootless ? 'ready-rootless' : 'ready-root-equivalent-risk') : 'missing',
      requirement: 'sandbox',
      requiredFor: ['Sandbox', 'broker 容器', 'Agent Migration'],
      management: 'instructions-only',
      note: dockerRootless
        ? '已检测到 rootless Docker。'
        : dockerVersion.ok
          ? 'Docker 可访问，但未检测到 rootless；docker 组权限可能是 root-equivalent。'
          : 'Docker 不可用。基础 companion/core/Tasks 不受影响，但 Sandbox 和 Agent Migration 不可用。',
      install: dockerInstall,
    },
    {
      id: 'shell-runtime',
      name: isWindows ? 'PowerShell' : 'bash',
      kind: 'tool',
      installedVersion: shellResult.ok ? (isWindows ? shellResult.stdout : shellResult.stdout.split('\n')[0]) : null,
      state: shellResult.ok ? 'ready' : 'missing',
      requirement: 'required',
      requiredFor: isWindows ? ['PowerShell launcher', 'Windows 安装脚本'] : ['run-core.sh', '安装/更新脚本'],
      management: 'instructions-only',
      note: isWindows ? 'Windows 安装脚本需要 PowerShell。' : 'POSIX 下 core 启动和安装/更新脚本需要 bash。',
      install: install(
        'instructions-only',
        isWindows ? '启用 PowerShell' : '安装 bash',
        isWindows
          ? ['# Windows 通常已内置 PowerShell；打开 PowerShell 验证', '$PSVersionTable.PSVersion']
          : isMac
            ? ['# macOS 通常自带 bash；如需新版', 'brew install bash', 'bash --version']
            : ['sudo apt install bash   # Debian/Ubuntu 示例', 'bash --version'],
        'SHE 只显示安装方法，由用户本人执行。',
        isWindows ? 'https://learn.microsoft.com/powershell/' : 'https://www.gnu.org/software/bash/',
      ),
    },
    {
      id: 'curl-runtime',
      name: 'curl',
      kind: 'tool',
      installedVersion: curlResult.ok ? curlResult.stdout.split('\n')[0] : null,
      state: curlResult.ok ? 'ready' : 'missing',
      requirement: 'required',
      requiredFor: ['start.sh 下载', 'Release 安装器'],
      management: 'instructions-only',
      note: '一键 launcher 和安装器需要 curl 下载 manifest/bundle。',
      install: install(
        'instructions-only',
        '安装 curl',
        isMac
          ? ['# macOS 通常自带 curl', 'curl --version']
          : isWindows
            ? ['# Windows 10+ 通常自带 curl；或', 'winget install curl.curl', 'curl --version']
            : ['sudo apt install curl   # Debian/Ubuntu 示例', 'curl --version'],
        'SHE 只显示安装方法，由用户本人执行。',
        'https://curl.se/download.html',
      ),
    },
    {
      id: 'tar-runtime',
      name: 'tar',
      kind: 'tool',
      installedVersion: tarResult.ok ? tarResult.stdout.split('\n')[0] : null,
      state: tarResult.ok ? 'ready' : 'missing',
      requirement: 'required',
      requiredFor: ['bundle 解压', 'core/companion 安装'],
      management: 'instructions-only',
      note: '安装器和 core 更新会解压 tar.gz bundle。',
      install: install(
        'instructions-only',
        '安装 tar',
        isMac
          ? ['# macOS 通常自带 tar', 'tar --version']
          : isWindows
            ? ['# Windows 10+ 通常自带 tar', 'tar --version']
            : ['sudo apt install tar   # Debian/Ubuntu 示例', 'tar --version'],
        'SHE 只显示安装方法，由用户本人执行。',
        'https://www.gnu.org/software/tar/',
      ),
    },
    {
      id: 'checksum-runtime',
      name: isWindows ? 'PowerShell Get-FileHash' : 'SHA-256 工具',
      kind: 'tool',
      installedVersion: checksumReady ? (sha256sumResult.ok ? 'sha256sum' : shasumResult.ok ? 'shasum' : 'Get-FileHash') : null,
      state: checksumReady ? 'ready' : 'missing',
      requirement: 'required',
      requiredFor: ['bundle 完整性校验'],
      management: 'instructions-only',
      note: 'launcher、companion 安装器和 core 更新使用 SHA-256 校验下载内容。',
      install: install(
        'instructions-only',
        isWindows ? '使用 PowerShell Get-FileHash' : '安装 coreutils / shasum',
        isWindows
          ? ['# Windows PowerShell 内置 Get-FileHash', 'Get-FileHash .\bundle.tar.gz -Algorithm SHA256']
          : isMac
            ? ['# macOS 通常自带 shasum', 'shasum -a 256 bundle.tar.gz']
            : ['sudo apt install coreutils   # Debian/Ubuntu 示例', 'sha256sum bundle.tar.gz'],
        'SHE 只显示安装方法，由用户本人执行。',
        isWindows ? 'https://learn.microsoft.com/powershell/module/microsoft.powershell.utility/get-filehash' : 'https://www.gnu.org/software/coreutils/',
      ),
    },
    {
      id: 'node-bootstrap-tools',
      name: 'npm / corepack',
      kind: 'tool',
      installedVersion: npmResult.ok ? `npm ${npmResult.stdout}` : corepackResult.ok ? `corepack ${corepackResult.stdout}` : null,
      state: bootstrapHelperReady ? 'ready' : 'missing',
      requirement: 'optional',
      requiredFor: ['pnpm 用户级安装的备选路径'],
      management: 'instructions-only',
      note: '通常随 Node.js 提供。缺少时可能无法在用户目录自动安装 pnpm。',
      install: install(
        'instructions-only',
        '随 Node.js 安装',
        ['# npm/corepack 通常随 Node.js 一起安装', 'node --version', 'npm --version', 'corepack --version'],
        '如果二者都缺失，请重新安装 Node.js 或手动安装 pnpm。',
        'https://nodejs.org/en/download',
      ),
    },
    {
      id: 'opencode-runtime',
      name: '宿主 OpenCode agent runtime（可选 / legacy）',
      kind: 'agent',
      installedVersion: opencodeResult.ok ? opencodeResult.stdout : null,
      state: opencodeResult.ok ? 'ready' : 'unknown',
      requirement: 'optional',
      requiredFor: ['可选：仅 host:opencode-default 使用'],
      management: 'external',
      note: opencodeResult.ok
        ? '检测到宿主 opencode CLI。SHE 推荐在 sandbox 内运行 Agent；只有需要 host:opencode-default 时才需在 Settings 配置宿主 OpenCode。'
        : '未检测到宿主 opencode CLI；这是正常的推荐部署状态。SHE 的 Agent 安装在 sandbox 内，不需要本机安装 OpenCode。',
      install: install(
        'external',
        '仅在需要宿主 OpenCode 时安装（非推荐主路径）',
        ['# 推荐：在 SHE Sandbox 中创建 Agent，不需要本机 OpenCode', '# 仅 host:opencode-default 兼容场景才安装并启动：', 'opencode --version'],
        '宿主 OpenCode 是可选 legacy runtime；SHE 推荐在 sandbox 内安装和运行 Agent。',
        'https://opencode.ai/docs/',
      ),
    },
  ]
}


function scheduleCompanionExit(code, delayMs = 350) {
  setTimeout(() => {
    // Stop connector children before companion exits; the next companion
    // auto-starts them once core is reachable, using the newly installed
    // connector wrapper and avoiding stale status-port owners. Core keeps its
    // own durable log descriptors and process group, so it survives this exit.
    void connectorProcesses.stopAll()
      .catch(() => undefined)
      .finally(() => process.exit(code))
  }, delayMs).unref()
}

function describeNetworkError(error) {
  if (!(error instanceof Error)) return String(error)
  const cause = error.cause
  return cause instanceof Error ? `${error.message} (${cause.message})` : error.message
}

/**
 * Download bytes with Node fetch, then fall back to curl.
 *
 * start.sh has historically been able to download through system curl while
 * Node fetch failed on some DNS/proxy setups. The fallback keeps page-driven
 * companion/core updates usable on those machines and reports both errors when
 * neither transport works.
 */
async function fetchBytesWithCurlFallback(url, timeoutMs) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return Buffer.from(await response.arrayBuffer())
  } catch (fetchError) {
    const tempDir = await mkdtemp(join(tmpdir(), 'she-download-'))
    const target = join(tempDir, 'download')
    try {
      const curl = await captureCommand(undefined, 'curl', [
        '-fL', '--http1.1', '--retry', '5', '--retry-delay', '2', '--retry-all-errors', '--connect-timeout', '20', '--max-time', String(Math.max(1, Math.ceil(timeoutMs / 1000))), '-o', target, url,
      ])
      if (!curl.ok) {
        const detail = curl.stderr || curl.stdout || `curl exited ${String(curl.code)}`
        throw new Error(`fetch failed for ${url}: ${describeNetworkError(fetchError)}; curl fallback failed: ${detail}`)
      }
      return await readFile(target)
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

async function fetchTextWithCurlFallback(url, timeoutMs) {
  return (await fetchBytesWithCurlFallback(url, timeoutMs)).toString('utf8')
}

async function checkCompanionUpdate(manifestUrl) {
  const validatedUrl = validateCompanionManifestUrl(manifestUrl)
  const manifest = validateCompanionManifest(await readManifest(validatedUrl))
  const needsUpdate = releaseNeedsUpdate({
    availableVersion: manifest.version,
    currentVersion: companionVersion,
    availableBuildId: manifest.buildId,
    currentBuildId: companionBuildId,
  })
  return {
    current: companionVersion,
    available: manifest.version,
    needsUpdate,
    manifest,
    ...releaseMetadataOf(manifest),
  }
}

async function downloadCompanionBundle(manifestUrl, manifest, job) {
  const file = basename(String(manifest.bundle.file))
  if (companionInstallRoot === undefined) throw new Error('companion install root is unknown')
  const staging = join(companionInstallRoot, 'staging')
  await mkdir(staging, { recursive: true, mode: 0o700 })
  const target = join(staging, file)
  let lastError
  for (const href of companionAssetUrls(manifestUrl, manifest.bundle, 'bundle')) {
    const url = new URL(validateReleaseAssetUrl(manifestUrl, href))
    try {
      if (job !== undefined) appendJobEvent(job, { type: 'system', text: `downloading companion bundle: ${url.href}` })
      const bytes = url.protocol === 'file:'
        ? await readFile(url)
        : await fetchBytesWithCurlFallback(url.href, 900_000)
      const actual = createHash('sha256').update(bytes).digest('hex')
      if (actual !== String(manifest.bundle.sha256).toLowerCase()) {
        throw new Error(`companion bundle SHA-256 mismatch: expected ${String(manifest.bundle.sha256)} got ${actual}`)
      }
      await writeFile(target, bytes, { mode: 0o600 })
      return { path: target, sha256: actual, bytes: bytes.byteLength }
    } catch (error) {
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error('companion bundle download failed')
}

async function cleanupCompanionStaging() {
  if (companionInstallRoot === undefined) return
  const staging = join(companionInstallRoot, 'staging')
  let entries
  try { entries = await readdir(staging) } catch { return }
  for (const entry of entries) await rm(join(staging, entry), { recursive: true, force: true }).catch(() => undefined)
}

async function applyCompanionUpdate(manifestUrl, job) {
  if (!companionSupervised || companionInstallRoot === undefined) {
    throw new Error('companion is not running under the launcher supervisor; restart/update from the page is unavailable')
  }
  const checked = await checkCompanionUpdate(manifestUrl)
  if (!checked.needsUpdate) throw new Error(`companion is already ${companionVersion}`)
  let download
  try {
    download = await downloadCompanionBundle(manifestUrl, checked.manifest, job)
    if (job !== undefined) appendJobEvent(job, { type: 'system', text: `installing companion ${checked.manifest.version}` })
    const installed = await installCompanionBundle({
      archivePath: download.path,
      expectedVersion: checked.manifest.version,
      expectedSha256: download.sha256,
      installRoot: companionInstallRoot,
      binDir: companionBinDir,
      platform: process.platform,
      sourceArchive: download.path.split(/[\\/]/).pop(),
    })
    if (typeof installed.previousTarget !== 'string') throw new Error('cannot resolve companion current version for rollback')
    await writeFile(join(companionInstallRoot, 'update-pending.json'), `${JSON.stringify({
      schema: 1,
      from: companionVersion,
      to: checked.manifest.version,
      previousTarget: installed.previousTarget,
      bundleSha256: download.sha256,
      createdAt: Date.now(),
    }, null, 2)}\n`, { mode: 0o600 })
    return { from: companionVersion, to: checked.manifest.version, bundleSha256: download.sha256, restarting: true }
  } finally {
    if (download !== undefined) await rm(download.path, { force: true }).catch(() => undefined)
    await cleanupCompanionStaging()
  }
}

async function sandboxPreferencesStatus() {
  const config = await readSandboxPreferences(sandboxPreferencesPath)
  const imagesResult = await captureCommand(undefined, 'docker', ['images', '--format', '{{.Repository}}:{{.Tag}}'])
  return {
    path: sandboxPreferencesPath,
    config,
    catalog: SANDBOX_IMAGE_PRESETS,
    imageSources: SANDBOX_IMAGE_SOURCES,
    localImages: imagesResult.ok ? imagesResult.stdout.split('\n').filter(Boolean).sort() : [],
  }
}

async function platformStatus() {
  const platform = process.platform
  const osRelease = await readOsRelease()
  const dockerGuide = dockerInstallGuide(platform, osRelease)
  const [dockerVersion, dockerSecurity] = await Promise.all([
    captureCommand(undefined, 'docker', ['version', '--format', '{{.Server.Version}}']),
    captureCommand(undefined, 'docker', ['info', '--format', '{{json .SecurityOptions}}']),
  ])
  const dockerAvailable = dockerVersion.ok
  const dockerRootless = dockerAvailable && dockerSecurity.ok && dockerSecurity.stdout.includes('rootless')
  let wsl = false
  if (platform === 'linux') {
    try {
      const procVersion = await readFile('/proc/version', 'utf8')
      wsl = /microsoft|wsl/i.test(procVersion)
    } catch {}
  }
  const verified = 'verified'
  const implementedUnverified = 'implemented-unverified'
  const designOnly = 'design-only'
  return {
    schema: 1,
    checkedAt: Date.now(),
    runtime: {
      platform,
      arch: process.arch,
      release: process.release?.name ?? 'node',
      node: process.versions.node,
      uid: typeof process.getuid === 'function' ? process.getuid() : null,
      home: homedir(),
      shell: platform === 'win32' ? 'powershell' : 'bash',
      wsl,
      pathSeparator: platform === 'win32' ? '\\' : '/',
    },
    docker: {
      available: dockerAvailable,
      mode: !dockerAvailable ? 'unavailable' : dockerRootless ? 'rootless' : 'root-equivalent-risk',
      ...(dockerVersion.ok ? { version: dockerVersion.stdout } : {}),
      install: dockerGuide,
    },
    capabilities: {
      pwa: true,
      companion: true,
      coreSupervisor: true,
      unixSocket: platform !== 'win32',
      sandboxBroker: dockerAvailable,
      agentMigration: dockerAvailable,
      rootlessDocker: dockerRootless,
      nativeWindowsSocket: false,
    },
    supportMatrix: [
      { feature: 'PWA / Companion', linux: verified, macos: implementedUnverified, windows: implementedUnverified },
      { feature: 'Core install / update / rollback', linux: verified, macos: implementedUnverified, windows: implementedUnverified },
      { feature: 'Core task worker / sandbox Agent Chat', linux: verified, macos: implementedUnverified, windows: implementedUnverified },
      { feature: 'Sandbox broker / Docker', linux: verified, macos: implementedUnverified, windows: designOnly },
      { feature: 'Agent Migration host mounts', linux: implementedUnverified, macos: designOnly, windows: designOnly },
      { feature: 'Unix-socket control plane', linux: verified, macos: implementedUnverified, windows: 'unsupported' },
    ],
    notes: [
      'SHE never executes sudo and never requests root.',
      'Docker access through the docker group may be root-equivalent.',
      'Windows/macOS entries are explicit about verification status rather than being presented as production-ready.',
      ...(wsl ? ['WSL detected; Windows-native companion/socket behavior is still not verified.'] : []),
    ],
  }
}

async function startCore(job) {
  if (coreChild !== null) return { alreadyRunning: true, external: false }
  const existing = await probeSocket(controlSocketPath, controlTokenFile)
  if (existing.reachable) return { alreadyRunning: true, external: true }
  const entry = process.platform === 'win32'
    ? join(coreRoot, 'current', 'run-core.cmd')
    : join(coreRoot, 'current', 'run-core.sh')
  await access(entry)
  coreLastError = null
  coreStartedAt = Date.now()
  const command = process.platform === 'win32' ? 'cmd' : 'bash'
  const args = process.platform === 'win32' ? ['/c', entry] : [entry]
  const workerConfig = await readWorkerConfig()
  await mkdir(dirname(coreDbPath), { recursive: true, mode: 0o700 }).catch(() => undefined)
  if (job !== undefined) appendJobEvent(job, { type: 'system', text: `starting core: ${entry}` })
  await mkdir(dirname(coreLogPath), { recursive: true, mode: 0o700 })
  const logHandle = await open(coreLogPath, 'a', 0o600)
  let child
  try {
    child = spawn(command, args, {
      cwd: join(coreRoot, 'current'),
      env: { ...childEnv, ...workerEnvFromConfig(workerConfig) },
      // Durable file descriptors (not companion-owned pipes) let the core keep
      // running when companion exits with code 75 for an App Shell update.
      stdio: ['ignore', logHandle.fd, logHandle.fd],
      detached: process.platform !== 'win32',
      windowsHide: true,
    })
  } finally {
    await logHandle.close().catch(() => undefined)
  }
  coreChild = child
  child.on('error', error => {
    if (coreChild === child) {
      coreChild = null
      coreStartedAt = null
      coreLastError = error.message
    }
    recordCoreOutput('stderr', `core spawn failed: ${error.message}`, job)
  })
  child.on('exit', (code, signal) => {
    recordCoreOutput('stderr', `core exited code=${String(code)} signal=${String(signal)}`, job)
    // A previous child may exit after a replacement was already spawned.
    // Never let a stale exit callback clear the new supervisor reference.
    if (coreChild !== child) return
    coreChild = null
    coreStartedAt = null
    if (code !== 0 && code !== null) coreLastError = `core exited with code ${String(code)}`
  })
  return { started: true, pid: child.pid }
}

async function waitForCoreSocketsDown(timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const [control, broker] = await Promise.all([
      probeSocket(controlSocketPath, controlTokenFile),
      probeSocket(brokerSocketPath, brokerTokenFile),
    ])
    if (!control.reachable && !broker.reachable) return true
    await new Promise(resolvePromise => setTimeout(resolvePromise, 250))
  }
  return false
}

async function stopCore(job) {
  const child = coreChild
  if (child === null) {
    const existing = await probeSocket(controlSocketPath, controlTokenFile)
    if (!existing.reachable) return { stopped: false, external: false }
    if (job !== undefined) appendJobEvent(job, { type: 'system', text: 'stopping external core process via control-plane admin shutdown' })
    let adminShutdownError
    try {
      await requestControlJson('POST', '/v1/admin/shutdown', {})
    } catch (error) {
      adminShutdownError = error
      if (job !== undefined) appendJobEvent(job, { type: 'system', text: `admin shutdown unavailable: ${error.message}; trying socket-owner recovery` })
    }
    let stopped = adminShutdownError === undefined ? await waitForControlSocketDown() : false
    if (!stopped) {
      const recovered = await terminateUnixSocketOwner(controlSocketPath)
      if (job !== undefined) {
        appendJobEvent(job, {
          type: 'system',
          text: recovered.found
            ? `socket-owner recovery terminated pids=${recovered.terminated.join(',')} forced=${String(recovered.forced)}`
            : 'no control-socket owner found during recovery',
        })
      }
      stopped = await waitForControlSocketDown(5_000)
    }
    if (!stopped) throw new Error('could not stop the external core; stop the old core process manually and retry')
    if (!await waitForCoreSocketsDown(5_000)) {
      await terminateUnixSocketOwner(brokerSocketPath).catch(() => undefined)
      if (!await waitForCoreSocketsDown(3_000)) {
        throw new Error('external core broker socket remained reachable after stopping core; stop the old process manually and retry')
      }
    }
    return { stopped: true, external: true, recovered: true }
  }
  if (job !== undefined) appendJobEvent(job, { type: 'system', text: 'stopping core' })
  const exited = new Promise(resolvePromise => child.once('exit', () => resolvePromise(true)))
  child.kill('SIGTERM')
  const graceful = await Promise.race([
    exited,
    new Promise(resolvePromise => setTimeout(resolvePromise, 5_000)),
  ])
  if (!graceful) {
    child.kill('SIGKILL')
    await Promise.race([
      exited,
      new Promise(resolvePromise => setTimeout(resolvePromise, 2_000)),
    ])
  }
  if (coreChild === child) coreChild = null
  coreStartedAt = null
  // run-core.mjs can exit a few hundred milliseconds before its control-plane
  // and broker children release their Unix sockets. Starting the replacement
  // core before those sockets are gone makes probeSocket() report the dying
  // old process as an external running core, which previously aborted
  // /update core|dev with "core process exited before health check".
  if (!await waitForCoreSocketsDown(5_000)) {
    if (job !== undefined) appendJobEvent(job, { type: 'system', text: 'core wrapper exited while sockets remained reachable; terminating residual socket owners' })
    await Promise.all([
      terminateUnixSocketOwner(controlSocketPath).catch(() => undefined),
      terminateUnixSocketOwner(brokerSocketPath).catch(() => undefined),
    ])
    if (!await waitForCoreSocketsDown(3_000)) {
      throw new Error('core sockets remained reachable after stopping core')
    }
  }
  return { stopped: true }
}

async function waitForCoreHealthy(timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    // A stale socket from a previous process is not proof that the newly
    // spawned core is healthy. The supervisor must still be alive.
    if (coreChild === null) {
      return { ok: false, error: coreLastError ?? 'core process exited before health check' }
    }
    const [control, broker] = await Promise.all([
      probeSocket(controlSocketPath, controlTokenFile),
      probeSocket(brokerSocketPath, brokerTokenFile),
    ])
    if (control.reachable && broker.reachable) return { ok: true, control, broker }
    await new Promise(resolvePromise => setTimeout(resolvePromise, 500))
  }
  const [control, broker] = await Promise.all([
    probeSocket(controlSocketPath, controlTokenFile),
    probeSocket(brokerSocketPath, brokerTokenFile),
  ])
  return { ok: false, control, broker, error: coreLastError ?? 'health check timed out' }
}

async function rollbackCore(job) {
  const previous = await readPreviousCoreVersion()
  if (previous === undefined) throw new Error('no previous core version available for rollback')
  appendJobEvent(job, { type: 'system', text: `rolling back core to ${previous.version}` })
  await unlink(join(coreRoot, 'current')).catch(() => undefined)
  await symlink(previous.target, join(coreRoot, 'current'))
  await writeFile(join(coreRoot, 'state.json'), `${JSON.stringify({ schema: 1, current: previous.version, rolledBackAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 })
  await startCore(job)
  return waitForCoreHealthy()
}

/**
 * Operator-configured `SHE_CORE_MANIFEST_URL` is trusted configuration; the
 * same URL arriving from a browser API request is still held to the release
 * channel allowlist unless it matches that configured value exactly.
 */
function validateCoreManifestInput(value) {
  const text = String(value ?? '').trim()
  const configured = process.env.SHE_CORE_MANIFEST_URL?.trim()
  return validateCoreManifestUrl(text, {
    trusted: configured !== undefined && configured !== '' && configured === text,
  })
}

async function readManifest(url) {
  if (url.startsWith('file://')) {
    return JSON.parse(await readFile(new URL(url), 'utf8'))
  }
  if (!/^https?:\/\//.test(url)) throw new Error('manifest URL must be http(s) or a trusted local preview')
  return JSON.parse(await fetchTextWithCurlFallback(withManifestCacheBuster(url), 20_000))
}

async function downloadBundle(manifestUrl, manifest, job) {
  const file = manifest?.bundle?.file
  const expected = manifest?.bundle?.sha256
  if (typeof file !== 'string' || typeof expected !== 'string') throw new Error('manifest bundle.file/sha256 missing')
  const candidates = []
  for (const declared of [manifest.bundle.url, file, manifest.bundle.fallbackUrl]) {
    if (typeof declared !== 'string' || declared.trim() === '') continue
    const resolved = validateReleaseAssetUrl(manifestUrl, declared.trim())
    if (!candidates.includes(resolved)) candidates.push(resolved)
  }
  let lastError
  for (const url of candidates) {
    appendJobEvent(job, { type: 'system', text: `downloading bundle: ${url}` })
    try {
      const bytes = url.startsWith('file://')
        ? await readFile(new URL(url))
        : /^https?:\/\//.test(url)
          ? await fetchBytesWithCurlFallback(url, 900_000)
          : Promise.reject(new Error('bundle URL must be http(s)'))
      const actual = createHash('sha256').update(bytes).digest('hex')
      if (actual !== expected) throw new Error(`bundle SHA-256 mismatch: expected ${expected}, got ${actual}`)
      const staging = join(coreRoot, 'staging')
      await mkdir(staging, { recursive: true, mode: 0o700 })
      const target = join(staging, basename(file))
      await writeFile(target, bytes, { mode: 0o600 })
      return { path: target, sha256: actual, bytes: bytes.byteLength }
    } catch (error) {
      lastError = error
      appendJobEvent(job, { type: 'system', text: `bundle download failed: ${error instanceof Error ? error.message : String(error)}` })
    }
  }
  throw lastError instanceof Error ? lastError : new Error('bundle download failed')
}

async function cleanupCoreStaging() {
  const staging = join(coreRoot, 'staging')
  let entries
  try { entries = await readdir(staging) } catch { return }
  for (const entry of entries) await rm(join(staging, entry), { recursive: true, force: true }).catch(() => undefined)
}

async function executeCoreUpdate(job, manifestUrlValue = job.input?.manifestUrl) {
  const manifestUrl = validateCoreManifestInput(manifestUrlValue)
  const manifest = await readManifest(manifestUrl)
  if (manifest?.schema !== 1 || typeof manifest?.version !== 'string') throw new Error('unsupported release manifest')
  validateReleaseMetadata(manifest, 'core release manifest')
  const current = await readCurrentCoreVersion()
  lastUpdate = { at: Date.now(), manifestUrl, from: current?.version ?? null, to: manifest.version, status: 'downloading' }
  appendJobEvent(job, { type: 'system', text: `core update ${current?.version ?? 'none'} -> ${manifest.version}` })
  let download
  try {
    download = await downloadBundle(manifestUrl, manifest, job)
    const pending = {
      schema: 1,
      version: manifest.version,
      bundle: download,
      manifestUrl,
      createdAt: Date.now(),
    }
    await writeFile(join(coreRoot, 'pending.json'), `${JSON.stringify(pending, null, 2)}\n`, { mode: 0o600 })
    lastUpdate.status = 'stopping'
    await stopCore(job)
    const installScript = join(repoRoot, 'scripts/install-core-bundle.sh')
    const install = await runCommand(job, 'bash', [installScript, download.path, '--sha256', download.sha256, '--core-root', coreRoot, '--force'])
    if (!install.ok) {
      lastUpdate.status = 'rolling-back'
      const rolled = await rollbackCore(job)
      lastUpdate.status = rolled.ok ? 'rolled-back' : 'failed'
      throw new Error(`core bundle installation failed; rollback ${rolled.ok ? 'succeeded' : 'failed'}`)
    }
    lastUpdate.status = 'starting'
    const started = await startCore(job)
    if (started.alreadyRunning) {
      lastUpdate.status = 'rolling-back'
      const rolled = await rollbackCore(job)
      lastUpdate.status = rolled.ok ? 'rolled-back' : 'failed'
      throw new Error(
        started.external
          ? 'another core process is still listening on the control/broker socket; new core could not be verified'
          : 'a core process is already running; new core could not be verified',
      )
    }
    const health = await waitForCoreHealthy()
    if (!health.ok) {
      const tail = await readCoreLogTail(10)
      if (tail.length > 0) {
        appendJobEvent(job, {
          type: 'system',
          text: `core log tail before rollback:\n${tail.map(item => item.text).join('\n')}`,
        })
      }
      lastUpdate.status = 'rolling-back'
      await stopCore(job)
      const rolled = await rollbackCore(job)
      lastUpdate.status = rolled.ok ? 'rolled-back' : 'failed'
      throw new Error(`new core failed health check (${health.error ?? 'unhealthy'}); rollback ${rolled.ok ? 'succeeded' : 'failed'}`)
    }
    await unlink(join(coreRoot, 'pending.json')).catch(() => undefined)
    lastUpdate.status = 'succeeded'
    appendJobEvent(job, { type: 'system', text: `core ${manifest.version} is healthy` })
    await restartRunningConnectors(job, 'core update')
  } finally {
    if (download !== undefined) await rm(download.path, { force: true }).catch(() => undefined)
    await cleanupCoreStaging()
  }
}

async function checkCoreUpdate(manifestUrl) {
  const manifest = await readManifest(validateCoreManifestInput(manifestUrl))
  if (manifest?.schema !== 1 || typeof manifest?.version !== 'string') throw new Error('unsupported release manifest')
  validateReleaseMetadata(manifest, 'core release manifest')
  const current = await readCurrentCoreVersion()
  return {
    current: current?.version ?? null,
    available: manifest.version,
    needsUpdate: current?.version === null || current?.version === undefined
      ? true
      : releaseNeedsUpdate({
          availableVersion: manifest.version,
          currentVersion: current.version,
          availableBuildId: manifest.buildId,
        }),
    manifest,
    ...releaseMetadataOf(manifest),
  }
}

async function updatesStatus(channel = updateChannel, explicitChannel = false) {
  const selectedChannel = channel === 'dev' ? 'dev' : 'stable'
  const companionManifestUrl = selectChannelManifestUrl(
    selectedChannel,
    { stable: STABLE_COMPANION_MANIFEST_URL, dev: DEV_COMPANION_MANIFEST_URL },
    process.env.SHE_COMPANION_MANIFEST_URL?.trim(),
    explicitChannel,
  )
  const coreManifestUrl = selectChannelManifestUrl(
    selectedChannel,
    { stable: STABLE_CORE_MANIFEST_URL, dev: DEV_CORE_MANIFEST_URL },
    process.env.SHE_CORE_MANIFEST_URL?.trim(),
    explicitChannel,
  )
  const settle = async (check) => {
    try {
      return { status: 'fulfilled', value: await check() }
    } catch (reason) {
      return { status: 'rejected', reason }
    }
  }
  const [appResult, coreResult, currentCore] = await Promise.all([
    settle(() => checkCompanionUpdate(companionManifestUrl)),
    settle(() => checkCoreUpdate(coreManifestUrl)),
    readCurrentCoreVersion().catch(() => undefined),
  ])
  const summarize = (result, manifestUrl, fallbackCurrent) => result.status === 'fulfilled'
    ? {
        manifestUrl,
        current: result.value.current ?? fallbackCurrent,
        available: result.value.available,
        needsUpdate: result.value.needsUpdate,
        ...(result.value.channel === undefined ? {} : { channel: result.value.channel }),
        ...(result.value.buildId === undefined ? {} : { buildId: result.value.buildId }),
        ...(result.value.commit === undefined ? {} : { commit: result.value.commit }),
      }
    : {
        manifestUrl,
        // Keep reporting the local version even when the online manifest
        // check fails; /update status must always show local vs online.
        current: fallbackCurrent,
        available: null,
        needsUpdate: false,
        error: result.reason instanceof Error ? result.reason.message : String(result.reason),
      }
  return {
    schema: 1,
    checkedAt: Date.now(),
    sheHome: paths.home,
    channel: selectedChannel,
    app: summarize(appResult, companionManifestUrl, companionVersion),
    core: summarize(coreResult, coreManifestUrl, currentCore?.version ?? null),
  }
}

async function executeAgentImageBuild(job) {
  const { baseImage, tag, recipe, noCache } = validateAgentImageBuildInput(job.input)
  const runtimeWorkerSpecValue = runtimeWorkerSpec(recipe)
  const assetRevision = runtimeWorkerAssetRevision(recipe)
  if (runtimeWorkerSpecValue !== undefined && assetRevision === undefined) {
    throw new Error('runtime worker asset files are missing; run pnpm runtime:assets before building this image')
  }
  const metadata = agentImageBuildLabelMetadata(recipe, assetRevision)
  const dockerfile = agentImageDockerfile(recipe, baseImage, assetRevision === undefined ? {} : { assetRevision })
  const installScript = agentImageInstallScript(recipe)
  const contextDir = await mkdtemp(join(paths.home, '.agent-image-'))
  try {
    const supportFiles = runtimeWorkerSupportFiles(recipe)
    const sidecarAsset = runtimeWorkerSidecarAsset(recipe)
    const sidecarAssetPath = sidecarAsset === undefined ? undefined : join(here, 'runtime-assets', sidecarAsset)
    if (sidecarAssetPath !== undefined && !existsSync(sidecarAssetPath)) {
      throw new Error(`runtime worker sidecar asset is missing: ${sidecarAssetPath}; run pnpm runtime:assets before building this image`)
    }
    const extraAssets = runtimeWorkerSpecValue?.extraAssets ?? []
    await Promise.all([
      writeFile(join(contextDir, 'Dockerfile'), dockerfile, { mode: 0o600 }),
      writeFile(join(contextDir, 'she-agent-install.sh'), installScript, { mode: 0o600 }),
      ...supportFiles.map(file => writeFile(join(contextDir, file.name), file.content, { mode: Number.parseInt(file.mode, 8) })),
      ...(sidecarAssetPath === undefined ? [] : [copyFile(sidecarAssetPath, join(contextDir, sidecarAsset))]),
      ...extraAssets.map(asset => {
        const source = join(here, 'runtime-assets', asset.asset)
        if (!existsSync(source)) {
          throw new Error(`runtime worker extra asset is missing: ${source}; run pnpm runtime:assets before building this image`)
        }
        return copyFile(source, join(contextDir, asset.asset))
      }),
    ])
    appendJobEvent(job, {
      type: 'system',
      text: `agent image recipe: ${metadata.agentId}@${metadata.agentVersion}; binary=${metadata.binary}; model-proxy=${metadata.modelProxy}; mode=${recipe.imageBuildMode}${assetRevision === undefined ? '' : `; assetRevision=${assetRevision}`}; smoke=${recipe.smoke.command.join(' ')}`,
    })
    if (recipe.imageBuildWarning !== undefined) {
      appendJobEvent(job, { type: 'system', text: `warning: ${recipe.imageBuildWarning}` })
    }
    const inspect = await captureCommand(undefined, 'docker', ['image', 'inspect', baseImage])
    if (!inspect.ok) {
      appendJobEvent(job, { type: 'system', text: `base image not local; pulling ${baseImage}` })
      const pull = await runCommand(job, 'docker', ['pull', baseImage])
      if (!pull.ok) {
        job.exitCode = pull.code
        return
      }
    }
    appendJobEvent(job, { type: 'system', text: `building ${tag} from ${baseImage}` })
    const build = await runCommand(job, 'docker', [
      'build', '--pull=false', ...(noCache ? ['--no-cache'] : []), '-f', join(contextDir, 'Dockerfile'), '-t', tag, contextDir,
    ])
    job.exitCode = build.code
    if (build.ok) {
      appendJobEvent(job, {
        type: 'system',
        text: `build completed; verifying command -v and smoke command inside ${tag} with writable /tmp and explicit Agent PATH`,
      })
      const verify = await runCommand(job, 'docker', agentImageVerifyArgs(tag, recipe))
      if (!verify.ok) {
        job.exitCode = 1
        appendJobEvent(job, {
          type: 'system',
          text: `image verification failed: ${recipe.binary} could not be executed in ${tag}; inspect the command output above. `
            + 'The verification uses an explicit /home/agent/.local/bin PATH, so Debian /etc/profile PATH resets do not cause false negatives.',
        })
        return
      }
      const imageId = await captureCommand(undefined, 'docker', ['image', 'inspect', '--format', '{{.Id}}', tag])
      appendJobEvent(job, {
        type: 'system',
        text: `agent image ready: ${tag}${imageId.ok && imageId.stdout.trim() !== '' ? ` (${imageId.stdout.trim()})` : ''}; binary, runtime support files and smoke command verified; select this image with the preinstalled-Agent checkbox${runtimeWorkerSpecValue === undefined ? '' : `; launch command: ${recipe.runtime?.command.join(' ') ?? 'none'}`}`,
      })
    } else {
      appendJobEvent(job, {
        type: 'system',
        text: `build failed for ${tag}; check npm/network output above${recipe.imageBuildWarning === undefined ? '' : `. ${recipe.imageBuildWarning}`}`,
      })
    }
  } finally {
    await rm(contextDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

function normalizeSheUpdateChannel(value) {
  return value === 'dev' || value === 'stable' ? value : updateChannel
}

/**
 * Background SHE update orchestration for gateway commands.
 * Upgrades Core first (with the existing health/rollback path), then installs
 * an available App Shell update. The companion exits after this job returns so
 * the stable launcher restarts it; the gateway command itself returns a job id
 * immediately instead of blocking on downloads.
 */
async function executeSheUpdate(job) {
  latestSheUpdateJobId = job.id
  const channel = normalizeSheUpdateChannel(job.input?.channel)
  const channelExplicit = job.input?.channelExplicit === true
  const component = job.input?.component === 'core' || job.input?.component === 'app' ? job.input.component : 'all'
  const status = await updatesStatus(channel, channelExplicit)
  appendJobEvent(job, {
    type: 'system',
    text: `SHE update plan (${channel}/${component}): App Shell ${status.app.current ?? 'unknown'} -> ${status.app.available ?? 'unknown'}; Core ${status.core.current ?? 'not installed'} -> ${status.core.available ?? 'unknown'}`,
  })
  let changed = false
  let companionUpdated = false
  const wantCore = component === 'all' || component === 'core'
  const wantApp = component === 'all' || component === 'app'

  if (wantCore && (status.core.error !== undefined || status.core.available === null)) {
    throw new Error(`core update check failed: ${status.core.error ?? 'manifest unavailable'}`)
  }
  if (wantApp && (status.app.error !== undefined || status.app.available === null)) {
    throw new Error(`App Shell update check failed: ${status.app.error ?? 'manifest unavailable'}`)
  }
  if (wantApp && status.app.needsUpdate && !companionSupervised) {
    throw new Error('companion is not running under the launcher supervisor; App Shell update is unavailable')
  }

  if (wantCore && status.core.needsUpdate) {
    if (status.core.available === null) throw new Error(`core update check failed: ${status.core.error ?? 'unknown'}`)
    await executeCoreUpdate(job, status.core.manifestUrl)
    changed = true
  }

  if (wantApp && status.app.needsUpdate) {
    if (status.app.available === null) throw new Error(`App Shell update check failed: ${status.app.error ?? 'unknown'}`)
    await applyCompanionUpdate(status.app.manifestUrl, job)
    companionUpdated = true
    changed = true
    appendJobEvent(job, {
      type: 'system',
      text: `App Shell ${status.app.current ?? 'unknown'} -> ${status.app.available} installed; companion will restart after this job completes`,
    })
  }

  if (!changed) appendJobEvent(job, { type: 'system', text: `SHE is already up to date on ${channel}` })
  return { changed, companionUpdated, channel, component }
}

async function executeJob(job) {
  job.status = 'running'
  job.startedAt = Date.now()
  appendJobEvent(job, { type: 'status', status: 'running' })
  try {
    if (job.kind === 'doctor') {
      const preflight = await runPreflight(job)
      job.exitCode = preflight.ok ? 0 : 1
    } else if (job.kind === 'bootstrap') {
      const isWindows = process.platform === 'win32'
      const result = isWindows
        ? await runCommand(job, 'powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(repoRoot, 'scripts/bootstrap-user.ps1'), 'install-pnpm'])
        : await runCommand(job, 'bash', [join(repoRoot, 'scripts/bootstrap-user.sh'), '--install-pnpm'])
      job.exitCode = result.code
      if (result.ok) {
        const preflight = await runPreflight(job)
        if (preflight.sandboxReady) {
          appendJobEvent(job, { type: 'system', text: '用户级环境准备完成；基础工具链和 sandbox runtime 均可用。' })
        } else {
          appendJobEvent(job, { type: 'system', text: '用户级环境准备完成，但 Docker sandbox runtime 不可用。基础 companion/core/worker 仍可用；Sandbox、Agent Migration 和 broker 容器能力需要你本人安装/启动 Docker 后再检查。' })
        }
      }
    } else if (job.kind === 'install') {
      // Hard gate: never install dependencies before the local toolchain passes
      // the minimum preflight. This prevents a half-installed environment.
      const preflight = await runPreflight(job)
      if (!preflight.ok) {
        appendJobEvent(job, { type: 'system', text: 'install aborted: fix failing preflight checks first' })
        job.exitCode = 1
      } else {
        const result = await runCommand(job, process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['install', '--frozen-lockfile'])
        job.exitCode = result.code
      }
    } else if (job.kind === 'build') {
      const result = await runCommand(job, process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['pwa:build'])
      job.exitCode = result.code
    } else if (job.kind === 'build-all') {
      const result = await runCommand(job, process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['build'])
      job.exitCode = result.code
    } else if (job.kind === 'test') {
      const result = await runCommand(job, process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['test'])
      job.exitCode = result.code
    } else if (job.kind === 'core-update') {
      await executeCoreUpdate(job)
      job.exitCode = 0
    } else if (job.kind === 'she-update') {
      const result = await executeSheUpdate(job)
      job.exitCode = 0
      if (result.companionUpdated) scheduleCompanionExit(COMPANION_RESTART_EXIT_CODE, 1_000)
    } else if (job.kind === 'agent-migrate') {
      await executeAgentMigration(job)
      job.exitCode = 0
    } else if (job.kind === 'agent-image-build') {
      await executeAgentImageBuild(job)
    } else if (job.kind === 'feishu4dsh-connector-install') {
      await executeFeishu4dshConnectorInstall(job)
    } else if (job.kind === 'dws-cli-install') {
      await executeDwsCliInstall(job)
    } else if (job.kind === 'feishu4dsh-install') {
      const profile = validateFeishu4dshProfile(job.input?.profile)
      const packageSpec = validateFeishu4dshPackageSpec(job.input?.packageSpec)
      appendJobEvent(job, { type: 'system', text: `installing feishu4dsh into dsh profile ${profile}` })
      const dshCommand = defaultFeishu4dshPaths().dshCommand
      const result = await runCommand(job, dshCommand, ['plugin', '--profile', profile, 'add', packageSpec])
      job.exitCode = result.code
      if (result.ok) {
        appendJobEvent(job, {
          type: 'system',
          text: 'feishu4dsh plugin installed. Configure its 0600 env file and user service yourself; SHE does not read or store Feishu secrets.',
        })
      }
    } else {
      throw new Error(`unsupported job kind: ${job.kind}`)
    }
    job.status = job.exitCode === 0 ? 'succeeded' : 'failed'
  } catch (error) {
    appendJobEvent(job, { type: 'system', text: `job failed: ${error.message}` })
    job.exitCode = 1
    job.status = 'failed'
  } finally {
    job.finishedAt = Date.now()
    appendJobEvent(job, { type: 'done', status: job.status, exitCode: job.exitCode ?? 1 })
    activeJobId = null
    if (job.kind === 'she-update') {
      const lastTextEvent = job.events.findLast(event => typeof event.text === 'string' && event.text.trim() !== '')
      await writeFile(join(paths.stateRoot, 'last-she-update.json'), `${JSON.stringify({
        ...jobSummary(job),
        ...(lastTextEvent === undefined ? {} : { detail: lastTextEvent.text }),
        savedAt: new Date().toISOString(),
      }, null, 2)}\n`, { mode: 0o600 }).catch(() => undefined)
    }
  }
}

function startJob(kind, input = {}) {
  if (!JOB_KINDS.has(kind)) throw new Error(`unsupported job kind: ${kind}`)
  if (DEV_JOB_KINDS.has(kind) && !sourceCheckout) {
    throw new Error('installed companion bundle does not include the source workspace; use Core install/update for runtime changes')
  }
  if (activeJobId !== null) throw new Error('another install/debug job is already running')
  const job = {
    id: `job-${randomUUID()}`,
    kind,
    status: 'queued',
    createdAt: Date.now(),
    startedAt: null,
    finishedAt: null,
    exitCode: null,
    input,
    events: [],
    listeners: new Set(),
  }
  jobs.set(job.id, job)
  activeJobId = job.id
  while (jobs.size > 20) {
    const oldest = [...jobs.values()].find(item => item.status !== 'running' && item.status !== 'queued')
    if (oldest === undefined) break
    jobs.delete(oldest.id)
  }
  void executeJob(job)
  return job
}

function probeSocket(socketPath, tokenFile) {
  return new Promise(resolvePromise => {
    let settled = false
    const finish = value => {
      if (settled) return
      settled = true
      resolvePromise(value)
    }
    readToken(tokenFile).then(token => {
      const request = httpRequest({
        socketPath,
        path: '/v1/health',
        method: 'GET',
        headers: {
          accept: 'application/json',
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        },
        timeout: 3_000,
      }, response => {
        const chunks = []
        response.on('data', chunk => chunks.push(Buffer.from(chunk)))
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let body = null
          try { body = text === '' ? null : JSON.parse(text) } catch {}
          finish({
            reachable: true,
            httpStatus: response.statusCode ?? 0,
            ...(body === null ? {} : { response: body }),
          })
        })
      })
      request.on('timeout', () => {
        request.destroy()
        finish({ reachable: false, error: 'timeout' })
      })
      request.on('error', error => finish({ reachable: false, error: error.message }))
      request.end()
    }).catch(error => finish({ reachable: false, error: error.message }))
  })
}

let connectorMaintenance = Promise.resolve()

/** Serialize startup/upgrade connector process maintenance. */
function runConnectorMaintenance(operation) {
  const next = connectorMaintenance.catch(() => undefined).then(operation)
  connectorMaintenance = next.catch(() => undefined)
  return next
}

/**
 * Start every enabled companion-managed connector once core is available.
 * Connector clients probe core once at startup, so starting them before the
 * control-plane socket is ready leaves them permanently unavailable.
 */
async function startEnabledConnectors(reason) {
  return await runConnectorMaintenance(async () => {
    const results = await connectorProcesses.startEnabled()
    for (const result of results) {
      const line = result.ok
        ? `${reason}: connector ${result.id} running pid=${String(result.status?.pid ?? 'unknown')}`
        : `${reason}: connector ${result.id} failed: ${result.error}`
      process.stdout.write(`[connector] ${line}\n`)
    }
    return results
  })
}

async function waitForCoreThenStartConnectors(reason, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const control = await probeSocket(controlSocketPath, controlTokenFile)
    if (control.reachable) return await startEnabledConnectors(reason)
    if (Date.now() >= deadline) {
      process.stdout.write(`[connector] ${reason}: core is not reachable; connectors will start after core is ready\n`)
      return []
    }
    await new Promise(resolvePromise => setTimeout(resolvePromise, 1_000))
  }
}

/**
 * Restart connectors already running in this companion after a core or
 * connector package upgrade. Intentionally stopped connectors stay stopped.
 */
async function restartRunningConnectors(job, reason) {
  return await runConnectorMaintenance(async () => {
    const results = await connectorProcesses.restartRunning()
    if (results.length === 0) {
      if (job !== undefined) {
        appendJobEvent(job, { type: 'system', text: `${reason}: no running companion-managed connectors to restart` })
      }
      return results
    }
    for (const result of results) {
      const line = result.ok
        ? `${reason}: restarted connector ${result.id} (pid ${String(result.status?.pid ?? 'unknown')})`
        : `${reason}: connector ${result.id} restart failed: ${result.error}`
      if (job !== undefined) appendJobEvent(job, { type: 'system', text: line })
      process.stdout.write(`[connector] ${line}\n`)
    }
    return results
  })
}

async function readBodyJson(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk)
    size += buffer.byteLength
    if (size > 256 * 1024) throw new Error('request body too large')
    chunks.push(buffer)
  }
  if (chunks.length === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function sendJsonWithCors(request, response, status, payload) {
  const cors = corsHeaders(request)
  if (cors === undefined) {
    response.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify({ ok: false, error: { code: 'forbidden', message: 'origin is not allowed', retryable: false } }))
    return
  }
  response.writeHead(status, { ...cors, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(JSON.stringify(payload))
}

function requestBrokerJson(method, requestPath, payload) {
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false
    const finish = (error, value) => {
      if (settled) return
      settled = true
      if (error !== undefined) rejectPromise(error)
      else resolvePromise(value)
    }
    readToken(brokerTokenFile).then(token => {
      const body = payload === undefined ? undefined : Buffer.from(JSON.stringify(payload), 'utf8')
      const brokerRequest = httpRequest({
        socketPath: brokerSocketPath,
        path: requestPath,
        method,
        headers: {
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(body.byteLength) }),
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        },
        timeout: 30_000,
      }, brokerResponse => {
        const chunks = []
        brokerResponse.on('data', chunk => chunks.push(Buffer.from(chunk)))
        brokerResponse.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let parsed
          try { parsed = text === '' ? null : JSON.parse(text) } catch { parsed = null }
          if ((brokerResponse.statusCode ?? 500) >= 400 || parsed?.ok === false) {
            finish(new Error(parsed?.error?.message ?? `broker HTTP ${brokerResponse.statusCode ?? 500}`))
            return
          }
          finish(undefined, parsed?.value ?? null)
        })
      })
      brokerRequest.on('timeout', () => {
        brokerRequest.destroy()
        finish(new Error('broker request timed out'))
      })
      brokerRequest.on('error', error => finish(new Error(`broker unavailable: ${error.message}`)))
      if (body === undefined) brokerRequest.end()
      else brokerRequest.end(body)
    }).catch(error => finish(error))
  })
}

function requestControlJson(method, requestPath, payload) {
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false
    const finish = (error, value) => {
      if (settled) return
      settled = true
      if (error !== undefined) rejectPromise(error)
      else resolvePromise(value)
    }
    readToken(controlTokenFile).then(token => {
      const body = payload === undefined ? undefined : Buffer.from(JSON.stringify(payload), 'utf8')
      const controlRequest = httpRequest({
        socketPath: controlSocketPath,
        path: requestPath,
        method,
        headers: {
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(body.byteLength) }),
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        },
        timeout: 10_000,
      }, controlResponse => {
        const chunks = []
        controlResponse.on('data', chunk => chunks.push(Buffer.from(chunk)))
        controlResponse.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let parsed
          try { parsed = text === '' ? null : JSON.parse(text) } catch { parsed = null }
          if ((controlResponse.statusCode ?? 500) >= 400 || parsed?.ok === false) {
            finish(new Error(parsed?.error?.message ?? `control plane HTTP ${controlResponse.statusCode ?? 500}`))
            return
          }
          finish(undefined, parsed?.value ?? null)
        })
      })
      controlRequest.on('timeout', () => {
        controlRequest.destroy()
        finish(new Error('control plane request timed out'))
      })
      controlRequest.on('error', error => finish(new Error(`control plane unavailable: ${error.message}`)))
      if (body === undefined) controlRequest.end()
      else controlRequest.end(body)
    }).catch(error => finish(error))
  })
}

async function waitForControlSocketDown(timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const health = await probeSocket(controlSocketPath, controlTokenFile)
    if (!health.reachable) return true
    await new Promise(resolvePromise => setTimeout(resolvePromise, 250))
  }
  return false
}

async function listMigrationRecords() {
  try {
    const entries = await import('node:fs/promises').then(fs => fs.readdir(migrationRecordRoot, { withFileTypes: true }))
    const records = []
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      try {
        records.push(JSON.parse(await readFile(join(migrationRecordRoot, entry.name), 'utf8')))
      } catch {}
    }
    return records.sort((left, right) => Number(right.createdAt ?? 0) - Number(left.createdAt ?? 0)).slice(0, 50)
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
}

async function executeAgentMigration(job) {
  const request = job.input?.request
  if (request === undefined || typeof request !== 'object') throw new Error('migration request is required')
  appendJobEvent(job, { type: 'system', text: '正在重新扫描本机 AI agent 服务并校验迁移边界…' })
  const workspaceAuthorizations = await listWorkspaceAuthorizations(workspaceRegistryPath)
  const { discovery, plan } = await discoverAndPlan({ request, managedWorkspaceRoot: migrationWorkspaceRoot, workspaceAuthorizations })
  appendJobEvent(job, { type: 'system', text: `发现 ${String(discovery.services.length)} 个候选条目，计划包含 ${String(plan.agents.length)} 个 agent。` })
  for (const warning of plan.warnings) {
    appendJobEvent(job, { type: 'system', text: `[${warning.severity}] ${warning.message}` })
  }
  if (plan.blocked) {
    for (const error of plan.errors) appendJobEvent(job, { type: 'system', text: `[blocked] ${error.message}` })
    throw new Error('migration plan is blocked; fix validation errors first')
  }

  const createdSandboxes = []
  const results = []
  try {
    for (const agent of plan.agents) {
      if (agent.workspaceMode === 'new') {
        await mkdir(agent.newWorkspacePath, { recursive: true, mode: 0o700 })
        appendJobEvent(job, { type: 'system', text: `已创建新工作空间：${agent.newWorkspacePath}` })
      }
      const spec = {
        name: agent.sandboxName,
        role: 'utility',
        agentId: agent.kind,
        image: plan.image,
        networkMode: plan.networkMode,
        resources: plan.resources,
        allowedCallers: ['main'],
        allowedTargets: [],
        labels: {
          'she.migration.id': plan.id,
          'she.migration.agent': agent.kind,
          'she.migration.source.pid': String(agent.pid ?? ''),
        },
        command: plan.command,
        hostMounts: agent.mounts,
      }
      appendJobEvent(job, { type: 'system', text: `创建 sandbox ${agent.sandboxName}（${agent.name}）…` })
      const sandbox = await requestBrokerJson('POST', '/v1/sandboxes', spec)
      createdSandboxes.push(agent.sandboxName)
      results.push({
        candidateId: agent.candidateId,
        kind: agent.kind,
        name: agent.name,
        sandboxName: agent.sandboxName,
        workspaceAuthorizationId: agent.workspaceAuthorizationId ?? null,
        sandboxStatus: sandbox?.status ?? 'unknown',
        workspaceMode: agent.workspaceMode,
        ...(agent.newWorkspacePath === undefined ? {} : { newWorkspacePath: agent.newWorkspacePath }),
        sourceWorkspacePath: agent.sourceWorkspacePath,
        legacyReadOnly: agent.legacyReadOnly,
        credentialMounts: agent.credentialMounts,
      })
      appendJobEvent(job, { type: 'system', text: `sandbox ${agent.sandboxName} 已创建；原进程未修改。` })
    }
  } catch (error) {
    appendJobEvent(job, { type: 'system', text: `迁移失败，回滚本次已创建的 sandbox：${error.message}` })
    for (const sandboxName of createdSandboxes) {
      try {
        await requestBrokerJson('DELETE', `/v1/sandboxes/${encodeURIComponent(sandboxName)}?preserveData=true`)
        appendJobEvent(job, { type: 'system', text: `已回滚 sandbox ${sandboxName}（保留数据目录）。` })
      } catch (rollbackError) {
        appendJobEvent(job, { type: 'system', text: `回滚 ${sandboxName} 失败：${rollbackError.message}` })
      }
    }
    throw error
  }

  const record = {
    schema: 1,
    id: plan.id,
    createdAt: plan.createdAt,
    finishedAt: Date.now(),
    status: 'succeeded',
    image: plan.image,
    command: plan.command,
    networkMode: plan.networkMode,
    resources: plan.resources,
    warnings: plan.warnings,
    agents: results,
    originalProcesses: discovery.services.filter(service => plan.agents.some(agent => agent.candidateId === service.id)),
    safety: {
      originalProcessesUntouched: true,
      credentialContentsRead: false,
      credentialMountsReadOnly: true,
    },
  }
  await mkdir(migrationRecordRoot, { recursive: true, mode: 0o700 })
  await writeFile(join(migrationRecordRoot, `${plan.id}.json`), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
  appendJobEvent(job, { type: 'system', text: `迁移记录已写入：${join(migrationRecordRoot, `${plan.id}.json`)}` })
}

async function workerConfigStatus() {
  const detectedOpenCode = await inspectOpenCodeService().catch(error => {
    const message = error instanceof Error ? error.message : String(error)
    return {
      schema: 1,
      checkedAt: Date.now(),
      detected: false,
      url: 'http://127.0.0.1:49375',
      credentialFile: expandHome('~/.config/opencode/service.json'),
      username: 'opencode',
      stateFile: expandHome('~/.local/state/opencode/service.json'),
      configFile: expandHome('~/.config/opencode/service.json'),
      source: 'error',
      health: { ok: false, detail: message },
      error: message,
    }
  })
  const config = await readWorkerConfig(detectedOpenCode)
  return { config, path: workerConfigPath, restartRequired: false, detectedOpenCode }
}

async function handleCompanionApi(request, response) {
  const cors = corsHeaders(request)
  if (cors === undefined) {
    response.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify({ ok: false, error: { code: 'forbidden', message: 'origin is not allowed', retryable: false } }))
    return
  }
  if (request.method === 'OPTIONS') {
    response.writeHead(204, cors)
    response.end()
    return
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const denied = await localActionFailure(request)
    if (denied !== undefined) {
      sendJsonWithCors(request, response, denied.status, {
        ok: false,
        error: { code: denied.status === 403 ? 'forbidden' : 'invalid_request', message: denied.message, retryable: false },
      })
      return
    }
  }
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')
  if (request.method === 'GET' && url.pathname === '/api/pairing/token') {
    if (!isLoopbackOrigin(request.headers.origin)) {
      sendJsonWithCors(request, response, 403, {
        ok: false,
        error: { code: 'forbidden', message: 'pairing token is only readable from a loopback Origin', retryable: false },
      })
      return
    }
    try {
      const token = await ensureInstallationPairingToken()
      sendJsonWithCors(request, response, 200, { ok: true, value: { token } })
    } catch (error) {
      sendJsonWithCors(request, response, 500, {
        ok: false,
        error: { code: 'internal', message: error instanceof Error ? error.message : String(error), retryable: false },
      })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/health') {
    sendJsonWithCors(request, response, 200, {
      ok: true,
      value: {
        status: 'ok',
        pid: process.pid,
        repoRoot,
        distDir,
        controlSocketPath,
        brokerSocketPath,
        activeJobId,
        version: companionVersion,
        supervised: companionSupervised,
        sourceCheckout,
        ...(companionInstallRoot === undefined ? {} : { installRoot: companionInstallRoot }),
        ...(launcherVersion === undefined ? {} : { launcherVersion }),
        ...(launcherPath === undefined ? {} : { launcherInstalled: existsSync(launcherPath) }),
        privilege: {
          rootRequired: false,
          executesSudo: false,
          privilegedInstall: 'instructions-only',
        },
      },
    })
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/version') {
    sendJsonWithCors(request, response, 200, {
      ok: true,
      value: {
        companion: companionVersion,
        channel: updateChannel,
        ...(companionBuildId === undefined ? {} : { buildId: companionBuildId }),
        ...(companionCommit === undefined ? {} : { commit: companionCommit }),
        node: process.version,
        repoRoot,
        distDir,
        protocols: {
          companionApi: 'v1',
          gateway: 'v1',
          agent: 'v1',
          sandbox: 'v1',
        },
        updateBoundary: {
          selfUpdate: companionSupervised,
          method: companionSupervised ? 'supervisor-managed checksum-verified update' : 'checksum-verified companion installer',
          note: companionSupervised
            ? 'PWA requests update; the stable supervisor restarts the companion from the new version directory and rolls back if the new process exits during startup.'
            : 'Companion is not running under the launcher supervisor; restart/update from the page is unavailable.',
        },
      },
    })
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/home/status') {
    try {
      sendJsonWithCors(request, response, 200, {
        ok: true,
        value: {
          schema: 1,
          sheHome: paths.home,
          paths,
          migration: await planSheHomeMigration(),
        },
      })
    } catch (error) {
      sendJsonWithCors(request, response, 500, { ok: false, error: { code: 'internal', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'POST' && url.pathname === '/api/home/relocate') {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    try {
      const body = await readBodyJson(request)
      const targetHome = String(body.targetHome ?? '').trim()
      if (targetHome === '') throw new Error('targetHome is required')
      await stopCore()
      const report = await relocateSheHome({
        currentHome: paths.home,
        targetHome,
        pointerPath: defaultSheHomePointerPath(),
      })
      sendJsonWithCors(request, response, 200, { ok: true, value: { ...report, restarting: true } })
      scheduleCompanionExit(COMPANION_RESTART_EXIT_CODE, 1_000)
    } catch (error) {
      sendJsonWithCors(request, response, 409, { ok: false, error: { code: 'conflict', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'POST' && url.pathname === '/api/home/migrate') {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    try {
      sendJsonWithCors(request, response, 200, { ok: true, value: await migrateSheHome() })
    } catch (error) {
      sendJsonWithCors(request, response, 409, { ok: false, error: { code: 'conflict', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/updates/status') {
    try {
      const requested = url.searchParams.get('channel')?.trim()
      const explicitChannel = requested === 'dev' || requested === 'stable' ? requested : undefined
      const channel = explicitChannel ?? updateChannel
      const status = await updatesStatus(channel, explicitChannel !== undefined)
      const updateJob = latestSheUpdateJobId === null ? undefined : jobs.get(latestSheUpdateJobId)
      // The terminal `done` event carries no message, so surface the last
      // human-readable job event as the status detail instead of dropping it.
      const lastTextEvent = updateJob?.events.findLast(event => typeof event.text === 'string' && event.text.trim() !== '')
      const persistedJob = updateJob !== undefined
        ? undefined
        : await readFile(join(paths.stateRoot, 'last-she-update.json'), 'utf8')
            .then(text => JSON.parse(text))
            .catch(() => undefined)
      const job = updateJob !== undefined
        ? {
            ...jobSummary(updateJob),
            ...(lastTextEvent === undefined ? {} : { detail: lastTextEvent.text }),
          }
        : persistedJob
      sendJsonWithCors(request, response, 200, {
        ok: true,
        value: {
          ...status,
          ...(job === undefined ? {} : { job }),
        },
      })
    } catch (error) {
      sendJsonWithCors(request, response, 500, { ok: false, error: { code: 'internal', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'POST' && url.pathname === '/api/updates/apply') {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    try {
      const body = await readBodyJson(request)
      const explicitChannel = body.channel === 'dev' || body.channel === 'stable' ? body.channel : undefined
      const channel = normalizeSheUpdateChannel(explicitChannel)
      const component = body.component === 'core' || body.component === 'app' ? body.component : 'all'
      const job = startJob('she-update', {
        channel,
        component,
        ...(explicitChannel === undefined ? {} : { channelExplicit: true }),
      })
      sendJsonWithCors(request, response, 202, {
        ok: true,
        value: { jobId: job.id, channel, component, status: job.status },
      })
    } catch (error) {
      sendJsonWithCors(request, response, 409, { ok: false, error: { code: 'conflict', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/operational-health') {
    try {
      sendJsonWithCors(request, response, 200, { ok: true, value: await operationalHealthStatus() })
    } catch (error) {
      sendJsonWithCors(request, response, 500, { ok: false, error: { code: 'internal', message: error instanceof Error ? error.message : String(error), retryable: false } })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/capabilities') {
    sendJsonWithCors(request, response, 200, {
      ok: true,
      value: {
        jobs: [...JOB_KINDS.keys()],
        api: ['health', 'version', 'capabilities', 'jobs', 'events', 'core-status', 'core-start-stop-restart', 'core-update-check', 'updates-apply', 'preflight', 'platform', 'packages', 'workspaces', 'credentials', 'worker-config', 'opencode-service', 'autostart', 'connectors-status', 'connectors-defaults', 'connectors-env', 'dws-status', 'dws-cli-install', 'feishu4dsh', 'feishu4dsh-connector-install', 'feishu4dsh-connector-latest', 'sandbox-preferences', 'sandbox-agent-recipes', 'sandbox-agent-versions', 'agent-image-build', 'operational-health', 'companion-restart', 'companion-shutdown', 'companion-update-check', 'companion-update-apply', 'agents-discover', 'agent-migration-plan', 'agent-migration-apply', 'agent-migration-records'],
        streams: ['ndjson'],
        installs: ['job-based-allowlist'],
        privilege: { rootRequired: false, executesSudo: false, privilegedInstall: 'instructions-only' },
      },
    })
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/core/status') {
    const status = await coreStatus()
    sendJsonWithCors(request, response, 200, {
      ok: true,
      value: { companion: companionVersion, ...status },
    })
    return
  }
  if (request.method === 'POST' && /^\/api\/core\/(start|stop|restart)$/.test(url.pathname)) {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    const action = url.pathname.split('/').pop()
    try {
      let started
      if (action === 'start') started = await startCore()
      else if (action === 'stop') await stopCore()
      else { await stopCore(); started = await startCore() }
      const health = action === 'stop'
        ? { ok: true }
        : started?.alreadyRunning
          ? { ok: true, external: started.external === true, control: await probeSocket(controlSocketPath, controlTokenFile) }
          : await waitForCoreHealthy()
      if (action !== 'stop' && health.ok === true) {
        if (action === 'restart') void restartRunningConnectors(undefined, 'core restart').catch(() => undefined)
        else void startEnabledConnectors('core started').catch(() => undefined)
      }
      sendJsonWithCors(request, response, 200, { ok: true, value: { action, health, status: await coreStatus() } })
    } catch (error) {
      sendJsonWithCors(request, response, 409, { ok: false, error: { code: 'conflict', message: error.message, retryable: true } })
    }
    return
  }
  if (request.method === 'POST' && url.pathname === '/api/core/update/check') {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    try {
      const body = await readBodyJson(request)
      const result = await checkCoreUpdate(String(body.manifestUrl ?? '').trim())
      sendJsonWithCors(request, response, 200, { ok: true, value: result })
    } catch (error) {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'POST' && /^\/api\/companion\/(restart|shutdown)$/.test(url.pathname)) {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    if (!companionSupervised) {
      sendJsonWithCors(request, response, 409, {
        ok: false,
        error: {
          code: 'conflict',
          message: 'companion is not running under the launcher supervisor; use start.sh/start.command/start.bat to restart it',
          retryable: false,
        },
      })
      return
    }
    const action = url.pathname.split('/').pop()
    sendJsonWithCors(request, response, 200, { ok: true, value: { action, restarting: action === 'restart', version: companionVersion } })
    scheduleCompanionExit(action === 'restart' ? COMPANION_RESTART_EXIT_CODE : 0, 500)
    return
  }
  if (request.method === 'POST' && url.pathname === '/api/companion/update/check') {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    try {
      const body = await readBodyJson(request)
      sendJsonWithCors(request, response, 200, { ok: true, value: await checkCompanionUpdate(String(body.manifestUrl ?? '').trim()) })
    } catch (error) {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'POST' && url.pathname === '/api/companion/update/apply') {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    try {
      const body = await readBodyJson(request)
      const result = await applyCompanionUpdate(String(body.manifestUrl ?? '').trim())
      sendJsonWithCors(request, response, 200, { ok: true, value: result })
      scheduleCompanionExit(COMPANION_RESTART_EXIT_CODE, 500)
    } catch (error) {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/sandbox/agent-recipes') {
    try {
      const registry = await readAgentVersionRegistry(agentVersionRegistryPath)
      const catalog = sandboxAgentRecipeCatalog().map(item => {
        const expectedAssetRevision = item.imageBuildMode === 'runtime-worker'
          ? runtimeWorkerAssetRevision(item)
          : undefined
        return {
          ...item,
          ...(expectedAssetRevision === undefined ? {} : { expectedAssetRevision }),
          installedVersions: installedVersionsFor(registry, item.id),
        }
      })
      sendJsonWithCors(request, response, 200, { ok: true, value: catalog })
    } catch (error) {
      sendJsonWithCors(request, response, 500, { ok: false, error: { code: 'internal', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/sandbox/agent-recipes/resolve') {
    try {
      const agentId = url.searchParams.get('agentId') ?? ''
      const version = url.searchParams.get('version') ?? ''
      const resolution = await resolveSandboxAgentVersion(agentId, version)
      const expectedAssetRevision = resolution.recipe.imageBuildMode === 'runtime-worker'
        ? runtimeWorkerAssetRevision(resolution.recipe)
        : undefined
      sendJsonWithCors(request, response, 200, {
        ok: true,
        value: expectedAssetRevision === undefined
          ? resolution
          : { ...resolution, recipe: { ...resolution.recipe, expectedAssetRevision } },
      })
    } catch (error) {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'POST' && url.pathname === '/api/sandbox/agent-recipes/record-install') {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    try {
      const body = await readBodyJson(request)
      await recordAgentInstall(agentVersionRegistryPath, body)
      sendJsonWithCors(request, response, 200, { ok: true, value: { path: agentVersionRegistryPath } })
    } catch (error) {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/sandbox/preferences') {
    try {
      sendJsonWithCors(request, response, 200, { ok: true, value: await sandboxPreferencesStatus() })
    } catch (error) {
      sendJsonWithCors(request, response, 500, { ok: false, error: { code: 'internal', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'POST' && url.pathname === '/api/sandbox/preferences') {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    try {
      const body = await readBodyJson(request)
      await writeSandboxPreferences(sandboxPreferencesPath, body)
      sendJsonWithCors(request, response, 200, { ok: true, value: await sandboxPreferencesStatus() })
    } catch (error) {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/opencode/service') {
    try {
      sendJsonWithCors(request, response, 200, { ok: true, value: await inspectOpenCodeService() })
    } catch (error) {
      sendJsonWithCors(request, response, 500, { ok: false, error: { code: 'internal', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/feishu4dsh') {
    try {
      sendJsonWithCors(request, response, 200, { ok: true, value: await inspectFeishu4dsh() })
    } catch (error) {
      sendJsonWithCors(request, response, 500, { ok: false, error: { code: 'internal', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/feishu4dsh/connector') {
    try {
      sendJsonWithCors(request, response, 200, { ok: true, value: await feishu4dshConnectorStatus(undefined) })
    } catch (error) {
      sendJsonWithCors(request, response, 500, { ok: false, error: { code: 'internal', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/feishu4dsh/connector/latest') {
    try {
      const refresh = url.searchParams.get('refresh') === '1'
      sendJsonWithCors(request, response, 200, { ok: true, value: await feishu4dshLatestReleaseStatus(refresh) })
    } catch (error) {
      sendJsonWithCors(request, response, 500, { ok: false, error: { code: 'internal', message: error.message, retryable: true } })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/connectors/status') {
    try {
      const statuses = await connectorStatuses(connectorsPath, { env: childEnv })
      sendJsonWithCors(request, response, 200, {
        ok: true,
        value: {
          ...statuses,
          connectors: statuses.connectors.map(connector => ({
            ...connector,
            process: connectorProcesses.status(connector.id),
          })),
        },
      })
    } catch (error) {
      sendJsonWithCors(request, response, 500, { ok: false, error: { code: 'internal', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/dws/status') {
    try {
      sendJsonWithCors(request, response, 200, { ok: true, value: await describeDwsCli({ env: childEnv }) })
    } catch (error) {
      sendJsonWithCors(request, response, 500, { ok: false, error: { code: 'internal', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/connectors/defaults') {
    try {
      sendJsonWithCors(request, response, 200, { ok: true, value: await connectorSetupDefaults(url.searchParams.get('channel') ?? 'feishu') })
    } catch (error) {
      sendJsonWithCors(request, response, 500, { ok: false, error: { code: 'internal', message: error.message, retryable: false } })
    }
    return
  }
  const connectorEnvMatch = /^\/api\/connectors\/([^/]+)\/env$/.exec(url.pathname)
  if (connectorEnvMatch !== null) {
    const id = decodeURIComponent(connectorEnvMatch[1])
    if (request.method === 'GET') {
      try {
        sendJsonWithCors(request, response, 200, { ok: true, value: await connectorEnvStatus(id) })
      } catch (error) {
        sendJsonWithCors(request, response, 404, { ok: false, error: { code: 'not_found', message: error.message, retryable: false } })
      }
      return
    }
    if (request.method === 'POST') {
      if (request.headers['x-she-local-action'] !== '1') {
        sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
        return
      }
      try {
        const value = await saveConnectorEnv(id, await readBodyJson(request))
        sendJsonWithCors(request, response, 200, { ok: true, value })
      } catch (error) {
        sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: error.message, retryable: false } })
      }
      return
    }
  }
  const connectorProcessMatch = /^\/api\/connectors\/([^/]+)\/process$/.exec(url.pathname)
  if (request.method === 'GET' && connectorProcessMatch !== null) {
    try {
      sendJsonWithCors(request, response, 200, { ok: true, value: connectorProcesses.status(decodeURIComponent(connectorProcessMatch[1])) })
    } catch (error) {
      sendJsonWithCors(request, response, 500, { ok: false, error: { code: 'internal', message: error.message, retryable: false } })
    }
    return
  }
  const connectorActionMatch = /^\/api\/connectors\/([^/]+)\/(start|stop|restart)$/.exec(url.pathname)
  if (request.method === 'POST' && connectorActionMatch !== null) {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    try {
      const id = decodeURIComponent(connectorActionMatch[1])
      const value = connectorActionMatch[2] === 'start'
        ? await connectorProcesses.start(id)
        : connectorActionMatch[2] === 'restart'
          ? await connectorProcesses.restart(id)
          : await connectorProcesses.stop(id)
      sendJsonWithCors(request, response, 200, { ok: true, value })
    } catch (error) {
      sendJsonWithCors(request, response, 409, { ok: false, error: { code: 'conflict', message: error.message, retryable: true } })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/autostart') {
    try {
      sendJsonWithCors(request, response, 200, { ok: true, value: await autostartStatus(autostartOptionsFromEnv()) })
    } catch (error) {
      sendJsonWithCors(request, response, 500, { ok: false, error: { code: 'internal', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'POST' && url.pathname === '/api/autostart') {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    try {
      const body = await readBodyJson(request)
      const options = autostartOptionsFromEnv()
      const status = body.enabled === true ? await enableAutostart(options) : await disableAutostart(options)
      sendJsonWithCors(request, response, 200, { ok: true, value: status })
    } catch (error) {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/preflight') {
    sendJsonWithCors(request, response, 200, {
      ok: true,
      value: lastPreflight ?? { at: null, ok: null, checks: [] },
    })
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/worker/config') {
    try {
      sendJsonWithCors(request, response, 200, { ok: true, value: await workerConfigStatus() })
    } catch (error) {
      sendJsonWithCors(request, response, 500, { ok: false, error: { code: 'internal', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'POST' && url.pathname === '/api/worker/config') {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    try {
      const body = await readBodyJson(request)
      const config = await saveWorkerConfig(body)
      sendJsonWithCors(request, response, 200, {
        ok: true,
        value: {
          config,
          path: workerConfigPath,
          restartRequired: true,
          detectedOpenCode: await inspectOpenCodeService().catch(() => undefined),
        },
      })
    } catch (error) {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/agents/discover') {
    try {
      sendJsonWithCors(request, response, 200, { ok: true, value: await scanLocalAgents() })
    } catch (error) {
      sendJsonWithCors(request, response, 500, { ok: false, error: { code: 'internal', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'POST' && url.pathname === '/api/agents/migrations/plan') {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    try {
      const body = await readBodyJson(request)
      const workspaceAuthorizations = await listWorkspaceAuthorizations(workspaceRegistryPath)
      const result = await discoverAndPlan({ request: body, managedWorkspaceRoot: migrationWorkspaceRoot, workspaceAuthorizations })
      sendJsonWithCors(request, response, 200, { ok: true, value: result })
    } catch (error) {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'POST' && url.pathname === '/api/agents/migrations/apply') {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    try {
      const body = await readBodyJson(request)
      const job = startJob('agent-migrate', { request: body })
      sendJsonWithCors(request, response, 202, { ok: true, value: jobSummary(job) })
    } catch (error) {
      sendJsonWithCors(request, response, 409, { ok: false, error: { code: 'conflict', message: error.message, retryable: true } })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/agents/migrations') {
    try {
      sendJsonWithCors(request, response, 200, { ok: true, value: await listMigrationRecords() })
    } catch (error) {
      sendJsonWithCors(request, response, 500, { ok: false, error: { code: 'internal', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'GET' && /^\/api\/agents\/migrations\/[^/]+$/.test(url.pathname)) {
    try {
      const recordId = decodeURIComponent(url.pathname.split('/').pop() ?? '')
      if (!/^mig-[a-zA-Z0-9-]+$/.test(recordId)) throw new Error('invalid migration id')
      const record = JSON.parse(await readFile(join(migrationRecordRoot, `${recordId}.json`), 'utf8'))
      sendJsonWithCors(request, response, 200, { ok: true, value: record })
    } catch (error) {
      sendJsonWithCors(request, response, 404, { ok: false, error: { code: 'not_found', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/platform') {
    try {
      sendJsonWithCors(request, response, 200, { ok: true, value: await platformStatus() })
    } catch (error) {
      sendJsonWithCors(request, response, 500, { ok: false, error: { code: 'internal', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/credentials') {
    try {
      sendJsonWithCors(request, response, 200, {
        ok: true,
        value: { path: credentialStoreRoot, credentials: await listCredentials(credentialStoreRoot) },
      })
    } catch (error) {
      sendJsonWithCors(request, response, 500, { ok: false, error: { code: 'internal', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'POST' && url.pathname === '/api/credentials') {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    try {
      const body = await readBodyJson(request)
      const credential = await setCredential(credentialStoreRoot, body)
      sendJsonWithCors(request, response, 200, {
        ok: true,
        value: { path: credentialStoreRoot, credential, credentials: await listCredentials(credentialStoreRoot) },
      })
    } catch (error) {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: error.message, retryable: false } })
    }
    return
  }
  const credentialModelRefreshMatch = /^\/api\/credentials\/([^/]+)\/models\/refresh$/.exec(url.pathname)
  if (request.method === 'POST' && credentialModelRefreshMatch !== null) {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    try {
      const id = decodeURIComponent(credentialModelRefreshMatch[1])
      const credential = await refreshCredentialModels(credentialStoreRoot, id)
      sendJsonWithCors(request, response, 200, {
        ok: true,
        value: { path: credentialStoreRoot, credential, credentials: await listCredentials(credentialStoreRoot) },
      })
    } catch (error) {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: error.message, retryable: true } })
    }
    return
  }
  const credentialMatch = /^\/api\/credentials\/([^/]+)$/.exec(url.pathname)
  if (request.method === 'PATCH' && credentialMatch !== null) {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    try {
      const id = decodeURIComponent(credentialMatch[1])
      const credential = await updateCredentialMetadata(credentialStoreRoot, id, await readBodyJson(request))
      if (credential === undefined) {
        sendJsonWithCors(request, response, 404, { ok: false, error: { code: 'not_found', message: `credential not found: ${id}`, retryable: false } })
        return
      }
      sendJsonWithCors(request, response, 200, {
        ok: true,
        value: { path: credentialStoreRoot, credential, credentials: await listCredentials(credentialStoreRoot) },
      })
    } catch (error) {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'DELETE' && credentialMatch !== null) {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    try {
      const id = decodeURIComponent(credentialMatch[1])
      const removed = await removeCredential(credentialStoreRoot, id)
      sendJsonWithCors(request, response, 200, {
        ok: true,
        value: { path: credentialStoreRoot, id, removed, credentials: await listCredentials(credentialStoreRoot) },
      })
    } catch (error) {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/workspaces') {
    try {
      sendJsonWithCors(request, response, 200, {
        ok: true,
        value: {
          path: workspaceRegistryPath,
          workspaces: await listWorkspaceAuthorizations(workspaceRegistryPath),
        },
      })
    } catch (error) {
      sendJsonWithCors(request, response, 500, { ok: false, error: { code: 'internal', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'POST' && url.pathname === '/api/workspaces') {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    try {
      const body = await readBodyJson(request)
      const workspace = await authorizeWorkspace(workspaceRegistryPath, body)
      sendJsonWithCors(request, response, 200, {
        ok: true,
        value: { path: workspaceRegistryPath, workspace, workspaces: await listWorkspaceAuthorizations(workspaceRegistryPath) },
      })
    } catch (error) {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: error.message, retryable: false } })
    }
    return
  }
  const workspaceDeleteMatch = /^\/api\/workspaces\/([^/]+)$/.exec(url.pathname)
  if (request.method === 'DELETE' && workspaceDeleteMatch !== null) {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    try {
      await removeWorkspaceAuthorization(workspaceRegistryPath, decodeURIComponent(workspaceDeleteMatch[1]))
      sendJsonWithCors(request, response, 200, {
        ok: true,
        value: { path: workspaceRegistryPath, workspaces: await listWorkspaceAuthorizations(workspaceRegistryPath) },
      })
    } catch (error) {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: error.message, retryable: false } })
    }
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/packages') {
    sendJsonWithCors(request, response, 200, { ok: true, value: await packageCatalog() })
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/jobs') {
    sendJsonWithCors(request, response, 200, { ok: true, value: [...jobs.values()].map(jobSummary).reverse() })
    return
  }
  if (request.method === 'POST' && url.pathname === '/api/jobs') {
    if (request.headers['x-she-local-action'] !== '1') {
      sendJsonWithCors(request, response, 400, { ok: false, error: { code: 'invalid_request', message: 'missing local action header', retryable: false } })
      return
    }
    try {
      const body = await readBodyJson(request)
      const job = startJob(String(body.kind ?? ''), body)
      sendJsonWithCors(request, response, 202, { ok: true, value: jobSummary(job) })
    } catch (error) {
      sendJsonWithCors(request, response, 409, { ok: false, error: { code: 'conflict', message: error.message, retryable: false } })
    }
    return
  }
  const match = /^\/api\/jobs\/([^/]+)(?:\/(events))?$/.exec(url.pathname)
  if (match !== null) {
    const job = jobs.get(decodeURIComponent(match[1]))
    if (job === undefined) {
      sendJsonWithCors(request, response, 404, { ok: false, error: { code: 'not_found', message: 'job not found', retryable: false } })
      return
    }
    if (match[2] === 'events' && request.method === 'GET') {
      response.writeHead(200, { ...cors, 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', connection: 'keep-alive' })
      for (const event of job.events) response.write(`${JSON.stringify(event)}\n`)
      if (job.status === 'succeeded' || job.status === 'failed') {
        response.end()
        return
      }
      const listener = event => {
        response.write(`${JSON.stringify(event)}\n`)
        if (event.type === 'done') {
          job.listeners.delete(listener)
          response.end()
        }
      }
      job.listeners.add(listener)
      request.on('close', () => job.listeners.delete(listener))
      return
    }
    if (request.method === 'GET') {
      sendJsonWithCors(request, response, 200, { ok: true, value: jobSummary(job) })
      return
    }
  }
  sendJsonWithCors(request, response, 404, { ok: false, error: { code: 'not_found', message: 'unknown companion API', retryable: false } })
}

function corsHeaders(request) {
  return corsHeadersForOrigin(request.headers.origin, allowedOrigins)
}

async function proxyApi(request, response, target) {
  const cors = corsHeaders(request)
  if (cors === undefined) {
    response.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify({
      ok: false,
      error: { code: 'forbidden', message: 'origin is not allowed to access the SHE companion', retryable: false },
    }))
    return
  }
  if (request.method === 'OPTIONS') {
    response.writeHead(204, cors)
    response.end()
    return
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const denied = await localActionFailure(request)
    if (denied !== undefined) {
      response.writeHead(denied.status, { ...cors, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      response.end(JSON.stringify({
        ok: false,
        error: { code: denied.status === 403 ? 'forbidden' : 'invalid_request', message: denied.message, retryable: false },
      }))
      return
    }
  }
  const token = await readToken(target.tokenFile)
  const headers = { ...request.headers }
  if (token !== undefined) headers.authorization = `Bearer ${token}`
  delete headers.host

  const proxy = httpRequest({
    socketPath: target.socketPath,
    path: target.rewritePath(request.url ?? '/'),
    method: request.method,
    headers,
  }, upstream => {
    response.writeHead(upstream.statusCode ?? 502, { ...upstream.headers, ...cors })
    upstream.pipe(response)
  })
  proxy.on('error', error => {
    if (response.headersSent) {
      response.destroy()
      return
    }
    const body = JSON.stringify({
      ok: false,
      error: {
        code: 'unavailable',
        message: `${target.label} unavailable: ${error.message}`,
        retryable: true,
        details: { socketPath: target.socketPath },
      },
    })
    response.writeHead(503, { ...cors, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    response.end(body)
  })
  request.pipe(proxy)
}

async function serveStatic(request, response) {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')
  let pathname
  try {
    pathname = decodeURIComponent(url.pathname)
  } catch {
    response.writeHead(400)
    response.end('bad request')
    return
  }
  const candidate = resolve(distDir, `.${pathname}`)
  const rel = relative(distDir, candidate)
  if (rel.startsWith('..') || rel.includes('..')) {
    response.writeHead(403)
    response.end('forbidden')
    return
  }
  let file = candidate
  let spaFallback = false
  try {
    const info = await stat(file)
    if (info.isDirectory()) file = join(file, 'index.html')
  } catch {
    if (extname(pathname) === '') {
      file = join(distDir, 'index.html')
      spaFallback = true
    } else {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('not found')
      return
    }
  }
  try {
    const info = await stat(file)
    if (!info.isFile()) throw new Error('not a file')
    const contentType = mime.get(extname(file)) ?? 'application/octet-stream'
    securityHeaders(response, contentType)
    const noCache = file.endsWith('index.html') || file.endsWith('sw.js') || file.endsWith('manifest.webmanifest') || /start\.(?:sh|command|ps1|bat)$/.test(file)
    response.setHeader('cache-control', noCache ? 'no-cache' : 'public, max-age=31536000, immutable')
    response.writeHead(200)
    createReadStream(file).pipe(response)
  } catch {
    if (spaFallback) {
      response.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('SHE PWA is not built. Run: pnpm pwa:build')
      return
    }
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    response.end('not found')
  }
}

const controlTarget = {
  label: 'SHE control plane',
  socketPath: controlSocketPath,
  tokenFile: controlTokenFile,
  rewritePath: path => path,
}
const brokerTarget = {
  label: 'SHE sandbox broker',
  socketPath: brokerSocketPath,
  tokenFile: brokerTokenFile,
  rewritePath: path => path.startsWith('/broker') ? path.slice('/broker'.length) || '/' : path,
}

const pairingTokenReady = await ensureInstallationPairingToken().catch(error => {
  process.stderr.write(`companion pairing token initialization failed: ${error instanceof Error ? error.message : String(error)}\n`)
  return undefined
})
if (pairingTokenReady !== undefined) {
  process.stdout.write(`installation pairing token file: ${pairingTokenFile}\n`)
}
const migratedConnectorTokens = await migrateLegacyConnectorTokens().catch(() => 0)
if (migratedConnectorTokens > 0) {
  process.stdout.write(`migrated ${String(migratedConnectorTokens)} connector env file(s) to scoped gateway tokens\n`)
}

const server = createServer((request, response) => {
  const pathname = (request.url ?? '').split('?', 1)[0]
  if (pathname.startsWith('/api/')) {
    void handleCompanionApi(request, response)
    return
  }
  if (pathname.startsWith('/broker/v1/')) {
    void proxyApi(request, response, brokerTarget)
    return
  }
  if (pathname.startsWith('/v1/')) {
    void proxyApi(request, response, controlTarget)
    return
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { allow: 'GET, HEAD' })
    response.end()
    return
  }
  void serveStatic(request, response)
})

/**
 * Recover the local runtime after an App Shell launcher restart.
 *
 * A previous companion may still have a live core (normal after this fix), or
 * it may have exited before the durable-stdio fix took effect. When core is
 * installed but unreachable, start it here before bringing connectors back.
 */
async function ensureCoreThenStartConnectorsOnStartup() {
  const installed = await readCurrentCoreVersion()
  if (installed !== undefined) {
    try {
      const started = await startCore()
      if (!started.alreadyRunning) {
        const health = await waitForCoreHealthy()
        if (!health.ok) {
          process.stdout.write(`[core] startup auto-start failed: ${health.error ?? 'unhealthy'}\n`)
          const tail = await readCoreLogTail(10)
          if (tail.length > 0) process.stdout.write(`[core] ${tail.map(item => item.text).join('\n[core] ')}\n`)
          return
        }
      }
    } catch (error) {
      process.stdout.write(`[core] startup auto-start failed: ${error instanceof Error ? error.message : String(error)}\n`)
    }
  }
  // App Shell updates restart companion; bring previously active connectors
  // back automatically as soon as core is reachable.
  await waitForCoreThenStartConnectors('companion startup')
}

server.listen(port, host, () => {
  process.stdout.write(`she-pwa listening on http://${host}:${String(port)}\n`)
  process.stdout.write(`control-plane socket: ${controlSocketPath}\n`)
  process.stdout.write(`broker socket: ${brokerSocketPath}\n`)
  process.stdout.write(`serving: ${distDir}\n`)
  process.stdout.write(`allowed browser origins: ${[...allowedOrigins].join(', ')}\n`)
  void ensureCoreThenStartConnectorsOnStartup().catch(error => {
    process.stdout.write(`[core] companion startup recovery failed: ${error instanceof Error ? error.message : String(error)}\n`)
  })
})

let shutdownStarted = false
const shutdown = () => {
  if (shutdownStarted) return
  shutdownStarted = true
  void connectorProcesses.stopAll().catch(() => undefined).finally(() => {
    server.close()
    server.closeAllConnections?.()
    process.exit(0)
  })
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
