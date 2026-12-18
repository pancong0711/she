import { describe, expect, it } from 'vitest'
import {
  buildTeamAgentSandboxSpec,
  curatedTeamAgentRecipes,
  defaultTeamAgentCapability,
  planTeamAgentImage,
  teamAgentSandboxName,
} from '../src/team-agent'
import type { SandboxAgentRecipe } from '../src/api/broker'

function recipe(id: string, overrides: Partial<SandboxAgentRecipe> = {}): SandboxAgentRecipe {
  return {
    schema: 1,
    id,
    label: id,
    description: id,
    packageName: `pkg-${id}`,
    version: '1.2.3',
    binary: id,
    image: `she-${id}-worker:0.1.0`,
    networkMode: 'egress',
    requirements: [],
    notes: [],
    runtimeStatus: 'chat-routable',
    capabilities: { chatRoutable: true, modelDiscovery: true, sessionResume: true },
    knownVersions: ['1.2.3'],
    install: { command: ['true'], cwd: '/workspace', timeoutMs: 1_000 },
    verify: { command: ['true'], cwd: '/workspace', timeoutMs: 1_000 },
    bootstrap: { command: ['sh', '-lc', 'install'], cwd: '/workspace', timeoutMs: 1_000 },
    smoke: { command: ['true'], cwd: '/workspace', timeoutMs: 1_000 },
    modelProxySupport: { mode: 'managed-config', detail: 'ok' },
    imageBuildNetwork: ['npm registry'],
    imageBuildMode: 'runtime-worker',
    runtime: { kind: 'dsh', mode: 'http', containerPort: 4103, healthPath: '/v1/health', command: ['start'] },
    ...overrides,
  }
}

describe('team agent helpers', () => {
  it('keeps only curated chat-routable recipes in stable order', () => {
    const catalog = [
      recipe('zcode', { runtimeStatus: 'bridge-only' }),
      recipe('opencode', { imageBuildMode: 'package', image: 'node:24-bookworm' }),
      recipe('dsh-acp-minimal'),
      recipe('hermes'),
      recipe('kimi-acp-no-subagent'),
      recipe('codex-acp'),
    ]
    expect(curatedTeamAgentRecipes(catalog).map(item => item.id)).toEqual([
      'dsh-acp-minimal',
      'kimi-acp-no-subagent',
      'codex-acp',
      'opencode',
    ])
  })

  it('defaults the first agent to coordinator-capable and later agents to worker-only', () => {
    expect(defaultTeamAgentCapability(true)).toBe('coordinator')
    expect(defaultTeamAgentCapability(false)).toBe('worker')
  })

  it('plans preinstalled builds for runtime-worker and model-proxy agents', () => {
    const worker = recipe('dsh-acp-minimal')
    expect(planTeamAgentImage(worker, '1.2.3', [], false)).toEqual({
      preinstalled: true,
      image: 'she-agent-dsh-acp-minimal:1.2.3',
      build: { tag: 'she-agent-dsh-acp-minimal:1.2.3', baseImage: 'node:24-bookworm' },
    })
    expect(planTeamAgentImage(worker, '1.2.3', ['she-dsh-acp-minimal-worker:0.1.0'], false)).toEqual({
      preinstalled: true,
      image: 'she-dsh-acp-minimal-worker:0.1.0',
    })
    const openCode = recipe('opencode', { imageBuildMode: 'package', image: 'node:24-bookworm' })
    expect(planTeamAgentImage(openCode, '2.4.2', [], false)).toEqual({
      preinstalled: false,
      image: 'node:24-bookworm',
    })
    expect(planTeamAgentImage(openCode, '2.4.2', [], true)).toMatchObject({
      preinstalled: true,
      image: 'she-agent-opencode:2.4.2',
    })
  })

  it('builds a labeled team sandbox spec with explicit team tools policy', () => {
    const recipeValue = recipe('dsh-acp-minimal')
    const spec = buildTeamAgentSandboxSpec({
      groupId: 'team-a',
      sandboxName: teamAgentSandboxName('AbC123xy'),
      recipe: recipeValue,
      image: 'she-agent-dsh-acp-minimal:1.2.3',
      preinstalled: true,
      networkMode: 'model-proxy',
      teamToolsPolicy: 'coordinator',
      modelProxy: {
        provider: 'deepseek',
        credentialId: 'deepseek-main',
        upstreamBaseUrl: 'https://api.deepseek.com/v1',
        autoConfigureAgent: true,
      },
    })
    expect(spec).toMatchObject({
      name: 'sbx-team-abc123xy',
      role: 'utility',
      agentId: 'dsh-acp-minimal',
      networkMode: 'model-proxy',
      command: ['start'],
      labels: {
        'she.recipe.id': 'dsh-acp-minimal',
        'she.team.groupId': 'team-a',
        'she.team.managed': 'true',
      },
      agentRuntime: {
        kind: 'dsh',
        mode: 'http',
        containerPort: 4103,
        healthPath: '/v1/health',
        teamToolsPolicy: 'coordinator',
      },
    })
  })
})
