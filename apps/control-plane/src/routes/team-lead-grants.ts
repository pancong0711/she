/** Scoped Team coordinator grant management API. */

import type { CreateTeamLeadGrantRequest, RevokeTeamLeadGrantRequest, TeamLeadGrantView } from '@she/protocol'
import { sheError } from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import { isCreateTeamLeadGrantRequest, isRevokeTeamLeadGrantRequest } from '../http/validation.js'
import type { RouteContext } from './types.js'

export interface TeamLeadGrantRouteHandlers {
  list(input: { readonly teamGroupId?: string; readonly rootTaskId?: string }): Promise<readonly TeamLeadGrantView[]>
  create(input: CreateTeamLeadGrantRequest, actorId: string): Promise<TeamLeadGrantView>
  revoke(grantId: string, input: RevokeTeamLeadGrantRequest, actorId: string): Promise<TeamLeadGrantView>
}

export async function handleTeamLeadGrantRoutes(
  context: RouteContext,
  handlers: TeamLeadGrantRouteHandlers | undefined,
): Promise<boolean> {
  const { request, response, url, readJson } = context
  if (url.pathname === '/v1/team-lead-grants' && (request.method === 'GET' || request.method === 'POST')) {
    if (handlers === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'team lead grants are not configured')))
      return true
    }
    try {
      if (request.method === 'GET') {
        const teamGroupId = url.searchParams.get('teamGroupId') ?? undefined
        const rootTaskId = url.searchParams.get('rootTaskId') ?? undefined
        jsonWrite(response, 200, resultOk(await handlers.list({
          ...(teamGroupId === undefined ? {} : { teamGroupId }),
          ...(rootTaskId === undefined ? {} : { rootTaskId }),
        })))
        return true
      }
      const body = await readJson()
      if (!isCreateTeamLeadGrantRequest(body)) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid team lead grant request')))
        return true
      }
      jsonWrite(response, 200, resultOk(await handlers.create(body, 'local-owner')))
    } catch (error) {
      const mapped = domainErrorToHttp(error)
      jsonWrite(response, mapped.status, resultErr(mapped.error))
    }
    return true
  }

  const revokeMatch = /^\/v1\/team-lead-grants\/([^/]+)\/revoke$/.exec(url.pathname)
  if (request.method === 'POST' && revokeMatch !== null) {
    if (handlers === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'team lead grants are not configured')))
      return true
    }
    try {
      const body = await readJson()
      if (!isRevokeTeamLeadGrantRequest(body)) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid revoke request')))
        return true
      }
      jsonWrite(response, 200, resultOk(await handlers.revoke(
        decodeURIComponent(revokeMatch[1] ?? ''),
        body,
        'local-owner',
      )))
    } catch (error) {
      const mapped = domainErrorToHttp(error)
      jsonWrite(response, mapped.status, resultErr(mapped.error))
    }
    return true
  }
  return false
}
