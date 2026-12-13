/** File-backed connector instance registry. Platform secrets never enter this file. */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ConnectorInstanceView, ConnectorRegistryView } from '@she/protocol'

export const CONNECTOR_REGISTRY_SCHEMA = 1

type UnknownRecord = Record<string, unknown>

function asRecord(value: unknown, label: string): UnknownRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${label} must be an object`)
  return value as UnknownRecord
}

function text(value: unknown, label: string, max = 500): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${label} must be a non-empty string`)
  const result = value.trim()
  if (result.length > max) throw new Error(`${label} is too long`)
  if (/[\u0000-\u001f\u007f]/.test(result)) throw new Error(`${label} must not contain control characters`)
  return result
}

function optionalText(value: unknown, label: string, max = 500): string | undefined {
  if (value === undefined || value === null) return undefined
  return text(value, label, max)
}

function normalizeEndpoint(value: unknown): string | undefined {
  const raw = optionalText(value, 'connectors[].statusEndpoint', 1_000)
  if (raw === undefined) return undefined
  let url: URL
  try { url = new URL(raw) } catch { throw new Error('connectors[].statusEndpoint must be a valid URL') }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('connectors[].statusEndpoint must be http(s)')
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname.toLowerCase())) {
    throw new Error('connectors[].statusEndpoint must use a loopback host')
  }
  if (url.username !== '' || url.password !== '') throw new Error('connectors[].statusEndpoint must not contain credentials')
  return url.toString()
}

export function parseConnectorRegistry(value: unknown): ConnectorRegistryView {
  const record = asRecord(value, 'connector registry')
  if (record.schema !== 1) throw new Error('connector registry schema must be 1')
  if (!Array.isArray(record.connectors)) throw new Error('connector registry connectors must be an array')
  const seen = new Set<string>()
  const seenGroupIds = new Set<string>()
  const seenOwnerConnectors: string[] = []
  const seenStatusEndpoints = new Set<string>()
  const seenEnvFiles = new Set<string>()
  const connectors = record.connectors.map((item, index) => {
    const row = asRecord(item, `connectors[${String(index)}]`)
    const id = text(row.id, `connectors[${String(index)}].id`, 160)
    if (seen.has(id)) throw new Error(`duplicate connector id: ${id}`)
    seen.add(id)
    const agentId = optionalText(row.agentId, `connectors[${String(index)}].agentId`, 300)
    const defaultAgentId = optionalText(row.defaultAgentId, `connectors[${String(index)}].defaultAgentId`, 300)
    if (agentId !== undefined && defaultAgentId !== undefined && agentId !== defaultAgentId) {
      throw new Error(`connectors[${String(index)}].agentId and defaultAgentId must match when both are set`)
    }
    const groupId = optionalText(row.groupId, `connectors[${String(index)}].groupId`, 300)
    if (groupId !== undefined) {
      if (seenGroupIds.has(groupId)) throw new Error(`duplicate connector groupId binding: ${groupId}`)
      seenGroupIds.add(groupId)
    }
    const ownerActorId = optionalText(row.ownerActorId, `connectors[${String(index)}].ownerActorId`, 300)
    const ownerPlatformUserId = optionalText(row.ownerPlatformUserId, `connectors[${String(index)}].ownerPlatformUserId`, 300)
    if (ownerPlatformUserId !== undefined) {
      seenOwnerConnectors.push(id)
      if (seenOwnerConnectors.length > 1) {
        throw new Error(`only one connector may declare ownerPlatformUserId: ${seenOwnerConnectors.join(', ')}`)
      }
    }
    if (row.allowUserAccess !== undefined && typeof row.allowUserAccess !== 'boolean') {
      throw new Error(`connectors[${String(index)}].allowUserAccess must be a boolean`)
    }
    const allowUserAccess = row.allowUserAccess === true
    if (!Array.isArray(row.capabilities) || row.capabilities.some(capability => typeof capability !== 'string')) {
      throw new Error(`connectors[${String(index)}].capabilities must be a string array`)
    }
    const processMode: ConnectorInstanceView['processMode'] = row.processMode === undefined
      ? undefined
      : row.processMode === 'companion-managed' || row.processMode === 'external'
        ? row.processMode
        : (() => { throw new Error(`connectors[${String(index)}].processMode is invalid`) })()
    const statusEndpoint = normalizeEndpoint(row.statusEndpoint)
    if (statusEndpoint !== undefined) {
      if (seenStatusEndpoints.has(statusEndpoint)) throw new Error(`duplicate connector statusEndpoint: ${statusEndpoint}`)
      seenStatusEndpoints.add(statusEndpoint)
    }
    const version = optionalText(row.version, `connectors[${String(index)}].version`, 120)
    const envFile = optionalText(row.envFile, `connectors[${String(index)}].envFile`, 2_000)
    if (envFile !== undefined && !isAbsolute(envFile)) throw new Error(`connectors[${String(index)}].envFile must be an absolute path`)
    if (envFile !== undefined) {
      if (seenEnvFiles.has(envFile)) throw new Error(`duplicate connector envFile: ${envFile}`)
      seenEnvFiles.add(envFile)
    }
    const restartPolicy: ConnectorInstanceView['restartPolicy'] = row.restartPolicy === undefined
      ? undefined
      : row.restartPolicy === 'never' || row.restartPolicy === 'on-failure'
        ? row.restartPolicy
        : (() => { throw new Error(`connectors[${String(index)}].restartPolicy is invalid`) })()
    const restartDelayMs = row.restartDelayMs === undefined ? undefined : Number(row.restartDelayMs)
    if (restartDelayMs !== undefined && (!Number.isInteger(restartDelayMs) || restartDelayMs < 1_000 || restartDelayMs > 60_000)) {
      throw new Error(`connectors[${String(index)}].restartDelayMs must be between 1000 and 60000`)
    }
    return {
      id,
      channel: text(row.channel, `connectors[${String(index)}].channel`, 80),
      label: text(row.label, `connectors[${String(index)}].label`, 200),
      ...(groupId === undefined ? {} : { groupId }),
      ...(defaultAgentId === undefined ? {} : { defaultAgentId }),
      ...(agentId === undefined ? {} : { agentId }),
      ...(ownerActorId === undefined ? {} : { ownerActorId }),
      ...(ownerPlatformUserId === undefined ? {} : { ownerPlatformUserId }),
      ...(allowUserAccess ? { allowUserAccess: true } : {}),
      ...(statusEndpoint === undefined ? {} : { statusEndpoint }),
      ...(processMode === undefined ? {} : { processMode }),
      ...(envFile === undefined ? {} : { envFile }),
      ...(restartPolicy === undefined ? {} : { restartPolicy }),
      ...(restartDelayMs === undefined ? {} : { restartDelayMs }),
      capabilities: [...new Set(row.capabilities.map(capability => String(capability).trim()).filter(capability => capability !== ''))],
      enabled: row.enabled === undefined ? true : row.enabled === true,
      ...(version === undefined ? {} : { version }),
      updatedAt: typeof row.updatedAt === 'number' && Number.isSafeInteger(row.updatedAt) ? row.updatedAt : Date.now(),
    }
  })
  return { schema: 1, connectors }
}

export async function loadConnectorRegistry(path: string): Promise<ConnectorRegistryView> {
  try {
    return parseConnectorRegistry(JSON.parse(await readFile(path, 'utf8')))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { schema: 1, connectors: [] }
    throw new Error(`connector registry could not be loaded: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export async function writeConnectorRegistry(path: string, value: unknown): Promise<ConnectorRegistryView> {
  const registry = parseConnectorRegistry(value)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${randomUUID()}.tmp`
  await writeFile(temporary, `${JSON.stringify(registry, null, 2)}\n`, { mode: 0o600 })
  await rename(temporary, path)
  return registry
}
