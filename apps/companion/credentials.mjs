/** Host-side credential store used by companion APIs and the local PWA. Never returns secret values. */

import { randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
const MAX_SECRET_BYTES = 16 * 1024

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

function metadataOf(file) {
  return {
    id: file.id,
    provider: file.provider,
    ...(file.label === undefined ? {} : { label: file.label }),
    backend: 'file',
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
  return parsed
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
  const label = String(input?.label ?? '').trim()
  const now = Date.now()
  let previous
  try {
    previous = await readCredentialFile(root, id)
  } catch {
    // A missing/invalid previous file is replaced atomically.
  }
  await ensureRoot(root)
  const target = pathOf(root, id)
  const temp = join(root, `.${id}.${randomUUID()}.tmp`)
  const file = {
    schema: 1,
    id,
    provider,
    ...(label === '' ? {} : { label }),
    backend: 'file',
    secret,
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

export async function removeCredential(root, id) {
  try {
    await rm(pathOf(root, id))
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}
