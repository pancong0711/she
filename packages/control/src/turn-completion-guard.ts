/** Conservative host-side detection for turns that end on a progress/plan message. */

import type { AgentEventEnvelope } from '@she/protocol'

const MAX_TAIL_CHARS = 1_200

// Match only the final sentence when it announces an immediate future action.
// Deliberately narrow: a normal final answer that merely contains "I'll" earlier
// in the text must not trigger an automatic continuation.
const PROGRESS_SENTENCE_PATTERNS: readonly RegExp[] = [
  /(?:^|[。！？!?；;\n])\s*(?:(?:接下来|下一步|下面)(?:我)?(?:先|来|再|将|会|要|准备|马上|继续)?|我(?:先|来|再|继续|准备|马上|去))[^。！？!?\n]{1,240}[。！？!?]?\s*$/u,
  /(?:^|[.!?]\s+|\n)\s*(?:(?:I(?:[’']ll| will| am going to)\s+(?:check|inspect|look|read|run|collect|gather|verify|confirm|write|create|update|summarize|finish|continue|start|try|review|clean|test|build|fix|prepare|plan|analyze|investigate|search|fetch|pull|install|commit|push|wait))\b|(?:I (?:need to|should|must|plan to)\b)|(?:Next,?\s+I(?:[’']ll| will)?)|(?:Now\s+I(?:[’']ll| will)?)|(?:First,?\s+I(?:[’']ll| will)?)|(?:Let me(?!\s+know)))[^.!?\n]{1,300}[.!?]?\s*$/i,
]

const ENGLISH_CLOSING = /^(?:let me know|i(?:[’']ll| will)\s+(?:be happy|let you know|follow up|wait for your)|happy to help)\b/i

const MULTI_STEP_PLAN = /(?:然后|接着|随后|之后|再把|再去|并且|同时|\bthen\b|\bafter that\b|\band then\b|\bfollowed by\b)/iu

/** Concatenate assistant text across streamed deltas, keeping message gaps readable. */
export function assistantTextFromEvents(events: readonly AgentEventEnvelope[]): string {
  let text = ''
  let gap = false
  for (const envelope of events) {
    const event = envelope.event
    if (event.kind === 'tool-call') {
      gap = true
      continue
    }
    if (event.kind !== 'text-delta') continue
    if (gap && text !== '') text += '\n'
    gap = false
    text += event.text
  }
  return text
}

/** Return the trailing progress/plan sentence, or undefined for normal final text. */
export function matchProgressPlanSentence(text: string): string | undefined {
  const trimmed = text.trim()
  if (trimmed === '' || /[?？]$/.test(trimmed)) return undefined
  const tail = trimmed.length > MAX_TAIL_CHARS ? trimmed.slice(-MAX_TAIL_CHARS) : trimmed
  for (const pattern of PROGRESS_SENTENCE_PATTERNS) {
    const match = pattern.exec(tail)
    if (match === null) continue
    const sentence = match[0].trim()
    if (sentence === '' || ENGLISH_CLOSING.test(sentence)) continue
    return sentence
  }
  return undefined
}

function looksLikeMultiStepPlan(sentence: string): boolean {
  return MULTI_STEP_PLAN.test(sentence)
}

/**
 * True when the final assistant message is a forward-looking plan rather than
 * a deliverable. Tool use earlier in the turn is strong evidence the task was
 * mid-flight; without tool use we require an explicit multi-step plan so a
 * short legitimate answer such as "I'll run the tests." is not rewritten.
 */
export function isProgressOnlyAssistantText(
  text: string,
  options: { readonly hadToolCalls?: boolean } = {},
): boolean {
  const sentence = matchProgressPlanSentence(text)
  if (sentence === undefined) return false
  return options.hadToolCalls === true || looksLikeMultiStepPlan(sentence)
}

/** Detect a completed turn whose visible text is only an intermediate plan. */
export function detectProgressOnlyTurn(
  events: readonly AgentEventEnvelope[],
  options: { readonly hadToolCalls?: boolean } = {},
): boolean {
  const hadToolCalls = options.hadToolCalls
    ?? events.some(envelope => envelope.event.kind === 'tool-call')
  return isProgressOnlyAssistantText(assistantTextFromEvents(events), { hadToolCalls })
}

/** Prompt sent once to a sandbox Agent that stopped on a progress message. */
export function autoContinuationPrompt(): string {
  return [
    '[SHE host auto-continuation]',
    'Your previous response ended with an intermediate progress or plan message instead of the final deliverable.',
    'Continue the same task now. Do not end your turn with a plan or progress update; complete the remaining work and output the complete final result.',
    'If the requested work is already complete, provide the complete final answer now.',
    '[/SHE host auto-continuation]',
  ].join('\n')
}
