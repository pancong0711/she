/** Pure helpers for displaying task reports and gateway render events in the PWA chat. */

import type { RenderIntent } from '@she/protocol'

/**
 * Remove the deterministic SHE report header so the chat shows the agent's
 * answer rather than file metadata. Unknown/empty reports are returned as-is
 * after trimming.
 */
export function extractAgentReportText(markdown: string): string {
  const normalized = String(markdown ?? '').replace(/\r\n/g, '\n')
  const header = /^# SHE task report\n\n(?:- [^\n]*\n)+\n?/
  return normalized.replace(header, '').trim()
}

/** Flatten gateway render intents into the incremental text shown in chat. */
export function renderIntentText(intents: readonly RenderIntent[] | undefined): string {
  if (intents === undefined || intents.length === 0) return ''
  return intents.map(intent => {
    if (intent.kind === 'text') return intent.text
    if (intent.kind === 'progress') return intent.label ?? intent.stage
    if (intent.kind === 'status') return intent.label
    if (intent.kind === 'card') return intent.title ?? 'SHE card'
    if (intent.kind === 'approval') return intent.title
    if (intent.kind === 'form') return intent.title
    if (intent.kind === 'file') return `file: ${intent.artifact.fileName}`
    return ''
  }).filter(Boolean).join('\n')
}
