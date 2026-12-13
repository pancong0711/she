import { describe, expect, it } from 'vitest'
import type { SandboxView } from '@she/protocol'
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
  it('marks dsh-web as direct-entry/executor but not a coordinator', () => {
    const profile = deriveSandboxAgentCapabilityProfile({
      kind: 'dsh',
      sandbox: sandbox('http', '/api/v1/system/status', 4096),
      teamToolsEnabled: true,
      healthy: true,
    })
    expect(profile).toMatchObject({
      canExecute: true,
      canBeEntry: true,
      canCoordinate: false,
      teamTools: 'none',
    })
    expect(profile.reason).toContain('dsh-web-service')
  })

  it('marks dsh ACP sidecar as coordinator-capable when host tools are wired', () => {
    const host = sandbox('http', '/v1/health', 4103)
    expect(isDshSidecarRuntime(host)).toBe(true)
    const profile = deriveSandboxAgentCapabilityProfile({
      kind: 'dsh',
      sandbox: host,
      teamToolsEnabled: true,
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

  it('turns host OpenCode into a coordinator only when Team tools are configured', () => {
    expect(deriveHostAgentCapabilityProfile({ kind: 'opencode', healthy: true, teamToolsEnabled: false }).teamTools).toBe('none')
    expect(deriveHostAgentCapabilityProfile({ kind: 'opencode', healthy: true, teamToolsEnabled: true })).toMatchObject({
      canExecute: true,
      canBeEntry: true,
      canCoordinate: true,
      teamTools: 'full',
    })
  })
})
