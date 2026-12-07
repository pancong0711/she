/** Flat Team and topic active-agent HTTP routes. */

import type {
  AddTeamMemberRequest,
  AssignTopicTeamRequest,
  CreateTeamRequest,
  SetActiveAgentRequest,
  TeamLeaderCandidateView,
  TeamMemberView,
  TeamView,
  TopicActiveAgentView,
  UpdateTeamMemberRequest,
} from '@she/protocol'
import { sheError } from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface TeamManagementHandlers {
  listTeams(): Promise<readonly TeamView[]>
  getTeam(teamId: string): Promise<TeamView | undefined>
  listMembers(teamId: string): Promise<readonly TeamMemberView[] | undefined>
  createTeam(input: CreateTeamRequest): Promise<TeamView>
  addMember(teamId: string, input: AddTeamMemberRequest): Promise<TeamView>
  updateMember(teamId: string, agentId: string, input: UpdateTeamMemberRequest): Promise<TeamView>
  removeMember(teamId: string, agentId: string): Promise<TeamView>
  listLeaders(teamId: string): Promise<readonly TeamLeaderCandidateView[] | undefined>
  assignTopicTeam(topicId: string, input: AssignTopicTeamRequest): Promise<{ readonly topicId: string; readonly teamId: string; readonly activeAgentId?: string }>
  setActiveAgent(topicId: string, input: SetActiveAgentRequest): Promise<{ readonly topicId: string; readonly teamId: string; readonly activeAgentId: string }>
  getActiveAgent(topicId: string): Promise<TopicActiveAgentView>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCreateTeamRequest(value: unknown): value is CreateTeamRequest {
  return isRecord(value) && typeof value.name === 'string' && value.name.trim() !== ''
}

function isAddMemberRequest(value: unknown): value is AddTeamMemberRequest {
  return isRecord(value)
    && typeof value.agentId === 'string'
    && value.agentId.trim() !== ''
    && (value.canExecute === undefined || typeof value.canExecute === 'boolean')
    && (value.canDelegate === undefined || typeof value.canDelegate === 'boolean')
    && (value.canReadTeamResults === undefined || typeof value.canReadTeamResults === 'boolean')
    && (value.canCancelOwnChildren === undefined || typeof value.canCancelOwnChildren === 'boolean')
    && (value.allowedDelegateTargets === undefined || (Array.isArray(value.allowedDelegateTargets) && value.allowedDelegateTargets.every(item => typeof item === 'string')))
    && (value.modelPolicy === undefined || isRecord(value.modelPolicy))
}

function isUpdateMemberRequest(value: unknown): value is UpdateTeamMemberRequest {
  return isRecord(value)
    && (value.canExecute === undefined || typeof value.canExecute === 'boolean')
    && (value.canDelegate === undefined || typeof value.canDelegate === 'boolean')
    && (value.canReadTeamResults === undefined || typeof value.canReadTeamResults === 'boolean')
    && (value.canCancelOwnChildren === undefined || typeof value.canCancelOwnChildren === 'boolean')
    && (value.allowedDelegateTargets === undefined || (Array.isArray(value.allowedDelegateTargets) && value.allowedDelegateTargets.every(item => typeof item === 'string')))
    && (value.modelPolicy === undefined || value.modelPolicy === null || isRecord(value.modelPolicy))
}

function isAssignTopicTeamRequest(value: unknown): value is AssignTopicTeamRequest {
  return isRecord(value) && typeof value.teamId === 'string' && value.teamId.trim() !== ''
    && (value.activeAgentId === undefined || (typeof value.activeAgentId === 'string' && value.activeAgentId.trim() !== ''))
}

function isSetActiveAgentRequest(value: unknown): value is SetActiveAgentRequest {
  return isRecord(value) && typeof value.agentId === 'string' && value.agentId.trim() !== ''
}

export async function handleTeamRoutes(context: RouteContext, handlers: TeamManagementHandlers | undefined): Promise<boolean> {
  const { request, response, url, readJson } = context
  const writeError = (error: unknown): void => {
    const mapped = domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
  }
  const notConfigured = (): void => {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'team management is not configured')))
  }

  if (url.pathname === '/v1/teams' && (request.method === 'GET' || request.method === 'POST')) {
    if (handlers === undefined) { notConfigured(); return true }
    if (request.method === 'GET') {
      jsonWrite(response, 200, resultOk(await handlers.listTeams()))
      return true
    }
    const body = await readJson()
    if (!isCreateTeamRequest(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid create team request')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.createTeam(body)))
    } catch (error) { writeError(error) }
    return true
  }

  const teamMatch = /^\/v1\/teams\/([^/]+)$/.exec(url.pathname)
  if (teamMatch !== null && request.method === 'GET') {
    if (handlers === undefined) { notConfigured(); return true }
    const teamId = decodeURIComponent(teamMatch[1] ?? '')
    const team = await handlers.getTeam(teamId)
    if (team === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'team not found')))
    else jsonWrite(response, 200, resultOk(team))
    return true
  }

  const leadersMatch = /^\/v1\/teams\/([^/]+)\/leaders$/.exec(url.pathname)
  if (leadersMatch !== null && request.method === 'GET') {
    if (handlers === undefined) { notConfigured(); return true }
    const teamId = decodeURIComponent(leadersMatch[1] ?? '')
    const leaders = await handlers.listLeaders(teamId)
    if (leaders === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'team not found')))
    else jsonWrite(response, 200, resultOk(leaders))
    return true
  }

  const memberMatch = /^\/v1\/teams\/([^/]+)\/members$/.exec(url.pathname)
  if (memberMatch !== null && (request.method === 'GET' || request.method === 'POST')) {
    if (handlers === undefined) { notConfigured(); return true }
    const teamId = decodeURIComponent(memberMatch[1] ?? '')
    if (request.method === 'GET') {
      const members = await handlers.listMembers(teamId)
      if (members === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'team not found')))
      else jsonWrite(response, 200, resultOk(members))
      return true
    }
    const body = await readJson()
    if (!isAddMemberRequest(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid add team member request')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.addMember(teamId, body)))
    } catch (error) { writeError(error) }
    return true
  }

  const memberIdMatch = /^\/v1\/teams\/([^/]+)\/members\/([^/]+)$/.exec(url.pathname)
  if (memberIdMatch !== null && (request.method === 'PATCH' || request.method === 'DELETE')) {
    if (handlers === undefined) { notConfigured(); return true }
    const teamId = decodeURIComponent(memberIdMatch[1] ?? '')
    const agentId = decodeURIComponent(memberIdMatch[2] ?? '')
    try {
      if (request.method === 'DELETE') {
        jsonWrite(response, 200, resultOk(await handlers.removeMember(teamId, agentId)))
        return true
      }
      const body = await readJson()
      if (!isUpdateMemberRequest(body)) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid update team member request')))
        return true
      }
      jsonWrite(response, 200, resultOk(await handlers.updateMember(teamId, agentId, body)))
    } catch (error) { writeError(error) }
    return true
  }

  const topicTeamMatch = /^\/v1\/topics\/([^/]+)\/team$/.exec(url.pathname)
  if (topicTeamMatch !== null && request.method === 'POST') {
    if (handlers === undefined) { notConfigured(); return true }
    const body = await readJson()
    if (!isAssignTopicTeamRequest(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid assign topic team request')))
      return true
    }
    const topicId = decodeURIComponent(topicTeamMatch[1] ?? '')
    try {
      jsonWrite(response, 200, resultOk(await handlers.assignTopicTeam(topicId, body)))
    } catch (error) { writeError(error) }
    return true
  }

  const activeAgentMatch = /^\/v1\/topics\/([^/]+)\/active-agent$/.exec(url.pathname)
  if (activeAgentMatch !== null && (request.method === 'GET' || request.method === 'POST')) {
    if (handlers === undefined) { notConfigured(); return true }
    const topicId = decodeURIComponent(activeAgentMatch[1] ?? '')
    if (request.method === 'GET') {
      try {
        jsonWrite(response, 200, resultOk(await handlers.getActiveAgent(topicId)))
      } catch (error) { writeError(error) }
      return true
    }
    const body = await readJson()
    if (!isSetActiveAgentRequest(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid set active agent request')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.setActiveAgent(topicId, body)))
    } catch (error) { writeError(error) }
    return true
  }

  return false
}
