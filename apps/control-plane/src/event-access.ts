/** Connector-scoped event-stream authorization shared by control-plane wiring. */

import type { ControlPlaneAuthContext, EventStreamScope } from './server.js'

export interface EventAccessDeps {
  readonly topics: {
    get(topicId: string): Promise<{ readonly id: string; readonly conversationKey: string } | undefined>
  }
  readonly entryRoutes: {
    listByConnector(connectorId: string): Promise<readonly { readonly topicId?: string; readonly platformUserId: string }[]>
  }
  readonly routes: {
    get(connectorId: string | undefined, conversationKey: string): Promise<{ readonly topicId: string } | undefined>
    listAll(): Promise<readonly { readonly connectorId?: string; readonly conversationKey: string; readonly topicId: string }[]>
  }
}

export interface EventScopeMetadata {
  readonly connectorId?: string
  readonly principalId?: string
  readonly conversationKey?: string
}

export interface EventAccessHandlers {
  readonly eventScopeMetadata: (
    auth: ControlPlaneAuthContext,
    topicId: string | undefined,
  ) => Promise<EventScopeMetadata | undefined>
  readonly eventScopeFor: (
    auth: ControlPlaneAuthContext,
    url: URL,
  ) => EventStreamScope
  readonly eventTopicAuthorization: (
    auth: ControlPlaneAuthContext,
    topicId: string | undefined,
  ) => Promise<boolean>
}

export function createEventStreamAccess(deps: EventAccessDeps): EventAccessHandlers {
  return {
    eventScopeMetadata: async (auth, topicId) => {
      if (topicId === undefined) return undefined
      const topic = await deps.topics.get(topicId)
      if (topic === undefined) return undefined
      const conversationKey = topic.conversationKey
      const userMatch = /^connector:([^:]+):user:([^:]+):conversation:/.exec(conversationKey)
      let connectorId: string | undefined
      let principalId: string | undefined
      if (userMatch !== null) {
        connectorId = decodeURIComponent(userMatch[1] ?? '')
        principalId = decodeURIComponent(userMatch[2] ?? '')
      } else if (auth.kind === 'connector') {
        connectorId = auth.connectorId
        principalId = auth.principalId
      } else {
        const route = (await deps.routes.listAll()).find(item => item.conversationKey === conversationKey)
        connectorId = route?.connectorId
      }
      return {
        ...(connectorId === undefined || connectorId === '' ? {} : { connectorId }),
        ...(principalId === undefined || principalId === '' ? {} : { principalId }),
        conversationKey,
      }
    },
    eventScopeFor: (auth, url) => {
      const topicIds = url.searchParams.getAll('topicId').map(value => value.trim()).filter(Boolean)
      const taskIds = url.searchParams.getAll('taskId').map(value => value.trim()).filter(Boolean)
      return {
        ...(topicIds.length === 0 ? {} : { topicIds: new Set(topicIds) }),
        ...(taskIds.length === 0 ? {} : { taskIds: new Set(taskIds) }),
        ...(auth.kind === 'connector' && auth.principalId === undefined ? { redactUserMessageText: true } : {}),
      }
    },
    eventTopicAuthorization: async (auth, topicId) => {
      if (auth.kind === 'owner') return true
      const connectorId = auth.connectorId ?? ''
      if (connectorId === '' || topicId === undefined) return false
      const topic = await deps.topics.get(topicId)
      if (topic === undefined) return false
      const encodedConnector = encodeURIComponent(connectorId)
      const userPrefix = auth.principalId === undefined
        ? `connector:${encodedConnector}:user:`
        : `connector:${encodedConnector}:user:${encodeURIComponent(auth.principalId)}:`
      if (topic.conversationKey.startsWith(userPrefix)) return true
      const entryRoutes = await deps.entryRoutes.listByConnector(connectorId)
      if (entryRoutes.some(route =>
        route.topicId === topicId
        && (auth.principalId === undefined || route.platformUserId === auth.principalId))) {
        return true
      }
      if (auth.principalId === undefined) {
        const route = await deps.routes.get(connectorId, topic.conversationKey)
        if (route?.topicId === topicId) return true
      }
      return false
    },
  }
}
