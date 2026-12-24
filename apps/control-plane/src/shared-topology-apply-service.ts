/** Per-operation Save & Apply engine for shared-folder topology drafts. */

import type { Clock, EventStore, IdGenerator } from '@she/core'
import { TopicManagementError } from '@she/control'
import type {
  CrossTeamCoordinatorShareRequest,
  CrossTeamCoordinatorShareView,
  SharedTopologyApplyItemResult,
  SharedTopologyApplyOperation,
  SharedTopologyApplyRequest,
  SharedTopologyApplyResult,
  TeamSharedFolderSyncView,
} from '@she/protocol'

const MAX_OPERATIONS = 50

export interface SharedTopologyApplyServiceDeps {
  readonly syncTeam: (input: { readonly teamGroupId: string; readonly rebind?: boolean }) => Promise<TeamSharedFolderSyncView>
  readonly bind: (
    resourceId: string,
    agentId: string,
    input: { readonly mode: 'ro' | 'rw'; readonly rebind?: boolean },
  ) => Promise<unknown>
  readonly unbind: (
    resourceId: string,
    agentId: string,
    options: { readonly rebind?: boolean },
  ) => Promise<unknown>
  readonly crossTeamShare: (input: CrossTeamCoordinatorShareRequest, actor?: string) => Promise<CrossTeamCoordinatorShareView>
  readonly crossTeamRevoke: (input: CrossTeamCoordinatorShareRequest, actor?: string) => Promise<CrossTeamCoordinatorShareView>
  readonly events: Pick<EventStore, 'append'>
  readonly ids: IdGenerator
  readonly clock: Clock
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TopicManagementError('invalid_request', `${field} must be a non-empty string`)
  }
  return value.trim()
}

function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw new TopicManagementError('invalid_request', `${field} must be a boolean`)
  return value
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined
  return requiredText(value, field)
}

function normalizeOperation(value: unknown, index: number): SharedTopologyApplyOperation {
  if (!isRecord(value) || typeof value.kind !== 'string') {
    throw new TopicManagementError('invalid_request', `operations[${String(index)}] must contain a kind`)
  }
  if (value.kind === 'team-sync') {
    const rebind = optionalBoolean(value.rebind, `operations[${String(index)}].rebind`)
    return {
      kind: 'team-sync',
      teamGroupId: requiredText(value.teamGroupId, `operations[${String(index)}].teamGroupId`),
      ...(rebind === undefined ? {} : { rebind }),
    }
  }
  if (value.kind === 'workspace-bind') {
    if (value.mode !== 'ro' && value.mode !== 'rw') {
      throw new TopicManagementError('invalid_request', `operations[${String(index)}].mode must be ro or rw`)
    }
    const rebind = optionalBoolean(value.rebind, `operations[${String(index)}].rebind`)
    return {
      kind: 'workspace-bind',
      resourceId: requiredText(value.resourceId, `operations[${String(index)}].resourceId`),
      agentId: requiredText(value.agentId, `operations[${String(index)}].agentId`),
      mode: value.mode,
      ...(rebind === undefined ? {} : { rebind }),
    }
  }
  if (value.kind === 'workspace-unbind') {
    const rebind = optionalBoolean(value.rebind, `operations[${String(index)}].rebind`)
    return {
      kind: 'workspace-unbind',
      resourceId: requiredText(value.resourceId, `operations[${String(index)}].resourceId`),
      agentId: requiredText(value.agentId, `operations[${String(index)}].agentId`),
      ...(rebind === undefined ? {} : { rebind }),
    }
  }
  if (value.kind === 'cross-team-share' || value.kind === 'cross-team-revoke') {
    const sourceTeamId = optionalText(value.sourceTeamId, `operations[${String(index)}].sourceTeamId`)
    const targetTeamId = optionalText(value.targetTeamId, `operations[${String(index)}].targetTeamId`)
    return {
      kind: value.kind,
      sourceAgentId: requiredText(value.sourceAgentId, `operations[${String(index)}].sourceAgentId`),
      targetAgentId: requiredText(value.targetAgentId, `operations[${String(index)}].targetAgentId`),
      ...(sourceTeamId === undefined ? {} : { sourceTeamId }),
      ...(targetTeamId === undefined ? {} : { targetTeamId }),
    }
  }
  throw new TopicManagementError('invalid_request', `operations[${String(index)}].kind is not supported`)
}

export class SharedTopologyApplyService {
  constructor(private readonly deps: SharedTopologyApplyServiceDeps) {}

  async apply(input: SharedTopologyApplyRequest, actor = 'owner'): Promise<SharedTopologyApplyResult> {
    if (!isRecord(input) || !Array.isArray(input.operations)) {
      throw new TopicManagementError('invalid_request', 'operations must be an array')
    }
    if (input.operations.length === 0) {
      throw new TopicManagementError('invalid_request', 'operations must not be empty')
    }
    if (input.operations.length > MAX_OPERATIONS) {
      throw new TopicManagementError('invalid_request', `operations must contain at most ${String(MAX_OPERATIONS)} items`)
    }
    const operations = input.operations.map((operation, index) => normalizeOperation(operation, index))
    const results: SharedTopologyApplyItemResult[] = []
    for (const [index, operation] of operations.entries()) {
      try {
        await this.applyOne(operation, actor)
        results.push({ index, kind: operation.kind, status: 'applied' })
      } catch (error) {
        results.push({
          index,
          kind: operation.kind,
          status: 'failed',
          reason: error instanceof Error ? error.message : String(error),
        })
      }
    }
    const applied = results.filter(item => item.status === 'applied').length
    const failed = results.length - applied
    const payload = {
      operationCount: operations.length,
      applied,
      failed,
      operationKinds: operations.map(operation => operation.kind),
      actor,
    }
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'sandbox',
      aggregateId: 'shared-topology',
      type: 'shared_topology.applied',
      occurredAt: this.deps.clock.now(),
      payload,
    }]).catch(() => undefined)
    return { applied, failed, results }
  }

  private async applyOne(operation: SharedTopologyApplyOperation, actor: string): Promise<void> {
    switch (operation.kind) {
      case 'team-sync':
        await this.deps.syncTeam({
          teamGroupId: operation.teamGroupId,
          ...(operation.rebind === undefined ? {} : { rebind: operation.rebind }),
        })
        return
      case 'workspace-bind':
        await this.deps.bind(operation.resourceId, operation.agentId, {
          mode: operation.mode,
          ...(operation.rebind === undefined ? {} : { rebind: operation.rebind }),
        })
        return
      case 'workspace-unbind':
        await this.deps.unbind(operation.resourceId, operation.agentId, {
          ...(operation.rebind === undefined ? {} : { rebind: operation.rebind }),
        })
        return
      case 'cross-team-share':
        await this.deps.crossTeamShare({
          sourceAgentId: operation.sourceAgentId,
          targetAgentId: operation.targetAgentId,
          ...(operation.sourceTeamId === undefined ? {} : { sourceTeamId: operation.sourceTeamId }),
          ...(operation.targetTeamId === undefined ? {} : { targetTeamId: operation.targetTeamId }),
        }, actor)
        return
      case 'cross-team-revoke':
        await this.deps.crossTeamRevoke({
          sourceAgentId: operation.sourceAgentId,
          targetAgentId: operation.targetAgentId,
          ...(operation.sourceTeamId === undefined ? {} : { sourceTeamId: operation.sourceTeamId }),
          ...(operation.targetTeamId === undefined ? {} : { targetTeamId: operation.targetTeamId }),
        }, actor)
        return
    }
  }
}
