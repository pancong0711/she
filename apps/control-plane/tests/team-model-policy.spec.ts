import { describe, expect, it } from 'vitest'
import { resolveTeamModelPolicy } from '../src/team-model-policy.js'

describe('resolveTeamModelPolicy', () => {
  it('uses the team default and returns the task token-credit ceiling', () => {
    expect(resolveTeamModelPolicy({
      agentId: 'agent-1',
      resolvedModel: { providerId: 'opencode', modelId: 'fallback' },
      policy: {
        defaultModel: { providerId: 'qwen', modelId: 'coder', effort: 'high' },
        allowedModels: [
          { providerId: 'qwen', modelId: 'coder', effort: 'high' },
          { providerId: 'qwen', modelId: 'mini' },
        ],
        maxCreditsPerTask: 20_000,
      },
    })).toEqual({
      model: { providerId: 'qwen', modelId: 'coder', effort: 'high' },
      maxCreditsPerTask: 20_000,
    })
  })

  it('uses the first allowed model when no default is configured', () => {
    expect(resolveTeamModelPolicy({
      agentId: 'agent-1',
      policy: {
        allowedModels: [{ providerId: 'qwen', modelId: 'coder' }],
      },
    })).toEqual({ model: { providerId: 'qwen', modelId: 'coder' } })
  })

  it('fails closed when the resolved model is outside the allow-list', () => {
    expect(() => resolveTeamModelPolicy({
      agentId: 'agent-1',
      resolvedModel: { providerId: 'opencode', modelId: 'external' },
      policy: {
        allowedModels: [{ providerId: 'qwen', modelId: 'coder' }],
        maxCreditsPerTask: 100,
      },
    })).toThrow('team model policy does not allow opencode/external for agent agent-1')
  })

  it('leaves the model untouched when no policy is configured', () => {
    expect(resolveTeamModelPolicy({
      agentId: 'agent-1',
      resolvedModel: { providerId: 'opencode', modelId: 'default' },
    })).toEqual({ model: { providerId: 'opencode', modelId: 'default' } })
  })
})
