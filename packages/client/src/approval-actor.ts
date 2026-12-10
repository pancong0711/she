/** Per-action HMAC actor headers for trusted connector approval requests. */

import { createHmac } from 'node:crypto'

export interface SheApprovalActorAuth {
  readonly actor:
    | { readonly kind: 'user'; readonly id: string }
    | { readonly kind: 'leader'; readonly id: string; readonly grantId: string }
  /** Shared with control-plane's SHE_APPROVAL_ACTOR_SECRET_FILE. */
  readonly secret: string
}

export const SHE_APPROVAL_ACTOR_HEADERS = {
  kind: 'x-she-approval-actor-kind',
  id: 'x-she-approval-actor-id',
  grantId: 'x-she-approval-actor-grant-id',
  timestamp: 'x-she-approval-actor-timestamp',
  signature: 'x-she-approval-actor-signature',
} as const

/**
 * Creates the headers for one approval action. Canonical payload:
 * timestamp, method, pathname, actor kind, actor id, grant id.
 */
export function approvalActorHeaders(
  auth: SheApprovalActorAuth,
  method: 'POST',
  pathname: string,
  now: number = Date.now(),
): Record<string, string> {
  const secret = auth.secret.trim()
  if (secret === '') throw new Error('approval actor secret must not be empty')
  const actorId = auth.actor.id.trim()
  if (actorId === '') throw new Error('approval actor id must not be empty')
  const grantId = auth.actor.kind === 'leader' ? auth.actor.grantId.trim() : ''
  if (auth.actor.kind === 'leader' && grantId === '') throw new Error('leader approval actor requires a grant id')
  const timestamp = String(now)
  const payload = [timestamp, method.toUpperCase(), pathname, auth.actor.kind, actorId, grantId].join('\n')
  const signature = createHmac('sha256', secret).update(payload).digest('base64url')
  return {
    [SHE_APPROVAL_ACTOR_HEADERS.kind]: auth.actor.kind,
    [SHE_APPROVAL_ACTOR_HEADERS.id]: actorId,
    ...(grantId === '' ? {} : { [SHE_APPROVAL_ACTOR_HEADERS.grantId]: grantId }),
    [SHE_APPROVAL_ACTOR_HEADERS.timestamp]: timestamp,
    [SHE_APPROVAL_ACTOR_HEADERS.signature]: signature,
  }
}
