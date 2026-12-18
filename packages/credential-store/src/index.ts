/** Local host-side credential store. Secret values never cross the public list API. */

import { chmod, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export type CredentialBackend = 'file'

/** Wire-compatible mirror of @she/protocol model-proxy protocol values. */
export const CREDENTIAL_MODEL_API_PROTOCOLS = ['openai-chat', 'openai-responses', 'anthropic-messages'] as const
export type CredentialModelApiProtocol = typeof CREDENTIAL_MODEL_API_PROTOCOLS[number]
/** Wire-compatible mirror of @she/protocol host credential header modes. */
export const CREDENTIAL_MODEL_AUTH_MODES = ['bearer', 'x-api-key'] as const
export type CredentialModelAuthMode = typeof CREDENTIAL_MODEL_AUTH_MODES[number]

export interface CredentialModelCatalogEntry {
  readonly id: string
  readonly name?: string
  /** Reasoning/effort levels advertised for this model. */
  readonly efforts?: readonly string[]
}

/** Non-secret provider route metadata stored next to the host-only secret. */
export interface CredentialModelRouteMetadata {
  readonly baseUrl?: string
  readonly apiProtocols?: readonly CredentialModelApiProtocol[]
  readonly authMode?: CredentialModelAuthMode
  readonly upstreamHeaders?: Readonly<Record<string, string>>
  /** Full discovered or manually maintained model catalog. */
  readonly models?: readonly CredentialModelCatalogEntry[]
  /** User-selected subset. Omitted means all catalog entries are allowed. */
  readonly allowedModels?: readonly string[]
}

export interface CredentialMetadata {
  readonly id: string
  readonly provider: string
  readonly label?: string
  readonly backend: CredentialBackend
  readonly modelRoute?: CredentialModelRouteMetadata
  readonly createdAt: number
  readonly updatedAt: number
}

export interface StoredCredential extends CredentialMetadata {
  readonly secret: string
}

export interface SetCredentialInput {
  readonly id: string
  readonly provider: string
  readonly label?: string
  readonly secret: string
  readonly modelRoute?: CredentialModelRouteMetadata
}

export interface UpdateCredentialMetadataInput {
  readonly provider?: string
  readonly label?: string | null
  readonly modelRoute?: CredentialModelRouteMetadata | null
}

interface CredentialFile {
  readonly schema: 1
  readonly id: string
  readonly provider: string
  readonly label?: string
  readonly backend: CredentialBackend
  readonly secret: string
  readonly modelRoute?: CredentialModelRouteMetadata
  readonly createdAt: number
  readonly updatedAt: number
}

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
const MAX_SECRET_BYTES = 16 * 1024
const ENCRYPTED_SECRET_PREFIX = 'enc:v1:'

export interface FileCredentialStoreOptions {
  /**
   * Optional symmetric encryption key. When omitted, SHE_CREDENTIAL_ENCRYPTION_KEY
   * is used; if neither is set, files remain in the legacy plaintext format.
   */
  readonly encryptionKey?: string
}

function credentialEncryptionKey(explicit?: string): Buffer | undefined {
  const material = explicit?.trim() || process.env.SHE_CREDENTIAL_ENCRYPTION_KEY?.trim()
  if (material === undefined || material === '') return undefined
  return createHash('sha256').update(material, 'utf8').digest()
}

function encryptCredentialSecret(secret: string, key: Buffer | undefined): string {
  if (key === undefined || secret.startsWith(ENCRYPTED_SECRET_PREFIX)) return secret
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${ENCRYPTED_SECRET_PREFIX}${iv.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`
}

function decryptCredentialSecret(value: string, key: Buffer | undefined): string {
  if (!value.startsWith(ENCRYPTED_SECRET_PREFIX)) return value
  if (key === undefined) {
    throw new Error('credential is encrypted; configure SHE_CREDENTIAL_ENCRYPTION_KEY to decrypt it')
  }
  const parts = value.slice(ENCRYPTED_SECRET_PREFIX.length).split(':')
  if (parts.length !== 3) throw new Error('invalid encrypted credential payload')
  const [ivRaw, tagRaw, ciphertextRaw] = parts as [string, string, string]
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivRaw, 'base64url'))
    decipher.setAuthTag(Buffer.from(tagRaw, 'base64url'))
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertextRaw, 'base64url')),
      decipher.final(),
    ]).toString('utf8')
  } catch {
    throw new Error('credential decryption failed: wrong SHE_CREDENTIAL_ENCRYPTION_KEY or corrupted file')
  }
}

function credentialId(value: string): string {
  const id = value.trim()
  if (!ID_PATTERN.test(id)) throw new Error('credential id must match [a-z0-9][a-z0-9._-]{0,63}')
  return id
}

function required(value: string, field: string, max = 256): string {
  const text = value.trim()
  if (text === '') throw new Error(`${field} must not be empty`)
  if (text.length > max) throw new Error(`${field} is too long`)
  return text
}

function boundedText(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string') throw new Error(`${label} must be a string`)
  const text = value.trim()
  if (text === '') throw new Error(`${label} must not be empty`)
  if (text.length > max) throw new Error(`${label} is too long`)
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new Error(`${label} must not contain control characters`)
  return text
}


/** OpenCode Go rejects requests routed without a session header. */
function isOpenCodeGoBaseUrl(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl)
    return url.hostname === 'opencode.ai' && (url.pathname === '/inference/go' || url.pathname.startsWith('/inference/go/'))
  } catch {
    return false
  }
}

/** Stable route-scoped session id so reloading old metadata does not churn routing. */
function openCodeGoSessionId(credentialId: string, baseUrl: string): string {
  const hex = createHash('sha256').update(`${credentialId}\u0000${baseUrl}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

function normalizeApiProtocols(value: unknown): readonly CredentialModelApiProtocol[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length === 0 || value.length > CREDENTIAL_MODEL_API_PROTOCOLS.length) {
    throw new Error(`modelRoute.apiProtocols must contain 1-${String(CREDENTIAL_MODEL_API_PROTOCOLS.length)} entries`)
  }
  const protocols: CredentialModelApiProtocol[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !(CREDENTIAL_MODEL_API_PROTOCOLS as readonly string[]).includes(item)) {
      throw new Error(`modelRoute.apiProtocols contains an unknown protocol: ${String(item)}`)
    }
    if (protocols.includes(item as CredentialModelApiProtocol)) {
      throw new Error(`modelRoute.apiProtocols contains a duplicate protocol: ${item}`)
    }
    protocols.push(item as CredentialModelApiProtocol)
  }
  return protocols
}

function normalizeAuthMode(value: unknown): CredentialModelAuthMode | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !(CREDENTIAL_MODEL_AUTH_MODES as readonly string[]).includes(value)) {
    throw new Error(`modelRoute.authMode must be one of: ${CREDENTIAL_MODEL_AUTH_MODES.join(', ')}`)
  }
  return value as CredentialModelAuthMode
}

function normalizeModelRoute(value: CredentialModelRouteMetadata | null | undefined, credentialId = 'unknown'): CredentialModelRouteMetadata | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('modelRoute must be an object')
  const apiProtocols = normalizeApiProtocols(value.apiProtocols)
  const authMode = normalizeAuthMode(value.authMode)
  const baseUrlRaw = value.baseUrl
  let baseUrl: string | undefined
  if (baseUrlRaw !== undefined && String(baseUrlRaw).trim() !== '') {
    const text = boundedText(baseUrlRaw, 'modelRoute.baseUrl', 2_048)
    let url: URL
    try { url = new URL(text) } catch { throw new Error('modelRoute.baseUrl must be an absolute URL') }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('modelRoute.baseUrl must be http(s)')
    if (url.username !== '' || url.password !== '') throw new Error('modelRoute.baseUrl must not contain credentials')
    if (url.search !== '' || url.hash !== '') throw new Error('modelRoute.baseUrl must not contain query or fragment')
    baseUrl = url.toString().replace(/\/+$/, '')
  }
  const headers: Record<string, string> = {}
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
      const headerValue = boundedText(rawValue, `modelRoute header ${name}`, 1_024)
      headers[name] = headerValue
    }
  }
  // Older OpenCode Go routes may have been saved before the PWA generated the
  // required session header. Repair that route metadata on its next read/save
  // instead of forwarding an upstream request that returns 400.
  const openCodeSession = headers['x-opencode-session']
  if (baseUrl !== undefined
    && isOpenCodeGoBaseUrl(baseUrl)
    && (openCodeSession === undefined || openCodeSession.trim().toLowerCase() === 'x-opencode-session')) {
    headers['x-opencode-session'] = openCodeGoSessionId(credentialId, baseUrl)
  }
  const normalizeIds = (input: unknown, label: string): string[] => {
    if (input === undefined) return []
    if (!Array.isArray(input)) throw new Error(`${label} must be an array`)
    if (input.length > 500) throw new Error(`${label} has too many entries`)
    return [...new Set(input.map(item => boundedText(item, `${label} entry`, 200)))]
  }
  let models: CredentialModelCatalogEntry[] | undefined
  if (value.models !== undefined) {
    if (!Array.isArray(value.models)) throw new Error('modelRoute.models must be an array')
    if (value.models.length > 500) throw new Error('modelRoute.models has too many entries')
    const seen = new Set<string>()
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
  const allowedModelsList = value.allowedModels === undefined ? undefined : normalizeIds(value.allowedModels, 'modelRoute.allowedModels')
  return {
    ...(baseUrl === undefined ? {} : { baseUrl }),
    ...(apiProtocols === undefined ? {} : { apiProtocols }),
    ...(authMode === undefined ? {} : { authMode }),
    ...(Object.keys(headers).length === 0 ? {} : { upstreamHeaders: headers }),
    ...(models === undefined ? {} : { models }),
    ...(allowedModelsList === undefined || allowedModelsList.length === 0 ? {} : { allowedModels: allowedModelsList }),
  }
}

function metadataOf(file: CredentialFile): CredentialMetadata {
  return {
    id: file.id,
    provider: file.provider,
    ...(file.label === undefined ? {} : { label: file.label }),
    backend: file.backend,
    ...(file.modelRoute === undefined ? {} : { modelRoute: file.modelRoute }),
    createdAt: file.createdAt,
    updatedAt: file.updatedAt,
  }
}

/** Resolve the default user-scoped credential directory without reading process env implicitly. */
export function defaultCredentialRoot(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const explicit = env.SHE_CREDENTIAL_ROOT?.trim()
  if (explicit !== undefined && explicit !== '') return resolve(explicit)
  const configHome = env.SHE_CONFIG_HOME?.trim()
    || (env.SHE_HOME?.trim() ? join(env.SHE_HOME.trim(), 'config') : join(home, '.config', 'she'))
  return join(configHome, 'credentials')
}

/**
 * File-backed credential store.
 *
 * The directory is 0700 and each JSON file is 0600. Writes are atomic
 * (temp file + rename). `list()` intentionally omits the secret value.
 */
export class FileCredentialStore {
  readonly root: string
  private readonly encryptionKey: Buffer | undefined

  constructor(root: string, options: FileCredentialStoreOptions = {}) {
    if (root.trim() === '') throw new Error('credential root must not be empty')
    this.root = resolve(root)
    this.encryptionKey = credentialEncryptionKey(options.encryptionKey)
  }

  private pathOf(id: string): string {
    return join(this.root, `${credentialId(id)}.json`)
  }

  private async ensureRoot(): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    await chmod(this.root, 0o700)
  }

  async set(input: SetCredentialInput): Promise<CredentialMetadata> {
    const id = credentialId(input.id)
    const provider = required(input.provider, 'provider', 128)
    const secret = String(input.secret ?? '')
    if (secret.trim() === '') throw new Error('credential secret must not be empty')
    if (Buffer.byteLength(secret) > MAX_SECRET_BYTES) throw new Error(`credential secret exceeds ${String(MAX_SECRET_BYTES)} bytes`)
    const label = input.label?.trim()
    const now = Date.now()
    let previous: CredentialFile | undefined
    try {
      previous = await this.readFile(id)
    } catch {
      // New credential or unreadable previous file; set replaces it atomically.
    }
    await this.ensureRoot()
    const target = this.pathOf(id)
    const temp = join(this.root, `.${id}.${randomUUID()}.tmp`)
    const modelRoute = input.modelRoute === undefined ? previous?.modelRoute : normalizeModelRoute(input.modelRoute, id)
    const file: CredentialFile = {
      schema: 1,
      id,
      provider,
      ...(label === undefined || label === '' ? {} : { label }),
      backend: 'file',
      secret: encryptCredentialSecret(secret, this.encryptionKey),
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

  async updateMetadata(id: string, input: UpdateCredentialMetadataInput): Promise<CredentialMetadata | undefined> {
    const current = await this.get(credentialId(id))
    if (current === undefined) return undefined
    const provider = input.provider === undefined ? current.provider : required(input.provider, 'provider', 128)
    const label = input.label === undefined ? current.label : input.label === null ? undefined : input.label.trim()
    const modelRoute = input.modelRoute === undefined
      ? current.modelRoute
      : input.modelRoute === null
        ? undefined
        : normalizeModelRoute(input.modelRoute, id)
    const now = Date.now()
    await this.ensureRoot()
    const target = this.pathOf(id)
    const temp = join(this.root, `.${id}.${randomUUID()}.tmp`)
    const file: CredentialFile = {
      schema: 1,
      id,
      provider,
      ...(label === undefined || label === '' ? {} : { label }),
      backend: 'file',
      secret: encryptCredentialSecret(current.secret, this.encryptionKey),
      ...(modelRoute === undefined ? {} : { modelRoute }),
      createdAt: current.createdAt,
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

  async get(id: string): Promise<StoredCredential | undefined> {
    const file = await this.readFile(credentialId(id)).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    })
    if (file === undefined) return undefined
    return { ...metadataOf(file), secret: file.secret }
  }

  async list(): Promise<readonly CredentialMetadata[]> {
    let names: readonly string[]
    try {
      names = await readdir(this.root)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const result: CredentialMetadata[] = []
    for (const name of names) {
      if (!name.endsWith('.json') || name.startsWith('.')) continue
      try {
        result.push(metadataOf(await this.readFile(name.slice(0, -'.json'.length))))
      } catch {
        // Ignore malformed/unrelated files rather than leaking their contents.
      }
    }
    return result.sort((left, right) => left.id.localeCompare(right.id))
  }

  async remove(id: string): Promise<boolean> {
    const path = this.pathOf(id)
    try {
      await rm(path)
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  }

  private async readFile(id: string): Promise<CredentialFile> {
    const path = this.pathOf(id)
    const info = await lstat(path)
    if (info.isSymbolicLink()) throw new Error('credential files must not be symlinks')
    if (!info.isFile()) throw new Error('credential path is not a regular file')
    if ((info.mode & 0o077) !== 0) await chmod(path, 0o600)
    const parsed = JSON.parse(await readFile(path, 'utf8')) as Partial<CredentialFile>
    if (
      parsed.schema !== 1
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
    const modelRoute = normalizeModelRoute(parsed.modelRoute, id)
    return {
      ...parsed as CredentialFile,
      secret: decryptCredentialSecret(parsed.secret, this.encryptionKey),
      ...(modelRoute === undefined ? {} : { modelRoute }),
    }
  }
}
