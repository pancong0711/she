import { describe, expect, it } from 'vitest'
import { summarizeToolActivity } from '@she/control'

function agentEvent(occurredAt: number, event: Record<string, unknown>): {
  readonly occurredAt: number
  readonly payload: unknown
} {
  return {
    occurredAt,
    payload: {
      taskId: 'task-1',
      event: { kind: 'tool-call', ...event },
    },
  }
}

describe('summarizeToolActivity', () => {
  it('folds repeated ACP tool_call updates by toolCallId into one logical invocation', () => {
    const summary = summarizeToolActivity([
      agentEvent(1_100, { toolCallId: 'call-1', toolName: 'Read', status: 'started', startedAt: 1_100 }),
      agentEvent(1_150, { toolCallId: 'call-1', toolName: 'Read', status: 'started' }),
      agentEvent(1_200, {
        toolCallId: 'call-1', toolName: 'Read', status: 'completed',
        startedAt: 1_100, endedAt: 1_200, durationMs: 100,
      }),
      agentEvent(1_300, { toolCallId: 'call-2', toolName: 'Bash', status: 'failed', startedAt: 1_250, endedAt: 1_300, durationMs: 50 }),
      // Legacy events without callId cannot be merged safely.
      agentEvent(1_400, { toolName: 'Legacy', status: 'completed' }),
    ])
    expect(summary).toMatchObject({
      schema: 1,
      total: 3,
      completed: 2,
      failed: 1,
      running: 0,
      totalDurationMs: 150,
    })
    expect(summary.byTool).toEqual(expect.arrayContaining([
      { toolName: 'Read', count: 1, failed: 0, totalDurationMs: 100 },
      { toolName: 'Bash', count: 1, failed: 1, totalDurationMs: 50 },
      { toolName: 'Legacy', count: 1, failed: 0 },
    ]))
    expect(summary.calls).toBeUndefined()

    const withCalls = summarizeToolActivity([
      agentEvent(1_100, { toolCallId: 'call-1', toolName: 'Read', status: 'started', startedAt: 1_100 }),
      agentEvent(1_200, { toolCallId: 'call-1', toolName: 'Read', status: 'completed', startedAt: 1_100, endedAt: 1_200, durationMs: 100 }),
    ], { includeCalls: true, limit: 1 })
    expect(withCalls.calls).toEqual([{
      toolCallId: 'call-1',
      toolName: 'Read',
      status: 'completed',
      startedAt: 1_100,
      endedAt: 1_200,
      durationMs: 100,
      eventCount: 2,
    }])
  })

  it('never copies raw tool input/output or secrets into the summary', () => {
    const summary = summarizeToolActivity([
      agentEvent(1_000, {
        toolCallId: 'call-secret',
        toolName: 'Bash',
        status: 'completed',
        startedAt: 1_000,
        endedAt: 1_010,
        input: { command: 'curl -H Authorization: Bearer sk-secret' },
        result: { stdout: 'token=she-cap-secret' },
      }),
    ], { includeCalls: true })
    const serialized = JSON.stringify(summary)
    expect(serialized).not.toContain('sk-secret')
    expect(serialized).not.toContain('she-cap-secret')
    expect(serialized).toContain('Bash')
  })
})
