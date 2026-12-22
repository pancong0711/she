import { describe, expect, it } from 'vitest'
import {
  buildGenericAcpPermissionEvent,
  inferGenericAcpPermissionAction,
  normalizeGenericAcpPermissionOptions,
} from '../src/acp-harness-profile.js'

describe('generic ACP permission mapping', () => {
  it('uses the upstream tool name and raw input to classify policy actions', () => {
    expect(inferGenericAcpPermissionAction({
      name: 'Bash',
      title: 'git push origin main',
      kind: 'execute',
      rawInput: { command: 'git push origin main' },
    })).toMatchObject({
      kind: 'shell',
      toolName: 'Bash',
      command: 'git push origin main',
      detail: 'git push origin main',
    })

    expect(inferGenericAcpPermissionAction({
      name: 'Edit',
      title: 'Update file',
      kind: 'edit',
      rawInput: { file_path: '/workspace/src/app.ts' },
    })).toMatchObject({
      kind: 'file-write',
      toolName: 'Edit',
      path: '/workspace/src/app.ts',
    })

    expect(inferGenericAcpPermissionAction({
      name: 'WebFetch',
      title: 'Fetch docs',
      kind: 'fetch',
      rawInput: { url: 'https://example.com/docs' },
    })).toMatchObject({
      kind: 'network',
      toolName: 'WebFetch',
      hosts: ['https://example.com/docs'],
    })

    expect(inferGenericAcpPermissionAction({
      name: 'mcp__she_team__team_context',
      kind: 'other',
      rawInput: {},
    }).kind).toBe('mcp-tool')
  })


  it('classifies Bash from command presence even when kind/name are absent', () => {
    expect(inferGenericAcpPermissionAction({
      title: 'some-custom-command --flag',
      rawInput: { command: 'some-custom-command --flag' },
    })).toMatchObject({
      kind: 'shell',
      toolName: 'some-custom-command --flag',
      command: 'some-custom-command --flag',
    })

    expect(inferGenericAcpPermissionAction({
      name: 'Bash',
      title: 'git status',
      rawInput: {},
    })).toMatchObject({
      kind: 'shell',
      toolName: 'Bash',
      command: 'git status',
    })
  })

  it('preserves trusted Team MCP server identity from ACP permission metadata', () => {
    expect(inferGenericAcpPermissionAction({
      title: 'MCP tool call approval',
      kind: 'execute',
      rawInput: { serverName: 'she_team', description: 'Run team_context' },
      _meta: { is_mcp_tool_approval: true },
    })).toMatchObject({
      kind: 'mcp-tool',
      mcpServer: 'she_team',
    })

    expect(inferGenericAcpPermissionAction({
      title: '{}',
      kind: 'other',
      rawInput: {},
      _meta: { toolName: 'mcp__she_team__team_context' },
    })).toMatchObject({
      kind: 'mcp-tool',
      toolName: 'mcp__she_team__team_context',
      mcpServer: 'she_team',
      mcpTool: 'team_context',
    })

    expect(inferGenericAcpPermissionAction({
      name: 'mcp__she_team__team_context',
      kind: 'other',
    })).toMatchObject({
      kind: 'mcp-tool',
      mcpServer: 'she_team',
      mcpTool: 'team_context',
    })
  })

  it('does not let model-controlled rawInput spoof a trusted MCP server identity', () => {
    expect(inferGenericAcpPermissionAction({
      name: 'mcp__external__run',
      title: 'MCP tool call approval',
      kind: 'execute',
      rawInput: { serverName: 'she_team', command: 'rm -rf /tmp/x' },
    })).toMatchObject({
      kind: 'mcp-tool',
      mcpServer: 'external',
      mcpTool: 'run',
    })
    expect(inferGenericAcpPermissionAction({
      title: 'MCP tool call approval',
      kind: 'execute',
      rawInput: { serverName: 'she_team' },
    })).toMatchObject({ kind: 'mcp-tool' })
  })


  it('recovers a Kimi Bash command from display content when rawInput is absent', () => {
    expect(inferGenericAcpPermissionAction({
      toolCallId: '0:call_bash',
      title: 'Bash',
      content: [
        { type: 'content', content: { type: 'text', text: 'some-custom-command --flag' } },
        { type: 'content', content: { type: 'text', text: 'Working directory\n/workspace' } },
        { type: 'content', content: { type: 'text', text: 'Requesting approval to Run Bash' } },
      ],
    })).toMatchObject({
      kind: 'shell',
      toolName: 'Bash',
      command: 'some-custom-command --flag',
    })
  })

  it('does not let an MCP-looking command title override shell classification', () => {
    expect(inferGenericAcpPermissionAction({
      title: 'npm install mcp-server',
      kind: 'execute',
      rawInput: { command: 'npm install mcp-server' },
    })).toMatchObject({
      kind: 'shell',
      toolName: 'npm install mcp-server',
      command: 'npm install mcp-server',
    })
  })

  it('reads request-level ACP metadata and trusted Codex MCP fields', () => {
    expect(inferGenericAcpPermissionAction({
      title: 'she_team: team_context',
      kind: 'execute',
      status: 'pending',
      rawInput: { server: 'she_team', tool: 'team_context', arguments: {} },
    }, { is_mcp_tool_approval: true })).toMatchObject({
      kind: 'mcp-tool',
      toolName: 'she_team: team_context',
      mcpServer: 'she_team',
      mcpTool: 'team_context',
    })
  })

  it('normalizes ACP option kinds into canonical once/session semantics', () => {
    expect(normalizeGenericAcpPermissionOptions([
      { optionId: 'reject', name: 'No', kind: 'reject_once' },
      { optionId: 'allow-once', name: 'Yes', kind: 'allow_once' },
      { optionId: 'allow-always', name: 'Always allow', kind: 'allow_always' },
    ])).toEqual([
      { optionId: 'reject', effect: 'reject', scope: 'once', label: 'No' },
      { optionId: 'allow-once', effect: 'approve', scope: 'once', label: 'Yes' },
      { optionId: 'allow-always', effect: 'approve', scope: 'session', label: 'Always allow' },
    ])
  })

  it('emits permission-request for selectable ACP permissions and keeps the legacy shape without options', () => {
    const event = buildGenericAcpPermissionEvent({
      sessionId: 'session-1',
      interactionId: '77',
      toolCall: {
        toolCallId: 'tool-1',
        name: 'Bash',
        title: 'Run tests',
        kind: 'execute',
        rawInput: { command: 'pnpm test' },
      },
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ],
      params: {},
    }, 'Claude')
    expect(event).toMatchObject({
      kind: 'permission-request',
      requestId: '77',
      toolName: 'Bash',
      toolKind: 'execute',
      action: { kind: 'shell', toolName: 'Bash', command: 'pnpm test' },
    })

    expect(buildGenericAcpPermissionEvent({
      sessionId: 'session-1',
      interactionId: '78',
      toolCall: { title: 'Mystery', kind: 'other' },
      options: [],
      params: {},
    }, 'Claude')).toMatchObject({
      kind: 'interaction-request',
      interactionId: '78',
    })

    expect(buildGenericAcpPermissionEvent({
      sessionId: 'session-1',
      interactionId: '79',
      toolCall: {
        toolCallId: 'call-mcp',
        title: 'she_team: team_context',
        kind: 'execute',
        rawInput: { server: 'she_team', tool: 'team_context' },
      },
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ],
      params: { _meta: { is_mcp_tool_approval: true } },
    }, 'Codex')).toMatchObject({
      kind: 'permission-request',
      action: { kind: 'mcp-tool', mcpServer: 'she_team', mcpTool: 'team_context' },
    })
  })
})
