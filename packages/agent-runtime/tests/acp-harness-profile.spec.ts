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
  })
})
