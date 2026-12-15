import { describe, expect, it } from 'vitest'
import {
  isDshAcpAgent,
  normalizeDshAgentPreset,
  resolveNewSessionAgentPreset,
} from '../src/agent-preset.js'

describe('dsh agent preset helpers', () => {
  it('normalizes only standard/minimal and resolves the documented priority', () => {
    expect(normalizeDshAgentPreset(' STANDARD ')).toBe('standard')
    expect(normalizeDshAgentPreset('minimal')).toBe('minimal')
    expect(normalizeDshAgentPreset('turbo')).toBeUndefined()
    expect(resolveNewSessionAgentPreset({
      explicit: 'standard', connector: 'minimal', agent: 'standard',
    })).toBe('standard')
    expect(resolveNewSessionAgentPreset({
      connector: 'minimal', agent: 'standard',
    })).toBe('minimal')
    expect(resolveNewSessionAgentPreset({ agent: 'minimal' })).toBe('minimal')
    expect(resolveNewSessionAgentPreset({})).toBeUndefined()
  })

  it('recognizes only long-lived dsh ACP agents', () => {
    expect(isDshAcpAgent({ kind: 'dsh', capabilities: ['agent.prompt', 'agent.session.resume'] })).toBe(true)
    expect(isDshAcpAgent({ kind: 'dsh', capabilities: ['agent.prompt'] })).toBe(false)
    expect(isDshAcpAgent({ kind: 'opencode', capabilities: ['agent.session.resume'] })).toBe(false)
  })
})
