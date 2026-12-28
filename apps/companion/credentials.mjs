/** Host-side credential store used by companion APIs and the local PWA. Never returns secret values. */

import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
const MAX_SECRET_BYTES = 16 * 1024
const ENCRYPTED_SECRET_PREFIX = 'enc:v1:'
const MODEL_PROXY_API_PROTOCOLS = ['openai-chat', 'openai-responses', 'anthropic-messages']
const MODEL_PROXY_AUTH_MODES = ['bearer', 'x-api-key']

function credentialEncryptionKey() {
  const material = process.env.SHE_CREDENTIAL_ENCRYPTION_KEY?.trim()
  if (material === undefined || material === '') return undefined
  return createHash('sha256').update(material, 'utf8').digest()
}

function encryptCredentialSecret(secret) {
  const key = credentialEncryptionKey()
  if (key === undefined || secret.startsWith(ENCRYPTED_SECRET_PREFIX)) return secret
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${ENCRYPTED_SECRET_PREFIX}${iv.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`
}

function decryptCredentialSecret(value) {
  if (!value.startsWith(ENCRYPTED_SECRET_PREFIX)) return value
  const key = credentialEncryptionKey()
  if (key === undefined) throw new Error('credential is encrypted; configure SHE_CREDENTIAL_ENCRYPTION_KEY to decrypt it')
  const parts = value.slice(ENCRYPTED_SECRET_PREFIX.length).split(':')
  if (parts.length !== 3) throw new Error('invalid encrypted credential payload')
  const [ivRaw, tagRaw, ciphertextRaw] = parts
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivRaw, 'base64url'))
    decipher.setAuthTag(Buffer.from(tagRaw, 'base64url'))
    return Buffer.concat([decipher.update(Buffer.from(ciphertextRaw, 'base64url')), decipher.final()]).toString('utf8')
  } catch {
    throw new Error('credential decryption failed: wrong SHE_CREDENTIAL_ENCRYPTION_KEY or corrupted file')
  }
}

export function defaultCredentialRoot(configRoot, env = process.env) {
  const explicit = env.SHE_CREDENTIAL_ROOT?.trim()
  if (explicit !== undefined && explicit !== '') return resolve(explicit)
  return join(configRoot, 'credentials')
}

function credentialId(value) {
  const id = String(value ?? '').trim()
  if (!ID_PATTERN.test(id)) throw new Error('credential id must match [a-z0-9][a-z0-9._-]{0,63}')
  return id
}

function required(value, field, max = 256) {
  const text = String(value ?? '').trim()
  if (text === '') throw new Error(`${field} must not be empty`)
  if (text.length > max) throw new Error(`${field} is too long`)
  return text
}

function boundedText(value, label, max) {
  if (typeof value !== 'string') throw new Error(`${label} must be a string`)
  const text = value.trim()
  if (text === '') throw new Error(`${label} must not be empty`)
  if (text.length > max) throw new Error(`${label} is too long`)
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new Error(`${label} must not contain control characters`)
  return text
}

function isOpenCodeGoBaseUrl(baseUrl) {
  try {
    const url = new URL(baseUrl)
    return url.hostname === 'opencode.ai' && (url.pathname === '/inference/go' || url.pathname.startsWith('/inference/go/'))
  } catch {
    return false
  }
}

function openCodeGoSessionId(credentialId, baseUrl) {
  const hex = createHash('sha256').update(`${credentialId}\u0000${baseUrl}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

function normalizeApiProtocols(value) {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length === 0 || value.length > MODEL_PROXY_API_PROTOCOLS.length) {
    throw new Error(`modelRoute.apiProtocols must contain 1-${MODEL_PROXY_API_PROTOCOLS.length} entries`)
  }
  const protocols = []
  for (const item of value) {
    if (typeof item !== 'string' || !MODEL_PROXY_API_PROTOCOLS.includes(item)) {
      throw new Error(`modelRoute.apiProtocols contains an unknown protocol: ${String(item)}`)
    }
    if (protocols.includes(item)) throw new Error(`modelRoute.apiProtocols contains a duplicate protocol: ${item}`)
    protocols.push(item)
  }
  return protocols
}

function normalizeAuthMode(value) {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !MODEL_PROXY_AUTH_MODES.includes(value)) {
    throw new Error(`modelRoute.authMode must be one of: ${MODEL_PROXY_AUTH_MODES.join(', ')}`)
  }
  return value
}

export function normalizeCredentialModelRoute(value, credentialId = 'unknown') {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('modelRoute must be an object')
  const apiProtocols = normalizeApiProtocols(value.apiProtocols)
  const authMode = normalizeAuthMode(value.authMode)
  let baseUrl
  if (value.baseUrl !== undefined && String(value.baseUrl).trim() !== '') {
    const text = boundedText(value.baseUrl, 'modelRoute.baseUrl', 2_048)
    let url
    try { url = new URL(text) } catch { throw new Error('modelRoute.baseUrl must be an absolute URL') }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('modelRoute.baseUrl must be http(s)')
    if (url.username !== '' || url.password !== '') throw new Error('modelRoute.baseUrl must not contain credentials')
    if (url.search !== '' || url.hash !== '') throw new Error('modelRoute.baseUrl must not contain query or fragment')
    baseUrl = url.toString().replace(/\/+$/, '')
  }
  const headers = {}
  if (value.upstreamHeaders !== undefined) {
    if (typeof value.upstreamHeaders !== 'object' || value.upstreamHeaders === null || Array.isArray(value.upstreamHeaders)) {
      throw new Error('modelRoute.upstreamHeaders must be an object')
    }
    const entries = Object.entries(value.upstreamHeaders)
    if (entries.length > 16) throw new Error('modelRoute.upstreamHeaders has too many entries')
    for (const [rawName, rawValue] of entries) {
      const name = boundedText(rawName, 'modelRoute header name', 128).toLowerCase()
      if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(name)) throw new Error(`modelRoute header name is invalid: ${rawName}`)
      if (['authorization', 'host', 'content-length', 'transfer-encoding', 'connection', 'cookie', 'set-cookie', 'te', 'trailer', 'upgrade'].includes(name) || name.startsWith('proxy-')) {
        throw new Error(`modelRoute must not override header: ${name}`)
      }
      headers[name] = boundedText(rawValue, `modelRoute header ${name}`, 1_024)
    }
  }
  const openCodeSession = headers['x-opencode-session']
  if (baseUrl !== undefined
    && isOpenCodeGoBaseUrl(baseUrl)
    && (openCodeSession === undefined || openCodeSession.trim().toLowerCase() === 'x-opencode-session')) {
    headers['x-opencode-session'] = openCodeGoSessionId(credentialId, baseUrl)
  }
  const normalizeIds = (input, label) => {
    if (input === undefined) return []
    if (!Array.isArray(input)) throw new Error(`${label} must be an array`)
    if (input.length > 500) throw new Error(`${label} has too many entries`)
    return [...new Set(input.map(item => boundedText(item, `${label} entry`, 200)))]
  }
  let models
  if (value.models !== undefined) {
    if (!Array.isArray(value.models)) throw new Error('modelRoute.models must be an array')
    if (value.models.length > 500) throw new Error('modelRoute.models has too many entries')
    const seen = new Set()
    models = value.models.map(item => {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error('modelRoute.models entries must be objects')
      const id = boundedText(item.id, 'modelRoute model id', 200)
      if (seen.has(id)) throw new Error(`duplicate modelRoute model id: ${id}`)
      seen.add(id)
      const name = item.name === undefined ? undefined : boundedText(item.name, 'modelRoute model name', 300)
      const efforts = item.efforts === undefined ? undefined : [...new Set(normalizeIds(item.efforts, 'modelRoute model efforts'))]
      return { id, ...(name === undefined ? {} : { name }), ...(efforts === undefined || efforts.length === 0 ? {} : { efforts }) }
    })
  }
  const allowedModels = value.allowedModels === undefined ? undefined : normalizeIds(value.allowedModels, 'modelRoute.allowedModels')
  return {
    ...(baseUrl === undefined ? {} : { baseUrl }),
    ...(apiProtocols === undefined ? {} : { apiProtocols }),
    ...(authMode === undefined ? {} : { authMode }),
    ...(Object.keys(headers).length === 0 ? {} : { upstreamHeaders: headers }),
    ...(models === undefined ? {} : { models }),
    ...(allowedModels === undefined || allowedModels.length === 0 ? {} : { allowedModels }),
  }
}

function metadataOf(file) {
  return {
    id: file.id,
    provider: file.provider,
    ...(file.label === undefined ? {} : { label: file.label }),
    backend: 'file',
    ...(file.modelRoute === undefined ? {} : { modelRoute: file.modelRoute }),
    createdAt: file.createdAt,
    updatedAt: file.updatedAt,
  }
}

function pathOf(root, id) {
  return join(root, `${credentialId(id)}.json`)
}

async function ensureRoot(root) {
  await mkdir(root, { recursive: true, mode: 0o700 })
  await chmod(root, 0o700)
}

async function readCredentialFile(root, id) {
  const path = pathOf(root, id)
  const info = await lstat(path)
  if (info.isSymbolicLink()) throw new Error('credential files must not be symlinks')
  if (!info.isFile()) throw new Error('credential path is not a regular file')
  if ((info.mode & 0o077) !== 0) await chmod(path, 0o600)
  const parsed = JSON.parse(await readFile(path, 'utf8'))
  if (
    parsed?.schema !== 1
    || parsed.id !== id
    || typeof parsed.provider !== 'string'
    || parsed.provider.trim() === ''
    || parsed.backend !== 'file'
    || typeof parsed.secret !== 'string'
    || parsed.secret === ''
    || typeof parsed.createdAt !== 'number'
    || typeof parsed.updatedAt !== 'number'
  ) {
    throw new Error('invalid credential file')
  }
  const { modelRoute: rawModelRoute, ...rest } = parsed
  const modelRoute = normalizeCredentialModelRoute(rawModelRoute, id)
  return {
    ...rest,
    secret: decryptCredentialSecret(rest.secret),
    ...(modelRoute === undefined ? {} : { modelRoute }),
  }
}

export async function listCredentials(root) {
  let names
  try {
    names = await readdir(root)
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
  const credentials = []
  for (const name of names) {
    if (!name.endsWith('.json') || name.startsWith('.')) continue
    try {
      credentials.push(metadataOf(await readCredentialFile(root, name.slice(0, -'.json'.length))))
    } catch {
      // Ignore malformed files; never expose their contents.
    }
  }
  return credentials.sort((left, right) => left.id.localeCompare(right.id))
}

export async function setCredential(root, input) {
  const id = credentialId(input?.id)
  const provider = required(input?.provider, 'provider', 128)
  const secret = String(input?.secret ?? '')
  if (secret.trim() === '') throw new Error('credential secret must not be empty')
  if (Buffer.byteLength(secret) > MAX_SECRET_BYTES) throw new Error(`credential secret exceeds ${MAX_SECRET_BYTES} bytes`)
  const now = Date.now()
  let previous
  try {
    previous = await readCredentialFile(root, id)
  } catch {
    // A missing/invalid previous file is replaced atomically.
  }
  // Secret rotation is a POST with the same id. Preserve non-secret route
  // metadata and label when the caller does not explicitly send them; use
  // PATCH /api/credentials/:id to clear or replace modelRoute deliberately.
  const label = input?.label === undefined
    ? previous?.label
    : String(input.label ?? '').trim() || undefined
  const modelRoute = input?.modelRoute === undefined
    ? previous?.modelRoute
    : normalizeCredentialModelRoute(input.modelRoute, id)
  await ensureRoot(root)
  const target = pathOf(root, id)
  const temp = join(root, `.${id}.${randomUUID()}.tmp`)
  const file = {
    schema: 1,
    id,
    provider,
    ...(label === undefined || label === '' ? {} : { label }),
    backend: 'file',
    secret: encryptCredentialSecret(secret),
    ...(modelRoute === undefined ? {} : { modelRoute }),
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
  }
  try {
    await writeFile(temp, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    await chmod(temp, 0o600)
    await rename(temp, target)
    await chmod(target, 0o600)
  } finally {
    await rm(temp, { force: true }).catch(() => undefined)
  }
  return metadataOf(file)
}

export async function updateCredentialMetadata(root, id, input) {
  const credential = await readCredentialFile(root, id)
  const provider = input?.provider === undefined ? credential.provider : required(input.provider, 'provider', 128)
  const label = input?.label === undefined
    ? credential.label
    : input.label === null
      ? undefined
      : String(input.label).trim()
  const modelRoute = input?.modelRoute === undefined
    ? credential.modelRoute
    : input.modelRoute === null
      ? undefined
      : normalizeCredentialModelRoute(input.modelRoute, credential.id)
  const now = Date.now()
  const target = pathOf(root, id)
  const temp = join(root, `.${credentialId(id)}.${randomUUID()}.tmp`)
  const file = {
    schema: 1,
    id: credential.id,
    provider,
    ...(label === undefined || label === '' ? {} : { label }),
    backend: 'file',
    secret: encryptCredentialSecret(credential.secret),
    ...(modelRoute === undefined ? {} : { modelRoute }),
    createdAt: credential.createdAt,
    updatedAt: now,
  }
  try {
    await writeFile(temp, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    await chmod(temp, 0o600)
    await rename(temp, target)
    await chmod(target, 0o600)
  } finally {
    await rm(temp, { force: true }).catch(() => undefined)
  }
  return metadataOf(file)
}

function modelEntriesFromPayload(payload) {
  const rows = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload?.models)
        ? payload.models
        : []
  const result = []
  const seen = new Set()
  for (const row of rows) {
    const id = typeof row === 'string' ? row : row?.id
    if (typeof id !== 'string' || id.trim() === '') continue
    const normalized = id.trim()
    if (seen.has(normalized)) continue
    seen.add(normalized)
    const rawName = typeof row === 'object' && row !== null
      ? (typeof row.name === 'string' && row.name.trim() !== '' ? row.name : row.display_name)
      : undefined
    const name = typeof rawName === 'string' && rawName.trim() !== '' ? rawName.trim() : undefined
    result.push({ id: normalized, ...(name === undefined ? {} : { name }) })
  }
  return result
}

/**
 * Preserve the user's explicit model allowlist across catalog refreshes.
 *
 * If the previous allowlist covered every previously discovered model, the
 * user had effectively selected "all known models"; newly discovered models
 * are then included automatically. A partial allowlist is intentionally kept
 * narrow and only pruned to IDs that still exist upstream.
 */
export function mergeAllowedModelsAfterRefresh(previousModels, previousAllowedModels, discoveredModels) {
  const nextIds = new Set(discoveredModels.map(model => model.id))
  if (previousAllowedModels === undefined) return undefined
  // An empty allowlist is the existing UI's "do not enable an allowlist"
  // state. Do not let Array.every() treat it as "all previously known models
  // selected", which would unexpectedly turn a refresh into a full allowlist.
  if (previousAllowedModels.length === 0) return []
  const oldIds = (previousModels ?? []).map(model => model.id)
  const previousAllowed = new Set(previousAllowedModels)
  const selectedAllPreviouslyKnown = oldIds.length > 0 && oldIds.every(id => previousAllowed.has(id))
  if (selectedAllPreviouslyKnown) return discoveredModels.map(model => model.id)
  return previousAllowedModels.filter(id => nextIds.has(id))
}

export async function refreshCredentialModels(root, id, fetchImpl = fetch) {
  const credential = await readCredentialFile(root, id)
  const route = credential.modelRoute
  if (route?.baseUrl === undefined || route.baseUrl === '') {
    throw new Error('Provider Route 缺少 Base URL：请先选择 Base URL 预设或填写地址，点击“保存模型设置”后再刷新模型。')
  }
  const protocols = route.apiProtocols ?? []
  const useAnthropicDiscovery = protocols.length > 0
    && !protocols.some(protocol => protocol === 'openai-chat' || protocol === 'openai-responses')
    && protocols.includes('anthropic-messages')
  const baseUrl = route.baseUrl.replace(/\/+$/, '')
  const discoveryUrl = useAnthropicDiscovery
    ? (baseUrl.endsWith('/v1') ? `${baseUrl}/models` : `${baseUrl}/v1/models`)
    : `${baseUrl}/models`
  const headers = new Headers(route.upstreamHeaders ?? {})
  headers.set('accept', 'application/json')
  if (route.authMode === 'x-api-key') headers.set('x-api-key', credential.secret)
  else headers.set('authorization', `Bearer ${credential.secret}`)
  if (useAnthropicDiscovery) headers.set('anthropic-version', '2023-06-01')
  const response = await fetchImpl(discoveryUrl, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(30_000),
  })
  const text = await response.text()
  if (!response.ok) {
    throw new Error(`provider model discovery HTTP ${response.status}: ${text.slice(0, 300)}。上游可能不支持模型列表，请手动添加模型 ID。`)
  }
  let payload
  try { payload = JSON.parse(text) } catch { throw new Error('provider model discovery returned non-JSON；请手动添加模型 ID。') }
  const discovered = modelEntriesFromPayload(payload)
  if (discovered.length === 0) throw new Error('provider model discovery returned no models；请手动添加模型 ID。')
  const previousById = new Map((route.models ?? []).map(model => [model.id, model]))
  const models = discovered.map(model => {
    const previous = previousById.get(model.id)
    return {
      ...model,
      ...(previous?.efforts === undefined ? {} : { efforts: previous.efforts }),
    }
  })
  const allowedModels = mergeAllowedModelsAfterRefresh(route.models, route.allowedModels, models)
  return await updateCredentialMetadata(root, id, {
    modelRoute: {
      ...route,
      models,
      ...(allowedModels === undefined ? {} : { allowedModels }),
    },
  })
}

export async function removeCredential(root, id) {
  try {
    await rm(pathOf(root, id))
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}
