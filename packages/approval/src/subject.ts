/** Cross-domain helpers for immutable approval subjects. */

import type { ApprovalSubjectRef } from './types.js'

/**
 * Minimal structural input owned by the Task/Proposal line. The approval
 * package intentionally does not import @she/core or know the rest of a
 * TaskProposal.
 */
export interface TaskProposalApprovalSource {
  readonly proposalId: string
  readonly planVersion: number
  readonly planDigest: string
}

export function taskExecutionApprovalSubject(source: TaskProposalApprovalSource): ApprovalSubjectRef {
  if (source.proposalId.trim() === '') throw new Error('proposalId must not be empty')
  if (!Number.isSafeInteger(source.planVersion) || source.planVersion < 1) {
    throw new Error('planVersion must be a positive safe integer')
  }
  if (source.planDigest.trim() === '') throw new Error('planDigest must not be empty')
  return {
    kind: 'task_proposal',
    id: source.proposalId,
    version: `plan-v${String(source.planVersion)}`,
    digest: source.planDigest,
  }
}

/** True only when the approval still points at the current subject version/digest. */
export function approvalSubjectMatches(
  subject: ApprovalSubjectRef,
  current: Pick<ApprovalSubjectRef, 'kind' | 'id' | 'version'> & { readonly digest?: string },
): boolean {
  if (subject.kind !== current.kind || subject.id !== current.id || subject.version !== current.version) return false
  if (subject.digest === undefined && current.digest === undefined) return true
  return subject.digest === current.digest
}
