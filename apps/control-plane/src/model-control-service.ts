/** Unified Agent/session/group model selection control. */

import type { AgentGroupRepository, AgentSessionRepository, Clock } from '@she/core'
import { TopicManagementError } from '@she/control'
import { sheError } from '@she/protocol'
import type {
  AgentDiagnosticsView,
  AgentInstanceView,
  AgentModelCatalogView,
  AgentModelOptionView,
  AgentModelRef,
  AgentModelUpdateResultView,
  AgentSessionView,
  GroupAgentModelUpdateRequest,
  GroupAgentModelUpdateResultView,
  UpdateAgentRegistrationRequest,
} from '@she/protocol'
import { topicSessionView } from './topic-query-service.js'

export interface ModelControlServiceDeps {
  readonly groups: AgentGroupRepository
  readonly sessions: AgentSessionRepository
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined> | AgentInstanceView | undefined
  readonly diagnostics: (agentId: string) => Promise<AgentDiagnosticsView | undefined> | AgentDiagnosticsView | undefined
  readonly updateAgent: (agentId: string, input: UpdateAgentRegistrationRequest) => Promise<AgentInstanceView | undefined>
  readonly selectRuntimeSessionModel: (agentId: string, externalSessionId: string, model: AgentModelRef) => Promise<boolean>
  readonly clock: Clock
}

function modelMatches(option: AgentModelOptionView, model: AgentModelRef): boolean {
  return option.providerId === model.providerId
    && option.modelId === model.modelId
    && (model.routeId === undefined || option.routeId === undefined || model.routeId === option.routeId)
}

function supportsLiveSwitch(diagnostics: AgentDiagnosticsView): boolean {
  return diagnostics.info?.adapter === 'dsh' && diagnostics.info?.runtime === 'http'
}

export class ModelControlService {
  constructor(private readonly deps: ModelControlServiceDeps) {}

  async agentCatalog(agentId: string): Promise<AgentModelCatalogView | undefined> {
    const diagnostics = await this.deps.diagnostics(agentId)
    if (diagnostics === undefined) return undefined
    return {
      agentId,
      ...(diagnostics.agent.model === undefined ? {} : { current: diagnostics.agent.model }),
      models: diagnostics.models,
      supportsLiveSwitch: supportsLiveSwitch(diagnostics),
      checkedAt: diagnostics.checkedAt,
    }
  }

  async setAgentModel(agentId: string, model: AgentModelRef | null): Promise<AgentModelCatalogView | undefined> {
    const diagnostics = await this.deps.diagnostics(agentId)
    if (diagnostics === undefined) return undefined
    if (model !== null && !diagnostics.models.some(option => modelMatches(option, model))) {
      throw new TopicManagementError('invalid_request', `model is not available for agent ${agentId}: ${model.providerId}/${model.modelId}`)
    }
    const updated = await this.deps.updateAgent(agentId, { model })
    if (updated === undefined) return undefined
    return await this.agentCatalog(agentId)
  }

  async setSessionModel(sessionId: string, model: AgentModelRef): Promise<AgentSessionView> {
    const session = await this.deps.sessions.get(sessionId)
    if (session === undefined) throw new TopicManagementError('not_found', `agent session not found: ${sessionId}`)
    const catalog = await this.agentCatalog(session.agentId)
    if (catalog === undefined) throw new TopicManagementError('not_found', `agent not found: ${session.agentId}`)
    if (!catalog.models.some(option => modelMatches(option, model))) {
      throw new TopicManagementError('invalid_request', `model is not available for agent ${session.agentId}: ${model.providerId}/${model.modelId}`)
    }
    if (session.externalSessionId !== undefined && session.externalSessionId !== '') {
      await this.deps.selectRuntimeSessionModel(session.agentId, session.externalSessionId, model).catch(() => false)
    }
    const updated = {
      ...session,
      updatedAt: this.deps.clock.now(),
      metadata: {
        ...(session.metadata ?? {}),
        ...(model.routeId === undefined ? {} : { modelRouteId: model.routeId }),
        modelProvider: model.providerId,
        modelId: model.modelId,
        ...(model.effort === undefined ? {} : { modelEffort: model.effort }),
        ...(model.variant === undefined ? {} : { modelVariant: model.variant }),
      },
    }
    await this.deps.sessions.save(updated)
    return topicSessionView(updated)
  }

  async groupCatalogs(groupId: string): Promise<readonly AgentModelCatalogView[]> {
    const group = await this.deps.groups.get(groupId)
    if (group === undefined) throw new TopicManagementError('not_found', `agent group not found: ${groupId}`)
    const members = (await this.deps.groups.listMembers(groupId)).filter(member => member.enabled)
    const catalogs: AgentModelCatalogView[] = []
    for (const member of members) {
      const catalog = await this.agentCatalog(member.agentId).catch(() => undefined)
      if (catalog !== undefined) catalogs.push(catalog)
    }
    return catalogs
  }

  async setGroupModels(groupId: string, input: GroupAgentModelUpdateRequest): Promise<GroupAgentModelUpdateResultView> {
    const group = await this.deps.groups.get(groupId)
    if (group === undefined) throw new TopicManagementError('not_found', `agent group not found: ${groupId}`)
    if (!group.enabled || group.archivedAt !== undefined) {
      throw new TopicManagementError('conflict', `agent group is unavailable: ${groupId}`)
    }
    const members = new Set((await this.deps.groups.listMembers(groupId)).filter(member => member.enabled).map(member => member.agentId))
    if (input.items.length === 0) throw new TopicManagementError('invalid_request', 'items must not be empty')
    const results: AgentModelUpdateResultView[] = []
    for (const item of input.items) {
      const agentId = item.agentId.trim()
      try {
        if (agentId === '') throw new TopicManagementError('invalid_request', 'agentId must not be empty')
        if (!members.has(agentId)) throw new TopicManagementError('conflict', `agent ${agentId} is not an enabled member of group ${groupId}`)
        const catalog = await this.setAgentModel(agentId, item.model)
        if (catalog === undefined) throw new TopicManagementError('not_found', `agent not found: ${agentId}`)
        results.push({
          agentId,
          ok: true,
          model: item.model,
        })
      } catch (error) {
        const code = error instanceof TopicManagementError
          ? error.code === 'invalid_transition' ? 'conflict' : error.code
          : 'internal'
        results.push({
          agentId,
          ok: false,
          error: sheError(code === 'internal' ? 'internal' : code, error instanceof Error ? error.message : String(error), { retryable: false }),
        })
      }
    }
    return { groupId, results, updatedAt: this.deps.clock.now() }
  }
}
