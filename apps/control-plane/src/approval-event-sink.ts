/** Persist Approval Kernel lifecycle events into the durable domain event stream. */

import type { ApprovalEvent, ApprovalRecord } from '@she/approval'
import type { EventStore, IdGenerator } from '@she/core'
import { approvalRecordToView } from '@she/control'

export interface ApprovalEventSinkOptions {
  readonly events: EventStore
  readonly ids: IdGenerator
  readonly getApproval: (approvalId: string) => Promise<ApprovalRecord | undefined>
}

const APPROVAL_EVENT_TYPES = new Set([
  'approval.requested',
  'approval.evaluated',
  'approval.resolved',
  'approval.cancelled',
  'approval.expired',
  'approval.reply_failed',
])

export function createApprovalEventSink(options: ApprovalEventSinkOptions): (event: ApprovalEvent) => Promise<void> {
  return async event => {
    if (!APPROVAL_EVENT_TYPES.has(event.type)) return
    const record = await options.getApproval(event.approvalId)
    if (record === undefined) return
    const context = record.request.context
    await options.events.append([{
      eventId: options.ids.next('event'),
      aggregateType: 'approval',
      aggregateId: event.approvalId,
      type: event.type,
      occurredAt: event.at,
      idempotencyKey: `approval:${event.approvalId}:${event.type}:${String(event.at)}`,
      payload: {
        approvalId: event.approvalId,
        kind: record.request.kind,
        ...(context?.taskId === undefined ? {} : { taskId: context.taskId }),
        ...(context?.topicId === undefined ? {} : { topicId: context.topicId }),
        ...(context?.teamGroupId === undefined ? {} : { teamGroupId: context.teamGroupId }),
        approval: approvalRecordToView(record),
      },
    }])
  }
}
