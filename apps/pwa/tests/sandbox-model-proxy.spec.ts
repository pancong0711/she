import { describe, expect, it } from 'vitest'
import {
  buildConvertModelProxySpec,
  buildCreateModelProxySpec,
  ensureOpenCodeSessionHeader,
} from '../src/sandbox-model-proxy.js'
import type { HostCredentialMetadata } from '../src/api/companion.js'
import { MODEL_PROXY_CREDENTIAL_PRESETS, upstreamPresetForProvider } from '../src/model-proxy-presets.js'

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
    // 0 means unlimited and must not persist a quota on the spec/route.
    expect(convert.maxRequests).toBeUndefined()
    expect(convert.routes?.[0]?.maxRequests).toBeUndefined()
  })

  it('propagates apiProtocols/authMode into route specs and enforces recipe compatibility', () => {
    const anthropic = credential('anthropic-main', {
      provider: 'anthropic',
      modelRoute: {
        baseUrl: 'https://api.anthropic.com',
        apiProtocols: ['anthropic-messages'],
        authMode: 'x-api-key',
        models: [{ id: 'claude-sonnet' }],
        allowedModels: ['claude-sonnet'],
      },
    })
    const create = buildCreateModelProxySpec({
      credentials: [anthropic],
      legacyCredentialId: '',
      hostCredentials: [anthropic],
      maxRequests: 0,
      maxTotalTokens: 0,
      maxEstimatedCostUsd: 0,
      autoConfigureAgent: true,
      compatibility: { agentId: 'claude-code-acp', protocols: ['anthropic-messages'], maxRoutes: 1 },
    })
    expect(create).toMatchObject({
      apiProtocols: ['anthropic-messages'],
      authMode: 'x-api-key',
      routes: [{ id: 'anthropic-main', apiProtocols: ['anthropic-messages'], authMode: 'x-api-key' }],
    })

    const openai = credential('openai-main', {
      modelRoute: {
        baseUrl: 'https://api.openai.com/v1',
        apiProtocols: ['openai-chat'],
        models: [{ id: 'gpt-a' }],
        allowedModels: ['gpt-a'],
      },
    })
    expect(() => buildCreateModelProxySpec({
      credentials: [openai],
      legacyCredentialId: '',
      hostCredentials: [openai],
      maxRequests: 0,
      maxTotalTokens: 0,
      maxEstimatedCostUsd: 0,
      autoConfigureAgent: true,
      compatibility: { agentId: 'claude-code-acp', protocols: ['anthropic-messages'], maxRoutes: 1 },
    })).toThrow(/Anthropic Messages/)
    const anthropic2 = credential('anthropic-second', {
      provider: 'anthropic',
      modelRoute: {
        baseUrl: 'https://api.anthropic.com',
        apiProtocols: ['anthropic-messages'],
        authMode: 'x-api-key',
        models: [{ id: 'claude-opus' }],
        allowedModels: ['claude-opus'],
      },
    })
    expect(() => buildCreateModelProxySpec({
      credentials: [anthropic, anthropic2],
      legacyCredentialId: '',
      hostCredentials: [anthropic, anthropic2],
      maxRequests: 0,
      maxTotalTokens: 0,
      maxEstimatedCostUsd: 0,
      autoConfigureAgent: true,
      compatibility: { agentId: 'claude-code-acp', protocols: ['anthropic-messages'], maxRoutes: 1 },
    })).toThrow(/最多支持 1 条 Provider Route/)
    const legacy = credential('legacy-openai', {
      modelRoute: { baseUrl: 'https://api.openai.com/v1', models: [{ id: 'gpt-a' }], allowedModels: ['gpt-a'] },
    })
    expect(() => buildCreateModelProxySpec({
      credentials: [legacy],
      legacyCredentialId: '',
      hostCredentials: [legacy],
      maxRequests: 0,
      maxTotalTokens: 0,
      maxEstimatedCostUsd: 0,
      autoConfigureAgent: true,
      compatibility: { agentId: 'claude-code-acp', protocols: ['anthropic-messages'], maxRoutes: 1 },
    })).not.toThrow()
  })

  it('allows Codex to use Chat-only routes through host proxy adaptation', () => {
    const aliyun = credential('aliyun-main', {
      provider: 'aliyun',
      modelRoute: {
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiProtocols: ['openai-chat'],
        models: [{ id: 'qwen4-max' }, { id: 'MiniMax/minimax-m4' }],
        allowedModels: ['qwen4-max', 'MiniMax/minimax-m4'],
      },
    })
    expect(() => buildCreateModelProxySpec({
      credentials: [aliyun],
      legacyCredentialId: '',
      hostCredentials: [aliyun],
      maxRequests: 0,
      maxTotalTokens: 0,
      maxEstimatedCostUsd: 0,
      autoConfigureAgent: true,
      compatibility: { agentId: 'codex-acp', protocols: ['openai-responses'], maxRoutes: 1 },
    })).not.toThrow()

    const anthropic = credential('anthropic-main', {
      provider: 'anthropic',
      modelRoute: {
        baseUrl: 'https://api.anthropic.com',
        apiProtocols: ['anthropic-messages'],
        models: [{ id: 'claude-sonnet' }],
        allowedModels: ['claude-sonnet'],
      },
    })
    expect(() => buildCreateModelProxySpec({
      credentials: [anthropic],
      legacyCredentialId: '',
      hostCredentials: [anthropic],
      maxRequests: 0,
      maxTotalTokens: 0,
      maxEstimatedCostUsd: 0,
      autoConfigureAgent: true,
      compatibility: { agentId: 'codex-acp', protocols: ['openai-responses'], maxRoutes: 1 },
    })).toThrow(/OpenAI Responses/)
  })

  it('maps explicit Anthropic and Z.AI aliases without misclassifying zhipu OpenAI routes', () => {
    expect(upstreamPresetForProvider('anthropic')?.id).toBe('anthropic')
    expect(upstreamPresetForProvider('qianwen')?.id).toBe('qianwen-anthropic')
    expect(upstreamPresetForProvider('qianwen-anthropic')?.id).toBe('qianwen-anthropic')
    expect(upstreamPresetForProvider('zai-anthropic')?.id).toBe('zai-anthropic')
    expect(upstreamPresetForProvider('glm-anthropic')?.id).toBe('zhipu-anthropic')
    expect(upstreamPresetForProvider('zhipu')?.id).toBe('zhipu')
    expect(MODEL_PROXY_CREDENTIAL_PRESETS.anthropic).toBe('anthropic')
    expect(MODEL_PROXY_CREDENTIAL_PRESETS.qianwen).toBe('qianwen-anthropic')
  })
})
