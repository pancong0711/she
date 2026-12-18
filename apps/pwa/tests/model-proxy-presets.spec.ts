import { describe, expect, it } from 'vitest'
import {
  MODEL_PROXY_INTERFACE_OPTIONS,
  interfaceTypeForProtocols,
  modelProxyInterfaceOption,
  resolveInterfaceTypeSelection,
  resolveModelRouteProtocolMetadata,
  resolveProtocolSelectionUpdate,
  upstreamPresetById,
  upstreamPresetForUrl,
  upstreamPresetOptionsForInterface,
  upstreamPresetSupportsProtocol,
} from '../src/model-proxy-presets.js'
import { modelCatalogRefreshHint, modelCatalogRefreshStrategy } from '../src/model-proxy-protocols.js'

describe('Model Access interface and preset helpers', () => {
  it('maps each primary interface to its protocol and default auth mode', () => {
    expect(MODEL_PROXY_INTERFACE_OPTIONS.map(option => option.id)).toEqual([
      'openai-chat',
      'openai-responses',
      'anthropic-messages',
    ])
    expect(modelProxyInterfaceOption('openai-chat')).toMatchObject({
      protocol: 'openai-chat',
      defaultAuthMode: 'bearer',
    })
    expect(modelProxyInterfaceOption('openai-responses')).toMatchObject({
      protocol: 'openai-responses',
      defaultAuthMode: 'bearer',
    })
    expect(modelProxyInterfaceOption('anthropic-messages')).toMatchObject({
      protocol: 'anthropic-messages',
      defaultAuthMode: 'x-api-key',
    })
  })

  it('filters Base URL presets by interface type while always keeping custom', () => {
    const chatIds = upstreamPresetOptionsForInterface('openai-chat').map(option => option.id)
    expect(chatIds).toContain('opencode-go')
    expect(chatIds).toContain('openai')
    expect(chatIds).toContain('zhipu')
    expect(chatIds).toContain('custom')
    expect(chatIds).not.toContain('anthropic')
    expect(chatIds).not.toContain('zai-anthropic')

    const responsesIds = upstreamPresetOptionsForInterface('openai-responses').map(option => option.id)
    expect(responsesIds).toEqual(['openai', 'custom'])

    const anthropicIds = upstreamPresetOptionsForInterface('anthropic-messages').map(option => option.id)
    expect(anthropicIds).toContain('anthropic')
    expect(anthropicIds).toContain('zhipu-anthropic')
    expect(anthropicIds).toContain('zai-anthropic')
    expect(anthropicIds).toContain('custom')
    expect(anthropicIds).not.toContain('openai')
    expect(anthropicIds).not.toContain('opencode-go')
  })

  it('keeps an existing selected preset visible even when it no longer matches the interface', () => {
    expect(upstreamPresetOptionsForInterface('anthropic-messages', 'openai').map(option => option.id))
      .toContain('openai')
  })

  it('backfills missing protocol/auth metadata from the URL-matched preset only', () => {
    const anthropicPreset = upstreamPresetForUrl('https://api.anthropic.com/')
    const backfilled = resolveModelRouteProtocolMetadata(
      { apiProtocols: undefined, authMode: undefined },
      anthropicPreset,
    )
    expect(backfilled).toEqual({
      apiProtocols: ['anthropic-messages'],
      authMode: 'x-api-key',
    })

    const glmPreset = upstreamPresetById('zhipu-anthropic')
    expect(resolveModelRouteProtocolMetadata({}, glmPreset)).toEqual({
      apiProtocols: ['anthropic-messages'],
      authMode: 'bearer',
    })
  })

  it('never overrides explicit route protocol or auth metadata', () => {
    const preset = upstreamPresetById('anthropic')
    expect(resolveModelRouteProtocolMetadata(
      { apiProtocols: ['openai-chat'], authMode: 'bearer' },
      preset,
    )).toEqual({
      apiProtocols: ['openai-chat'],
      authMode: 'bearer',
    })
  })

  it('falls back to bearer/runtime legacy values when no preset matches', () => {
    expect(resolveModelRouteProtocolMetadata(undefined, undefined)).toEqual({
      apiProtocols: [],
      authMode: 'bearer',
    })
  })

  it('derives the primary interface from persisted protocols', () => {
    expect(interfaceTypeForProtocols(['openai-chat'])).toBe('openai-chat')
    expect(interfaceTypeForProtocols(['openai-responses'])).toBe('openai-responses')
    expect(interfaceTypeForProtocols(['anthropic-messages'])).toBe('anthropic-messages')
    expect(interfaceTypeForProtocols(['openai-chat', 'openai-responses'])).toBe('openai-chat')
    expect(interfaceTypeForProtocols(undefined)).toBe('openai-chat')
  })

  it('switches preset/base/auth coherently when the interface type changes', () => {
    const switched = resolveInterfaceTypeSelection('anthropic-messages', {
      apiProtocols: ['openai-chat', 'openai-responses'],
      authMode: 'bearer',
      upstreamPreset: 'openai',
      baseUrl: 'https://api.openai.com/v1',
    })
    expect(switched).toEqual({
      apiProtocols: ['anthropic-messages'],
      authMode: 'x-api-key',
      upstreamPreset: 'custom',
      baseUrl: '',
    })

    const compatible = resolveInterfaceTypeSelection('openai-responses', {
      apiProtocols: ['openai-chat'],
      authMode: 'bearer',
      upstreamPreset: 'openai',
      baseUrl: 'https://api.openai.com/v1',
    })
    expect(compatible).toEqual({
      apiProtocols: ['openai-responses'],
      authMode: 'bearer',
      upstreamPreset: 'openai',
      baseUrl: 'https://api.openai.com/v1',
    })
  })

  it('switches to custom when manually checked protocols no longer match the preset', () => {
    const next = resolveProtocolSelectionUpdate(['anthropic-messages'], {
      apiProtocols: ['openai-chat'],
      authMode: 'bearer',
      upstreamPreset: 'openai',
      baseUrl: 'https://api.openai.com/v1',
    })
    expect(next).toEqual({
      apiProtocols: ['anthropic-messages'],
      authMode: 'bearer',
      upstreamPreset: 'custom',
      baseUrl: '',
    })

    const compatible = resolveProtocolSelectionUpdate(['openai-chat', 'openai-responses'], {
      apiProtocols: ['openai-chat'],
      authMode: 'bearer',
      upstreamPreset: 'openai',
      baseUrl: 'https://api.openai.com/v1',
    })
    expect(compatible.upstreamPreset).toBe('openai')
    expect(compatible.baseUrl).toBe('https://api.openai.com/v1')
  })

  it('recognizes which presets support a protocol', () => {
    const openai = upstreamPresetById('openai')!
    const anthropic = upstreamPresetById('anthropic')!
    expect(upstreamPresetSupportsProtocol(openai, 'openai-chat')).toBe(true)
    expect(upstreamPresetSupportsProtocol(openai, 'openai-responses')).toBe(true)
    expect(upstreamPresetSupportsProtocol(openai, 'anthropic-messages')).toBe(false)
    expect(upstreamPresetSupportsProtocol(anthropic, 'anthropic-messages')).toBe(true)
    expect(upstreamPresetSupportsProtocol(upstreamPresetById('custom')!, 'anthropic-messages')).toBe(true)
  })
})

describe('model catalog refresh hints', () => {
  it('matches companion discovery precedence for OpenAI, Anthropic and mixed routes', () => {
    expect(modelCatalogRefreshStrategy(['openai-chat'])).toBe('openai')
    expect(modelCatalogRefreshStrategy(['openai-responses'])).toBe('openai')
    expect(modelCatalogRefreshStrategy(['openai-chat', 'anthropic-messages'])).toBe('openai')
    expect(modelCatalogRefreshStrategy(['anthropic-messages'])).toBe('anthropic')
    expect(modelCatalogRefreshStrategy(undefined)).toBe('openai')
  })

  it('explains the endpoint and warns when protocols are mixed', () => {
    expect(modelCatalogRefreshHint(['anthropic-messages'])).toContain('/v1/models')
    expect(modelCatalogRefreshHint(['anthropic-messages'])).toContain('anthropic-version')
    expect(modelCatalogRefreshHint(['openai-chat'])).toContain('<baseUrl>/models')
    expect(modelCatalogRefreshHint(['openai-responses', 'anthropic-messages'])).toContain('按 OpenAI 方式')
    expect(modelCatalogRefreshHint(['openai-responses', 'anthropic-messages'])).toContain('独立 Provider Route')
  })
})
