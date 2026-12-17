import { describe, expect, it } from 'vitest'
import {
  buildConvertModelProxySpec,
  buildCreateModelProxySpec,
  ensureOpenCodeSessionHeader,
} from '../src/sandbox-model-proxy.js'
import type { HostCredentialMetadata } from '../src/api/companion.js'

function credential(id: string, overrides: Partial<HostCredentialMetadata> = {}): HostCredentialMetadata {
  return {
    id,
    provider: 'openai',
    backend: 'file',
    modelRoute: {
      baseUrl: 'https://api.openai.com/v1',
      models: [{ id: 'gpt-a', name: 'A' }],
      allowedModels: ['gpt-a'],
    },
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

describe('sandbox model-proxy helpers', () => {
  it('adds a reusable OpenCode session header without duplicating an existing one', () => {
    const first = ensureOpenCodeSessionHeader([{ name: '', value: '' }], () => 'session-1')
    expect(first).toEqual([{ name: 'x-opencode-session', value: 'session-1' }])
    expect(ensureOpenCodeSessionHeader(first, () => 'session-2')).toEqual(first)
  })

  it('builds multi-route create and convert specs from the selected credentials', () => {
    const credentialA = credential('openai-main')
    const credentialB = credential('openrouter-main', {
      provider: 'openrouter',
      modelRoute: { baseUrl: 'https://openrouter.ai/api/v1', allowedModels: ['route-model'] },
    })
    const create = buildCreateModelProxySpec({
      credentials: [credentialA, credentialB],
      legacyCredentialId: '',
      hostCredentials: [credentialA, credentialB],
      maxRequests: 100,
      maxTotalTokens: 0,
      maxEstimatedCostUsd: 0,
      autoConfigureAgent: true,
    })
    expect(create).toMatchObject({
      provider: 'openai',
      credentialId: 'openai-main',
      defaultRouteId: 'openai-main',
      defaultModelId: 'gpt-a',
      autoConfigureAgent: true,
      routes: [
        { id: 'openai-main', upstreamBaseUrl: 'https://api.openai.com/v1', allowedModels: ['gpt-a'], maxRequests: 100 },
        { id: 'openrouter-main', upstreamBaseUrl: 'https://openrouter.ai/api/v1', allowedModels: ['route-model'], maxRequests: 100 },
      ],
    })
    const convert = buildConvertModelProxySpec({
      credentials: [],
      legacyCredentialId: 'openai-main',
      hostCredentials: [credentialA],
      upstream: 'https://fallback.example/v1',
      models: 'fallback-model',
      maxRequests: 0,
      maxTotalTokens: 0,
      maxEstimatedCostUsd: 0,
      autoConfigureAgent: false,
    })
    expect(convert.routes?.[0]).toMatchObject({
      id: 'openai-main',
      upstreamBaseUrl: 'https://api.openai.com/v1',
      allowedModels: ['gpt-a'],
    })
  })
})
