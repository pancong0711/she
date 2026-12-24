/** Atomic JSON registry and append-only audit log for the sandbox broker. */

import { randomUUID } from 'node:crypto'
import { appendFile, chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { SandboxAgentImageMetadataView, SandboxModelProxyAgentConfigView, SandboxSpec } from '@she/protocol'
import { BrokerError } from './errors.js'
import type { SandboxPaths } from './paths.js'

export const BROKER_REGISTRY_SCHEMA = 1 as const

export interface BrokerModelProxyRouteRecord {
  readonly routeId: string
  readonly provider: string
  readonly credentialId: string
  readonly capabilityId: string
  readonly expiresAt: number
}

export interface BrokerSandboxRecord {
  readonly name: string
  readonly role: SandboxSpec['role']
  readonly agentId: string
  readonly image: string
  readonly containerName: string
  readonly networkName: string
  readonly paths: SandboxPaths
  readonly spec: SandboxSpec
  readonly allowedCallers: readonly string[]
  readonly allowedTargets: readonly string[]
  readonly createdAt: number
  readonly updatedAt: number
  /** Opaque lifecycle handle only; the token is never persisted here. */
  readonly modelProxyCapabilityId?: string
  /** Absolute capability expiry used for proactive renewal. */
  readonly modelProxyCapabilityExpiresAt?: number
  /** Per-route capabilities for multi-provider sandboxes. */
  readonly modelProxyRoutes?: readonly BrokerModelProxyRouteRecord[]
  /** Non-secret result of writing provider discovery/config into the sandbox home. */
  readonly modelProxyAgentConfig?: SandboxModelProxyAgentConfigView
  /** Resolved non-secret image identity and SHE recipe labels. */
  readonly agentImage?: SandboxAgentImageMetadataView
  /**
   * Set after a policy-only shared-mount detach removed the old container.
   * The record and data remain, but no stale container may be started again.
   */
  readonly pendingRecreate?: boolean
  readonly pendingRecreateReason?: string
}

export interface BrokerSharedResourceRecord {
  readonly id: string
  readonly name: string
  readonly ownerAgentId?: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly expiresAt?: number
}

export interface BrokerRegistry {
  readonly schema: 1
  readonly mainActorId: string
  readonly sandboxes: readonly BrokerSandboxRecord[]
  /** Broker-managed shared directories exposed at /shared/<id>. */
  readonly sharedResources?: readonly BrokerSharedResourceRecord[]
  readonly updatedAt: number
}

export function emptyRegistry(mainActorId: string, now: number): BrokerRegistry {
  return { schema: 1, mainActorId, sandboxes: [], sharedResources: [], updatedAt: now }
}

export class BrokerRegistryStore {
  constructor(readonly path: string) {}

  async load(mainActorId: string, now: number): Promise<BrokerRegistry> {
    try {
      const raw = await readFile(this.path, 'utf8')
      const parsed = JSON.parse(raw) as Partial<BrokerRegistry>
      if (parsed.schema !== 1 || !Array.isArray(parsed.sandboxes)) {
        throw new BrokerError('invalid_request', `invalid broker registry: ${this.path}`)
      }
      const sharedResources = Array.isArray(parsed.sharedResources)
        ? parsed.sharedResources.filter((item): item is BrokerSharedResourceRecord =>
            typeof item === 'object' && item !== null
            && typeof (item as BrokerSharedResourceRecord).id === 'string'
            && (item as BrokerSharedResourceRecord).id !== ''
            && typeof (item as BrokerSharedResourceRecord).name === 'string'
            && typeof (item as BrokerSharedResourceRecord).createdAt === 'number'
            && typeof (item as BrokerSharedResourceRecord).updatedAt === 'number')
        : []
      return {
        schema: 1,
        mainActorId: typeof parsed.mainActorId === 'string' && parsed.mainActorId !== ''
          ? parsed.mainActorId
          : mainActorId,
        sandboxes: parsed.sandboxes,
        sharedResources,
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : now,
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyRegistry(mainActorId, now)
      throw error instanceof BrokerError
        ? error
        : new BrokerError('invalid_request', `cannot read broker registry: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async save(registry: BrokerRegistry): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
    const temporary = `${this.path}.${process.pid}.${randomUUID()}.tmp`
    await writeFile(temporary, `${JSON.stringify(registry, null, 2)}\n`, { mode: 0o600 })
    await rename(temporary, this.path)
    await chmod(this.path, 0o600).catch(() => undefined)
  }
}

export class BrokerAuditLog {
  constructor(readonly path: string) {}

  async append(type: string, payload: Readonly<Record<string, unknown>>, now = Date.now()): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
    const line = JSON.stringify({ at: now, type, ...payload })
    await appendFile(this.path, `${line}\n`, { mode: 0o600 })
    await chmod(this.path, 0o600).catch(() => undefined)
  }

  /** Read the most recent parseable audit records without exposing malformed lines. */
  async tail(maxLines = 500): Promise<readonly Readonly<Record<string, unknown>>[]> {
    try {
      const raw = await readFile(this.path, 'utf8')
      const lines = raw.split('\n').filter(line => line.trim() !== '')
      const records: Readonly<Record<string, unknown>>[] = []
      for (const line of lines.slice(-Math.max(1, Math.min(maxLines, 10_000)))) {
        try {
          const parsed = JSON.parse(line) as unknown
          if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
            records.push(parsed as Readonly<Record<string, unknown>>)
          }
        } catch {
          // Ignore a torn final line or malformed record.
        }
      }
      return records
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }
}
