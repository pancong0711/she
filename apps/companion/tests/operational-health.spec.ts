import { describe, expect, it } from 'vitest'

// @ts-expect-error dependency-free companion ESM helper
import { buildOperationalHealth } from '../operational-health.mjs'

function healthy(overrides: Record<string, unknown> = {}) {
  return {
    now: 1_700_000_000_000,
    companion: { version: '0.7.66', supervised: true },
    control: { reachable: true },
    controlHealth: {
      worker: { enabled: true, state: 'running' },
      scheduler: { enabled: true, leader: true },
    },
    broker: { reachable: true },
    modelProxy: { state: 'running', activeCapabilities: 2 },
    credentialCount: 1,
    capabilityCount: 2,
    sandboxes: [{
      name: 'sbx-main', status: 'running',
      modelProxy: { state: 'running' },
    }],
    agents: [{ id: 'a1', enabled: true, health: 'healthy' }],
    tasks: [{ taskId: 'task-1', status: 'running' }],
    connectors: [{ id: 'feishu-owner', enabled: true, reachable: true, ready: true }],
    ...overrides,
  }
}

describe('unified operational health', () => {
  it('reports healthy components with remediation and target routes', () => {
    const report = buildOperationalHealth(healthy())
    expect(report).toMatchObject({
      schema: 1,
      status: 'ok',
      ok: expect.any(Number),
      warn: 0,
      fail: 0,
      components: {
        companion: { version: '0.7.66', supervised: true },
        control: { reachable: true, worker: 'running', schedulerLeader: true },
        broker: { reachable: true },
        modelProxy: { state: 'running', activeCapabilities: 2 },
        credentials: { count: 1 },
        capabilities: { count: 2 },
        sandboxes: { total: 1, running: 1, failed: 0, proxyDegraded: 0 },
        agents: { enabled: 1, unhealthy: 0 },
        tasks: { total: 1, running: 1, attention: 0 },
        connectors: { total: 1, enabled: 1, ready: 1, unreachable: 0 },
      },
    })
    for (const item of report.checks) {
      expect(item.remediation.length).toBeGreaterThan(0)
      if (item.target !== undefined) expect(item.route).toBe(`#/${item.target}`)
    }
  })

  it('fails closed for missing companion/control and warns for broker/proxy drift', () => {
    const report = buildOperationalHealth(healthy({
      control: { reachable: false, error: 'ECONNREFUSED' },
      broker: { reachable: false, error: 'ENOENT' },
      modelProxy: { state: 'error', activeCapabilities: 0, lastError: 'socket missing' },
      credentialCount: 0,
      capabilityCount: 0,
      sandboxes: [{ name: 'sbx-main', status: 'failed', modelProxy: { state: 'unreachable' } }],
      agents: [],
      tasks: [{ taskId: 'task-1', status: 'needs_attention' }],
      connectors: [{ id: 'feishu-owner', enabled: true, reachable: false, ready: false }],
      errors: ['operator API degraded', 'operator API degraded'],
    }))
    expect(report.status).toBe('fail')
    expect(report.checks.find(item => item.id === 'control-plane')).toMatchObject({ status: 'fail', target: 'setup', route: '#/setup' })
    expect(report.checks.find(item => item.id === 'broker')).toMatchObject({ status: 'warn', target: 'sandboxes' })
    expect(report.checks.find(item => item.id === 'model-proxy')).toMatchObject({ status: 'fail', target: 'model-access' })
    expect(report.checks.find(item => item.id === 'sandboxes')).toMatchObject({ status: 'warn' })
    expect(report.checks.find(item => item.id === 'credentials')?.status).toBe('warn')
    expect(report.checks.find(item => item.id === 'connectors')).toMatchObject({ status: 'warn', target: 'gateway' })
    expect(report.errors).toEqual(['operator API degraded'])
  })

  it('adds worker and scheduler remediation checks when disabled', () => {
    const report = buildOperationalHealth(healthy({
      controlHealth: {
        worker: { enabled: false, state: 'disabled' },
        scheduler: { enabled: false, leader: false },
      },
    }))
    expect(report.checks.find(item => item.id === 'worker')).toMatchObject({ status: 'warn', target: 'setup' })
    expect(report.checks.find(item => item.id === 'scheduler')).toMatchObject({ status: 'warn', target: 'setup' })
  })
})
