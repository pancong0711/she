/** Shared PWA chat message view model and presentation helpers. */

import type { AgentInteractionField, AnyApprovalView } from './api'

export interface ChatMessage {
  readonly id: string
  readonly role: 'user' | 'assistant' | 'system' | 'tool' | 'interaction' | 'approval'
  text: string
  readonly at: number
  taskId?: string
  status?: 'running' | 'completed' | 'failed' | 'interrupted'
  interaction?: {
    readonly interactionId: string
    readonly title: string
    readonly body?: string
    readonly fields: readonly AgentInteractionField[]
    resolved?: boolean
  }
  replyBusy?: boolean
  approval?: AnyApprovalView
  approvalBusy?: boolean
}

export function sessionHue(sessionId: string): number {
  let hash = 0
  for (const character of sessionId) hash = (hash * 31 + character.charCodeAt(0)) % 360
  return hash
}

export function sessionStyle(sessionId: string): Record<string, string> {
  return { '--session-hue': String(sessionHue(sessionId)) }
}

export function interactionAnswersReady(
  fields: readonly AgentInteractionField[],
  answers: Readonly<Record<string, string>>,
): boolean {
  return fields.every(field => field.required !== true || (answers[field.key]?.trim() ?? '') !== '')
}
