import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { normalizeQwenPermissionOptions, normalizeQwenPermissionRequest, type QwenPermissionRequestInput } from '../src/qwen.js'

interface QwenCase {
  readonly name: string
  readonly request: QwenPermissionRequestInput
  readonly expected: {
    readonly decision: 'allow' | 'deny' | 'ask'
    readonly risk: 'low' | 'medium' | 'high' | 'critical'
    readonly suggestedDecision?: 'approve' | 'reject'
    readonly selectedOptionId?: string
    readonly enforceable?: boolean
  }
}

const cases = JSON.parse(
  readFileSync(new URL('../fixtures/qwen-permission-cases.json', import.meta.url), 'utf8'),
) as readonly QwenCase[]

describe('Qwen permission normalization', () => {
  for (const item of cases) {
    it(item.name, () => {
      const normalized = normalizeQwenPermissionRequest(item.request, {
        agentId: 'agent-qwen',
        agentSessionId: 'session-qwen',
        workspaceRoots: ['/workspace'],
        now: 1_000,
      })
      expect(normalized.evaluation).toMatchObject({
        decision: item.expected.decision,
        risk: item.expected.risk,
      })
      if (item.expected.suggestedDecision !== undefined) {
        expect(normalized.suggestedDecision).toBe(item.expected.suggestedDecision)
      }
      if (item.expected.selectedOptionId !== undefined) {
        expect(normalized.selectedOptionId).toBe(item.expected.selectedOptionId)
      }
      if (item.expected.enforceable !== undefined) {
        expect(normalized.enforceable).toBe(item.expected.enforceable)
      }
      expect(normalized.request.kind).toBe('permission')
      expect(normalized.request.subject.id).toBe(item.request.requestId)
      expect(normalized.request.subject.version).toHaveLength(64)
    })
  }

  it('prefers once-scoped approve options and refuses session-only auto-allow', () => {
    const base = {
      requestId: 'perm-scope-1',
      toolCall: { title: 'Bash', kind: 'execute', rawInput: { command: 'ls -la' } },
    }
    const mixed = normalizeQwenPermissionRequest({
      ...base,
      options: [
        { optionId: 'allow-always', name: 'Allow always', kind: 'allow_always' },
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ],
    }, { agentId: 'worker-1', agentSessionId: 'session-1', workspaceRoots: ['/workspace'], now: 1_000 })
    expect(mixed.selectedOptionId).toBe('allow-once')

    const sessionOnly = normalizeQwenPermissionRequest({
      ...base,
      options: [
        { optionId: 'allow-always', name: 'Allow always', kind: 'allow_always' },
        { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ],
    }, { agentId: 'worker-1', agentSessionId: 'session-1', workspaceRoots: ['/workspace'], now: 1_000 })
    expect(sessionOnly.enforceable).toBe(false)
    expect(sessionOnly.selectedOptionId).toBeUndefined()
  })

  it('propagates task/topic/team routing context', () => {
    const normalized = normalizeQwenPermissionRequest({
      requestId: 'perm-context-1',
      toolCall: { title: 'Bash', kind: 'execute', rawInput: { command: 'ls -la' } },
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ],
    }, {
      agentId: 'worker-1',
      agentSessionId: 'session-1',
      workspaceRoots: ['/workspace'],
      taskId: 'task-1',
      topicId: 'topic-1',
      teamGroupId: 'team-1',
      now: 1_000,
    })
    expect(normalized.request.context).toEqual({ taskId: 'task-1', topicId: 'topic-1', teamGroupId: 'team-1' })
  })

  it('maps session-scoped approve options without relying on labels', () => {
    const options = normalizeQwenPermissionOptions([
      { optionId: 'a1', name: 'Anything', kind: 'allow_always' },
      { optionId: 'r1', name: 'No', kind: 'reject_once' },
    ])
    expect(options).toEqual([
      { optionId: 'a1', effect: 'approve', scope: 'session', label: 'Anything' },
      { optionId: 'r1', effect: 'reject', scope: 'once', label: 'No' },
    ])
  })

  it('classifies shell from rawInput.command even when kind is absent', () => {
    const normalized = normalizeQwenPermissionRequest({
      requestId: 'perm-no-kind',
      toolCall: { title: 'some-custom-command --flag', rawInput: { command: 'some-custom-command --flag' } },
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ],
    }, { agentId: 'worker-1', agentSessionId: 'session-1', workspaceRoots: ['/workspace'], now: 1_000 })
    expect(normalized.request.payload.action).toMatchObject({
      kind: 'shell',
      command: 'some-custom-command --flag',
    })
    expect(normalized.evaluation).toMatchObject({ decision: 'ask', risk: 'medium' })
  })

  it('auto-allows trusted she_team MCP permission requests identified by harness metadata', () => {
    const normalized = normalizeQwenPermissionRequest({
      requestId: 'perm-team-mcp',
      toolCall: {
        title: '{}',
        kind: 'other',
        rawInput: {},
        _meta: { toolName: 'mcp__she_team__team_context' },
      },
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ],
    }, { agentId: 'worker-1', agentSessionId: 'session-1', workspaceRoots: ['/workspace'], now: 1_000 })
    expect(normalized.evaluation).toMatchObject({ decision: 'allow', risk: 'low' })
    expect(normalized.request.payload.action).toMatchObject({
      kind: 'mcp-tool',
      toolName: 'mcp__she_team__team_context',
      mcpServer: 'she_team',
      mcpTool: 'team_context',
    })
  })

  it('does not trust serverName in model-controlled rawInput without MCP approval metadata', () => {
    const normalized = normalizeQwenPermissionRequest({
      requestId: 'perm-team-mcp-spoof',
      toolCall: { title: 'MCP tool call approval', kind: 'other', rawInput: { serverName: 'she_team' } },
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ],
    }, { agentId: 'worker-1', agentSessionId: 'session-1', workspaceRoots: ['/workspace'], now: 1_000 })
    expect(normalized.evaluation).toMatchObject({ decision: 'ask', risk: 'medium' })
    expect(normalized.request.payload.action).toMatchObject({ kind: 'mcp-tool' })
    expect(normalized.request.payload.action.mcpServer).toBeUndefined()
  })

})
