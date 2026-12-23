/** Request body validation for the control-plane HTTP routes. */

import type {
  CancelTaskRequest,
  CreateAgentSessionRequest,
  CreateConversationBindingRequest,
  CreateScheduleRequest,
  CreateTopicRequest,
  RetryTaskRequest,
  SubmitTaskRequest,
  UpdateAgentRegistrationRequest,
  UpdateScheduleRequest,
  UpdateTopicRequest,
} from '@she/protocol'
import { sheError } from '@she/protocol'
import { ControlPlaneHttpError } from './errors.js'

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseBoundedInt(raw: string | null, name: string, defaultValue: number, min: number, max: number): number {
  if (raw === null || raw.trim() === '') return defaultValue
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ControlPlaneHttpError(400, sheError('invalid_request', `${name} must be an integer between ${min} and ${max}`))
  }
  return value
}

function optionalStringArray(value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) return undefined
  return value as readonly string[]
}

export function isCreateTopicRequest(value: unknown): value is CreateTopicRequest {
  if (!isRecord(value)) return false
  return typeof value.title === 'string'
    && typeof value.workspaceKey === 'string'
    && (value.description === undefined || typeof value.description === 'string')
    && (value.defaultAgentId === undefined || typeof value.defaultAgentId === 'string')
    && (value.conversationKey === undefined || typeof value.conversationKey === 'string')
    && (value.concurrencyPolicy === undefined
      || value.concurrencyPolicy === 'serial'
      || value.concurrencyPolicy === 'per-agent'
      || value.concurrencyPolicy === 'per-session'
      || value.concurrencyPolicy === 'parallel')
    && (value.tags === undefined || optionalStringArray(value.tags) !== undefined)
}

export function isUpdateTopicRequest(value: unknown): value is UpdateTopicRequest {
  if (!isRecord(value)) return false
  return (value.title === undefined || typeof value.title === 'string')
    && (value.description === undefined || value.description === null || typeof value.description === 'string')
    && (value.workspaceKey === undefined || typeof value.workspaceKey === 'string')
    && (value.defaultAgentId === undefined || value.defaultAgentId === null || typeof value.defaultAgentId === 'string')
    && (value.concurrencyPolicy === undefined
      || value.concurrencyPolicy === 'serial'
      || value.concurrencyPolicy === 'per-agent'
      || value.concurrencyPolicy === 'per-session'
      || value.concurrencyPolicy === 'parallel')
    && (value.tags === undefined || value.tags === null || optionalStringArray(value.tags) !== undefined)
    && (value.status === undefined || value.status === 'active' || value.status === 'paused' || value.status === 'archived')
}

export function isCreateBindingRequest(value: unknown): value is CreateConversationBindingRequest {
  if (!isRecord(value) || typeof value.conversationKey !== 'string') return false
  return (value.connectorId === undefined || typeof value.connectorId === 'string')
    && (value.channel === undefined || typeof value.channel === 'string')
    && (value.externalChatId === undefined || typeof value.externalChatId === 'string')
    && (value.externalThreadId === undefined || typeof value.externalThreadId === 'string')
    && (value.displayName === undefined || typeof value.displayName === 'string')
}

function isTaskWorkerTarget(value: unknown): boolean {
  if (!isRecord(value) || typeof value.kind !== 'string') return false
  if (value.kind === 'agent') return typeof value.agentId === 'string' && value.agentId.trim() !== ''
  if (value.kind === 'worker_group') {
    return typeof value.groupId === 'string' && value.groupId.trim() !== '' && value.selection === 'one'
      && (value.grantId === undefined || typeof value.grantId === 'string')
      && (value.publicWorkerOptIn === undefined || typeof value.publicWorkerOptIn === 'boolean')
  }
  return false
}

export function isSubmitTaskRequest(value: unknown): value is SubmitTaskRequest {
  if (!isRecord(value) || typeof value.request !== 'string' || value.request.trim() === '') return false
  return (value.topicId === undefined || typeof value.topicId === 'string')
    && (value.conversationKey === undefined || typeof value.conversationKey === 'string')
    && (value.workspaceKey === undefined || typeof value.workspaceKey === 'string')
    && (value.workspaceWriteIntent === undefined
      || value.workspaceWriteIntent === 'workspace-root'
      || value.workspaceWriteIntent === 'personal-shared-folder')
    && (value.title === undefined || typeof value.title === 'string')
    && (value.agentId === undefined || typeof value.agentId === 'string')
    && (value.agentSessionId === undefined || typeof value.agentSessionId === 'string')
    && (value.sessionMode === undefined || value.sessionMode === 'new' || value.sessionMode === 'reuse' || value.sessionMode === 'resume')
    && (value.agentPreset === undefined || typeof value.agentPreset === 'string')
    && (value.sandboxName === undefined || typeof value.sandboxName === 'string')
    && (value.idempotencyKey === undefined || typeof value.idempotencyKey === 'string')
    && (value.scheduleId === undefined || typeof value.scheduleId === 'string')
    && (value.parentTaskId === undefined || typeof value.parentTaskId === 'string')
    && (value.target === undefined || isTaskWorkerTarget(value.target))
    && (value.requiredCapabilities === undefined || optionalStringArray(value.requiredCapabilities) !== undefined)
}

function isAgentModelRef(value: unknown): boolean {
  return isRecord(value)
    && typeof value.providerId === 'string' && value.providerId.trim() !== ''
    && typeof value.modelId === 'string' && value.modelId.trim() !== ''
    && (value.variant === undefined || typeof value.variant === 'string')
    && (value.effort === undefined || typeof value.effort === 'string')
}

export function isPutConversationRouteRequest(value: unknown): value is import('@she/protocol').PutConversationRouteRequest {
  if (!isRecord(value) || typeof value.agentId !== 'string') return false
  return (value.topicId === undefined || typeof value.topicId === 'string')
    && (value.agentSessionId === undefined || value.agentSessionId === null || typeof value.agentSessionId === 'string')
    && (value.selectedBy === undefined || (
      isRecord(value.selectedBy)
      && (value.selectedBy.kind === 'user' || value.selectedBy.kind === 'system' || value.selectedBy.kind === 'policy')
      && (value.selectedBy.id === undefined || typeof value.selectedBy.id === 'string')
    ))
}

const TEAM_LEAD_PERMISSIONS = new Set([
  'team.delegate_task', 'team.cancel_child_task', 'team.message_workers', 'team.send_federated_message',
])

export function isCreateTeamLeadGrantRequest(value: unknown): value is import('@she/protocol').CreateTeamLeadGrantRequest {
  if (!isRecord(value) || typeof value.leaderAgentId !== 'string' || !isRecord(value.scope)) return false
  if (!Array.isArray(value.permissions) || value.permissions.some(item => typeof item !== 'string' || !TEAM_LEAD_PERMISSIONS.has(item))) {
    if (value.permissions !== undefined) return false
  }
  const scope = value.scope
  const validScope = (scope.kind === 'conversation' && typeof scope.conversationKey === 'string')
    || (scope.kind === 'team' && typeof scope.teamGroupId === 'string')
    || (scope.kind === 'task' && typeof scope.rootTaskId === 'string')
  return validScope
    && (value.maxDelegationDepth === undefined || typeof value.maxDelegationDepth === 'number')
    && (value.maxFanout === undefined || typeof value.maxFanout === 'number')
    && (value.expiresAt === undefined || typeof value.expiresAt === 'number')
}

export function isRevokeTeamLeadGrantRequest(value: unknown): value is import('@she/protocol').RevokeTeamLeadGrantRequest {
  return isRecord(value) && (value.reason === undefined || typeof value.reason === 'string')
}

export function isSetAgentModelRequest(value: unknown): value is import('@she/protocol').SetAgentModelRequest {
  return isRecord(value) && (value.model === null || isAgentModelRef(value.model))
}

export function isGroupAgentModelUpdateRequest(value: unknown): value is import('@she/protocol').GroupAgentModelUpdateRequest {
  if (!isRecord(value) || !Array.isArray(value.items)) return false
  return value.items.every(item => isRecord(item)
    && typeof item.agentId === 'string'
    && (item.model === null || isAgentModelRef(item.model)))
}

export function isUpdateAgentRequest(value: unknown): value is UpdateAgentRegistrationRequest {
  if (!isRecord(value)) return false
  return (value.enabled === undefined || typeof value.enabled === 'boolean')
    && (value.displayName === undefined || value.displayName === null || typeof value.displayName === 'string')
    && (value.model === undefined || value.model === null || isAgentModelRef(value.model))
    && (value.concurrencyLimit === undefined || value.concurrencyLimit === null
      || (typeof value.concurrencyLimit === 'number' && Number.isInteger(value.concurrencyLimit)
        && value.concurrencyLimit >= 1 && value.concurrencyLimit <= 64))
    && (value.agentPreset === undefined || value.agentPreset === null || typeof value.agentPreset === 'string')
}

export function isCancelTaskRequest(value: unknown): value is CancelTaskRequest {
  return isRecord(value) && (value.reason === undefined || typeof value.reason === 'string')
}

export function isClarifyTaskRequest(value: unknown): value is import('@she/protocol').ClarifyTaskRequest {
  return isRecord(value)
    && typeof value.text === 'string'
    && value.text.trim() !== ''
    && (value.requestId === undefined || typeof value.requestId === 'string')
}

export function isRetryTaskRequest(value: unknown): value is RetryTaskRequest {
  if (!isRecord(value)) return false
  return (value.request === undefined || typeof value.request === 'string')
    && (value.agentId === undefined || typeof value.agentId === 'string')
    && (value.agentSessionId === undefined || typeof value.agentSessionId === 'string')
    && (value.sessionMode === undefined || value.sessionMode === 'new' || value.sessionMode === 'reuse' || value.sessionMode === 'resume')
    && (value.title === undefined || typeof value.title === 'string')
}

export function isCreateSessionRequest(value: unknown): value is CreateAgentSessionRequest {
  if (!isRecord(value) || typeof value.agentId !== 'string') return false
  const states = ['starting', 'ready', 'busy', 'idle', 'failed', 'closed']
  return (value.adapterId === undefined || typeof value.adapterId === 'string')
    && (value.sandboxName === undefined || typeof value.sandboxName === 'string')
    && (value.workspaceKey === undefined || typeof value.workspaceKey === 'string')
    && (value.externalSessionId === undefined || typeof value.externalSessionId === 'string')
    && (value.agentPreset === undefined || typeof value.agentPreset === 'string')
    && (value.state === undefined || (typeof value.state === 'string' && states.includes(value.state)))
}

function isScheduleTrigger(value: unknown): value is CreateScheduleRequest['trigger'] {
  if (!isRecord(value)) return false
  if (value.type === 'once') return typeof value.at === 'number' && Number.isSafeInteger(value.at)
  if (value.type === 'interval') {
    return typeof value.everyMs === 'number' && Number.isSafeInteger(value.everyMs)
      && (value.startAt === undefined || (typeof value.startAt === 'number' && Number.isSafeInteger(value.startAt)))
  }
  if (value.type === 'cron') {
    return typeof value.expression === 'string' && value.expression.trim() !== ''
      && typeof value.timezone === 'string' && value.timezone.trim() !== ''
  }
  return false
}

export function isCreateScheduleRequest(value: unknown): value is CreateScheduleRequest {
  if (!isRecord(value)) return false
  return (value.topicId === undefined || (typeof value.topicId === 'string' && value.topicId.trim() !== ''))
    && (value.workspaceId === undefined || typeof value.workspaceId === 'string')
    && (value.teamGroupId === undefined || typeof value.teamGroupId === 'string')
    && typeof value.title === 'string'
    && typeof value.request === 'string' && value.request.trim() !== ''
    && isScheduleTrigger(value.trigger)
    && (value.missedRunPolicy === undefined || value.missedRunPolicy === 'skip' || value.missedRunPolicy === 'run_once')
    && (value.agentId === undefined || typeof value.agentId === 'string')
    && (value.agentSessionId === undefined || typeof value.agentSessionId === 'string')
    && (value.sessionMode === undefined || value.sessionMode === 'new' || value.sessionMode === 'reuse' || value.sessionMode === 'resume')
    && (value.priority === undefined || value.priority === 'interactive' || value.priority === 'background' || value.priority === 'batch')
    && (value.risk === undefined || value.risk === 'read-only' || value.risk === 'workspace-write' || value.risk === 'network')
}

export function isUpdateScheduleRequest(value: unknown): value is UpdateScheduleRequest {
  if (!isRecord(value)) return false
  return (value.topicId === undefined || value.topicId === null || typeof value.topicId === 'string')
    && (value.workspaceId === undefined || value.workspaceId === null || typeof value.workspaceId === 'string')
    && (value.teamGroupId === undefined || value.teamGroupId === null || typeof value.teamGroupId === 'string')
    && (value.title === undefined || typeof value.title === 'string')
    && (value.request === undefined || typeof value.request === 'string')
    && (value.trigger === undefined || isScheduleTrigger(value.trigger))
    && (value.missedRunPolicy === undefined || value.missedRunPolicy === 'skip' || value.missedRunPolicy === 'run_once')
    && (value.agentId === undefined || value.agentId === null || typeof value.agentId === 'string')
    && (value.agentSessionId === undefined || value.agentSessionId === null || typeof value.agentSessionId === 'string')
    && (value.sessionMode === undefined || value.sessionMode === 'new' || value.sessionMode === 'reuse' || value.sessionMode === 'resume')
    && (value.priority === undefined || value.priority === 'interactive' || value.priority === 'background' || value.priority === 'batch')
    && (value.risk === undefined || value.risk === 'read-only' || value.risk === 'workspace-write' || value.risk === 'network')
}
