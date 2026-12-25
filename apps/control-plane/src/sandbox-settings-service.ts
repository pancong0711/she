/** Control-plane coordinator for transactional sandbox apply-settings. */

import type { EventStore, IdGenerator, Clock, SandboxNetworkMigrationAuditPayload, SheDomainEvent } from '@she/core'
import type {
  SandboxAgentImagePin,
  SandboxApplySettingsPatch,
  SandboxApplySettingsRequest,
  SandboxApplySettingsResult,
  SandboxBatchBusyPolicy,
  SandboxModelProxySpec,
  SandboxNetworkMigrationRequest,
  SandboxNetworkMigrationResult,
  SandboxNetworkMode,
  SandboxResources,
  SandboxAgentRuntimePolicyPatch,
  SandboxSharedMount,
  SandboxView,
} from '@she/protocol'
import { TopicManagementError } from '@she/control'
import type { KeyedAsyncLock } from './keyed-async-lock.js'

const DEFAULT_WAIT_TIMEOUT_MS = 300_000
const MAX_WAIT_TIMEOUT_MS = 3_600_000
const DEFAULT_POLL_INTERVAL_MS = 1_000
const ALLOWED_SETTINGS = new Set(['image', 'expectedBinary', 'agentImage', 'sharedMounts', 'resources', 'agentRuntime', 'modelProxy'])

export interface SandboxSettingsBroker {
  inspect(name: string): Promise<SandboxView | undefined>
  applySettings(name: string, input: SandboxApplySettingsRequest): Promise<SandboxApplySettingsResult>
  migrateNetworkMode?(name: string, input: SandboxNetworkMigrationRequest): Promise<SandboxNetworkMigrationResult>
}

export interface SandboxSettingsServiceDeps {
  readonly broker: SandboxSettingsBroker
  readonly hasActiveAgentWork?: (
    agentId: string,
  ) => Promise<{ readonly active: boolean; readonly detail?: string }> | { readonly active: boolean; readonly detail?: string }
  readonly resolveSharedMounts?: (input: {
    readonly agentId: string
    readonly sandboxName: string
  }) => Promise<readonly SandboxSharedMount[]>
  /** Clear stale runtime session ids after an image/harness/policy change. */
  readonly invalidateSessions?: (input: {
    readonly sandboxName: string
    readonly agentId?: string
    readonly reason: string
  }) => Promise<number> | number
  readonly events: Pick<EventStore, 'append'>
  readonly ids: IdGenerator
  readonly clock: Clock
  readonly sandboxLock: KeyedAsyncLock
  readonly sleep?: (ms: number) => Promise<void>
  readonly pollIntervalMs?: number
}

interface NormalizedApplyRequest {
  readonly settings: SandboxApplySettingsPatch
  readonly busyPolicy: SandboxBatchBusyPolicy
  readonly confirmForce: boolean
  readonly waitTimeoutMs: number
  readonly refreshSharedMounts: boolean
  readonly startAfterApply: boolean
  readonly forceRecreate: boolean
}

interface NormalizedNetworkMigrationRequest {
  readonly networkMode: SandboxNetworkMode
  readonly modelProxy?: Record<string, unknown>
  readonly image?: string
  readonly expectedBinary?: string
  readonly agentImage?: SandboxAgentImagePin
  readonly sharedMounts?: readonly SandboxSharedMount[]
  readonly resources?: SandboxResources
  readonly agentRuntime?: SandboxAgentRuntimePolicyPatch
  readonly startAfterMigration: boolean
  readonly busyPolicy: SandboxBatchBusyPolicy
  readonly confirmForce: boolean
  readonly waitTimeoutMs: number
  readonly refreshSharedMounts: boolean
}

interface BusyResolution {
  readonly allow: boolean
  readonly busy: boolean
  readonly forced?: boolean
  readonly reason?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function canonicalAgentId(sandbox: SandboxView): string | undefined {
  const explicit = sandbox.agentId?.trim()
  if (explicit !== undefined && explicit !== '') return explicit
  const kind = sandbox.agentRuntime?.kind?.trim()
  return kind === undefined || kind === '' ? undefined : `sandbox:${sandbox.name}:${kind}`
}

function currentSharedMounts(sandbox: SandboxView): readonly SandboxSharedMount[] {
  return (sandbox.sharedMounts ?? []).map(mount => ({
    resourceId: mount.resourceId,
    readOnly: mount.readOnly,
  }))
}

function normalizeRequest(input: SandboxApplySettingsRequest): NormalizedApplyRequest {
  if (!isRecord(input)) throw new TopicManagementError('invalid_request', 'apply-settings request body is required')
  const rawSettings = (input as { readonly settings?: unknown }).settings
  if (!isRecord(rawSettings)) throw new TopicManagementError('invalid_request', 'settings must be an object')
  for (const key of Object.keys(rawSettings)) {
    if (!ALLOWED_SETTINGS.has(key)) {
      throw new TopicManagementError(
        'invalid_request',
        `settings.${key} is not supported by apply-settings; network changes require the migration path`,
      )
    }
  }
  if (rawSettings.image !== undefined && typeof rawSettings.image !== 'string') {
    throw new TopicManagementError('invalid_request', 'settings.image must be a string')
  }
  if (rawSettings.expectedBinary !== undefined && typeof rawSettings.expectedBinary !== 'string') {
    throw new TopicManagementError('invalid_request', 'settings.expectedBinary must be a string')
  }
  if (rawSettings.sharedMounts !== undefined && !Array.isArray(rawSettings.sharedMounts)) {
    throw new TopicManagementError('invalid_request', 'settings.sharedMounts must be an array')
  }
  if (rawSettings.modelProxy !== undefined && !isRecord(rawSettings.modelProxy)) {
    throw new TopicManagementError('invalid_request', 'settings.modelProxy must be an object')
  }
  const busyPolicy = input.busyPolicy ?? 'skip'
  if (busyPolicy !== 'skip' && busyPolicy !== 'wait' && busyPolicy !== 'force') {
    throw new TopicManagementError('invalid_request', 'busyPolicy must be skip, wait or force')
  }
  if (input.confirmForce !== undefined && typeof input.confirmForce !== 'boolean') {
    throw new TopicManagementError('invalid_request', 'confirmForce must be a boolean')
  }
  if (busyPolicy === 'force' && input.confirmForce !== true) {
    throw new TopicManagementError('invalid_request', 'busyPolicy=force requires confirmForce=true')
  }
  if (input.refreshSharedMounts !== undefined && typeof input.refreshSharedMounts !== 'boolean') {
    throw new TopicManagementError('invalid_request', 'refreshSharedMounts must be a boolean')
  }
  if (input.startAfterApply !== undefined && typeof input.startAfterApply !== 'boolean') {
    throw new TopicManagementError('invalid_request', 'startAfterApply must be a boolean')
  }
  if (input.forceRecreate !== undefined && typeof input.forceRecreate !== 'boolean') {
    throw new TopicManagementError('invalid_request', 'forceRecreate must be a boolean')
  }
  const refreshSharedMounts = input.refreshSharedMounts === true
  if (refreshSharedMounts && rawSettings.sharedMounts !== undefined) {
    throw new TopicManagementError(
      'invalid_request',
      'refreshSharedMounts and settings.sharedMounts are mutually exclusive',
    )
  }
  let waitTimeoutMs = DEFAULT_WAIT_TIMEOUT_MS
  if (input.waitTimeoutMs !== undefined) {
    if (typeof input.waitTimeoutMs !== 'number' || !Number.isFinite(input.waitTimeoutMs)
      || !Number.isInteger(input.waitTimeoutMs) || input.waitTimeoutMs <= 0
      || input.waitTimeoutMs > MAX_WAIT_TIMEOUT_MS) {
      throw new TopicManagementError('invalid_request', 'waitTimeoutMs must be a positive integer up to 3600000')
    }
    waitTimeoutMs = input.waitTimeoutMs
  }
  return {
    settings: rawSettings as unknown as SandboxApplySettingsPatch,
    busyPolicy,
    confirmForce: input.confirmForce === true,
    waitTimeoutMs,
    refreshSharedMounts,
    startAfterApply: input.startAfterApply !== false,
    forceRecreate: input.forceRecreate === true,
  }
}

const ALLOWED_MIGRATION_FIELDS = new Set([
  'networkMode',
  'modelProxy',
  'image',
  'expectedBinary',
  'agentImage',
  'sharedMounts',
  'resources',
  'agentRuntime',
  'startAfterMigration',
  'busyPolicy',
  'confirmForce',
  'waitTimeoutMs',
  'refreshSharedMounts',
])

function normalizeNetworkMigrationRequest(input: unknown): NormalizedNetworkMigrationRequest {
  if (!isRecord(input)) {
    throw new TopicManagementError('invalid_request', 'network migration request body is required')
  }
  for (const key of Object.keys(input)) {
    if (!ALLOWED_MIGRATION_FIELDS.has(key)) {
      throw new TopicManagementError('invalid_request', `network migration field ${key} is not supported`)
    }
  }
  const networkMode = input.networkMode
  if (networkMode !== 'none' && networkMode !== 'egress'
    && networkMode !== 'egress-proxy' && networkMode !== 'model-proxy') {
    throw new TopicManagementError('invalid_request', 'networkMode must be none, egress, egress-proxy or model-proxy')
  }
  if (input.modelProxy !== undefined && !isRecord(input.modelProxy)) {
    throw new TopicManagementError('invalid_request', 'modelProxy must be an object')
  }
  if (input.image !== undefined && typeof input.image !== 'string') {
    throw new TopicManagementError('invalid_request', 'image must be a string')
  }
  if (input.expectedBinary !== undefined && typeof input.expectedBinary !== 'string') {
    throw new TopicManagementError('invalid_request', 'expectedBinary must be a string')
  }
  if (input.agentImage !== undefined && !isRecord(input.agentImage)) {
    throw new TopicManagementError('invalid_request', 'agentImage must be an object')
  }
  if (input.sharedMounts !== undefined && !Array.isArray(input.sharedMounts)) {
    throw new TopicManagementError('invalid_request', 'sharedMounts must be an array')
  }
  if (input.resources !== undefined && !isRecord(input.resources)) {
    throw new TopicManagementError('invalid_request', 'resources must be an object')
  }
  if (input.agentRuntime !== undefined && !isRecord(input.agentRuntime)) {
    throw new TopicManagementError('invalid_request', 'agentRuntime must be an object')
  }
  if (input.startAfterMigration !== undefined && typeof input.startAfterMigration !== 'boolean') {
    throw new TopicManagementError('invalid_request', 'startAfterMigration must be a boolean')
  }
  const busyPolicy = input.busyPolicy ?? 'skip'
  if (busyPolicy !== 'skip' && busyPolicy !== 'wait' && busyPolicy !== 'force') {
    throw new TopicManagementError('invalid_request', 'busyPolicy must be skip, wait or force')
  }
  if (input.confirmForce !== undefined && typeof input.confirmForce !== 'boolean') {
    throw new TopicManagementError('invalid_request', 'confirmForce must be a boolean')
  }
  if (busyPolicy === 'force' && input.confirmForce !== true) {
    throw new TopicManagementError('invalid_request', 'busyPolicy=force requires confirmForce=true')
  }
  if (input.refreshSharedMounts !== undefined && typeof input.refreshSharedMounts !== 'boolean') {
    throw new TopicManagementError('invalid_request', 'refreshSharedMounts must be a boolean')
  }
  const refreshSharedMounts = input.refreshSharedMounts === true
  if (refreshSharedMounts && input.sharedMounts !== undefined) {
    throw new TopicManagementError(
      'invalid_request',
      'refreshSharedMounts and sharedMounts are mutually exclusive',
    )
  }
  let waitTimeoutMs = DEFAULT_WAIT_TIMEOUT_MS
  if (input.waitTimeoutMs !== undefined) {
    if (typeof input.waitTimeoutMs !== 'number' || !Number.isFinite(input.waitTimeoutMs)
      || !Number.isInteger(input.waitTimeoutMs) || input.waitTimeoutMs <= 0
      || input.waitTimeoutMs > MAX_WAIT_TIMEOUT_MS) {
      throw new TopicManagementError('invalid_request', 'waitTimeoutMs must be a positive integer up to 3600000')
    }
    waitTimeoutMs = input.waitTimeoutMs
  }
  return {
    networkMode,
    ...(input.modelProxy === undefined ? {} : { modelProxy: input.modelProxy }),
    ...(input.image === undefined ? {} : { image: input.image }),
    ...(input.expectedBinary === undefined ? {} : { expectedBinary: input.expectedBinary }),
    ...(input.agentImage === undefined ? {} : { agentImage: input.agentImage as unknown as SandboxAgentImagePin }),
    ...(input.sharedMounts === undefined ? {} : { sharedMounts: input.sharedMounts as readonly SandboxSharedMount[] }),
    ...(input.resources === undefined ? {} : { resources: input.resources as unknown as SandboxResources }),
    ...(input.agentRuntime === undefined ? {} : { agentRuntime: input.agentRuntime as unknown as SandboxAgentRuntimePolicyPatch }),
    startAfterMigration: input.startAfterMigration !== false,
    busyPolicy,
    confirmForce: input.confirmForce === true,
    waitTimeoutMs,
    refreshSharedMounts,
  }
}

export class SandboxSettingsService {
  private readonly pollIntervalMs: number
  private readonly sleep: (ms: number) => Promise<void>

  constructor(private readonly deps: SandboxSettingsServiceDeps) {
    this.pollIntervalMs = Math.max(10, Math.trunc(deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS))
    this.sleep = deps.sleep ?? (async ms => await new Promise(resolve => setTimeout(resolve, ms)))
  }

  async apply(sandboxName: string, input: SandboxApplySettingsRequest): Promise<SandboxApplySettingsResult> {
    const name = sandboxName.trim()
    if (name === '') throw new TopicManagementError('invalid_request', 'sandbox name is required')
    const request = normalizeRequest(input)
    return await this.deps.sandboxLock.run(name, async () => {
      const sandbox = await this.deps.broker.inspect(name)
      if (sandbox === undefined) throw new TopicManagementError('not_found', `sandbox not found: ${name}`)
      if (sandbox.status === 'destroyed') {
        throw new TopicManagementError('conflict', `cannot apply settings to destroyed sandbox: ${name}`)
      }
      if (request.settings.modelProxy !== undefined
        && sandbox.networkMode !== 'model-proxy'
        && sandbox.networkMode !== 'egress-proxy') {
        throw new TopicManagementError(
          'invalid_request',
          'settings.modelProxy is only valid for model-proxy or egress-proxy sandboxes; network-mode changes require the migration path',
        )
      }
      const agentId = canonicalAgentId(sandbox)
      const before = currentSharedMounts(sandbox)
      const busy = await this.resolveBusy(agentId, request)
      if (!busy.allow) {
        const skipped: SandboxApplySettingsResult = {
          status: 'skipped',
          sandbox,
          appliedChanges: [],
          preservedData: [
            '/home/agent',
            '/cache',
            '/inbox',
            '/outbox',
            '/workspace',
            ...before.map(mount => `/shared/${mount.resourceId}`),
          ],
          recreated: [],
          ...(sandbox.agentImage === undefined ? {} : { image: sandbox.agentImage }),
          sharedMounts: { before, after: before, refreshed: false },
          sessionsInvalidated: false,
          warnings: [],
          rollbackPerformed: false,
          busy: true,
          ...(busy.forced === true ? { forced: true } : {}),
          ...(busy.reason === undefined ? {} : { reason: busy.reason }),
        }
        await this.audit('sandbox.settings_skipped', {
          sandboxName: name,
          busy: true,
          ...(busy.forced === true ? { forced: true } : {}),
          reason: busy.reason ?? 'agent_busy',
        })
        return skipped
      }

      let settings: SandboxApplySettingsPatch = request.settings
      let refreshed = false
      if (request.refreshSharedMounts) {
        if (agentId === undefined || this.deps.resolveSharedMounts === undefined) {
          throw new TopicManagementError('conflict', 'shared mount refresh is unavailable for this sandbox')
        }
        const sharedMounts = await this.deps.resolveSharedMounts({ agentId, sandboxName: name })
        settings = { ...settings, sharedMounts }
        refreshed = true
      }

      try {
        const result = await this.deps.broker.applySettings(name, {
          settings,
          startAfterApply: request.startAfterApply,
          ...(request.forceRecreate ? { forceRecreate: true } : {}),
        })
        if (result.sessionsInvalidated && this.deps.invalidateSessions !== undefined) {
          await Promise.resolve(this.deps.invalidateSessions({
            sandboxName: name,
            ...(agentId === undefined ? {} : { agentId }),
            reason: 'sandbox_settings_applied',
          })).catch(() => undefined)
        }
        const finalized: SandboxApplySettingsResult = {
          ...result,
          sharedMounts: { ...result.sharedMounts, refreshed },
          ...(busy.forced === true ? { forced: true } : {}),
        }
        await this.audit('sandbox.settings_applied', {
          sandboxName: name,
          changes: finalized.appliedChanges,
          recreated: finalized.recreated,
          sessionsInvalidated: finalized.sessionsInvalidated,
          rollbackPerformed: finalized.rollbackPerformed,
          refreshedSharedMounts: refreshed,
          ...(finalized.proxy === undefined ? {} : {
            proxyChanged: finalized.proxy.changed,
            proxyCapabilityReissued: finalized.proxy.capabilityReissued,
            proxySidecarRecreated: finalized.proxy.sidecarRecreated,
          }),
          ...(finalized.busy === undefined ? {} : { busy: finalized.busy }),
          ...(finalized.forced === undefined ? {} : { forced: finalized.forced }),
        })
        return finalized
      } catch (error) {
        await this.audit('sandbox.settings_apply_failed', {
          sandboxName: name,
          changes: Object.keys(settings),
          refreshedSharedMounts: refreshed,
          error: error instanceof Error ? error.message : String(error),
        })
        throw error
      }
    })
  }

  async migrate(sandboxName: string, input: SandboxNetworkMigrationRequest): Promise<SandboxNetworkMigrationResult> {
    const name = sandboxName.trim()
    if (name === '') throw new TopicManagementError('invalid_request', 'sandbox name is required')
    const request = normalizeNetworkMigrationRequest(input)
    return await this.deps.sandboxLock.run(name, async () => {
      const sandbox = await this.deps.broker.inspect(name)
      if (sandbox === undefined) throw new TopicManagementError('not_found', `sandbox not found: ${name}`)
      if (sandbox.status === 'destroyed') {
        throw new TopicManagementError('conflict', `cannot migrate destroyed sandbox: ${name}`)
      }
      if (sandbox.networkMode === request.networkMode) {
        throw new TopicManagementError(
          'invalid_request',
          `sandbox is already in networkMode=${sandbox.networkMode}; use apply-settings for same-family changes`,
        )
      }
      if (request.modelProxy !== undefined
        && request.networkMode !== 'model-proxy'
        && request.networkMode !== 'egress-proxy') {
        throw new TopicManagementError(
          'invalid_request',
          'modelProxy is only valid when migrating to model-proxy or egress-proxy',
        )
      }
      if (this.deps.broker.migrateNetworkMode === undefined) {
        throw new TopicManagementError('unavailable', 'broker network migration is not configured')
      }
      const agentId = canonicalAgentId(sandbox)
      const before = currentSharedMounts(sandbox)
      const busy = await this.resolveBusy(agentId, request)
      if (!busy.allow) {
        const skipped: SandboxNetworkMigrationResult = {
          status: 'skipped',
          sandbox,
          modeBefore: sandbox.networkMode,
          modeAfter: request.networkMode,
          appliedChanges: [],
          preservedData: [
            '/home/agent',
            '/cache',
            '/inbox',
            '/outbox',
            '/workspace',
            ...before.map(mount => `/shared/${mount.resourceId}`),
          ],
          recreated: [],
          sharedMounts: { before, after: before, refreshed: false },
          sessionsInvalidated: false,
          warnings: [],
          rollbackPerformed: false,
          busy: true,
          ...(busy.forced === true ? { forced: true } : {}),
          ...(busy.reason === undefined ? {} : { reason: busy.reason }),
        }
        await this.auditMigration('sandbox.network_migration_skipped', {
          sandboxName: name,
          modeBefore: sandbox.networkMode,
          modeAfter: request.networkMode,
          busy: true,
          ...(busy.forced === true ? { forced: true } : {}),
          reason: busy.reason ?? 'agent_busy',
        })
        return skipped
      }

      let brokerInput: SandboxNetworkMigrationRequest = {
        networkMode: request.networkMode,
        ...(request.modelProxy === undefined ? {} : { modelProxy: request.modelProxy as unknown as SandboxModelProxySpec }),
        ...(request.image === undefined ? {} : { image: request.image }),
        ...(request.expectedBinary === undefined ? {} : { expectedBinary: request.expectedBinary }),
        ...(request.agentImage === undefined ? {} : { agentImage: request.agentImage }),
        ...(request.sharedMounts === undefined ? {} : { sharedMounts: request.sharedMounts }),
        ...(request.resources === undefined ? {} : { resources: request.resources }),
        ...(request.agentRuntime === undefined ? {} : { agentRuntime: request.agentRuntime }),
        startAfterMigration: request.startAfterMigration,
      }
      let refreshed = false
      if (request.refreshSharedMounts) {
        if (agentId === undefined || this.deps.resolveSharedMounts === undefined) {
          throw new TopicManagementError('conflict', 'shared mount refresh is unavailable for this sandbox')
        }
        const sharedMounts = await this.deps.resolveSharedMounts({ agentId, sandboxName: name })
        brokerInput = { ...brokerInput, sharedMounts }
        refreshed = true
      }

      try {
        const result = await this.deps.broker.migrateNetworkMode!(name, brokerInput)
        if (result.sessionsInvalidated && this.deps.invalidateSessions !== undefined) {
          await Promise.resolve(this.deps.invalidateSessions({
            sandboxName: name,
            ...(agentId === undefined ? {} : { agentId }),
            reason: 'sandbox_network_migrated',
          })).catch(() => undefined)
        }
        const finalized: SandboxNetworkMigrationResult = {
          ...result,
          sharedMounts: { ...result.sharedMounts, refreshed },
          ...(busy.forced === true ? { forced: true } : {}),
        }
        await this.auditMigration('sandbox.network_migrated', {
          sandboxName: name,
          modeBefore: finalized.modeBefore,
          modeAfter: finalized.modeAfter,
          changes: finalized.appliedChanges,
          recreated: finalized.recreated,
          sessionsInvalidated: finalized.sessionsInvalidated,
          rollbackPerformed: finalized.rollbackPerformed,
          ...(finalized.proxy === undefined ? {} : {
            routeCountBefore: finalized.proxy.routeCountBefore,
            routeCountAfter: finalized.proxy.routeCountAfter,
            capabilityReissued: finalized.proxy.capabilityReissued,
            sidecarRecreated: finalized.proxy.sidecarRecreated,
            ...(finalized.proxy.agentConfigStatus === undefined
              ? {}
              : { agentConfigStatus: finalized.proxy.agentConfigStatus }),
          }),
          ...(finalized.busy === undefined ? {} : { busy: finalized.busy }),
          ...(finalized.forced === undefined ? {} : { forced: finalized.forced }),
        })
        return finalized
      } catch (error) {
        await this.auditMigration('sandbox.network_migration_failed', {
          sandboxName: name,
          modeBefore: sandbox.networkMode,
          modeAfter: request.networkMode,
          changes: Object.keys(brokerInput),
          error: error instanceof Error ? error.message : String(error),
          rollbackPerformed: false,
        })
        throw error
      }
    })
  }

  private async resolveBusy(
    agentId: string | undefined,
    request: Pick<NormalizedApplyRequest, 'busyPolicy' | 'waitTimeoutMs'>,
  ): Promise<BusyResolution> {
    if (agentId === undefined || this.deps.hasActiveAgentWork === undefined) return { allow: true, busy: false }
    const probe = async (): Promise<{ readonly active: boolean; readonly detail?: string }> =>
      await this.deps.hasActiveAgentWork!(agentId)
    if (request.busyPolicy === 'force') {
      let busy = false
      try { busy = (await probe()).active } catch { /* explicit force does not depend on probe */ }
      return { allow: true, busy, forced: true }
    }
    if (request.busyPolicy === 'skip') {
      const current = await probe()
      return current.active
        ? { allow: false, busy: true, reason: current.detail ?? 'agent_busy' }
        : { allow: true, busy: false }
    }
    const deadline = this.deps.clock.now() + request.waitTimeoutMs
    while (true) {
      const current = await probe()
      if (!current.active) return { allow: true, busy: false }
      const remaining = deadline - this.deps.clock.now()
      if (remaining <= 0) {
        return { allow: false, busy: true, reason: `wait_timeout: ${current.detail ?? 'agent_busy'}` }
      }
      await this.sleep(Math.min(this.pollIntervalMs, remaining))
    }
  }

  private async audit(type: 'sandbox.settings_applied' | 'sandbox.settings_skipped' | 'sandbox.settings_apply_failed', payload: {
    readonly sandboxName: string
    readonly changes?: readonly string[]
    readonly recreated?: readonly string[]
    readonly sessionsInvalidated?: boolean
    readonly rollbackPerformed?: boolean
    readonly refreshedSharedMounts?: boolean
    readonly proxyChanged?: boolean
    readonly proxyCapabilityReissued?: boolean
    readonly proxySidecarRecreated?: boolean
    readonly busy?: boolean
    readonly forced?: boolean
    readonly reason?: string
    readonly error?: string
  }): Promise<void> {
    const event: SheDomainEvent = {
      eventId: this.deps.ids.next('event'),
      aggregateType: 'sandbox',
      aggregateId: payload.sandboxName,
      type,
      occurredAt: this.deps.clock.now(),
      payload,
    }
    await this.deps.events.append([event]).catch(() => undefined)
  }

  private async auditMigration(
    type: 'sandbox.network_migrated' | 'sandbox.network_migration_skipped' | 'sandbox.network_migration_failed',
    payload: SandboxNetworkMigrationAuditPayload,
  ): Promise<void> {
    const event: SheDomainEvent = {
      eventId: this.deps.ids.next('event'),
      aggregateType: 'sandbox',
      aggregateId: payload.sandboxName,
      type,
      occurredAt: this.deps.clock.now(),
      payload,
    }
    await this.deps.events.append([event]).catch(() => undefined)
  }
}
