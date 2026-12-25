import { describe, expect, it } from 'vitest'
import type { SandboxView } from '@she/protocol'
import type { SandboxAgentRecipe } from '../src/api/broker'
import {
  sandboxRecreateBuildBaseImage,
  sandboxRecreateImageCandidates,
  sandboxRecreateImageTag,
  sandboxRecipeForRecreate,
} from '../src/sandbox-recreate'

function recipe(id: string, overrides: Partial<SandboxAgentRecipe> = {}): SandboxAgentRecipe {
  return {
    schema: 1,
    id,
    label: id,
    description: id,
    packageName: `pkg-${id}`,
    version: '2.16.1',
    binary: id,
    image: `she-${id}-worker:0.1.0`,
    networkMode: 'egress',
    requirements: [],
    notes: [],
    runtimeStatus: 'chat-routable',
    capabilities: { chatRoutable: true, modelDiscovery: true, sessionResume: true },
    knownVersions: ['2.16.1'],
    install: { command: ['true'], cwd: '/workspace', timeoutMs: 1_000 },
    verify: { command: ['true'], cwd: '/workspace', timeoutMs: 1_000 },
    bootstrap: { command: ['sh', '-lc', 'install'], cwd: '/workspace', timeoutMs: 1_000 },
    smoke: { command: ['true'], cwd: '/workspace', timeoutMs: 1_000 },
    modelProxySupport: { mode: 'managed-config', detail: 'ok' },
    imageBuildNetwork: ['npm registry'],
    imageBuildMode: 'runtime-worker',
    imageBuildBaseImage: 'node:24-bookworm',
    runtime: { kind: 'codex', mode: 'http', containerPort: 4107, command: ['start'] },
    ...overrides,
  }
}

function sandbox(overrides: Partial<SandboxView> = {}): SandboxView {
  return {
    name: 'sbx-codex',
    role: 'worker',
    agentId: 'codex-acp',
    status: 'stopped',
    networkMode: 'egress',
    image: 'she-agent-codex-acp:2.16.1',
    ...overrides,
  }
}

describe('sandbox recreate image helpers', () => {
  it('resolves a sandbox recipe by metadata id, image metadata or runtime kind', () => {
    const recipes = [recipe('codex-acp'), recipe('dsh-acp', { runtime: { kind: 'dsh', command: ['start'] } })]
    expect(sandboxRecipeForRecreate(recipes, sandbox())?.id).toBe('codex-acp')
    expect(sandboxRecipeForRecreate(recipes, sandbox({
      agentId: 'legacy-id',
      agentImage: { agentId: 'dsh-acp' },
    }))?.id).toBe('dsh-acp')
    expect(sandboxRecipeForRecreate(recipes, sandbox({
      agentId: 'legacy-id',
      agentRuntime: { kind: 'dsh', mode: 'http', state: 'stopped' },
    }))?.id).toBe('dsh-acp')
  })

  it('uses the reviewed tag and base-image conventions', () => {
    const codex = recipe('codex-acp')
    expect(sandboxRecreateImageTag(codex, '2.16.1+local')).toBe('she-agent-codex-acp:2.16.1-local')
    expect(sandboxRecreateBuildBaseImage(codex)).toBe('node:24-bookworm')
    expect(sandboxRecreateBuildBaseImage(recipe('opencode', {
      imageBuildMode: 'package',
      image: 'node:24-bookworm',
      imageBuildBaseImage: undefined,
    }))).toBe('node:24-bookworm')
  })

  it('lists current, recipe, built and local SHE images while hiding unrelated local images', () => {
    const codex = recipe('codex-acp')
    const candidates = sandboxRecreateImageCandidates({
      sandbox: sandbox({ agentImage: { imageId: `sha256:${'a'.repeat(64)}`, agentVersion: '2.16.1' } }),
      recipe: codex,
      localImages: [
        'node:24-bookworm',
        'postgres:16',
        'she-agent-codex-acp:2.16.1-old',
        'she-model-proxy-sidecar:test',
      ],
      extraImages: ['she-agent-codex-acp:2.16.1-new'],
    })
    expect(candidates).toEqual([
      'she-agent-codex-acp:2.16.1',
      'she-codex-acp-worker:0.1.0',
      'she-agent-codex-acp:2.16.1-old',
      'she-model-proxy-sidecar:test',
      'she-agent-codex-acp:2.16.1-new',
    ])
  })
})
