import { describe, expect, it } from 'vitest'
import { hasEffectiveCoordinatorCapability, type SandboxView } from '@she/protocol'
import {
  deriveHostAgentCapabilityProfile,
  deriveSandboxAgentCapabilityProfile,
  isDshSidecarRuntime,
} from '../src/agent-runtime/agent-capability-profile.js'

function sandbox(mode: 'http' | 'command', healthPath?: string, containerPort?: number): SandboxView {
  return {
    name: 'sbx',
    agentRuntime: {
      kind: 'dsh',
      mode,
      ...(healthPath === undefined ? {} : { healthPath }),
      ...(containerPort === undefined ? {} : { containerPort }),
    },
  } as unknown as SandboxView
}

describe('agent capability profile', () => {
  it('marks the legacy dsh command runtime as executor-only and not a coordinator', () => {
    const profile = deriveSandboxAgentCapabilityProfile({
      kind: 'dsh',
      sandbox: sandbox('command'),
      teamToolsEnabled: true,
      healthy: true,
    })
    expect(profile).toMatchObject({
      canExecute: true,
      canBeEntry: false,
      canCoordinate: false,
      teamTools: 'none',
      // Safe default: no explicit policy means worker-only intent.
      teamToolsPolicy: 'worker',
    })
    expect(hasEffectiveCoordinatorCapability(profile)).toBe(false)
    expect(profile.reason).toContain('dsh headless command runtime')
  })

  it('marks dsh ACP sidecar as coordinator-capable when host tools are wired', () => {
    const host = sandbox('http', '/v1/health', 4103)
    expect(isDshSidecarRuntime(host)).toBe(true)
    const profile = deriveSandboxAgentCapabilityProfile({
      kind: 'dsh',
      sandbox: host,
      teamToolsEnabled: true,
      teamToolsPolicy: 'coordinator',
      healthy: true,
    })
    expect(profile).toMatchObject({
      canExecute: true,
      canBeEntry: true,
      canCoordinate: true,
      teamTools: 'full',
    })
  })

  it('does not allow one-shot command runtimes to be conversation entries', () => {
    const profile = deriveSandboxAgentCapabilityProfile({
      kind: 'dsh',
      sandbox: sandbox('command'),
      teamToolsEnabled: false,
      healthy: true,
    })
    expect(profile.canExecute).toBe(true)
    expect(profile.canBeEntry).toBe(false)
    expect(profile.canCoordinate).toBe(false)
  })

  it('treats Kimi, MCode, Claude Code and Codex sidecars as host-mediated Team MCP capable', () => {
    for (const kind of ['kimi', 'mcode', 'claude-code', 'codex']) {
      const port = kind === 'kimi' ? 4104 : kind === 'mcode' ? 4105 : kind === 'claude-code' ? 4106 : 4107
      const host = {
        name: `sbx-${kind}`,
        agentRuntime: {
          kind,
          mode: 'http',
          healthPath: '/v1/health',
          containerPort: port,
        },
      } as unknown as SandboxView
      const profile = deriveSandboxAgentCapabilityProfile({
        kind,
        sandbox: host,
        teamToolsEnabled: true,
        teamToolsPolicy: 'coordinator',
        healthy: true,
      })
      expect(profile).toMatchObject({
        canExecute: true,
        canBeEntry: true,
        canCoordinate: true,
        teamTools: 'full',
      })
    }
  })

  it('turns host OpenCode into a coordinator only when Team tools are configured', () => {
    expect(deriveHostAgentCapabilityProfile({ kind: 'opencode', healthy: true, teamToolsEnabled: false }).teamTools).toBe('none')
    expect(deriveHostAgentCapabilityProfile({ kind: 'opencode', healthy: true, teamToolsEnabled: true })).toMatchObject({
      canExecute: true,
      canBeEntry: true,
      canCoordinate: true,
      teamTools: 'full',
    })
  })

  it('keeps worker-policy Team tools coordinator-only without granting coordination', () => {
    const profile = deriveSandboxAgentCapabilityProfile({
      kind: 'dsh',
      sandbox: sandbox('http', '/v1/health', 4103),
      teamToolsEnabled: true,
      teamToolsPolicy: 'worker',
      healthy: true,
    })
    expect(profile).toMatchObject({
      canExecute: true,
      canBeEntry: true,
      canCoordinate: false,
      teamTools: 'readonly',
      teamToolsPolicy: 'worker',
    })
    expect(profile.reason).toContain('reply to its coordinator')
  })

  it('honors an explicit none policy even when the runtime supports Team MCP', () => {
    const profile = deriveSandboxAgentCapabilityProfile({
      kind: 'opencode',
      sandbox: { ...sandbox('http', '/api/info', 4096), agentRuntime: { kind: 'opencode', mode: 'http', containerPort: 4096, healthPath: '/api/info', teamToolsPolicy: 'none' } } as unknown as SandboxView,
      teamToolsEnabled: true,
      teamToolsPolicy: 'none',
      healthy: true,
    })
    expect(profile).toMatchObject({ canCoordinate: false, teamTools: 'none', teamToolsPolicy: 'none' })
  })
})
