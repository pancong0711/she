/** Read-only TeamGroup authorization summary API. */

import type { TeamAuthorizationSummaryView } from '@she/protocol'
import { getResult } from './http.js'

export async function loadTeamAuthorizationSummary(
  teamGroupId: string,
  signal?: AbortSignal,
): Promise<TeamAuthorizationSummaryView> {
  return await getResult<TeamAuthorizationSummaryView>(
    `/v1/agent-groups/${encodeURIComponent(teamGroupId)}/authorization-summary`,
    signal,
  )
}
