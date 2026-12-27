import { describe, expect, it } from 'vitest'
import {
  modelProxyProtocolAdaptationFor,
  modelProxyRouteSupportsClientProtocol,
  modelProxyRouteSupportsAnyClientProtocol,
} from '@she/protocol'

describe('model-proxy protocol policy', () => {
  it('accepts native routes and legacy routes without protocol metadata', () => {
    expect(modelProxyRouteSupportsClientProtocol(['openai-responses'], 'openai-responses')).toBe(true)
    expect(modelProxyRouteSupportsClientProtocol(undefined, 'openai-responses')).toBe(true)
  })

  it('allows Codex Responses clients to use Chat-only routes through host adaptation', () => {
    expect(modelProxyRouteSupportsClientProtocol(['openai-chat'], 'openai-responses')).toBe(true)
    expect(modelProxyProtocolAdaptationFor('openai-responses', ['openai-chat'])).toEqual({
      clientProtocol: 'openai-responses',
      upstreamProtocol: 'openai-chat',
    })
  })

  it('does not invent unsupported adaptation directions', () => {
    expect(modelProxyRouteSupportsClientProtocol(['anthropic-messages'], 'openai-responses')).toBe(false)
    expect(modelProxyRouteSupportsClientProtocol(['openai-chat'], 'anthropic-messages')).toBe(false)
    expect(modelProxyRouteSupportsClientProtocol(['openai-responses'], 'openai-chat')).toBe(false)
    expect(modelProxyRouteSupportsAnyClientProtocol(['openai-chat'], ['anthropic-messages'])).toBe(false)
  })
})
