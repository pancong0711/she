import { describe, expect, it } from 'vitest'
import { agentOptionLabel, agentReferenceForId } from '../src/agent-identity'

const agents = [
  { id: 'sandbox:sbx-research:mcode', displayName: '研究员' },
  { id: 'sandbox:sbx-coder:claude-code', displayName: 'Coder' },
]

describe('agent identity display helpers', () => {
  it('always pairs displayName with the stable agentId for selectors', () => {
    expect(agentOptionLabel(agents[0]!)).toBe('研究员 (sandbox:sbx-research:mcode)')
    expect(agentOptionLabel({ id: 'sandbox:sbx-empty:kimi', displayName: '   ' })).toBe('sandbox:sbx-empty:kimi (sandbox:sbx-empty:kimi)')
    expect(agentOptionLabel({ ...agents[0]!, alias: 'researcher' })).toBe('研究员 (sandbox:sbx-research:mcode · alias researcher)')
  })

  it('resolves IDs safely and preserves unknown or missing IDs', () => {
    expect(agentReferenceForId('sandbox:sbx-coder:claude-code', agents)).toBe('Coder (sandbox:sbx-coder:claude-code)')
    expect(agentReferenceForId('missing-agent', agents)).toBe('missing-agent')
    expect(agentReferenceForId(undefined, agents)).toBe('unknown')
    expect(agentReferenceForId('', agents, '未绑定')).toBe('未绑定')
  })
})
