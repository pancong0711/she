/** TaskProposal management API for the PWA. */

import type { TaskProposalView } from '@she/protocol'
import { getResult, mutateResult } from './http.js'

export async function loadProposal(proposalId: string, signal?: AbortSignal): Promise<TaskProposalView> {
  return await getResult<TaskProposalView>(`/v1/proposals/${encodeURIComponent(proposalId)}`, signal)
}

/** Retry the durable WorkTask materialization intent of an approved proposal. */
export async function retryProposalMaterialization(proposalId: string): Promise<TaskProposalView> {
  return await mutateResult<TaskProposalView>('POST', `/v1/proposals/${encodeURIComponent(proposalId)}/materialize`)
}
