/** Pure inbox reduction helpers for live Gateway approval events. */

import type { AnyApprovalView, ApprovalListQuery } from '@she/protocol'

function nonEmpty(value: string | undefined): string | undefined {
  const text = value?.trim()
  return text === undefined || text === '' ? undefined : text
}

/** Whether one approval belongs in the inbox for the active server filters. */
export function approvalMatchesQuery(approval: AnyApprovalView, query: ApprovalListQuery): boolean {
  if (query.kind !== undefined && approval.request.kind !== query.kind) return false
  if (query.status !== undefined && approval.status !== query.status) return false
  const context = approval.request.context
  if (nonEmpty(query.topicId) !== undefined && context?.topicId !== nonEmpty(query.topicId)) return false
  if (nonEmpty(query.taskId) !== undefined && context?.taskId !== nonEmpty(query.taskId)) return false
  if (nonEmpty(query.teamGroupId) !== undefined && context?.teamGroupId !== nonEmpty(query.teamGroupId)) return false
  return true
}

/**
 * Upsert one approval into a filtered inbox. A status transition can move a
 * record out of the current filter (for example pending -> approved), so this
 * deliberately removes the old copy before deciding whether to reinsert it.
 * Results stay ordered by request time, newest first.
 */
export function upsertApprovalInbox(
  current: readonly AnyApprovalView[],
  approval: AnyApprovalView,
  query: ApprovalListQuery,
): readonly AnyApprovalView[] {
  const approvalId = approval.request.approvalId
  const next = current.filter(item => item.request.approvalId !== approvalId)
  if (approvalMatchesQuery(approval, query)) next.push(approval)
  return next.sort((left, right) =>
    right.request.requestedAt - left.request.requestedAt
    || left.request.approvalId.localeCompare(right.request.approvalId))
}
