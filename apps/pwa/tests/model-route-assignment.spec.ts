import { describe, expect, it } from 'vitest'
import { hasMultipleProviderRoutes, providerRouteAssignment } from '../src/model-route-assignment'
import type { HostCredentialMetadata } from '../src/api/companion'

function credential(overrides: Partial<HostCredentialMetadata> = {}): HostCredentialMetadata {
  return {
    id: 'opencode-main',
    provider: 'opencode-go',
    backend: 'file',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

describe('providerRouteAssignment', () => {
  it('uses the edited route instead of stale capability fields', () => {
    expect(providerRouteAssignment(credential({
      modelRoute: {
        baseUrl: 'https://opencode.ai/inference/go/openai/v1',
        upstreamHeaders: { 'x-opencode-session': 'session-123' },
        apiProtocols: ['openai-chat'],
        authMode: 'bearer',
        models: [{ id: 'model-a' }, { id: 'model-b' }],
        allowedModels: ['model-a'],
      },
    }))).toEqual({
      provider: 'opencode-go',
      credentialId: 'opencode-main',
      upstreamBaseUrl: 'https://opencode.ai/inference/go/openai/v1',
      allowedModels: ['model-a'],
      models: [{ id: 'model-a' }, { id: 'model-b' }],
      upstreamHeaders: { 'x-opencode-session': 'session-123' },
      apiProtocols: ['openai-chat'],
      authMode: 'bearer',
    })
  })

  it('derives allowed models from the route catalog and clears stale headers', () => {
    const input = providerRouteAssignment(credential({
      modelRoute: {
        baseUrl: 'https://api.openai.com/v1',
        models: [{ id: 'gpt-a' }],
      },
    }))
    expect(input.allowedModels).toEqual(['gpt-a'])
    expect(input.models).toEqual([{ id: 'gpt-a' }])
    expect(input.upstreamHeaders).toBeNull()
    expect(input.apiProtocols).toBeNull()
    expect(input.authMode).toBeNull()
  })

  it('preserves legacy capability state when no route metadata exists', () => {
    expect(providerRouteAssignment(credential({ provider: 'openai' }))).toEqual({
      provider: 'openai',
      credentialId: 'opencode-main',
    })
  })

  it('rejects a route that has no Base URL', () => {
    expect(() => providerRouteAssignment(credential({ modelRoute: {} }))).toThrow(/Base URL/)
  })
})

describe('hasMultipleProviderRoutes', () => {
  it('treats one route or no routes as a single-route assignment', () => {
    expect(hasMultipleProviderRoutes(undefined)).toBe(false)
    expect(hasMultipleProviderRoutes([])).toBe(false)
    expect(hasMultipleProviderRoutes([{ id: 'one' }])).toBe(false)
    expect(hasMultipleProviderRoutes([{ id: 'one' }, { id: 'two' }])).toBe(true)
  })
})
