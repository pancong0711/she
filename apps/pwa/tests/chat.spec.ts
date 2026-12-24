import { describe, expect, it } from 'vitest'
import { extractAgentReportText, taskFailureGuidance, terminalEnvelopeForTaskEvent } from '../src/chat'
import { taskTerminalMessageText } from '@she/protocol'

describe('extractAgentReportText', () => {
  it('removes the SHE report header and keeps the agent answer', () => {
    const markdown = [
      '# SHE task report',
      '',
      '- task: task-000001',
      '- topic: topic-000001',
      '- generated: 2026-11-27T00:00:00.000Z',
      '',
      'worker-ok',
    ].join('\n')
    expect(extractAgentReportText(markdown)).toBe('worker-ok')
  })

  it('keeps non-report markdown unchanged', () => {
    expect(extractAgentReportText('plain answer\n')).toBe('plain answer')
  })
})

import { renderIntentText } from '../src/chat'
import type { RenderIntent } from '@she/protocol'

describe('renderIntentText', () => {
  it('flattens render intents without throwing on attachment-only intents', () => {
    const intents: RenderIntent[] = [
      { kind: 'text', renderId: 'r1', sequence: 1, format: 'plain', text: 'hello' },
      { kind: 'status', renderId: 'r1', sequence: 2, status: 'running', label: 'working' },
      { kind: 'file', renderId: 'r1', sequence: 3, artifact: { id: 'a1', fileName: 'report.md', mediaType: 'text/markdown', bytes: 3, sha256: 'x' } },
    ]
    expect(renderIntentText(intents)).toBe('hello\nworking\nfile: report.md')
  })

  it('returns an empty string for no render intent', () => {
    expect(renderIntentText(undefined)).toBe('')
  })
})

import { pickPreferredAgentSession } from '../src/chat'

describe('pickPreferredAgentSession', () => {
  it('prefers the latest non-closed session', () => {
    expect(pickPreferredAgentSession([
      { id: 'old', state: 'idle', updatedAt: 1 },
      { id: 'closed', state: 'closed', updatedAt: 3 },
      { id: 'new', state: 'failed', updatedAt: 2 },
    ])?.id).toBe('new')
  })

  it('falls back to the latest closed session', () => {
    expect(pickPreferredAgentSession([
      { id: 'closed-old', state: 'closed', updatedAt: 1 },
      { id: 'closed-new', state: 'closed', updatedAt: 2 },
    ])?.id).toBe('closed-new')
  })
})

import { interactionAnswersReady, sessionHue, sessionStyle } from '../src/chat-message'

describe('chat message presentation helpers', () => {
  it('requires all required interaction fields before enabling reply', () => {
    const fields = [
      { key: 'decision', title: 'Decision', type: 'text', required: true },
      { key: 'note', title: 'Note', type: 'text' },
    ] as const
    expect(interactionAnswersReady(fields, {})).toBe(false)
    expect(interactionAnswersReady(fields, { decision: '   ' })).toBe(false)
    expect(interactionAnswersReady(fields, { decision: 'approve' })).toBe(true)
  })

  it('derives a stable session hue and CSS variable', () => {
    expect(sessionHue('session-a')).toBe(sessionHue('session-a'))
    expect(sessionHue('session-a')).toBeGreaterThanOrEqual(0)
    expect(sessionHue('session-a')).toBeLessThan(360)
    expect(sessionStyle('session-a')).toEqual({ '--session-hue': String(sessionHue('session-a')) })
  })
})

describe('terminalEnvelopeForTaskEvent', () => {
  it('uses the host envelope when present and otherwise builds the same canonical headline', () => {
    const preset = terminalEnvelopeForTaskEvent({
      taskId: 'task-pwa-1',
      title: '修复构建',
      seq: 12,
      terminalEnvelope: {
        taskId: 'task-pwa-1',
        status: 'succeeded',
        statusLabel: '任务已完成',
        headline: '任务已完成 · 任务编号 #12 · task task-pwa-1 · 修复构建',
        title: '修复构建',
        seq: 12,
      },
    }, 'failed')
    expect(preset.status).toBe('succeeded')

    const fallback = terminalEnvelopeForTaskEvent({
      taskId: 'task-pwa-2',
      title: '由事件字段构造',
      seq: 13,
    }, 'cancelled')
    expect(fallback.headline).toBe('任务已取消 · 任务编号 #13 · task task-pwa-2 · 由事件字段构造')
    expect(taskTerminalMessageText(fallback, '用户取消')).toBe(`${fallback.headline}\n用户取消`)
  })
})

describe('taskFailureGuidance', () => {
  it('keeps the OpenCode hint only for the legacy host OpenCode Agent', () => {
    const guidance = taskFailureGuidance({
      id: 'host:opencode-default',
      displayName: 'Host OpenCode',
      runtime: 'host',
      kind: 'opencode',
    })
    expect(guidance.detail).toContain('OpenCode health')
    expect(guidance.actionLabel).toBe('打开 Agents 查看 OpenCode 状态')
  })

  it('describes model-proxy Route/auth checks for managed Codex sandboxes without mentioning OpenCode', () => {
    const guidance = taskFailureGuidance({
      id: 'sbx-67ffc170:codex',
      displayName: 'OpenAI Codex (ACP)',
      runtime: 'sandbox',
      kind: 'codex',
      classification: { authMode: 'host-model-proxy', requiresUserLogin: false },
    })
    expect(guidance.detail).toContain('OpenAI Codex (ACP) 的 health')
    expect(guidance.detail).toContain('Model Access Route')
    expect(guidance.detail).toContain('model-proxy')
    expect(guidance.detail).not.toContain('OpenCode')
    expect(guidance.actionLabel).toBe('打开 Agents 查看 OpenAI Codex (ACP) 状态')
  })

  it('points sandbox-native agents at in-sandbox login or API-key state', () => {
    const guidance = taskFailureGuidance({
      id: 'sbx-native:claude',
      displayName: 'Claude Code',
      runtime: 'sandbox',
      classification: { authMode: 'sandbox-native-account', requiresUserLogin: true },
    })
    expect(guidance.detail).toContain('sandbox 内登录态或 API Key')
    expect(guidance.detail).not.toContain('OpenCode')
  })

  it('uses generic Agent wording when no Agent is selected', () => {
    const guidance = taskFailureGuidance(undefined)
    expect(guidance.detail).not.toContain('OpenCode')
    expect(guidance.actionLabel).toBe('打开 Agents 查看 Agent 状态')
  })
})
