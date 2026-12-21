import { describe, expect, it } from 'vitest'
import {
  MODEL_PROXY_INTERFACE_OPTIONS,
  MODEL_PROXY_UPSTREAM_OPTIONS,
  addModelProxyCustomPreset,
  interfaceTypeForProtocols,
  isOpenCodeGoBaseUrl,
  loadModelProxyCustomPresets,
  modelProxyBaseUrlPlaceholder,
  modelProxyInterfaceOption,
  removeModelProxyCustomPreset,
  resolveInterfaceTypeSelection,
  resolveModelRouteProtocolMetadata,
  resolveProtocolSelectionUpdate,
  saveModelProxyCustomPresets,
  upstreamPresetById,
  upstreamPresetForProvider,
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
    expect(responsesIds).toEqual(['opencode-go', 'opencode', 'openai', 'custom'])

    const anthropicIds = upstreamPresetOptionsForInterface('anthropic-messages').map(option => option.id)
    expect(anthropicIds).toContain('anthropic')
    expect(anthropicIds).toContain('qianwen-anthropic')
    expect(anthropicIds).toContain('opencode-go-anthropic')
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
    const opencodeGo = upstreamPresetById('opencode-go')!
    expect(upstreamPresetSupportsProtocol(opencodeGo, 'openai-chat')).toBe(true)
    expect(upstreamPresetSupportsProtocol(opencodeGo, 'openai-responses')).toBe(true)
    expect(upstreamPresetSupportsProtocol(opencodeGo, 'anthropic-messages')).toBe(false)
    const opencode = upstreamPresetById('opencode')!
    expect(upstreamPresetSupportsProtocol(opencode, 'openai-chat')).toBe(true)
    expect(upstreamPresetSupportsProtocol(opencode, 'openai-responses')).toBe(true)
    expect(upstreamPresetSupportsProtocol(opencode, 'anthropic-messages')).toBe(false)
    expect(upstreamPresetSupportsProtocol(anthropic, 'anthropic-messages')).toBe(true)
    expect(upstreamPresetSupportsProtocol(upstreamPresetById('custom')!, 'anthropic-messages')).toBe(true)
  })
})

describe('Base URL placeholders and custom presets', () => {
  it('shows an interface-specific Base URL placeholder', () => {
    expect(modelProxyBaseUrlPlaceholder('anthropic-messages')).toBe('https://opencode.ai/inference/go/anthropic')
    expect(modelProxyBaseUrlPlaceholder('openai-chat')).toBe('https://opencode.ai/inference/go/openai/v1')
    expect(modelProxyBaseUrlPlaceholder('openai-responses')).toBe('https://opencode.ai/inference/go/openai/v1')
  })

  it('includes the Qianwen AI Platform Anthropic preset and provider aliases', () => {
    const preset = upstreamPresetById('qianwen-anthropic')
    expect(preset).toMatchObject({
      label: '千问AI平台（Anthropic Messages）',
      url: 'https://maas.qianwenaiapi.com/apps/anthropic',
      apiProtocols: ['anthropic-messages'],
      authMode: 'x-api-key',
    })
    expect(upstreamPresetForUrl('https://maas.qianwenaiapi.com/apps/anthropic/')?.id).toBe('qianwen-anthropic')
    expect(upstreamPresetForProvider('qianwen', MODEL_PROXY_UPSTREAM_OPTIONS, 'anthropic-messages')?.id).toBe('qianwen-anthropic')
    expect(upstreamPresetForProvider('qianwen-anthropic')?.id).toBe('qianwen-anthropic')
    expect(resolveModelRouteProtocolMetadata({}, preset)).toEqual({
      apiProtocols: ['anthropic-messages'],
      authMode: 'x-api-key',
    })
  })

  it('selects OpenCode Go presets by provider and protocol', () => {
    expect(upstreamPresetForProvider('opencode-go')?.id).toBe('opencode-go')
    expect(upstreamPresetForProvider('opencode-go', MODEL_PROXY_UPSTREAM_OPTIONS, 'anthropic-messages')?.id).toBe('opencode-go-anthropic')
    expect(upstreamPresetForProvider('opencode-anthropic')?.id).toBe('opencode-go-anthropic')
    expect(isOpenCodeGoBaseUrl('https://opencode.ai/inference/go/anthropic')).toBe(true)
    expect(isOpenCodeGoBaseUrl('https://opencode.ai/inference/go/openai/v1')).toBe(true)
    expect(isOpenCodeGoBaseUrl('https://opencode.ai/inference/anthropic')).toBe(false)
  })

  it('persists user-added Base URL presets without storing secrets', () => {
    const values = new Map<string, string>()
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value) },
    }
    const added = addModelProxyCustomPreset([], {
      url: 'https://gateway.example/v1/',
      apiProtocols: ['openai-chat'],
      authMode: 'bearer',
      label: 'My gateway',
    })
    expect(added.preset).toMatchObject({
      label: 'My gateway',
      url: 'https://gateway.example/v1',
      apiProtocols: ['openai-chat'],
      authMode: 'bearer',
      custom: true,
    })
    saveModelProxyCustomPresets(added.presets, storage)
    expect([...values.values()].join('')).not.toContain('secret')
    expect(loadModelProxyCustomPresets(storage)).toEqual(added.presets)
    expect(upstreamPresetOptionsForInterface('openai-chat', undefined, [...MODEL_PROXY_UPSTREAM_OPTIONS, ...added.presets]))
      .toContainEqual(added.preset)
    expect(removeModelProxyCustomPreset(added.presets, added.preset.id)).toEqual([])
  })

  it('keeps custom presets through interface switching when they support the target protocol', () => {
    const added = addModelProxyCustomPreset([], {
      url: 'https://gateway.example/openai/v1',
      apiProtocols: ['openai-chat', 'openai-responses'],
      authMode: 'bearer',
    })
    const presets = [...MODEL_PROXY_UPSTREAM_OPTIONS, ...added.presets]
    const switched = resolveInterfaceTypeSelection('openai-responses', {
      apiProtocols: ['openai-chat'],
      authMode: 'bearer',
      upstreamPreset: added.preset.id,
      baseUrl: added.preset.url,
    }, presets)
    expect(switched.upstreamPreset).toBe(added.preset.id)
    expect(switched.baseUrl).toBe(added.preset.url)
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
    expect(modelCatalogRefreshHint(['anthropic-messages'])).toContain('手动添加模型 ID')
    expect(modelCatalogRefreshHint(['openai-chat'])).toContain('<baseUrl>/models')
    expect(modelCatalogRefreshHint(['openai-responses', 'anthropic-messages'])).toContain('按 OpenAI 方式')
    expect(modelCatalogRefreshHint(['openai-responses', 'anthropic-messages'])).toContain('独立 Provider Route')
  })
})
