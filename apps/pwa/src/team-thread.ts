/** Pure helpers for grouping TeamGroup messages into coordination threads. */

import type { CommunicationMessageView } from '@she/protocol'

export interface MessageThreadView {
  readonly id: string
  readonly messages: readonly CommunicationMessageView[]
  readonly participants: readonly string[]
  readonly states: readonly string[]
  readonly lastAt: number
}

export function groupMessageThreads(messages: readonly CommunicationMessageView[]): readonly MessageThreadView[] {
  const groups = new Map<string, CommunicationMessageView[]>()
  for (const message of messages) {
    const key = message.threadId ?? `message:${message.id}`
    const rows = groups.get(key) ?? []
    rows.push(message)
    groups.set(key, rows)
  }
  return [...groups.entries()].map(([id, rows]) => {
    const ordered = [...rows].sort((left, right) => left.createdAt - right.createdAt)
    const participants = [...new Set(ordered.flatMap(message => [message.senderAgentId, message.recipientAgentId])
      .filter((agentId): agentId is string => agentId !== undefined))]
    return {
      id,
      messages: ordered,
      participants,
      states: [...new Set(ordered.map(message => message.state))],
      lastAt: ordered.at(-1)?.createdAt ?? 0,
    }
  }).sort((left, right) => right.lastAt - left.lastAt)
}
