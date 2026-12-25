import { describe, expect, it } from 'vitest'
import { InMemoryEventStore, SequentialIdGenerator, SystemClock } from '@she/control'
import type {
  SandboxApplySettingsRequest,
  SandboxApplySettingsResult,
  SandboxNetworkMigrationRequest,
  SandboxNetworkMigrationResult,
  SandboxSharedMount,
  SandboxView,
} from '@she/protocol'
import { KeyedAsyncLock } from '../src/keyed-async-lock.js'
import { SandboxSettingsService, type SandboxSettingsBroker } from '../src/sandbox-settings-service.js'

function sandboxView(overrides: Partial<SandboxView> = {}): SandboxView {
  return {
    name: 'sbx-a',
    role: 'worker',
    agentId: 'agent-a',
    status: 'running',
    networkMode: 'egress',
    sharedMounts: [],
    agentRuntime: { kind: 'dsh', mode: 'http', state: 'running', teamToolsPolicy: 'worker' },
    ...overrides,
  }
}

function appliedResult(
  input: SandboxApplySettingsRequest,
  sandbox = sandboxView({ status: 'running' }),
): SandboxApplySettingsResult {
  return {
    status: 'applied',
    sandbox,
    appliedChanges: input.settings.image === undefined ? [] : ['image'],
    preservedData: ['/home/agent', '/cache', '/inbox', '/outbox', '/workspace'],
    recreated: ['main-container'],
    sharedMounts: {
      before: [],
      after: input.settings.sharedMounts ?? [],
      refreshed: false,
    },
    sessionsInvalidated: true,
    warnings: [],
    rollbackPerformed: false,
  }
}

class FakeBroker implements SandboxSettingsBroker {
  sandbox = sandboxView()
  readonly calls: Array<{ readonly name: string; readonly input: SandboxApplySettingsRequest }> = []
  readonly migrationCalls: Array<{ readonly name: string; readonly input: SandboxNetworkMigrationRequest }> = []
  failWith: Error | undefined
  migrationFailWith: Error | undefined
  resultFactory: ((input: SandboxApplySettingsRequest) => SandboxApplySettingsResult) | undefined
  migrationResultFactory: ((input: SandboxNetworkMigrationRequest) => SandboxNetworkMigrationResult) | undefined

  async migrateNetworkMode(name: string, input: SandboxNetworkMigrationRequest): Promise<SandboxNetworkMigrationResult> {
    this.migrationCalls.push({ name, input })
    if (this.migrationFailWith !== undefined) throw this.migrationFailWith
    return this.migrationResultFactory?.(input) ?? {
      status: 'migrated',
      sandbox: this.sandbox,
      modeBefore: this.sandbox.networkMode,
      modeAfter: input.networkMode,
      appliedChanges: ['networkMode'],
      preservedData: ['/home/agent', '/cache', '/inbox', '/outbox', '/workspace'],
      recreated: ['main-container'],
      sharedMounts: { before: [], after: input.sharedMounts ?? [], refreshed: false },
      sessionsInvalidated: true,
      warnings: [],
      rollbackPerformed: false,
    }
  }

  async inspect(_name: string): Promise<SandboxView | undefined> {
    return this.sandbox
  }

  async applySettings(name: string, input: SandboxApplySettingsRequest): Promise<SandboxApplySettingsResult> {
    this.calls.push({ name, input })
    if (this.failWith !== undefined) throw this.failWith
    return this.resultFactory?.(input) ?? appliedResult(input)
  }
}

async function harness(options: {
  readonly hasActiveAgentWork?: (agentId: string) => Promise<{ readonly active: boolean; readonly detail?: string }>
  readonly resolveSharedMounts?: (input: { readonly agentId: string; readonly sandboxName: string }) => Promise<readonly SandboxSharedMount[]>
  readonly invalidateSessions?: (input: { readonly sandboxName: string; readonly agentId?: string; readonly reason: string }) => Promise<number> | number
  readonly sleep?: (ms: number) => Promise<void>
} = {}) {
  const broker = new FakeBroker()
  const events = new InMemoryEventStore()
  const invalidated: Array<{ readonly sandboxName: string; readonly agentId?: string; readonly reason: string }> = []
  const service = new SandboxSettingsService({
    broker,
    ...(options.hasActiveAgentWork === undefined ? {} : { hasActiveAgentWork: options.hasActiveAgentWork }),
    ...(options.resolveSharedMounts === undefined ? {} : { resolveSharedMounts: options.resolveSharedMounts }),
    invalidateSessions: options.invalidateSessions ?? (input => {
      invalidated.push(input)
      return 1
    }),
    events,
    ids: new SequentialIdGenerator(),
    clock: new SystemClock(),
    sandboxLock: new KeyedAsyncLock(),
    pollIntervalMs: 5,
    ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
  })
  return { broker, events, service, invalidated }
}

describe('SandboxSettingsService', () => {
  it('skips busy agents under busyPolicy=skip without calling the broker', async () => {
    const { broker, events, service } = await harness({
      hasActiveAgentWork: async () => ({ active: true, detail: 'active task task-1' }),
    })
    const result = await service.apply('sbx-a', {
      settings: { resources: { cpus: 2 } },
      busyPolicy: 'skip',
    })
    expect(result).toMatchObject({
      status: 'skipped',
      busy: true,
      reason: 'active task task-1',
      appliedChanges: [],
      recreated: [],
    })
    expect(broker.calls).toEqual([])
    const stored = await events.readAfter(null)
    expect(stored.events.at(-1)?.event).toMatchObject({
      type: 'sandbox.settings_skipped',
      aggregateType: 'sandbox',
      aggregateId: 'sbx-a',
      payload: { sandboxName: 'sbx-a', busy: true, reason: 'active task task-1' },
    })
  })

  it('refreshes shared mounts, applies settings and invalidates stale runtime sessions', async () => {
    const { broker, events, invalidated, service } = await harness({
      hasActiveAgentWork: async () => ({ active: false }),
      resolveSharedMounts: async ({ agentId, sandboxName }) => {
        expect(agentId).toBe('sandbox:sbx-a:dsh')
        expect(sandboxName).toBe('sbx-a')
        return [{ resourceId: 'shr-team', readOnly: true }]
      },
    })
    const result = await service.apply('sbx-a', {
      settings: { image: 'she-opencode:new' },
      refreshSharedMounts: true,
      startAfterApply: true,
    })
    expect(broker.calls).toHaveLength(1)
    expect(broker.calls[0]?.input).toEqual({
      settings: {
        image: 'she-opencode:new',
        sharedMounts: [{ resourceId: 'shr-team', readOnly: true }],
      },
      startAfterApply: true,
    })
    expect(result).toMatchObject({
      status: 'applied',
      sessionsInvalidated: true,
      sharedMounts: {
        refreshed: true,
        after: [{ resourceId: 'shr-team', readOnly: true }],
      },
    })
    expect(invalidated).toEqual([{ sandboxName: 'sbx-a', agentId: 'sandbox:sbx-a:dsh', reason: 'sandbox_settings_applied' }])
    const stored = await events.readAfter(null)
    expect(stored.events.at(-1)?.event).toMatchObject({
      type: 'sandbox.settings_applied',
      payload: { sandboxName: 'sbx-a', refreshedSharedMounts: true, sessionsInvalidated: true },
    })
  })

  it('keys busy probes, shared-mount refresh and session invalidation by canonical runtime Agent ID', async () => {
    const seenBusy: string[] = []
    const seenMounts: string[] = []
    const { broker, invalidated, service } = await harness({
      hasActiveAgentWork: async agentId => {
        seenBusy.push(agentId)
        return { active: false }
      },
      resolveSharedMounts: async ({ agentId }) => {
        seenMounts.push(agentId)
        return [{ resourceId: 'shr-codex', readOnly: true }]
      },
    })
    broker.sandbox = sandboxView({
      name: 'sbx-codex',
      agentId: 'codex-acp',
      agentRuntime: { kind: 'codex', mode: 'http', state: 'running' },
    })
    const result = await service.apply('sbx-codex', {
      settings: {},
      refreshSharedMounts: true,
    })
    expect(result.status).toBe('applied')
    expect(seenBusy).toEqual(['sandbox:sbx-codex:codex'])
    expect(seenMounts).toEqual(['sandbox:sbx-codex:codex'])
    expect(broker.calls[0]?.input.settings.sharedMounts).toEqual([{ resourceId: 'shr-codex', readOnly: true }])
    expect(invalidated).toEqual([{
      sandboxName: 'sbx-codex',
      agentId: 'sandbox:sbx-codex:codex',
      reason: 'sandbox_settings_applied',
    }])
  })

  it('falls back to the legacy agent id only when the sandbox has no runtime kind', async () => {
    const seenBusy: string[] = []
    const { broker, invalidated, service } = await harness({
      hasActiveAgentWork: async agentId => {
        seenBusy.push(agentId)
        return { active: false }
      },
    })
    const legacy = sandboxView({ name: 'sbx-legacy', agentId: 'opencode' })
    delete legacy.agentRuntime
    broker.sandbox = legacy
    const result = await service.apply('sbx-legacy', { settings: {} })
    expect(result.status).toBe('applied')
    expect(seenBusy).toEqual(['opencode'])
    expect(invalidated).toEqual([{ sandboxName: 'sbx-legacy', agentId: 'opencode', reason: 'sandbox_settings_applied' }])
  })

  it('forwards an explicit forceRecreate request and rejects non-boolean values', async () => {
    const { broker, service } = await harness()
    await service.apply('sbx-a', { settings: {}, forceRecreate: true })
    expect(broker.calls[0]?.input).toEqual({
      settings: {},
      startAfterApply: true,
      forceRecreate: true,
    })
    await expect(service.apply('sbx-a', {
      settings: {},
      forceRecreate: 'yes' as never,
    })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('requires explicit confirmation for force and waits for an idle agent when requested', async () => {
    let probes = 0
    const { broker, service } = await harness({
      hasActiveAgentWork: async () => ({ active: ++probes < 2, detail: 'still busy' }),
      sleep: async () => undefined,
    })
    await expect(service.apply('sbx-a', {
      settings: {},
      busyPolicy: 'force',
    })).rejects.toMatchObject({ code: 'invalid_request' })

    const waited = await service.apply('sbx-a', {
      settings: {},
      busyPolicy: 'wait',
      waitTimeoutMs: 50,
    })
    expect(probes).toBe(2)
    expect(broker.calls).toHaveLength(1)
    expect(waited.status).toBe('applied')

    const forced = await service.apply('sbx-a', {
      settings: {},
      busyPolicy: 'force',
      confirmForce: true,
    })
    expect(forced.forced).toBe(true)
  })

  it('forwards same-family modelProxy updates and audits non-secret proxy metadata', async () => {
    const { broker, events, service } = await harness()
    broker.sandbox = sandboxView({ networkMode: 'model-proxy' })
    broker.resultFactory = input => ({
      ...appliedResult(input, broker.sandbox),
      appliedChanges: ['modelProxy'],
      proxy: {
        modeBefore: 'model-proxy',
        modeAfter: 'model-proxy',
        changed: true,
        routeCountBefore: 1,
        routeCountAfter: 2,
        capabilityReissued: true,
        sidecarRecreated: false,
        agentConfigStatus: 'merged',
      },
    })
    const modelProxy = {
      provider: 'openai',
      credentialId: 'openai-main',
      upstreamBaseUrl: 'https://api.openai.com/v1',
      allowedModels: ['gpt-test'],
    }
    const result = await service.apply('sbx-a', { settings: { modelProxy } })
    expect(broker.calls[0]?.input.settings.modelProxy).toEqual(modelProxy)
    expect(result.proxy).toMatchObject({ changed: true, capabilityReissued: true, routeCountAfter: 2 })
    const stored = await events.readAfter(null)
    expect(stored.events.at(-1)?.event).toMatchObject({
      type: 'sandbox.settings_applied',
      payload: {
        sandboxName: 'sbx-a',
        changes: ['modelProxy'],
        proxyChanged: true,
        proxyCapabilityReissued: true,
        proxySidecarRecreated: false,
      },
    })
  })

  it('rejects modelProxy updates for non-proxy network modes without calling the broker', async () => {
    const { broker, service } = await harness()
    await expect(service.apply('sbx-a', {
      settings: {
        modelProxy: {
          provider: 'openai',
          credentialId: 'openai-main',
          upstreamBaseUrl: 'https://api.openai.com/v1',
        },
      },
    })).rejects.toMatchObject({ code: 'invalid_request' })
    expect(broker.calls).toEqual([])

    await expect(service.apply('sbx-a', {
      settings: { modelProxy: 'not-an-object' as never },
    })).rejects.toMatchObject({ code: 'invalid_request' })
    expect(broker.calls).toEqual([])
  })

  it('rejects conflicting mount inputs and audits broker failures', async () => {
    const { broker, events, service } = await harness()
    await expect(service.apply('sbx-a', {
      settings: { sharedMounts: [{ resourceId: 'shr-a', readOnly: true }] },
      refreshSharedMounts: true,
    })).rejects.toMatchObject({ code: 'invalid_request' })

    broker.failWith = new Error('broker exploded')
    await expect(service.apply('sbx-a', { settings: { resources: { cpus: 2 } } }))
      .rejects.toThrow('broker exploded')
    const stored = await events.readAfter(null)
    expect(stored.events.at(-1)?.event).toMatchObject({
      type: 'sandbox.settings_apply_failed',
      aggregateId: 'sbx-a',
      payload: { sandboxName: 'sbx-a', error: 'broker exploded' },
    })
  })
  it('skips network migration for busy agents and audits without calling the broker', async () => {
    const { broker, events, service } = await harness({
      hasActiveAgentWork: async () => ({ active: true, detail: 'active task task-net' }),
    })
    const result = await service.migrate('sbx-a', { networkMode: 'model-proxy' })
    expect(result).toMatchObject({
      status: 'skipped',
      busy: true,
      reason: 'active task task-net',
      modeBefore: 'egress',
      modeAfter: 'model-proxy',
      recreated: [],
    })
    expect(broker.migrationCalls).toEqual([])
    const stored = await events.readAfter(null)
    expect(stored.events.at(-1)?.event).toMatchObject({
      type: 'sandbox.network_migration_skipped',
      aggregateType: 'sandbox',
      aggregateId: 'sbx-a',
      payload: { sandboxName: 'sbx-a', modeBefore: 'egress', modeAfter: 'model-proxy', busy: true },
    })
  })

  it('migrates network families, refreshes mounts, invalidates sessions and audits non-secret proxy metadata', async () => {
    const { broker, events, invalidated, service } = await harness({
      hasActiveAgentWork: async () => ({ active: false }),
      resolveSharedMounts: async () => [{ resourceId: 'shr-net', readOnly: true }],
    })
    broker.sandbox = sandboxView({ networkMode: 'model-proxy' })
    broker.migrationResultFactory = input => ({
      status: 'migrated',
      sandbox: sandboxView({ networkMode: input.networkMode }),
      modeBefore: 'model-proxy',
      modeAfter: input.networkMode,
      appliedChanges: ['networkMode'],
      preservedData: ['/home/agent', '/cache', '/inbox', '/outbox', '/workspace'],
      recreated: ['main-container'],
      sharedMounts: { before: [], after: input.sharedMounts ?? [], refreshed: false },
      proxy: {
        modeBefore: 'model-proxy',
        modeAfter: input.networkMode,
        changed: true,
        routeCountBefore: 1,
        routeCountAfter: 0,
        capabilityReissued: false,
        sidecarRecreated: false,
        agentConfigStatus: 'preserved',
      },
      sessionsInvalidated: true,
      warnings: [],
      rollbackPerformed: false,
    })
    const result = await service.migrate('sbx-a', {
      networkMode: 'egress',
      refreshSharedMounts: true,
    })
    expect(broker.migrationCalls).toHaveLength(1)
    expect(broker.migrationCalls[0]?.input).toEqual({
      networkMode: 'egress',
      sharedMounts: [{ resourceId: 'shr-net', readOnly: true }],
      startAfterMigration: true,
    })
    expect(result).toMatchObject({
      status: 'migrated',
      modeAfter: 'egress',
      sharedMounts: { refreshed: true, after: [{ resourceId: 'shr-net', readOnly: true }] },
    })
    expect(invalidated).toEqual([{ sandboxName: 'sbx-a', agentId: 'sandbox:sbx-a:dsh', reason: 'sandbox_network_migrated' }])
    const stored = await events.readAfter(null)
    expect(stored.events.at(-1)?.event).toMatchObject({
      type: 'sandbox.network_migrated',
      aggregateType: 'sandbox',
      aggregateId: 'sbx-a',
      payload: {
        sandboxName: 'sbx-a',
        modeBefore: 'model-proxy',
        modeAfter: 'egress',
        changes: ['networkMode'],
        capabilityReissued: false,
        sidecarRecreated: false,
        sessionsInvalidated: true,
      },
    })
  })

  it('validates migration targets, modelProxy placement, force confirmation and conflicts', async () => {
    const { broker, service } = await harness()
    await expect(service.migrate('sbx-a', { networkMode: 'egress' }))
      .rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.migrate('sbx-a', {
      networkMode: 'egress',
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com/v1',
      },
    })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.migrate('sbx-a', {
      networkMode: 'model-proxy',
      busyPolicy: 'force',
    })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.migrate('sbx-a', {
      networkMode: 'model-proxy',
      unknownField: true,
    } as never)).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.migrate('sbx-a', {
      networkMode: 'model-proxy',
      refreshSharedMounts: true,
      sharedMounts: [{ resourceId: 'shr-a', readOnly: true }],
    })).rejects.toMatchObject({ code: 'invalid_request' })
    expect(broker.migrationCalls).toEqual([])
  })

  it('audits broker migration failures without masking the original error', async () => {
    const { broker, events, service } = await harness()
    broker.migrationFailWith = new Error('network migration exploded')
    await expect(service.migrate('sbx-a', { networkMode: 'model-proxy' }))
      .rejects.toThrow('network migration exploded')
    const stored = await events.readAfter(null)
    expect(stored.events.at(-1)?.event).toMatchObject({
      type: 'sandbox.network_migration_failed',
      aggregateId: 'sbx-a',
      payload: { sandboxName: 'sbx-a', modeBefore: 'egress', modeAfter: 'model-proxy', error: 'network migration exploded' },
    })
  })

})
