/** PWA-managed Feishu connector environment files and safe defaults. */

import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

export const FEISHU_CONNECTOR_BASE_ID = 'feishu-owner'
export const FEISHU_CONNECTOR_BASE_PORT = 9090
export const FEISHU_CONNECTOR_CAPABILITIES = Object.freeze(['text.inbound', 'text.outbound', 'card.outbound'])

const SECRET_KEYS = new Set(['FEISHU_APP_SECRET'])

function valueOf(input, key) {
  const value = input?.[key]
  return typeof value === 'string' ? value.trim() : ''
}

function controlFree(value, label, max = 4_000) {
  const text = String(value ?? '').trim()
  if (text.length > max) throw new Error(`${label} is too long`)
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new Error(`${label} must not contain control characters`)
  return text
}

function envValue(value, label, max = 2_000) {
  const text = controlFree(value, label, max)
  if (text.includes('\n') || text.includes('\r')) throw new Error(`${label} must be one line`)
  return text
}

function parseEnvText(text) {
  const result = {}
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (match === null) continue
    let value = match[2]?.trim() ?? ''
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
    result[match[1]] = value
  }
  return result
}

function datePrefix(value = new Date()) {
  const year = String(value.getFullYear()).padStart(4, '0')
  const month = String(value.getMonth() + 1).padStart(2, '0')
  const day = String(value.getDate()).padStart(2, '0')
  return `${year}${month}${day}`
}

function safeConnectorId(value) {
  const text = String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return text === '' ? FEISHU_CONNECTOR_BASE_ID : text.slice(0, 120)
}

function isWithin(root, candidate) {
  const base = resolve(root)
  const target = resolve(candidate)
  return target === base || target.startsWith(`${base}/`)
}

export function defaultConnectorEnvRoot(env = process.env, home = homedir()) {
  const xdgConfigHome = valueOf(env, 'XDG_CONFIG_HOME')
  return join(xdgConfigHome === '' ? join(home, '.config') : xdgConfigHome, 'feishu4dsh')
}

export function connectorEnvFileName(connectorId, date = new Date()) {
  return `${datePrefix(date)}-${safeConnectorId(connectorId)}.env`
}

function endpointPort(endpoint) {
  try {
    const url = new URL(endpoint)
    if (url.port !== '') return Number(url.port)
    return url.protocol === 'https:' ? 443 : 80
  } catch {
    return undefined
  }
}

export function nextConnectorDefaults(existing = [], options = {}) {
  const envRoot = resolve(options.envRoot ?? defaultConnectorEnvRoot(options.env, options.home))
  const now = options.now ?? new Date()
  const ids = new Set(existing.map(item => String(item.id ?? '').trim()).filter(Boolean))
  const envFiles = new Set(existing.map(item => String(item.envFile ?? '').trim()).filter(Boolean))
  const usedPorts = new Set(existing.map(item => endpointPort(item.statusEndpoint)).filter(port => Number.isInteger(port)))

  let sequence = 1
  let connectorId = FEISHU_CONNECTOR_BASE_ID
  while (ids.has(connectorId)) {
    sequence += 1
    connectorId = `${FEISHU_CONNECTOR_BASE_ID}-${String(sequence)}`
  }

  let port = FEISHU_CONNECTOR_BASE_PORT
  while (usedPorts.has(port)) port += 1

  let envFile = join(envRoot, connectorEnvFileName(connectorId, now))
  if (envFiles.has(envFile)) {
    const suffix = connectorEnvFileName(connectorId, now).replace(/\.env$/, '')
    let dedupe = 2
    do {
      envFile = join(envRoot, `${suffix}-${String(dedupe)}.env`)
      dedupe += 1
    } while (envFiles.has(envFile))
  }

  return {
    schema: 1,
    connectorId,
    label: sequence === 1 ? '飞书 Connector' : `飞书 Connector ${String(sequence)}`,
    channel: 'feishu',
    statusEndpoint: `http://127.0.0.1:${String(port)}/status`,
    processMode: 'companion-managed',
    envFile,
    envRoot,
    restartPolicy: 'on-failure',
    restartDelayMs: 2_000,
    capabilities: [...FEISHU_CONNECTOR_CAPABILITIES],
    enabled: true,
  }
}

export function assertManagedConnectorEnvPath(path, envRoot) {
  const candidate = String(path ?? '').trim()
  if (!isAbsolute(candidate)) throw new Error('connector envFile must be an absolute path')
  const root = resolve(envRoot)
  const target = resolve(candidate)
  if (!isWithin(root, target) || dirname(target) !== root) {
    throw new Error(`connector envFile must be directly under ${root}`)
  }
  if (!basename(target).endsWith('.env')) throw new Error('connector envFile must end with .env')
  return target
}

export function normalizeFeishuConnectorInput(input) {
  const appId = valueOf(input, 'appId')
  if (appId === '') throw new Error('Feishu App ID is required')
  if (!/^cli_[A-Za-z0-9_-]+$/.test(appId)) throw new Error('Feishu App ID must start with cli_ and contain only letters, numbers, _ or -')
  const appSecret = valueOf(input, 'appSecret')
  if (appSecret === '') throw new Error('Feishu App Secret is required')
  if (appSecret.length > 2_048) throw new Error('Feishu App Secret is too long')
  const domain = valueOf(input, 'domain') === 'lark' ? 'lark' : 'feishu'
  const allowedOpenIds = String(input?.allowedOpenIds ?? '').split(',').map(item => item.trim()).filter(Boolean)
  const allowedChatIds = String(input?.allowedChatIds ?? '').split(',').map(item => item.trim()).filter(Boolean)
  for (const id of allowedOpenIds) envValue(id, 'allowed open id', 300)
  for (const id of allowedChatIds) envValue(id, 'allowed chat id', 300)
  return {
    appId,
    appSecret,
    domain,
    requireMention: input?.requireMention !== false,
    allowedOpenIds,
    allowedChatIds,
  }
}

export function serializeFeishuConnectorEnv(input) {
  const connectorId = controlFree(input.connectorId, 'connectorId', 160)
  const healthPort = Number(input.healthPort)
  if (!Number.isInteger(healthPort) || healthPort < 1 || healthPort > 65_535) throw new Error('connector health port is invalid')
  const config = normalizeFeishuConnectorInput(input)
  const lines = [
    '# Generated by SHE companion for the feishu4dsh standalone connector.',
    '# Keep this file mode 0600. SHE does not put its values into the Connector Registry.',
    'FEISHU4DSH_BACKEND=she',
    `FEISHU4DSH_CONNECTOR_ID=${connectorId}`,
    `FEISHU4DSH_HEALTH_PORT=${String(healthPort)}`,
    `FEISHU_APP_ID=${envValue(config.appId, 'FEISHU_APP_ID', 300)}`,
    `FEISHU_APP_SECRET=${envValue(config.appSecret, 'FEISHU_APP_SECRET', 2_048)}`,
    `FEISHU_DOMAIN=${config.domain}`,
    `FEISHU_REQUIRE_MENTION=${config.requireMention ? '1' : '0'}`,
  ]
  if (config.allowedOpenIds.length > 0) lines.push(`FEISHU_ALLOWED_OPEN_IDS=${config.allowedOpenIds.join(',')}`)
  if (config.allowedChatIds.length > 0) lines.push(`FEISHU_ALLOWED_CHAT_IDS=${config.allowedChatIds.join(',')}`)
  if (input.socketPath !== undefined && String(input.socketPath).trim() !== '') lines.push(`SHE_CONTROL_SOCKET=${envValue(input.socketPath, 'SHE_CONTROL_SOCKET', 2_000)}`)
  if (input.tokenFile !== undefined && String(input.tokenFile).trim() !== '') lines.push(`SHE_TOKEN_FILE=${envValue(input.tokenFile, 'SHE_TOKEN_FILE', 2_000)}`)
  if (input.cursorFile !== undefined && String(input.cursorFile).trim() !== '') lines.push(`SHE_CURSOR_FILE=${envValue(input.cursorFile, 'SHE_CURSOR_FILE', 2_000)}`)
  return `${lines.join('\n')}\n`
}

export async function writeManagedFeishuConnectorEnv(path, content, envRoot) {
  const target = assertManagedConnectorEnvPath(path, envRoot)
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  await chmod(dirname(target), 0o700).catch(() => undefined)
  const temporary = `${target}.${randomUUID()}.tmp`
  await writeFile(temporary, content, { mode: 0o600 })
  await chmod(temporary, 0o600)
  await rename(temporary, target)
  return target
}

export async function readManagedFeishuConnectorEnv(path, envRoot) {
  const target = assertManagedConnectorEnvPath(path, envRoot)
  let info
  try {
    info = await stat(target)
  } catch (error) {
    if (error?.code === 'ENOENT') return { path: target, exists: false, permissionsOk: false }
    throw error
  }
  if (!info.isFile()) throw new Error('connector envFile is not a regular file')
  const text = await readFile(target, 'utf8')
  const env = parseEnvText(text)
  return {
    path: target,
    exists: true,
    mode: info.mode & 0o777,
    permissionsOk: (info.mode & 0o077) === 0,
    connectorId: env.FEISHU4DSH_CONNECTOR_ID ?? null,
    healthPort: env.FEISHU4DSH_HEALTH_PORT === undefined ? null : Number(env.FEISHU4DSH_HEALTH_PORT),
    appId: env.FEISHU_APP_ID ?? '',
    appIdConfigured: typeof env.FEISHU_APP_ID === 'string' && env.FEISHU_APP_ID !== '',
    appSecretConfigured: typeof env.FEISHU_APP_SECRET === 'string' && env.FEISHU_APP_SECRET !== '',
    domain: env.FEISHU_DOMAIN === 'lark' ? 'lark' : 'feishu',
    requireMention: env.FEISHU_REQUIRE_MENTION !== '0',
    allowedOpenIds: env.FEISHU_ALLOWED_OPEN_IDS ?? '',
    allowedChatIds: env.FEISHU_ALLOWED_CHAT_IDS ?? '',
    sheControlSocketConfigured: typeof env.SHE_CONTROL_SOCKET === 'string' && env.SHE_CONTROL_SOCKET !== '',
    sheTokenFileConfigured: typeof env.SHE_TOKEN_FILE === 'string' && env.SHE_TOKEN_FILE !== '',
    secretFields: [...SECRET_KEYS].filter(key => typeof env[key] === 'string' && env[key] !== ''),
  }
}

export function healthPortOf(endpoint) {
  const port = endpointPort(endpoint)
  if (!Number.isInteger(port)) throw new Error('connector statusEndpoint must include a valid port')
  return port
}
