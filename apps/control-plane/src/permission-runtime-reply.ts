/** Maps a resolved permission approval back to the owning agent runtime. */

import type { ApprovalRecord, PermissionReplyTarget } from '@she/approval'
import { permissionReplyTarget } from '@she/approval'
import type { AgentAdapter } from '@she/agent-sdk'
import type { AgentSessionRepository } from '@she/core'

export interface PermissionRuntimeReplyDeps {
  readonly sessions: Pick<AgentSessionRepository, 'get'>
  readonly resolveAgent: (agentId: string) => Promise<{ readonly agent: AgentAdapter }>
}

/**
 * Delivers the selected permission option to the runtime session. Throws on
 * any missing/mismatched target so ApprovalService can mark reply_failed.
 */
export async function replyPermissionToRuntime(
  record: ApprovalRecord,
  deps: PermissionRuntimeReplyDeps,
): Promise<PermissionReplyTarget> {
  const target = permissionReplyTarget(record)
  if (target === undefined) throw new Error(`approval ${record.request.approvalId} has no runtime permission reply target`)
  const session = await deps.sessions.get(target.agentSessionId)
  if (session === undefined) {
    throw new Error(`agent session not found for permission reply: ${target.agentSessionId}`)
  }
  if (session.agentId !== target.agentId) {
    throw new Error(`permission target agent mismatch: ${target.agentId} != ${session.agentId}`)
  }
  if (session.externalSessionId === undefined || session.externalSessionId.trim() === '') {
    throw new Error(`agent session has no external session id: ${target.agentSessionId}`)
  }
  const runtime = await deps.resolveAgent(session.agentId)
  if (runtime.agent.replyInteraction === undefined) {
    throw new Error(`agent runtime does not support interaction replies: ${session.agentId}`)
  }
  await runtime.agent.replyInteraction(session.externalSessionId, target.permissionId, {
    optionId: target.optionId,
  })
  return target
}
