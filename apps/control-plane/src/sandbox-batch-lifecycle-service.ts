/**
 * Control-plane batch lifecycle orchestration for sandbox restart/recreate.
 *
 * The broker owns per-container operations; this service adds Agent-aware
 * busy checks, Team/Agent scoping, a global batch lock plus per-sandbox lock,
 * optional shared-mount refresh, bounded wait/force policies, per-item error
 * isolation and audit events.
 */

import type {
  AgentGroupRepository,
  Clock,
  EventStore,
  IdGenerator,
  SandboxBatchLifecycleEventPayload,
  SandboxBatchLifecycleItemEventPayload,
  SheDomainEvent,
} from '@she/core'
import { TopicManagementError } from '@she/control'
import type {
  AgentInstanceView,
  SandboxApplySettingsPatch,
  SandboxApplySettingsRequest,
  SandboxApplySettingsResult,
  SandboxBatchBusyPolicy,
  SandboxBatchLifecycleItemResult,
  SandboxBatchLifecycleMode,
  SandboxBatchLifecycleRequest,
  SandboxBatchLifecycleResult,
  SandboxBatchLifecycleScope,
  SandboxSharedMount,
  SandboxView,
} from '@she/protocol'
import type { KeyedAsyncLock } from './keyed-async-lock.js'

const DEFAULT_WAIT_TIMEOUT_MS = 300_000
const MAX_WAIT_TIMEOUT_MS = 3_600_000
const DEFAULT_POLL_INTERVAL_MS = 1_000
const MAX_CONCURRENCY = 4

export interface SandboxBatchLifecycleBroker {
  list(): Promise<readonly SandboxView[]>
  inspect(name: string): Promise<SandboxView | undefined>
  restart(name: string): Promise<SandboxView>
  stop(name: string): Promise<SandboxView>
  start(name: string): Promise<SandboxView>
  recreate(name: string, input?: { readonly sharedMounts?: readonly SandboxSharedMount[] }): Promise<SandboxView>
  applySettings?(name: string, input: SandboxApplySettingsRequest): Promise<SandboxApplySettingsResult>
}

export interface SandboxBatchLifecycleDeps {
  readonly broker: SandboxBatchLifecycleBroker
  readonly groups: Pick<AgentGroupRepository, 'get' | 'listMembers'>
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined> | AgentInstanceView | undefined
  readonly hasActiveAgentWork: (
    agentId: string,
  ) => Promise<{ readonly active: boolean; readonly detail?: string }> | { readonly active: boolean; readonly detail?: string }
  /** Recompute per-Agent shared mounts before a recreate item. */
  readonly resolveSharedMounts?: (input: {
    readonly agentId: string
    readonly sandboxName: string
  }) => Promise<readonly SandboxSharedMount[]>
  readonly events: Pick<EventStore, 'append'>
  readonly ids: IdGenerator
  readonly clock: Clock
  readonly sandboxLock: KeyedAsyncLock
  readonly sleep?: (ms: number) => Promise<void>
  readonly pollIntervalMs?: number
  readonly defaultWaitTimeoutMs?: number
}

interface BatchContext {
  readonly batchId: string
  readonly mode: SandboxBatchLifecycleMode
  readonly busyPolicy: SandboxBatchBusyPolicy
  readonly refreshSharedMounts: boolean
  readonly startAfterRecreate: boolean
  readonly settings: SandboxApplySettingsPatch
  readonly startAfterApply: boolean
  readonly waitTimeoutMs: number
}

interface Target {
  readonly sandboxName: string
  readonly agentId?: string
  /** Pre-resolved non-executable target (unknown Agent, no sandbox). */
  readonly initial?: { readonly status: 'skipped' | 'failed'; readonly reason: string }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function canonicalAgentId(sandbox: SandboxView): string | undefined {
  const kind = sandbox.agentRuntime?.kind?.trim()
  return kind === undefined || kind === '' ? undefined : `sandbox:${sandbox.name}:${kind}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeScope(value: unknown): SandboxBatchLifecycleScope {
  if (!isRecord(value) || typeof value.kind !== 'string') {
    throw new TopicManagementError('invalid_request', 'scope is required')
  }
  if (value.kind === 'all') return { kind: 'all' }
  if (value.kind === 'team') {
    const teamGroupId = typeof value.teamGroupId === 'string' ? value.teamGroupId.trim() : ''
    if (teamGroupId === '') throw new TopicManagementError('invalid_request', 'team scope requires teamGroupId')
    return { kind: 'team', teamGroupId }
  }
  if (value.kind === 'agents') {
    if (!Array.isArray(value.agentIds)) {
      throw new TopicManagementError('invalid_request', 'agents scope requires agentIds')
    }
    const agentIds: string[] = []
    const seen = new Set<string>()
    for (const raw of value.agentIds) {
      if (typeof raw !== 'string' || raw.trim() === '') {
        throw new TopicManagementError('invalid_request', 'agentIds must contain non-empty strings')
      }
      const agentId = raw.trim()
      if (seen.has(agentId)) continue
      seen.add(agentId)
      agentIds.push(agentId)
    }
    if (agentIds.length === 0) throw new TopicManagementError('invalid_request', 'agentIds must not be empty')
    return { kind: 'agents', agentIds }
  }
  throw new TopicManagementError('invalid_request', 'scope.kind must be all, team or agents')
}

function validateRequest(input: SandboxBatchLifecycleRequest): {
  readonly mode: SandboxBatchLifecycleMode
  readonly scope: SandboxBatchLifecycleScope
  readonly busyPolicy: SandboxBatchBusyPolicy
  readonly refreshSharedMounts: boolean
  readonly startAfterRecreate: boolean
  readonly settings: SandboxApplySettingsPatch
  readonly startAfterApply: boolean
  readonly waitTimeoutMs: number
  readonly concurrency: number
} {
  if (!isRecord(input)) throw new TopicManagementError('invalid_request', 'batch lifecycle input is required')
  if (input.mode !== 'restart' && input.mode !== 'recreate' && input.mode !== 'stop' && input.mode !== 'apply') {
    throw new TopicManagementError('invalid_request', 'mode must be restart, recreate, stop or apply')
  }
  const scope = normalizeScope(input.scope)
  const busyPolicy = input.busyPolicy ?? 'skip'
  if (busyPolicy !== 'skip' && busyPolicy !== 'wait' && busyPolicy !== 'force') {
    throw new TopicManagementError('invalid_request', 'busyPolicy must be skip, wait or force')
  }
  if (input.refreshSharedMounts !== undefined && typeof input.refreshSharedMounts !== 'boolean') {
    throw new TopicManagementError('invalid_request', 'refreshSharedMounts must be a boolean')
  }
  if (input.startAfterRecreate !== undefined && typeof input.startAfterRecreate !== 'boolean') {
    throw new TopicManagementError('invalid_request', 'startAfterRecreate must be a boolean')
  }
  if (input.startAfterApply !== undefined && typeof input.startAfterApply !== 'boolean') {
    throw new TopicManagementError('invalid_request', 'startAfterApply must be a boolean')
  }
  if (input.settings !== undefined && !isRecord(input.settings)) {
    throw new TopicManagementError('invalid_request', 'settings must be an object')
  }
  if (input.mode === 'apply' && input.settings === undefined) {
    throw new TopicManagementError('invalid_request', 'mode=apply requires settings')
  }
  if (input.mode !== 'apply' && input.settings !== undefined) {
    throw new TopicManagementError('invalid_request', 'settings is only supported with mode=apply')
  }
  if (input.confirmForce !== undefined && typeof input.confirmForce !== 'boolean') {
    throw new TopicManagementError('invalid_request', 'confirmForce must be a boolean')
  }
  const refreshSharedMounts = input.refreshSharedMounts === true
  if (refreshSharedMounts && input.mode !== 'recreate' && input.mode !== 'apply') {
    throw new TopicManagementError('invalid_request', 'refreshSharedMounts is only supported with mode=recreate or mode=apply')
  }
  if (busyPolicy === 'force' && input.confirmForce !== true) {
    throw new TopicManagementError('invalid_request', 'busyPolicy=force requires confirmForce=true')
  }
  let waitTimeoutMs = DEFAULT_WAIT_TIMEOUT_MS
  if (input.waitTimeoutMs !== undefined) {
    if (typeof input.waitTimeoutMs !== 'number' || !Number.isFinite(input.waitTimeoutMs)
      || !Number.isInteger(input.waitTimeoutMs) || input.waitTimeoutMs <= 0
      || input.waitTimeoutMs > MAX_WAIT_TIMEOUT_MS) {
      throw new TopicManagementError('invalid_request', `waitTimeoutMs must be an integer between 1 and ${String(MAX_WAIT_TIMEOUT_MS)}`)
    }
    waitTimeoutMs = input.waitTimeoutMs
  }
  let concurrency = 1
  if (input.concurrency !== undefined) {
    if (typeof input.concurrency !== 'number' || !Number.isInteger(input.concurrency)
      || input.concurrency < 1 || input.concurrency > MAX_CONCURRENCY) {
      throw new TopicManagementError('invalid_request', `concurrency must be an integer between 1 and ${String(MAX_CONCURRENCY)}`)
    }
    concurrency = input.concurrency
  }
  return {
    mode: input.mode,
    scope,
    busyPolicy,
    refreshSharedMounts,
    startAfterRecreate: input.startAfterRecreate !== false,
    settings: (input.settings ?? {}) as SandboxApplySettingsPatch,
    startAfterApply: input.startAfterApply !== false,
    waitTimeoutMs,
    concurrency,
  }
}

/**
 * Serialize batch lifecycle operations behind one global lock while preserving
 * per-sandbox mutual exclusion with shared-workspace rebind operations.
 */
export class SandboxBatchLifecycleService {
  private activeBatchId: string | undefined
  private readonly sleep: (ms: number) => Promise<void>
  private readonly pollIntervalMs: number
  private readonly defaultWaitTimeoutMs: number

  constructor(private readonly deps: SandboxBatchLifecycleDeps) {
    this.sleep = deps.sleep ?? (async ms => await new Promise(resolvePromise => setTimeout(resolvePromise, ms)))
    this.pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
    this.defaultWaitTimeoutMs = deps.defaultWaitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS
  }

  async run(input: SandboxBatchLifecycleRequest): Promise<SandboxBatchLifecycleResult> {
    const request = validateRequest(input)
    if (this.activeBatchId !== undefined) {
      throw new TopicManagementError(
        'conflict',
        `sandbox batch lifecycle is already running: ${this.activeBatchId}`,
      )
    }
    const batchId = this.deps.ids.next('sandbox-batch')
    this.activeBatchId = batchId
    const startedAt = this.deps.clock.now()
    const waitTimeoutMs = input.waitTimeoutMs === undefined ? this.defaultWaitTimeoutMs : request.waitTimeoutMs
    const context: BatchContext = {
      batchId,
      mode: request.mode,
      busyPolicy: request.busyPolicy,
      refreshSharedMounts: request.refreshSharedMounts,
      startAfterRecreate: request.startAfterRecreate,
      settings: request.settings,
      startAfterApply: request.startAfterApply,
      waitTimeoutMs,
    }
    const normalizedScope = this.scopeForAudit(request.scope)
    try {
      const targets = await this.resolveTargets(request.scope)
      await this.auditBatch('sandbox.batch_lifecycle.started', {
        batchId,
        mode: request.mode,
        scopeKind: request.scope.kind,
        ...(request.scope.kind === 'team' ? { teamGroupId: request.scope.teamGroupId } : {}),
        ...(request.scope.kind === 'agents' ? { agentIds: request.scope.agentIds } : {}),
        targetCount: targets.length,
        busyPolicy: request.busyPolicy,
        refreshSharedMounts: request.refreshSharedMounts,
        startAfterRecreate: request.startAfterRecreate,
        ...(request.mode === 'apply' ? { startAfterApply: request.startAfterApply } : {}),
        startedAt,
      })
      const results = await this.executeTargets(targets, context, request.concurrency)
      const finishedAt = this.deps.clock.now()
      await this.auditBatch('sandbox.batch_lifecycle.finished', {
        batchId,
        mode: request.mode,
        scopeKind: request.scope.kind,
        ...(request.scope.kind === 'team' ? { teamGroupId: request.scope.teamGroupId } : {}),
        ...(request.scope.kind === 'agents' ? { agentIds: request.scope.agentIds } : {}),
        targetCount: targets.length,
        busyPolicy: request.busyPolicy,
        refreshSharedMounts: request.refreshSharedMounts,
        startAfterRecreate: request.startAfterRecreate,
        ...(request.mode === 'apply' ? { startAfterApply: request.startAfterApply } : {}),
        startedAt,
        finishedAt,
        okCount: results.filter(item => item.status === 'ok').length,
        skippedCount: results.filter(item => item.status === 'skipped').length,
        failedCount: results.filter(item => item.status === 'failed').length,
      })
      return {
        batchId,
        mode: request.mode,
        busyPolicy: request.busyPolicy,
        scope: normalizedScope,
        refreshSharedMounts: request.refreshSharedMounts,
        startAfterRecreate: request.startAfterRecreate,
        ...(request.mode === 'apply' ? { startAfterApply: request.startAfterApply } : {}),
        startedAt,
        finishedAt,
        results,
      }
    } finally {
      if (this.activeBatchId === batchId) this.activeBatchId = undefined
    }
  }

  private scopeForAudit(scope: SandboxBatchLifecycleScope): SandboxBatchLifecycleScope {
    return scope.kind === 'agents'
      ? { kind: 'agents', agentIds: [...scope.agentIds] }
      : scope
  }

  private async resolveTargets(scope: SandboxBatchLifecycleScope): Promise<readonly Target[]> {
    if (scope.kind === 'all') {
      return (await this.deps.broker.list()).map(sandbox => {
        const agentId = canonicalAgentId(sandbox)
        return {
          sandboxName: sandbox.name,
          ...(agentId === undefined ? {} : { agentId }),
        }
      })
    }
    if (scope.kind === 'team') {
      const group = await this.deps.groups.get(scope.teamGroupId)
      if (group === undefined) throw new TopicManagementError('not_found', `team group not found: ${scope.teamGroupId}`)
      if (group.kind !== 'team') {
        throw new TopicManagementError('conflict', `group is not a team group: ${scope.teamGroupId}`)
      }
      const members = (await this.deps.groups.listMembers(scope.teamGroupId))
        .filter(member => member.enabled)
        .map(member => member.agentId.trim())
        .filter(agentId => agentId !== '')
      const seenSandboxes = new Set<string>()
      const seenAgents = new Set<string>()
      const targets: Target[] = []
      for (const agentId of members) {
        if (seenAgents.has(agentId)) continue
        seenAgents.add(agentId)
        const agent = await this.deps.getAgent(agentId)
        if (agent === undefined) {
          targets.push({ sandboxName: '', agentId, initial: { status: 'skipped', reason: 'agent_not_found' } })
          continue
        }
        const sandboxName = agent.sandboxName?.trim() ?? ''
        if (sandboxName === '') {
          targets.push({ sandboxName: '', agentId, initial: { status: 'skipped', reason: 'agent_has_no_sandbox' } })
          continue
        }
        if (seenSandboxes.has(sandboxName)) continue
        seenSandboxes.add(sandboxName)
        targets.push({ sandboxName, agentId })
      }
      return targets
    }
    const targets: Target[] = []
    const seenSandboxes = new Set<string>()
    for (const agentId of scope.agentIds) {
      const agent = await this.deps.getAgent(agentId)
      if (agent === undefined) {
        targets.push({ sandboxName: '', agentId, initial: { status: 'skipped', reason: 'agent_not_found' } })
        continue
      }
      const sandboxName = agent.sandboxName?.trim() ?? ''
      if (sandboxName === '') {
        targets.push({ sandboxName: '', agentId, initial: { status: 'skipped', reason: 'agent_has_no_sandbox' } })
        continue
      }
      if (seenSandboxes.has(sandboxName)) continue
      seenSandboxes.add(sandboxName)
      targets.push({ sandboxName, agentId })
    }
    return targets
  }

  private async executeTargets(
    targets: readonly Target[],
    context: BatchContext,
    concurrency: number,
  ): Promise<readonly SandboxBatchLifecycleItemResult[]> {
    if (targets.length === 0) return []
    const results: Array<SandboxBatchLifecycleItemResult | undefined> = new Array(targets.length)
    let next = 0
    const runWorker = async (): Promise<void> => {
      while (true) {
        const index = next
        next += 1
        if (index >= targets.length) return
        const target = targets[index]!
        let result: SandboxBatchLifecycleItemResult
        try {
          result = await this.processTarget(target, context)
        } catch (error) {
          result = this.failedResult(target, errorMessage(error))
        }
        results[index] = result
        await this.auditItem({
          batchId: context.batchId,
          mode: context.mode,
          sandboxName: result.sandboxName,
          ...(result.agentId === undefined ? {} : { agentId: result.agentId }),
          status: result.status,
          ...(result.action === undefined ? {} : { action: result.action }),
          ...(result.reason === undefined ? {} : { reason: result.reason }),
          ...(result.busy === undefined ? {} : { busy: result.busy }),
          ...(result.forced === undefined ? {} : { forced: result.forced }),
          ...(result.sharedMountsRefreshed === undefined ? {} : { sharedMountsRefreshed: result.sharedMountsRefreshed }),
          ...(result.startedAfterRecreate === undefined ? {} : { startedAfterRecreate: result.startedAfterRecreate }),
          ...(result.appliedChanges === undefined ? {} : { appliedChanges: result.appliedChanges }),
          ...(result.sessionsInvalidated === undefined ? {} : { sessionsInvalidated: result.sessionsInvalidated }),
          ...(result.rollbackPerformed === undefined ? {} : { rollbackPerformed: result.rollbackPerformed }),
        })
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, () => runWorker()))
    return results.map((item, index) => item ?? this.failedResult(targets[index]!, 'missing_result'))
  }

  private async processTarget(target: Target, context: BatchContext): Promise<SandboxBatchLifecycleItemResult> {
    const base = {
      sandboxName: target.sandboxName,
      ...(target.agentId === undefined ? {} : { agentId: target.agentId }),
    }
    if (target.initial !== undefined) {
      return { ...base, status: target.initial.status, reason: target.initial.reason }
    }
    return await this.deps.sandboxLock.run(target.sandboxName, async () => {
      const sandbox = await this.deps.broker.inspect(target.sandboxName)
      if (sandbox === undefined) return this.failedResult(target, 'sandbox_not_found')
      const agentId = target.agentId ?? canonicalAgentId(sandbox)
      const withAgent = {
        sandboxName: target.sandboxName,
        ...(agentId === undefined ? {} : { agentId }),
      }
      if (context.mode === 'apply') {
        if (sandbox.status === 'destroyed') {
          return { ...withAgent, status: 'skipped', reason: 'sandbox_destroyed' }
        }
        if (this.deps.broker.applySettings === undefined) {
          return this.failedResult(withAgent, 'apply_settings_unavailable')
        }
        const busy = await this.resolveBusy(agentId, context)
        if (!busy.allow) {
          return {
            ...withAgent,
            status: 'skipped',
            busy: true,
            ...(busy.forced === true ? { forced: true } : {}),
            reason: busy.reason ?? 'agent_busy',
          }
        }
        let settings = context.settings
        let refreshed = false
        if (context.refreshSharedMounts) {
          if (agentId === undefined || this.deps.resolveSharedMounts === undefined) {
            return this.failedResult(withAgent, 'shared_mount_resolution_unavailable', busy.forced === true)
          }
          try {
            settings = {
              ...settings,
              sharedMounts: await this.deps.resolveSharedMounts({
                agentId,
                sandboxName: target.sandboxName,
              }),
            }
            refreshed = true
          } catch (error) {
            return this.failedResult(withAgent, `shared_mount_resolution_failed: ${errorMessage(error)}`, busy.forced === true)
          }
        }
        try {
          const applied = await this.deps.broker.applySettings(target.sandboxName, {
            settings,
            startAfterApply: context.startAfterApply,
          })
          if (applied.status === 'skipped') {
            return {
              ...withAgent,
              status: 'skipped',
              busy: applied.busy === true,
              ...(applied.forced === true ? { forced: true } : {}),
              ...(applied.reason === undefined ? {} : { reason: applied.reason }),
            }
          }
          return {
            ...withAgent,
            status: 'ok',
            action: 'apply',
            busy: busy.busy,
            ...(busy.forced === true ? { forced: true } : {}),
            ...(refreshed ? { sharedMountsRefreshed: true } : {}),
            appliedChanges: applied.appliedChanges,
            sessionsInvalidated: applied.sessionsInvalidated,
            rollbackPerformed: applied.rollbackPerformed,
          }
        } catch (error) {
          return this.failedResult(withAgent, `apply_failed: ${errorMessage(error)}`, busy.forced === true)
        }
      }

      if (context.mode === 'stop') {
        if (sandbox.status === 'stopped') {
          return { ...withAgent, status: 'skipped', reason: 'sandbox_already_stopped' }
        }
        if (sandbox.status !== 'running') {
          return { ...withAgent, status: 'skipped', reason: `sandbox_not_running: ${sandbox.status}` }
        }
        const busy = await this.resolveBusy(agentId, context)
        if (!busy.allow) {
          return {
            ...withAgent,
            status: 'skipped',
            busy: true,
            ...(busy.forced === true ? { forced: true } : {}),
            reason: busy.reason ?? 'agent_busy',
          }
        }
        try {
          await this.deps.broker.stop(target.sandboxName)
          return {
            ...withAgent,
            status: 'ok',
            action: 'stop',
            busy: busy.busy,
            ...(busy.forced === true ? { forced: true } : {}),
          }
        } catch (error) {
          return this.failedResult(withAgent, `stop_failed: ${errorMessage(error)}`, busy.forced === true)
        }
      }
      if (context.mode === 'restart') {
        if (sandbox.status !== 'running') {
          return { ...withAgent, status: 'skipped', reason: `sandbox_not_running: ${sandbox.status}` }
        }
        const busy = await this.resolveBusy(agentId, context)
        if (!busy.allow) {
          return {
            ...withAgent,
            status: 'skipped',
            busy: true,
            ...(busy.forced === true ? { forced: true } : {}),
            reason: busy.reason ?? 'agent_busy',
          }
        }
        try {
          await this.deps.broker.restart(target.sandboxName)
          return {
            ...withAgent,
            status: 'ok',
            action: 'restart',
            busy: busy.busy,
            ...(busy.forced === true ? { forced: true } : {}),
          }
        } catch (error) {
          return this.failedResult(withAgent, errorMessage(error), busy.forced === true)
        }
      }

      if (sandbox.status !== 'running' && sandbox.status !== 'stopped') {
        return { ...withAgent, status: 'skipped', reason: `sandbox_status_${sandbox.status}` }
      }
      const busy = await this.resolveBusy(agentId, context)
      if (!busy.allow) {
        return {
          ...withAgent,
          status: 'skipped',
          busy: true,
          reason: busy.reason ?? 'agent_busy',
        }
      }

      let refreshedMounts: readonly SandboxSharedMount[] | undefined
      if (context.refreshSharedMounts) {
        if (agentId === undefined || this.deps.resolveSharedMounts === undefined) {
          return this.failedResult(withAgent, 'shared_mount_resolution_unavailable')
        }
        try {
          refreshedMounts = await this.deps.resolveSharedMounts({
            agentId,
            sandboxName: target.sandboxName,
          })
        } catch (error) {
          return this.failedResult(withAgent, `shared_mount_resolution_failed: ${errorMessage(error)}`, busy.forced === true)
        }
      }

      const originallyRunning = sandbox.status === 'running'
      if (originallyRunning) {
        try {
          await this.deps.broker.stop(target.sandboxName)
        } catch (error) {
          return this.failedResult(withAgent, `stop_failed: ${errorMessage(error)}`, busy.forced === true)
        }
      }
      try {
        await this.deps.broker.recreate(
          target.sandboxName,
          refreshedMounts === undefined ? {} : { sharedMounts: refreshedMounts },
        )
      } catch (error) {
        if (originallyRunning) {
          await this.deps.broker.start(target.sandboxName).catch(() => undefined)
        }
        return this.failedResult(withAgent, `recreate_failed: ${errorMessage(error)}`, busy.forced === true)
      }
      const shouldStart = originallyRunning || context.startAfterRecreate
      if (shouldStart) {
        try {
          await this.deps.broker.start(target.sandboxName)
        } catch (error) {
          return this.failedResult(withAgent, `start_failed: ${errorMessage(error)}`, busy.forced === true)
        }
      }
      return {
        ...withAgent,
        status: 'ok',
        action: 'recreate',
        busy: busy.busy,
        ...(busy.forced === true ? { forced: true } : {}),
        ...(context.refreshSharedMounts ? { sharedMountsRefreshed: true } : {}),
        startedAfterRecreate: shouldStart,
      }
    })
  }

  private async resolveBusy(
    agentId: string | undefined,
    context: BatchContext,
  ): Promise<{ readonly allow: boolean; readonly busy: boolean; readonly forced?: boolean; readonly reason?: string }> {
    if (agentId === undefined) return { allow: true, busy: false }
    const probe = async (): Promise<{ readonly active: boolean; readonly detail?: string }> =>
      await this.deps.hasActiveAgentWork(agentId)
    if (context.busyPolicy === 'force') {
      let busy = false
      try {
        busy = (await probe()).active
      } catch {
        // An explicit force batch does not depend on a successful busy probe.
      }
      return { allow: true, busy, forced: true }
    }
    if (context.busyPolicy === 'skip') {
      const current = await probe()
      return current.active
        ? { allow: false, busy: true, reason: current.detail ?? 'agent_busy' }
        : { allow: true, busy: false }
    }
    const deadline = this.deps.clock.now() + context.waitTimeoutMs
    while (true) {
      const current = await probe()
      if (!current.active) return { allow: true, busy: false }
      const remaining = deadline - this.deps.clock.now()
      if (remaining <= 0) {
        return {
          allow: false,
          busy: true,
          reason: `wait_timeout: ${current.detail ?? 'agent_busy'}`,
        }
      }
      await this.sleep(Math.min(this.pollIntervalMs, remaining))
    }
  }

  private failedResult(
    target: Pick<Target, 'sandboxName' | 'agentId'>,
    reason: string,
    forced?: boolean,
  ): SandboxBatchLifecycleItemResult {
    return {
      sandboxName: target.sandboxName,
      ...(target.agentId === undefined ? {} : { agentId: target.agentId }),
      status: 'failed',
      reason,
      ...(forced === undefined ? {} : { forced }),
    }
  }

  private async auditBatch(
    type: 'sandbox.batch_lifecycle.started' | 'sandbox.batch_lifecycle.finished',
    payload: SandboxBatchLifecycleEventPayload,
  ): Promise<void> {
    const event: SheDomainEvent = {
      eventId: this.deps.ids.next('event'),
      aggregateType: 'sandbox',
      aggregateId: payload.batchId,
      type,
      occurredAt: this.deps.clock.now(),
      payload,
    }
    await this.deps.events.append([event]).catch(() => undefined)
  }

  private async auditItem(payload: SandboxBatchLifecycleItemEventPayload): Promise<void> {
    const event: SheDomainEvent = {
      eventId: this.deps.ids.next('event'),
      aggregateType: 'sandbox',
      aggregateId: payload.batchId,
      type: 'sandbox.batch_lifecycle.item',
      occurredAt: this.deps.clock.now(),
      payload,
    }
    await this.deps.events.append([event]).catch(() => undefined)
  }
}
