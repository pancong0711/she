import { describe, expect, it } from 'vitest'
import { buildOperationalReadiness, type OperationalReadinessInput } from '../src/readiness'

function healthy(overrides: Partial<OperationalReadinessInput> = {}): OperationalReadinessInput {
  return {
    companionOnline: true,
    controlOnline: true,
    brokerOnline: true,
    modelProxy: {
      enabled: true,
      state: 'running',
      activeCapabilities: 2,
      updatedAt: 1,
    },
    credentialCount: 1,
    capabilityCount: 2,
    sandboxes: [{
      name: 'sbx-main', role: 'worker', agentId: 'opencode', status: 'running',
      modelProxy: { endpoint: 'http://proxy/v1', sidecarName: 'sidecar', state: 'running' },
    }],
    agents: [{
      id: 'sandbox:sbx-main:opencode', displayName: 'OpenCode', kind: 'opencode', adapterId: 'opencode',
      runtime: 'sandbox', health: 'healthy', enabled: true, capabilities: ['agent.prompt'],
    }],
    tasks: [{
      taskId: 'task-1', seq: 1, status: 'running', excerpt: 'test', request: 'test',
      createdAt: 1, updatedAt: 1,
    } as never],
    ...overrides,
  }
}

describe('operational readiness', () => {
  it('reports healthy local operation', () => {
    const report = buildOperationalReadiness(healthy())
    expect(report.status).toBe('ok')
    expect(report.fail).toBe(0)
  })

  it('fails when companion/control plane are unavailable', () => {
    const report = buildOperationalReadiness(healthy({ companionOnline: false, controlOnline: false }))
    expect(report.status).toBe('fail')
    expect(report.checks.filter(check => check.status === 'fail').map(check => check.id)).toEqual(['companion', 'control-plane'])
  })

  it('warns for missing credentials, degraded proxies and failed tasks', () => {
    const report = buildOperationalReadiness(healthy({
      modelProxy: { enabled: true, state: 'error', activeCapabilities: 0, lastError: 'boom', updatedAt: 1 },
      credentialCount: 0,
      capabilityCount: 0,
      sandboxes: [{
        name: 'sbx-main', role: 'worker', agentId: 'opencode', status: 'failed',
        modelProxy: { endpoint: 'http://proxy/v1', sidecarName: 'sidecar', state: 'unreachable' },
      }],
      tasks: [{ taskId: 'task-1', seq: 1, status: 'failed', excerpt: 'failed', request: 'failed', createdAt: 1, updatedAt: 1 } as never],
    }))
    expect(report.status).toBe('fail')
    expect(report.checks.find(check => check.id === 'credentials')?.status).toBe('warn')
    expect(report.checks.find(check => check.id === 'sandboxes')?.status).toBe('warn')
    expect(report.checks.find(check => check.id === 'tasks')?.status).toBe('warn')
  })
})
