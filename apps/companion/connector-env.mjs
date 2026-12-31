/** PWA-managed Feishu/DingTalk connector environment files and safe defaults. */

import { randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'

export const FEISHU_CONNECTOR_BASE_ID = 'feishu-owner'
export const DINGTALK_CONNECTOR_BASE_ID = 'dingtalk-owner'
export const DWS_CONNECTOR_BASE_ID = 'dws-owner'
export const FEISHU_CONNECTOR_BASE_PORT = 9090
export const DINGTALK_CONNECTOR_BASE_PORT = 9190
export const FEISHU_CONNECTOR_CAPABILITIES = Object.freeze(['text.inbound', 'text.outbound', 'card.outbound'])
export const DINGTALK_CONNECTOR_CAPABILITIES = Object.freeze(['text.inbound', 'text.outbound', 'markdown.outbound'])
export const DWS_CONNECTOR_CAPABILITIES = Object.freeze(['text.inbound', 'text.outbound', 'markdown.outbound'])
export const TASK_PROGRESS_MODES = Object.freeze(['collapse', 'compact', 'verbose'])
export const WORKER_TASK_DISPLAY_MODES = Object.freeze(['summary-only', 'visible'])

const SECRET_KEYS = new Set(['FEISHU_APP_SECRET', 'DINGTALK_CLIENT_SECRET', 'DWS_CLIENT_SECRET'])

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

function optionalEnvValue(value, label, max = 2_000) {
  const text = valueOf({ value }, 'value')
  return text === '' ? undefined : envValue(text, label, max)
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

/** Parse dotenv-style connector env text (same rules as the connector loader). */
export function parseConnectorEnvText(text) {
  return parseEnvText(text)
}

/**
 * Replace or append one dotenv assignment while preserving unrelated lines.
 * Duplicate assignments for the same key are collapsed to one authoritative
 * line so the connector loader cannot pick a stale earlier value.
 */
export function upsertConnectorEnvValue(text, key, value) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(key))) throw new Error('invalid connector env key')
  const rendered = String(value ?? '')
  if (/[\r\n]/.test(rendered)) throw new Error('connector env value must be one line')
  const source = String(text ?? '')
  const hasTrailingNewline = source.endsWith('\n')
  const lines = source.split(/\r?\n/)
  if (hasTrailingNewline) lines.pop()
  const out = []
  let written = false
  for (const line of lines) {
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)
    if (match?.[1] === key) {
      if (!written) {
        out.push(`${key}=${rendered}`)
        written = true
      }
      continue
    }
    out.push(line)
  }
  if (!written) out.push(`${key}=${rendered}`)
  return `${out.join('\n')}\n`
}

function datePrefix(value = new Date()) {
  const year = String(value.getFullYear()).padStart(4, '0')
  const month = String(value.getMonth() + 1).padStart(2, '0')
  const day = String(value.getDate()).padStart(2, '0')
  return `${year}${month}${day}`
}

function safeConnectorId(value, fallback = FEISHU_CONNECTOR_BASE_ID) {
  const text = String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return text === '' ? fallback : text.slice(0, 120)
}

function isWithin(root, candidate) {
  const base = resolve(root)
  const target = resolve(candidate)
  const rel = relative(base, target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

export function connectorChannel(value) {
  const channel = String(value ?? '').trim().toLowerCase()
  if (channel === '' || channel === 'feishu') return 'feishu'
  if (channel === 'dingtalk') return 'dingtalk'
  if (channel === 'dws') return 'dws'
  throw new Error(`unsupported connector channel for managed env: ${channel}`)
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

export function connectorSetupDefaultsFor(channelValue) {
  const channel = connectorChannel(channelValue)
  if (channel === 'dws') {
    return {
      channel,
      baseId: DWS_CONNECTOR_BASE_ID,
      basePort: 0,
      label: '钉钉 (dws) Connector',
      capabilities: [...DWS_CONNECTOR_CAPABILITIES],
    }
  }
  if (channel === 'dingtalk') {
    return {
      channel,
      baseId: DINGTALK_CONNECTOR_BASE_ID,
      basePort: DINGTALK_CONNECTOR_BASE_PORT,
      label: '钉钉 Connector',
      capabilities: [...DINGTALK_CONNECTOR_CAPABILITIES],
    }
  }
  return {
    channel,
    baseId: FEISHU_CONNECTOR_BASE_ID,
    basePort: FEISHU_CONNECTOR_BASE_PORT,
    label: '飞书 Connector',
    capabilities: [...FEISHU_CONNECTOR_CAPABILITIES],
  }
}

export function nextConnectorDefaults(existing = [], options = {}) {
  const envRoot = resolve(options.envRoot ?? defaultConnectorEnvRoot(options.env, options.home))
  const now = options.now ?? new Date()
  const setup = connectorSetupDefaultsFor(options.channel)
  const ids = new Set(existing.map(item => String(item.id ?? '').trim()).filter(Boolean))
  const envFiles = new Set(existing.map(item => String(item.envFile ?? '').trim()).filter(Boolean))
  const usedPorts = new Set(existing.map(item => endpointPort(item.statusEndpoint)).filter(port => Number.isInteger(port)))

  let sequence = 1
  let connectorId = setup.baseId
  while (ids.has(connectorId)) {
    sequence += 1
    connectorId = `${setup.baseId}-${String(sequence)}`
  }

  const isDws = setup.channel === 'dws'
  let port = setup.basePort
  if (!isDws) {
    while (usedPorts.has(port)) port += 1
  }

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
    label: sequence === 1 ? setup.label : `${setup.label} ${String(sequence)}`,
    channel: setup.channel,
    ...(isDws ? {} : { statusEndpoint: `http://127.0.0.1:${String(port)}/status` }),
    processMode: 'companion-managed',
    envFile,
    envRoot,
    restartPolicy: 'on-failure',
    restartDelayMs: 2_000,
    capabilities: setup.capabilities,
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
    progressMode: normalizeTaskProgressMode(input?.progressMode),
    workerTaskDisplay: normalizeWorkerTaskDisplay(input?.workerTaskDisplay),
    allowedOpenIds,
    allowedChatIds,
  }
}

function normalizeTaskProgressMode(value) {
  const raw = String(value ?? '').trim()
  if (raw === '') return 'collapse'
  if (!TASK_PROGRESS_MODES.includes(raw)) {
    throw new Error('progress mode must be collapse, compact or verbose')
  }
  return raw
}

function normalizeWorkerTaskDisplay(value) {
  const raw = String(value ?? '').trim()
  if (raw === '') return 'summary-only'
  if (!WORKER_TASK_DISPLAY_MODES.includes(raw)) {
    throw new Error('worker task display must be summary-only or visible')
  }
  return raw
}

function readTaskProgressMode(value) {
  return TASK_PROGRESS_MODES.includes(value) ? value : 'collapse'
}

function readWorkerTaskDisplay(value) {
  return WORKER_TASK_DISPLAY_MODES.includes(value) ? value : 'summary-only'
}

export function normalizeDingTalkConnectorInput(input) {
  const clientId = valueOf(input, 'clientId')
  if (clientId === '') throw new Error('DingTalk Client ID is required')
  envValue(clientId, 'DingTalk Client ID', 300)
  const clientSecret = valueOf(input, 'clientSecret')
  if (clientSecret === '') throw new Error('DingTalk Client Secret is required')
  if (clientSecret.length > 2_048) throw new Error('DingTalk Client Secret is too long')
  const robotCode = optionalEnvValue(input?.robotCode, 'DingTalk Robot Code', 300)
  const progressMode = normalizeTaskProgressMode(input?.progressMode)
  const workerTaskDisplay = normalizeWorkerTaskDisplay(input?.workerTaskDisplay)
  const allowedSenderIds = String(input?.allowedSenderIds ?? '').split(',').map(item => item.trim()).filter(Boolean)
  const allowedConversationIds = String(input?.allowedConversationIds ?? '').split(',').map(item => item.trim()).filter(Boolean)
  for (const id of allowedSenderIds) envValue(id, 'allowed DingTalk sender id', 300)
  for (const id of allowedConversationIds) envValue(id, 'allowed DingTalk conversation id', 300)
  return {
    clientId,
    clientSecret,
    ...(robotCode === undefined ? {} : { robotCode }),
    progressMode,
    workerTaskDisplay,
    requireMention: input?.requireMention !== false,
    allowedSenderIds,
    allowedConversationIds,
  }
}

function normalizeConnectorStringList(value, label, maxItems = 100) {
  const raw = Array.isArray(value) ? value : String(value ?? '').split(/[,\n]/)
  const items = raw.map(item => String(item ?? '').trim()).filter(Boolean)
  if (items.length > maxItems) throw new Error(`${label} has too many entries`)
  for (const item of items) envValue(item, label, 300)
  return [...new Set(items)]
}

export function normalizeDwsConnectorInput(input) {
  const clientId = valueOf(input, 'clientId')
  if (clientId !== '') envValue(clientId, 'DWS_CLIENT_ID', 300)
  const clientSecret = valueOf(input, 'clientSecret')
  if (clientSecret.length > 2_048) throw new Error('DWS_CLIENT_SECRET is too long')
  const unifiedAppId = optionalEnvValue(input?.unifiedAppId, 'DWS_UNIFIED_APP_ID', 300)
  if (clientId === '' && clientSecret === '' && unifiedAppId === undefined) {
    throw new Error('dws connector requires DWS_CLIENT_ID + DWS_CLIENT_SECRET or DWS_UNIFIED_APP_ID')
  }
  if (clientId === '' && clientSecret !== '') throw new Error('DWS_CLIENT_ID is required when DWS_CLIENT_SECRET is set')
  if (clientId !== '' && clientSecret === '' && unifiedAppId === undefined) {
    throw new Error('DWS_CLIENT_SECRET is required when DWS_CLIENT_ID is set')
  }
  const allowedUsers = normalizeConnectorStringList(input?.allowedUsers, 'DWS_ALLOWED_USERS')
  const allowedGroups = normalizeConnectorStringList(input?.allowedGroups, 'DWS_ALLOWED_GROUPS')
  const actorId = optionalEnvValue(input?.actorId, 'SHE_DWS_ACTOR_ID', 300)
  const conversationKey = optionalEnvValue(input?.conversationKey, 'SHE_DWS_CONVERSATION_KEY', 300)
  let compactTimeoutMs
  if (input?.compactTimeoutMs !== undefined && String(input.compactTimeoutMs).trim() !== '') {
    compactTimeoutMs = Number(input.compactTimeoutMs)
    if (!Number.isInteger(compactTimeoutMs) || compactTimeoutMs < 1_000 || compactTimeoutMs > 900_000) {
      throw new Error('SHE_DWS_COMPACT_TIMEOUT_MS must be an integer between 1000 and 900000')
    }
  }
  return {
    channel: 'dws',
    clientId,
    clientSecret,
    ...(unifiedAppId === undefined ? {} : { unifiedAppId }),
    allowedUsers,
    allowedGroups,
    ...(actorId === undefined ? {} : { actorId }),
    ...(conversationKey === undefined ? {} : { conversationKey }),
    ...(compactTimeoutMs === undefined ? {} : { compactTimeoutMs }),
  }
}

export function serializeDwsConnectorEnv(input) {
  const connectorId = controlFree(input.connectorId, 'connectorId', 160)
  const config = normalizeDwsConnectorInput(input)
  const actorId = envValue(config.actorId ?? connectorId, 'SHE_DWS_ACTOR_ID', 300)
  const conversationKey = envValue(config.conversationKey ?? `dws:${connectorId}`, 'SHE_DWS_CONVERSATION_KEY', 300)
  const lines = [
    '# Generated by SHE companion for the dws (DingTalk Workspace CLI) connector.',
    '# Keep this file mode 0600. SHE does not put its values into the Connector Registry.',
    `SHE_DWS_CONNECTOR_ID=${connectorId}`,
    `SHE_DWS_ACTOR_ID=${actorId}`,
    `SHE_DWS_CONVERSATION_KEY=${conversationKey}`,
  ]
  if (config.compactTimeoutMs !== undefined) lines.push(`SHE_DWS_COMPACT_TIMEOUT_MS=${String(config.compactTimeoutMs)}`)
  if (input.socketPath !== undefined && String(input.socketPath).trim() !== '') {
    lines.push(`SHE_CONTROL_SOCKET=${envValue(input.socketPath, 'SHE_CONTROL_SOCKET', 2_000)}`)
  }
  if (input.tokenFile !== undefined && String(input.tokenFile).trim() !== '') {
    lines.push(`SHE_CONNECTOR_TOKEN_FILE=${envValue(input.tokenFile, 'SHE_CONNECTOR_TOKEN_FILE', 2_000)}`)
  }
  if (config.clientId !== '') lines.push(`DWS_CLIENT_ID=${envValue(config.clientId, 'DWS_CLIENT_ID', 300)}`)
  if (config.clientSecret !== '') lines.push(`DWS_CLIENT_SECRET=${envValue(config.clientSecret, 'DWS_CLIENT_SECRET', 2_048)}`)
  if (config.unifiedAppId !== undefined) lines.push(`DWS_UNIFIED_APP_ID=${envValue(config.unifiedAppId, 'DWS_UNIFIED_APP_ID', 300)}`)
  if (config.allowedUsers.length > 0) lines.push(`DWS_ALLOWED_USERS=${config.allowedUsers.join(',')}`)
  if (config.allowedGroups.length > 0) lines.push(`DWS_ALLOWED_GROUPS=${config.allowedGroups.join(',')}`)
  return `${lines.join('\n')}\n`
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
    `FEISHU4DSH_PROGRESS_MODE=${config.progressMode}`,
    `FEISHU4DSH_WORKER_TASK_DISPLAY=${config.workerTaskDisplay}`,
  ]
  if (config.allowedOpenIds.length > 0) lines.push(`FEISHU_ALLOWED_OPEN_IDS=${config.allowedOpenIds.join(',')}`)
  if (config.allowedChatIds.length > 0) lines.push(`FEISHU_ALLOWED_CHAT_IDS=${config.allowedChatIds.join(',')}`)
  if (input.socketPath !== undefined && String(input.socketPath).trim() !== '') lines.push(`SHE_CONTROL_SOCKET=${envValue(input.socketPath, 'SHE_CONTROL_SOCKET', 2_000)}`)
  if (input.tokenFile !== undefined && String(input.tokenFile).trim() !== '') lines.push(`SHE_TOKEN_FILE=${envValue(input.tokenFile, 'SHE_TOKEN_FILE', 2_000)}`)
  if (input.cursorFile !== undefined && String(input.cursorFile).trim() !== '') lines.push(`SHE_CURSOR_FILE=${envValue(input.cursorFile, 'SHE_CURSOR_FILE', 2_000)}`)
  if (input.taskStateDir !== undefined && String(input.taskStateDir).trim() !== '') lines.push(`FEISHU4DSH_TASK_STATE_DIR=${envValue(input.taskStateDir, 'FEISHU4DSH_TASK_STATE_DIR', 2_000)}`)
  return `${lines.join('\n')}\n`
}

export function serializeDingTalkConnectorEnv(input) {
  const connectorId = controlFree(input.connectorId, 'connectorId', 160)
  const healthPort = Number(input.healthPort)
  if (!Number.isInteger(healthPort) || healthPort < 1 || healthPort > 65_535) throw new Error('connector health port is invalid')
  const config = normalizeDingTalkConnectorInput(input)
  const instanceLabel = optionalEnvValue(input.instanceLabel, 'DINGTALK_INSTANCE_LABEL', 200)
  const lines = [
    '# Generated by SHE companion for the feishu4dsh DingTalk standalone connector.',
    '# Keep this file mode 0600. SHE does not put its values into the Connector Registry.',
    `DINGTALK_CONNECTOR_ID=${connectorId}`,
    `DINGTALK_HEALTH_PORT=${String(healthPort)}`,
    `DINGTALK_CLIENT_ID=${envValue(config.clientId, 'DINGTALK_CLIENT_ID', 300)}`,
    `DINGTALK_CLIENT_SECRET=${envValue(config.clientSecret, 'DINGTALK_CLIENT_SECRET', 2_048)}`,
    `DINGTALK_REQUIRE_MENTION=${config.requireMention ? '1' : '0'}`,
    `DINGTALK4DSH_PROGRESS_MODE=${config.progressMode}`,
    `DINGTALK4DSH_WORKER_TASK_DISPLAY=${config.workerTaskDisplay}`,
  ]
  if (instanceLabel !== undefined) lines.push(`DINGTALK_INSTANCE_LABEL=${instanceLabel}`)
  if (config.robotCode !== undefined) lines.push(`DINGTALK_ROBOT_CODE=${envValue(config.robotCode, 'DINGTALK_ROBOT_CODE', 300)}`)
  if (config.allowedSenderIds.length > 0) lines.push(`DINGTALK_ALLOWED_SENDER_IDS=${config.allowedSenderIds.join(',')}`)
  if (config.allowedConversationIds.length > 0) lines.push(`DINGTALK_ALLOWED_CONVERSATION_IDS=${config.allowedConversationIds.join(',')}`)
  if (input.socketPath !== undefined && String(input.socketPath).trim() !== '') lines.push(`SHE_CONTROL_SOCKET=${envValue(input.socketPath, 'SHE_CONTROL_SOCKET', 2_000)}`)
  if (input.tokenFile !== undefined && String(input.tokenFile).trim() !== '') lines.push(`SHE_TOKEN_FILE=${envValue(input.tokenFile, 'SHE_TOKEN_FILE', 2_000)}`)
  if (input.cursorFile !== undefined && String(input.cursorFile).trim() !== '') lines.push(`DINGTALK_SHE_CURSOR_FILE=${envValue(input.cursorFile, 'DINGTALK_SHE_CURSOR_FILE', 2_000)}`)
  if (input.taskStateDir !== undefined && String(input.taskStateDir).trim() !== '') lines.push(`DINGTALK4DSH_TASK_STATE_DIR=${envValue(input.taskStateDir, 'DINGTALK4DSH_TASK_STATE_DIR', 2_000)}`)
  return `${lines.join('\n')}\n`
}

export function serializeConnectorEnv(input) {
  const channel = connectorChannel(input?.channel)
  if (channel === 'dws') return serializeDwsConnectorEnv(input)
  return channel === 'dingtalk' ? serializeDingTalkConnectorEnv(input) : serializeFeishuConnectorEnv(input)
}

export async function writeManagedConnectorEnv(path, content, envRoot) {
  const target = assertManagedConnectorEnvPath(path, envRoot)
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  await chmod(dirname(target), 0o700).catch(() => undefined)
  const temporary = `${target}.${randomUUID()}.tmp`
  await writeFile(temporary, content, { mode: 0o600 })
  await chmod(temporary, 0o600)
  await rename(temporary, target)
  return target
}

export async function readManagedConnectorEnv(path, envRoot) {
  const target = assertManagedConnectorEnvPath(path, envRoot)
  let info
  try {
    info = await lstat(target)
  } catch (error) {
    if (error?.code === 'ENOENT') return { path: target, exists: false, permissionsOk: false, channel: null }
    throw error
  }
  if (info.isSymbolicLink()) throw new Error('connector envFile must not be a symlink')
  if (!info.isFile()) throw new Error('connector envFile is not a regular file')
  const text = await readFile(target, 'utf8')
  const env = parseEnvText(text)
  const channel = typeof env.DWS_CLIENT_ID === 'string' || typeof env.DWS_CLIENT_SECRET === 'string' || typeof env.DWS_UNIFIED_APP_ID === 'string'
    ? 'dws'
    : typeof env.DINGTALK_CLIENT_ID === 'string' || typeof env.DINGTALK_CLIENT_SECRET === 'string'
      ? 'dingtalk'
      : 'feishu'
  const base = {
    path: target,
    exists: true,
    mode: info.mode & 0o777,
    permissionsOk: (info.mode & 0o077) === 0,
    channel,
    sheControlSocketConfigured: typeof env.SHE_CONTROL_SOCKET === 'string' && env.SHE_CONTROL_SOCKET !== '',
    sheTokenFileConfigured: (typeof env.SHE_TOKEN_FILE === 'string' && env.SHE_TOKEN_FILE !== '')
      || (typeof env.SHE_CONNECTOR_TOKEN_FILE === 'string' && env.SHE_CONNECTOR_TOKEN_FILE !== ''),
    secretFields: [...SECRET_KEYS].filter(key => typeof env[key] === 'string' && env[key] !== ''),
  }
  if (channel === 'dws') {
    const clientIdConfigured = typeof env.DWS_CLIENT_ID === 'string' && env.DWS_CLIENT_ID !== ''
    const clientSecretConfigured = typeof env.DWS_CLIENT_SECRET === 'string' && env.DWS_CLIENT_SECRET !== ''
    const unifiedAppIdConfigured = typeof env.DWS_UNIFIED_APP_ID === 'string' && env.DWS_UNIFIED_APP_ID !== ''
    const compactRaw = env.SHE_DWS_COMPACT_TIMEOUT_MS
    const compactTimeoutMs = compactRaw !== undefined && /^\d+$/.test(compactRaw) ? Number(compactRaw) : null
    return {
      ...base,
      connectorId: env.SHE_DWS_CONNECTOR_ID ?? null,
      healthPort: null,
      clientId: env.DWS_CLIENT_ID ?? '',
      clientIdConfigured,
      clientSecretConfigured,
      unifiedAppId: env.DWS_UNIFIED_APP_ID ?? '',
      unifiedAppIdConfigured,
      allowedUsers: env.DWS_ALLOWED_USERS ?? '',
      allowedGroups: env.DWS_ALLOWED_GROUPS ?? '',
      actorId: env.SHE_DWS_ACTOR_ID ?? '',
      conversationKey: env.SHE_DWS_CONVERSATION_KEY ?? '',
      compactTimeoutMs,
      credentialsConfigured: unifiedAppIdConfigured || (clientIdConfigured && clientSecretConfigured),
    }
  }
  if (channel === 'dingtalk') {
    const clientIdConfigured = typeof env.DINGTALK_CLIENT_ID === 'string' && env.DINGTALK_CLIENT_ID !== ''
    const clientSecretConfigured = typeof env.DINGTALK_CLIENT_SECRET === 'string' && env.DINGTALK_CLIENT_SECRET !== ''
    return {
      ...base,
      connectorId: env.DINGTALK_CONNECTOR_ID ?? null,
      healthPort: env.DINGTALK_HEALTH_PORT === undefined ? null : Number(env.DINGTALK_HEALTH_PORT),
      clientId: env.DINGTALK_CLIENT_ID ?? '',
      clientIdConfigured,
      clientSecretConfigured,
      robotCode: env.DINGTALK_ROBOT_CODE ?? '',
      robotCodeConfigured: typeof env.DINGTALK_ROBOT_CODE === 'string' && env.DINGTALK_ROBOT_CODE !== '',
      progressMode: readTaskProgressMode(env.DINGTALK4DSH_PROGRESS_MODE),
      workerTaskDisplay: readWorkerTaskDisplay(env.DINGTALK4DSH_WORKER_TASK_DISPLAY),
      requireMention: env.DINGTALK_REQUIRE_MENTION !== '0',
      allowedSenderIds: env.DINGTALK_ALLOWED_SENDER_IDS ?? '',
      allowedConversationIds: env.DINGTALK_ALLOWED_CONVERSATION_IDS ?? '',
      credentialsConfigured: clientIdConfigured && clientSecretConfigured,
    }
  }
  const appIdConfigured = typeof env.FEISHU_APP_ID === 'string' && env.FEISHU_APP_ID !== ''
  const appSecretConfigured = typeof env.FEISHU_APP_SECRET === 'string' && env.FEISHU_APP_SECRET !== ''
  return {
    ...base,
    connectorId: env.FEISHU4DSH_CONNECTOR_ID ?? null,
    healthPort: env.FEISHU4DSH_HEALTH_PORT === undefined ? null : Number(env.FEISHU4DSH_HEALTH_PORT),
    appId: env.FEISHU_APP_ID ?? '',
    appIdConfigured,
    appSecretConfigured,
    domain: env.FEISHU_DOMAIN === 'lark' ? 'lark' : 'feishu',
    requireMention: env.FEISHU_REQUIRE_MENTION !== '0',
    progressMode: readTaskProgressMode(env.FEISHU4DSH_PROGRESS_MODE),
    workerTaskDisplay: readWorkerTaskDisplay(env.FEISHU4DSH_WORKER_TASK_DISPLAY),
    allowedOpenIds: env.FEISHU_ALLOWED_OPEN_IDS ?? '',
    allowedChatIds: env.FEISHU_ALLOWED_CHAT_IDS ?? '',
    credentialsConfigured: appIdConfigured && appSecretConfigured,
  }
}

export async function writeManagedFeishuConnectorEnv(path, content, envRoot) {
  return await writeManagedConnectorEnv(path, content, envRoot)
}

export async function readManagedFeishuConnectorEnv(path, envRoot) {
  return await readManagedConnectorEnv(path, envRoot)
}

export function healthPortOf(endpoint) {
  const port = endpointPort(endpoint)
  if (!Number.isInteger(port)) throw new Error('connector statusEndpoint must include a valid port')
  return port
}
