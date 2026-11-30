import { describe, expect, it } from 'vitest'
import { extractAgentReportText } from '../src/chat'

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
