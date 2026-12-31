import { describe, expect, it } from 'vitest'
import type { SandboxAgentRecipe } from '../src/api/broker'
import {
  PRIMARY_AGENT_RECIPE_IDS,
  agentRecipeDisplayName,
  splitAgentRecipes,
} from '../src/agent-recipe-picker'

function recipe(id: string, label = id): SandboxAgentRecipe {
  return {
    schema: 1,
    id,
    label,
    description: label,
    packageName: `pkg-${id}`,
    version: '1.0.0',
    binary: id,
    image: `she-${id}-worker:0.1.0`,
    networkMode: 'egress',
    requirements: [],
    notes: [],
    runtimeStatus: 'chat-routable',
    capabilities: { chatRoutable: true, modelDiscovery: true, sessionResume: true },
    knownVersions: ['1.0.0'],
    install: { command: ['true'], cwd: '/workspace', timeoutMs: 1_000 },
    verify: { command: ['true'], cwd: '/workspace', timeoutMs: 1_000 },
    bootstrap: { command: ['sh', '-lc', 'install'], cwd: '/workspace', timeoutMs: 1_000 },
    smoke: { command: ['true'], cwd: '/workspace', timeoutMs: 1_000 },
    modelProxySupport: { mode: 'managed-config', detail: 'ok' },
    imageBuildNetwork: ['npm registry'],
    imageBuildMode: 'runtime-worker',
    runtime: { kind: 'dsh', mode: 'http', containerPort: 4103, command: ['start'] },
  }
}

describe('agent recipe picker grouping', () => {
  it('keeps exactly four curated agent images as direct choices', () => {
    expect([...PRIMARY_AGENT_RECIPE_IDS]).toEqual([
      'opencode',
      'dsh-acp-minimal',
      'dsh-acp',
      'codex-acp',
    ])
  })

  it('splits primary recipes in the requested order and hides the rest in the overflow menu', () => {
    const catalog = [
      recipe('codex-acp'),
      recipe('opencode'),
      recipe('qwen-code-0'),
      recipe('dsh-acp'),
      recipe('hermes'),
      recipe('dsh-acp-minimal'),
      recipe('codex-acp'),
    ]
    const groups = splitAgentRecipes(catalog)
    expect(groups.primary.map(item => item.displayName)).toEqual([
      'opencode',
      'dsh-minimal',
      'dsh-standard',
      'codex',
    ])
    expect(groups.secondary.map(item => item.id)).toEqual(['qwen-code-0', 'hermes'])
    expect(agentRecipeDisplayName(groups.primary[2]!.recipe)).toBe('dsh-standard')
  })

  it('keeps secondary recipes accessible when the catalog omits some primary recipes', () => {
    const groups = splitAgentRecipes([recipe('opencode'), recipe('hermes')])
    expect(groups.primary.map(item => item.recipe.id)).toEqual(['opencode'])
    expect(groups.secondary.map(item => item.id)).toEqual(['hermes'])
  })
})
