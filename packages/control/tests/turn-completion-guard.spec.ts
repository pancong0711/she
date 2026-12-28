import { describe, expect, it } from 'vitest'
import type { AgentEvent, AgentEventEnvelope } from '@she/protocol'
import {
  assistantTextFromEvents,
  autoContinuationPrompt,
  detectProgressOnlyTurn,
  isProgressOnlyAssistantText,
  matchProgressPlanSentence,
} from '../src/turn-completion-guard.js'

function envelope(event: AgentEvent, sequence: number): AgentEventEnvelope {
  return {
    eventId: `event-${String(sequence)}`,
    sessionId: 'session-1',
    sequence,
    emittedAt: sequence,
    event,
  }
}

describe('turn completion guard', () => {
  it('detects progress-only turns after tool activity', () => {
    const events = [
      envelope({ kind: 'tool-call', toolName: 'Bash', status: 'completed', toolCallId: 'call-1' }, 1),
      envelope({ kind: 'text-delta', text: '两个仓库都更新完成。我来收集完整的变更清单做总结。' }, 2),
      envelope({ kind: 'turn-end', reason: 'completed' }, 3),
    ]
    expect(detectProgressOnlyTurn(events)).toBe(true)
    expect(assistantTextFromEvents(events)).toContain('我来收集')
  })

  it('detects a zero-tool multi-step plan from the final progress sentence', () => {
    const events = [
      envelope({ kind: 'text-delta', text: '我先查清日志尾部，确认中断原因，然后把两次事件合成一份报告。' }, 1),
      envelope({ kind: 'turn-end', reason: 'completed' }, 2),
    ]
    expect(detectProgressOnlyTurn(events)).toBe(true)
  })

  it('does not rewrite a normal final answer or a closing sentence', () => {
    expect(isProgressOnlyAssistantText('The update is complete. Both repositories are on the latest commit.')).toBe(false)
    expect(isProgressOnlyAssistantText('Done. Let me know if you need anything else.', { hadToolCalls: true })).toBe(false)
    expect(isProgressOnlyAssistantText('I will now summarize the completed changes:\n\n- item one\n- item two', { hadToolCalls: true })).toBe(false)
  })

  it('requires either prior tool use or a multi-step plan for a short future sentence', () => {
    expect(isProgressOnlyAssistantText('I will run the tests.')).toBe(false)
    expect(isProgressOnlyAssistantText('I will run the tests.', { hadToolCalls: true })).toBe(true)
    expect(isProgressOnlyAssistantText('I will inspect the logs, then write the report.')).toBe(true)
    expect(isProgressOnlyAssistantText('要解决这个问题，需要更多信息。', { hadToolCalls: true })).toBe(false)
    expect(isProgressOnlyAssistantText('我会把结果保存到 /outbox/report.pdf。', { hadToolCalls: true })).toBe(false)
    expect(isProgressOnlyAssistantText('接着处理剩余文件。', { hadToolCalls: true })).toBe(false)
    expect(isProgressOnlyAssistantText('接下来我会检查剩余文件。', { hadToolCalls: true })).toBe(true)
  })

  it('ignores questions and empty text', () => {
    expect(matchProgressPlanSentence('Should I run the tests next?')).toBeUndefined()
    expect(matchProgressPlanSentence('')).toBeUndefined()
    expect(isProgressOnlyAssistantText('   ')).toBe(false)
  })

  it('produces a bounded continuation prompt that forbids ending on a plan', () => {
    const prompt = autoContinuationPrompt()
    expect(prompt).toContain('[SHE host auto-continuation]')
    expect(prompt).toContain('Do not end your turn with a plan or progress update')
    expect(prompt).toContain('provide the final result')
    expect(prompt).toContain('concrete blocker')
    expect(prompt.length).toBeLessThanOrEqual(220)
  })
})
