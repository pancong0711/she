import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import {
  mergeKimiToolsDisabledText,
  mergeMcodeDelegationDisabledText,
} from '../src/index.js'

describe('shared agent config policies', () => {
  it('merges Kimi official [tools] disabled idempotently while preserving user TOML', () => {
    const source = [
      'default_model = "kimi-k2"',
      '',
      '[tools]',
      'enabled = ["Read"]',
      'disabled = ["Bash", "Agent"]',
      '',
      '[providers.she-proxy]',
      'type = "openai"',
      '',
    ].join('\n')
    const merged = mergeKimiToolsDisabledText(source)
    expect(merged).toContain('enabled = ["Read"]')
    expect(merged).toContain('disabled = ["Bash","Agent","AgentSwarm"]')
    expect(merged).toContain('[providers.she-proxy]')
    expect(mergeKimiToolsDisabledText(merged)).toBe(merged)
  })

  it('replaces empty YAML mapping headers while still rejecting non-mapping values', () => {
    const fromEmptyAgents = parseYaml(mergeMcodeDelegationDisabledText('agents:\n')) as Record<string, any>
    expect(fromEmptyAgents.agents.default.features.delegation).toBe(false)
    const fromEmptyDefault = parseYaml(mergeMcodeDelegationDisabledText('agents:\n  default:\n')) as Record<string, any>
    expect(fromEmptyDefault.agents.default.features.delegation).toBe(false)
    expect(() => mergeMcodeDelegationDisabledText('agents: [bad]\n')).toThrow('must be a YAML mapping')
  })

  it('merges MCode delegation policy idempotently while preserving user YAML', () => {
    const source = [
      '# user config',
      'defaultModel: custom_provider:she-model-proxy/mock-model',
      'custom_provider:',
      '  she-model-proxy:',
      '    options:',
      '      apiKey: "${SHE_MODEL_PROXY_API_KEY}"',
      '',
    ].join('\n')
    const once = mergeMcodeDelegationDisabledText(source)
    const parsed = parseYaml(once) as Record<string, any>
    expect(parsed.defaultModel).toBe('custom_provider:she-model-proxy/mock-model')
    expect(parsed.custom_provider['she-model-proxy'].options.apiKey).toBe('${SHE_MODEL_PROXY_API_KEY}')
    expect(parsed.agents.default.features.delegation).toBe(false)
    expect(once).toContain('# user config')
    expect(mergeMcodeDelegationDisabledText(once)).toBe(once)
  })
})
