/** Pure resolution/launch/health helpers for companion-managed dws connectors. */

import { accessSync, constants as fsConstants, readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseConnectorEnvText } from './connector-env.mjs'

const here = dirname(fileURLToPath(import.meta.url))

export const DWS_CONNECTOR_LAUNCHER = join(here, 'dws-connector-launcher.mjs')
export const DEFAULT_DWS_BRIDGE_SCRIPT = resolve(here, '../../scripts/dws-she-bridge.mjs')
export const DWS_CLI_PACKAGE = 'dingtalk-workspace-cli'
export const DWS_CLI_VERSION = '1.0.74'
export const DWS_INSTALL_HINT = `可由 companion 一键安装固定版本 ${DWS_CLI_PACKAGE}@${DWS_CLI_VERSION}，或在 Connector 高级设置填写 dws 可执行文件路径（command）`
export const DWS_HEALTH_STATES = Object.freeze(['healthy', 'degraded', 'down', 'not_running'])

function defaultIsExecutable(file) {
  try {
    accessSync(file, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

function resolveExplicitCommand(command, env, isExecutable) {
  const hasPathSeparator = command.includes('/') || command.includes('\\')
  if (hasPathSeparator || isAbsolute(command)) {
    const target = isAbsolute(command) ? command : resolve(command)
    if (isExecutable(target)) return target
    throw new Error(`configured dws launcher is not executable: ${command} (${DWS_INSTALL_HINT})`)
  }
  const names = process.platform === 'win32' ? [command, `${command}.exe`, `${command}.cmd`] : [command]
  for (const dir of pathEntries(env)) {
    for (const name of names) {
      const candidate = join(dir, name)
      if (isExecutable(candidate)) return candidate
    }
  }
  throw new Error(`configured dws launcher was not found in PATH: ${command} (${DWS_INSTALL_HINT})`)
}

function pathEntries(env) {
  const value = typeof env?.PATH === 'string' ? env.PATH : ''
  return value.split(delimiter).map(item => item.trim()).filter(Boolean)
}

function dwsHomeFromEnv(env, home) {
  const explicit = typeof env?.SHE_HOME === 'string' && env.SHE_HOME.trim() !== '' ? env.SHE_HOME.trim() : ''
  if (explicit !== '') return resolve(explicit)
  if (process.platform === 'win32') {
    const localAppData = typeof env?.LOCALAPPDATA === 'string' && env.LOCALAPPDATA.trim() !== ''
      ? env.LOCALAPPDATA.trim()
      : join(home, 'AppData', 'Local')
    return resolve(localAppData, 'SHE')
  }
  const dataHome = typeof env?.XDG_DATA_HOME === 'string' && env.XDG_DATA_HOME.trim() !== ''
    ? env.XDG_DATA_HOME.trim()
    : join(home, '.local', 'share')
  return resolve(dataHome, 'she')
}

/** Root directory for companion-managed dws CLI versions. */
export function managedDwsInstallRoot(options = {}) {
  const env = options.env ?? process.env
  const home = options.home ?? (typeof env.HOME === 'string' && env.HOME.trim() !== '' ? env.HOME : homedir())
  return join(dwsHomeFromEnv(env, home), 'tools', 'dws')
}

/** Path of the marker written by companion after a managed dws install. */
export function managedDwsCurrentMarker(options = {}) {
  return join(managedDwsInstallRoot(options), 'current.json')
}

function dwsBinaryNames() {
  return process.platform === 'win32' ? ['dws.cmd', 'dws.exe', 'dws'] : ['dws']
}

/** Candidate executable paths inside an installed npm global prefix. */
export function managedDwsBinaryCandidates(prefix, options = {}) {
  const dirs = [join(prefix, 'bin'), prefix]
  return dirs.flatMap(dir => dwsBinaryNames().map(name => join(dir, name)))
}

function readManagedDwsVersion(env, home) {
  try {
    const parsed = JSON.parse(readFileSync(managedDwsCurrentMarker({ env, home }), 'utf8'))
    if (parsed?.schema !== 1 || typeof parsed.version !== 'string') return undefined
    const version = parsed.version.trim()
    return /^[0-9A-Za-z][0-9A-Za-z.+-]{0,79}$/.test(version) ? version : undefined
  } catch {
    return undefined
  }
}

function resolveManagedDwsBinary(env, home, isExecutable) {
  const version = readManagedDwsVersion(env, home)
  if (version === undefined) return undefined
  const prefix = join(managedDwsInstallRoot({ env, home }), version)
  for (const candidate of managedDwsBinaryCandidates(prefix)) {
    if (isExecutable(candidate)) return candidate
  }
  return undefined
}

/**
 * Resolution order for the dws executable:
 * connector command override > SHE_DWS_BINARY > companion-managed pinned
 * install > PATH `dws` > `~/.local/bin/dws`.
 */
export function resolveDwsBinary(options = {}) {
  const env = options.env ?? process.env
  const home = options.home ?? (typeof env.HOME === 'string' && env.HOME.trim() !== '' ? env.HOME : homedir())
  const isExecutable = options.isExecutable ?? defaultIsExecutable
  const explicit = typeof options.command === 'string' ? options.command.trim() : ''
  if (explicit !== '') return resolveExplicitCommand(explicit, env, isExecutable)
  const override = typeof env.SHE_DWS_BINARY === 'string' ? env.SHE_DWS_BINARY.trim() : ''
  if (override !== '') return resolveExplicitCommand(override, env, isExecutable)
  const managed = resolveManagedDwsBinary(env, home, isExecutable)
  if (managed !== undefined) return managed
  const binaryName = process.platform === 'win32' ? 'dws.exe' : 'dws'
  for (const dir of pathEntries(env)) {
    const candidate = join(dir, binaryName)
    if (isExecutable(candidate)) return candidate
  }
  const fallback = join(home, '.local', 'bin', binaryName)
  if (isExecutable(fallback)) return fallback
  throw new Error(`dws CLI was not found (checked registry command, SHE_DWS_BINARY, companion-managed install, PATH and ~/.local/bin/dws). ${DWS_INSTALL_HINT}`)
}

export function sanitizeDwsDirKey(value) {
  return String(value ?? '').replace(/[^A-Za-z0-9_-]/g, '_')
}

/** Return the dws daemon directory key the CLI uses for a given identity. */
export function dwsDaemonDirKey(rawEnv) {
  const unified = typeof rawEnv?.DWS_UNIFIED_APP_ID === 'string' ? rawEnv.DWS_UNIFIED_APP_ID.trim() : ''
  if (unified !== '') return `app-${sanitizeDwsDirKey(unified)}`
  const clientId = typeof rawEnv?.DWS_CLIENT_ID === 'string' ? rawEnv.DWS_CLIENT_ID.trim() : ''
  return clientId === '' ? '' : sanitizeDwsDirKey(clientId)
}

function splitList(value) {
  return String(value ?? '').split(',').map(item => item.trim()).filter(Boolean)
}

/** Parse the connector env file contract into structured dws fields. */
export function parseDwsEnvConfig(text) {
  const env = typeof text === 'object' && text !== null ? text : parseConnectorEnvText(text)
  const read = key => (typeof env[key] === 'string' ? env[key].trim() : '')
  const compactRaw = read('SHE_DWS_COMPACT_TIMEOUT_MS')
  return {
    rawEnv: env,
    clientId: read('DWS_CLIENT_ID'),
    clientSecret: read('DWS_CLIENT_SECRET'),
    unifiedAppId: read('DWS_UNIFIED_APP_ID'),
    allowedUsers: splitList(env.DWS_ALLOWED_USERS),
    allowedGroups: splitList(env.DWS_ALLOWED_GROUPS),
    actorId: read('SHE_DWS_ACTOR_ID'),
    conversationKey: read('SHE_DWS_CONVERSATION_KEY'),
    connectorId: read('SHE_DWS_CONNECTOR_ID'),
    compactTimeoutMs: /^\d+$/.test(compactRaw) ? Number(compactRaw) : null,
  }
}

/**
 * Build the child-process environment for dws. Connector secrets stay out of
 * the environment: they are passed to dws as explicit CLI arguments only when
 * launching, so the bridge subprocess never inherits them.
 */
export function buildDwsChildEnv(baseEnv, rawEnv) {
  const out = { ...baseEnv }
  for (const [key, value] of Object.entries(rawEnv ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    if (typeof value !== 'string') continue
    if (key === 'DWS_CLIENT_SECRET' || key === 'DWS_CLIENT_ID' || key === 'DWS_UNIFIED_APP_ID') continue
    if (/(?:SECRET|PASSWORD|API_KEY)$/i.test(key)) continue
    out[key] = value
  }
  return out
}

function hasFlag(args, name) {
  return args.some(arg => arg === `--${name}` || arg.startsWith(`--${name}=`))
}

/**
 * Append credential/allowlist flags to a dws argv based on the connector env.
 * `dev connect` launches receive the credential pair (or unified app id);
 * `status`/`stop`/`restart` receive only the identity flag needed to locate
 * the daemon. Existing flags are never duplicated.
 */
export function augmentDwsArgs(args, config) {
  const out = [...args]
  const isConnect = out[0] === 'dev' && out[1] === 'connect'
  if (!isConnect) return out
  const subcommand = typeof out[2] === 'string' && !out[2].startsWith('-') ? out[2] : undefined
  if (subcommand === 'list') return out
  const unified = config.unifiedAppId !== ''
  const identityFlag = unified ? 'unified-app-id' : 'robot-client-id'
  const identityValue = unified ? config.unifiedAppId : config.clientId
  if (identityValue === '') {
    throw new Error('dws connector env requires DWS_UNIFIED_APP_ID or DWS_CLIENT_ID/DWS_CLIENT_SECRET')
  }
  const identityAlreadyPresent = hasFlag(out, 'robot-client-id') || hasFlag(out, 'unified-app-id')
  if (!identityAlreadyPresent) out.push(`--${identityFlag}`, identityValue)
  if (subcommand === undefined) {
    // Launch mode (`dws dev connect ...`). The daemon needs the secret; it is
    // never persisted into the daemon state file by dws, so the connector env
    // file remains the single source of truth.
    if (!unified && !hasFlag(out, 'robot-client-secret')) {
      if (config.clientSecret === '') throw new Error('DWS_CLIENT_SECRET is required when DWS_CLIENT_ID is set')
      out.push('--robot-client-secret', config.clientSecret)
    }
    if (!hasFlag(out, 'allowed-users') && config.allowedUsers.length > 0) {
      out.push('--allowed-users', config.allowedUsers.join(','))
    }
    if (!hasFlag(out, 'allowed-groups') && config.allowedGroups.length > 0) {
      out.push('--allowed-groups', config.allowedGroups.join(','))
    }
  }
  return out
}

export function normalizeDwsHealthReport(parsed) {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('dws status returned a non-object JSON payload')
  }
  const state = DWS_HEALTH_STATES.includes(parsed.state) ? parsed.state : 'unknown'
  const numberOrNull = value => typeof value === 'number' && Number.isFinite(value) ? value : null
  return {
    state,
    healthy: state === 'healthy',
    pid: numberOrNull(parsed.pid),
    channel: typeof parsed.channel === 'string' ? parsed.channel : '',
    clientId: typeof parsed.clientId === 'string' ? parsed.clientId : '',
    unifiedAppId: typeof parsed.unifiedAppId === 'string' ? parsed.unifiedAppId : '',
    appName: typeof parsed.appName === 'string' ? parsed.appName : '',
    uptimeSec: numberOrNull(parsed.uptimeSec),
    connectedAgoSec: numberOrNull(parsed.connectedAgoSec),
    lastPushAgoSec: numberOrNull(parsed.lastPushAgoSec),
    lastReplyAgoSec: numberOrNull(parsed.lastReplyAgoSec),
    lastError: typeof parsed.lastError === 'string' ? parsed.lastError : '',
    supervised: parsed.supervised === true,
    detail: typeof parsed.detail === 'string' ? parsed.detail : '',
    logPath: typeof parsed.logPath === 'string' ? parsed.logPath : '',
  }
}

export function parseDwsStatusJson(text) {
  const raw = String(text ?? '').trim()
  if (raw === '') throw new Error('dws status returned empty output')
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    const start = raw.indexOf('{')
    const end = raw.lastIndexOf('}')
    if (start < 0 || end <= start) throw new Error('dws status returned invalid JSON')
    try {
      parsed = JSON.parse(raw.slice(start, end + 1))
    } catch {
      throw new Error('dws status returned invalid JSON')
    }
  }
  if (typeof parsed === 'object' && parsed !== null && parsed.error !== undefined) {
    const message = typeof parsed.error?.message === 'string' ? parsed.error.message : 'dws status failed'
    throw new Error(message)
  }
  return normalizeDwsHealthReport(parsed)
}

export function buildDwsStatusInvocation(connector, options = {}) {
  const dwsCommand = resolveDwsBinary({
    command: connector.command,
    env: options.env,
    home: options.home,
    isExecutable: options.isExecutable,
  })
  const envFile = typeof connector.envFile === 'string' ? connector.envFile.trim() : ''
  if (envFile === '') throw new Error(`connector ${connector.id} requires envFile for dws status probing`)
  return {
    command: options.nodePath ?? process.execPath,
    args: [DWS_CONNECTOR_LAUNCHER, '--dws', dwsCommand, '--env-file', envFile, '--status-json'],
  }
}

function runCapture(command, args, options = {}) {
  const timeoutMs = options.timeoutMs ?? 4_000
  const spawnImpl = options.spawnImpl ?? spawn
  const maxBytes = options.maxBytes ?? 64 * 1024
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    let child
    try {
      child = spawnImpl(command, args, {
        env: options.env ?? process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
      })
    } catch (error) {
      rejectPromise(error)
      return
    }
    const finish = (error, result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error !== undefined) rejectPromise(error)
      else resolvePromise(result)
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* best effort */ }
      finish(new Error(`dws status timed out after ${String(timeoutMs)}ms`))
    }, timeoutMs)
    timer.unref?.()
    child.stdout?.on('data', chunk => { if (stdout.length < maxBytes) stdout += String(chunk) })
    child.stderr?.on('data', chunk => { if (stderr.length < maxBytes) stderr += String(chunk) })
    child.once?.('error', error => finish(error instanceof Error ? error : new Error(String(error))))
    child.once?.('close', (code, signal) => {
      if (code !== 0) {
        const detail = (stderr.trim() || stdout.trim() || (signal === null ? '' : `signal ${String(signal)}`)).slice(0, 500)
        finish(new Error(`dws status exited with code ${String(code)}${detail === '' ? '' : `: ${detail}`}`))
        return
      }
      finish(undefined, { stdout, stderr })
    })
  })
}

/** Probe a dws connector via its wrapper (secret never read by companion). */
export async function probeDwsConnectorStatus(connector, options = {}) {
  const invocation = buildDwsStatusInvocation(connector, options)
  const result = await runCapture(invocation.command, invocation.args, {
    env: options.env ?? process.env,
    timeoutMs: options.timeoutMs,
    spawnImpl: options.spawnImpl,
  })
  return parseDwsStatusJson(result.stdout)
}

function safeError(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Human-readable availability probe used by the PWA dws card. Never throws
 * when dws is missing: it reports installed=false plus install guidance.
 */
export async function describeDwsCli(options = {}) {
  try {
    const command = resolveDwsBinary(options)
    let version = null
    try {
      const spawnImpl = options.spawnImpl ?? spawn
      version = await new Promise(resolvePromise => {
        let output = ''
        let settled = false
        const finish = value => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolvePromise(value)
        }
        let child
        try {
          child = spawnImpl(command, ['--version'], { env: options.env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
        } catch {
          finish(null)
          return
        }
        const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* ignore */ } finish(null) }, 3_000)
        timer.unref?.()
        child.stdout?.on('data', chunk => { output += String(chunk) })
        child.stderr?.on('data', chunk => { output += String(chunk) })
        child.once?.('error', () => finish(null))
        child.once?.('close', () => {
          const match = /v?(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?)/.exec(output)
          finish(match === null ? null : match[1])
        })
      })
    } catch {
      version = null
    }
    const installRoot = managedDwsInstallRoot(options)
    const managedRelative = relative(installRoot, command)
    const managed = managedRelative !== '' && !managedRelative.startsWith('..') && !isAbsolute(managedRelative)
    return {
      installed: true,
      command,
      version,
      targetVersion: DWS_CLI_VERSION,
      installRoot,
      managed,
      needsUpdate: version !== null && version !== DWS_CLI_VERSION,
      error: '',
      installHint: DWS_INSTALL_HINT,
    }
  } catch (error) {
    return {
      installed: false,
      command: null,
      version: null,
      targetVersion: DWS_CLI_VERSION,
      installRoot: managedDwsInstallRoot(options),
      managed: false,
      needsUpdate: false,
      error: safeError(error),
      installHint: DWS_INSTALL_HINT,
    }
  }
}
