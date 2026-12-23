/**
 * Connector-scoped event-stream authorization.
 *
 * Topic is only a legacy fallback/filter after demotion. Authorization is
 * derived from hard ownership: Principal/Connector, AgentSession, Task/TaskTree,
 * TeamGroup and Workspace. A stale Topic label cannot grant visibility to a
 * task that belongs to another hard scope.
 */

import type { ControlPlaneAuthContext, EventAuthorizationInput, EventStreamScope } from './server.js'

export interface EventAccessTopic {
  readonly id: string
  readonly conversationKey: string
}

export interface EventAccessRoute {
  readonly connectorId?: string
  readonly conversationKey: string
  readonly topicId?: string
  readonly workspaceId?: string
  readonly activeAgentId: string
  readonly activeAgentSessionId?: string
}

export interface EventAccessEntryRoute {
  readonly connectorId?: string
  readonly platformUserId: string
  readonly topicId?: string
}

export interface EventAccessTask {
  readonly id: string
  readonly topicId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
  readonly agentId?: string
  readonly agentSessionId: string | null
  readonly parentTaskId?: string
  readonly rootTaskId?: string
}

export interface EventAccessSession {
  readonly id: string
  readonly topicId?: string
  readonly workspaceId?: string
  readonly agentId: string
}

export interface EventAccessConnector {
  readonly id: string
  readonly groupId?: string
  readonly ownerPlatformUserId?: string
}

export interface EventAccessDeps {
  readonly topics: {
    get(topicId: string): Promise<EventAccessTopic | undefined>
  }
  readonly entryRoutes: {
    listByConnector(connectorId: string): Promise<readonly EventAccessEntryRoute[]>
  }
  readonly routes: {
    get(connectorId: string | undefined, conversationKey: string): Promise<EventAccessRoute | undefined>
    listAll(): Promise<readonly EventAccessRoute[]>
  }
  readonly tasks?: {
    get(taskId: string): Promise<EventAccessTask | undefined>
  }
  readonly sessions?: {
    get(sessionId: string): Promise<EventAccessSession | undefined>
  }
  /** Connector registry view used for TeamGroup and owner-principal checks. */
  readonly connectors?: () => readonly EventAccessConnector[]
}

export interface EventScopeMetadata {
  readonly connectorId?: string
  readonly principalId?: string
  readonly conversationKey?: string
}

export interface EventAccessHandlers {
  readonly eventScopeMetadata: (
    auth: ControlPlaneAuthContext,
    input: EventAuthorizationInput,
  ) => Promise<EventScopeMetadata | undefined>
  readonly eventScopeFor: (
    auth: ControlPlaneAuthContext,
    url: URL,
  ) => EventStreamScope
  readonly eventAuthorization: (
    auth: ControlPlaneAuthContext,
    input: EventAuthorizationInput,
  ) => Promise<boolean>
  /** Backward-compatible Topic-only entry point. */
  readonly eventTopicAuthorization: (
    auth: ControlPlaneAuthContext,
    topicId: string | undefined,
    taskId?: string,
  ) => Promise<boolean>
}

interface ParsedPrincipalConversation {
  readonly connectorId: string
  readonly principalId: string
}

const USER_CONVERSATION_PREFIX = /^connector:([^:]+):user:([^:]+):conversation:/

function parsePrincipalConversationKey(conversationKey: string): ParsedPrincipalConversation | undefined {
  const match = USER_CONVERSATION_PREFIX.exec(conversationKey)
  if (match === null) return undefined
  try {
    return {
      connectorId: decodeURIComponent(match[1] ?? ''),
      principalId: decodeURIComponent(match[2] ?? ''),
    }
  } catch {
    return undefined
  }
}

function connectorForAuth(deps: EventAccessDeps, connectorId: string | undefined): EventAccessConnector | undefined {
  if (connectorId === undefined || connectorId === '') return undefined
  return deps.connectors?.().find(item => item.id === connectorId)
}

function routeAllowsAuth(
  auth: ControlPlaneAuthContext,
  route: EventAccessRoute,
  connector: EventAccessConnector | undefined,
): boolean {
  if (auth.kind !== 'connector' || auth.connectorId === undefined || auth.connectorId === '') return false
  if (route.connectorId !== auth.connectorId) return false
  if (auth.principalId === undefined) return true
  if (connector?.ownerPlatformUserId === auth.principalId) return true
  const parsed = parsePrincipalConversationKey(route.conversationKey)
  return parsed !== undefined
    && parsed.connectorId === auth.connectorId
    && parsed.principalId === auth.principalId
}

function entryRouteAllowsAuth(
  auth: ControlPlaneAuthContext,
  route: EventAccessEntryRoute,
  connector: EventAccessConnector | undefined,
): boolean {
  if (auth.kind !== 'connector' || auth.connectorId === undefined || auth.connectorId === '') return false
  if (auth.principalId === undefined) return true
  if (connector?.ownerPlatformUserId === auth.principalId) return true
  return route.platformUserId === auth.principalId
}

function legacyTopicAllowsAuth(
  auth: ControlPlaneAuthContext,
  topic: EventAccessTopic,
  connector: EventAccessConnector | undefined,
  entryRoutes: readonly EventAccessEntryRoute[],
  routes: readonly EventAccessRoute[],
): boolean {
  if (auth.kind !== 'connector' || auth.connectorId === undefined || auth.connectorId === '') return false
  const userPrefix = auth.principalId === undefined
    ? `connector:${encodeURIComponent(auth.connectorId)}:user:`
    : `connector:${encodeURIComponent(auth.connectorId)}:user:${encodeURIComponent(auth.principalId)}:conversation:`
  if (auth.principalId === undefined && topic.conversationKey.startsWith(userPrefix)) return true
  if (auth.principalId !== undefined && topic.conversationKey.startsWith(userPrefix)) return true
  if (entryRoutes.some(route => route.topicId !== undefined && route.topicId === topic.id && entryRouteAllowsAuth(auth, route, connector))) {
    return true
  }
  // ConversationRoute is authoritative for new records; Topic on the route is
  // only a label, so this fallback is limited to records that lack hard scope.
  return routes.some(route => route.topicId !== undefined && route.topicId === topic.id && routeAllowsAuth(auth, route, connector))
}

export function createEventStreamAccess(deps: EventAccessDeps): EventAccessHandlers {
  const routesForAuth = async (auth: ControlPlaneAuthContext): Promise<readonly EventAccessRoute[]> => {
    if (auth.kind !== 'connector' || auth.connectorId === undefined || auth.connectorId === '') return []
    const connector = connectorForAuth(deps, auth.connectorId)
    return (await deps.routes.listAll()).filter(route => routeAllowsAuth(auth, route, connector))
  }

  const authorizeTaskTree = async (
    auth: ControlPlaneAuthContext,
    taskId: string,
    connector: EventAccessConnector | undefined,
    routes: readonly EventAccessRoute[],
    visited: Set<string>,
  ): Promise<boolean> => {
    if (visited.has(taskId) || visited.size >= 16) return false
    visited.add(taskId)
    const task = await deps.tasks?.get(taskId)
    if (task === undefined) return false
    const sessionId = task.agentSessionId ?? undefined
    const hasHardScope = task.workspaceId !== undefined
      || task.teamGroupId !== undefined
      || sessionId !== undefined
    if (sessionId !== undefined && routes.some(route => route.activeAgentSessionId === sessionId)) {
      return true
    }
    if (task.workspaceId !== undefined && task.agentId !== undefined
      && routes.some(route => route.workspaceId === task.workspaceId && route.activeAgentId === task.agentId)) {
      return true
    }
    if (task.teamGroupId !== undefined && connector?.groupId === task.teamGroupId) {
      return true
    }
    // A Team child task belongs to the same collaboration boundary as its
    // root/ancestor. Authorize through TaskTree instead of Topic equality.
    const ancestors = [task.parentTaskId, task.rootTaskId]
      .filter((id): id is string => id !== undefined && id !== '' && id !== task.id)
    for (const ancestorId of ancestors) {
      if (await authorizeTaskTree(auth, ancestorId, connector, routes, visited)) return true
    }
    if (!hasHardScope && task.topicId !== undefined) {
      const topic = await deps.topics.get(task.topicId)
      if (topic !== undefined) {
        const entryRoutes = auth.connectorId === undefined ? [] : await deps.entryRoutes.listByConnector(auth.connectorId)
        if (legacyTopicAllowsAuth(auth, topic, connector, entryRoutes, routes)) return true
      }
    }
    return false
  }

  const resolveRoute = async (
    auth: ControlPlaneAuthContext,
    input: EventAuthorizationInput,
    task: EventAccessTask | undefined,
    session: EventAccessSession | undefined,
  ): Promise<EventAccessRoute | undefined> => {
    const connectorId = auth.connectorId
    const allRoutes = await deps.routes.listAll()
    const connector = connectorId === undefined ? undefined : connectorForAuth(deps, connectorId)
    const candidates = connectorId === undefined
      ? allRoutes
      : allRoutes.filter(route => routeAllowsAuth(auth, route, connector))
    const sessionId = input.agentSessionId
      ?? task?.agentSessionId
      ?? undefined
    if (sessionId !== undefined) {
      const bySession = candidates.find(route => route.activeAgentSessionId === sessionId)
      if (bySession !== undefined) return bySession
    }
    const workspaceId = input.workspaceId ?? task?.workspaceId ?? session?.workspaceId
    const agentId = task?.agentId
    if (workspaceId !== undefined && agentId !== undefined) {
      const byWorkspaceAgent = candidates.find(route =>
        route.workspaceId === workspaceId && route.activeAgentId === agentId)
      if (byWorkspaceAgent !== undefined) return byWorkspaceAgent
    }
    const topicId = input.topicId ?? task?.topicId
    if (topicId !== undefined) {
      const byTopic = candidates.find(route => route.topicId === topicId)
      if (byTopic !== undefined) return byTopic
      if (auth.kind === 'connector' && auth.connectorId !== undefined && auth.principalId === undefined) {
        const topic = await deps.topics.get(topicId)
        if (topic !== undefined) {
          const legacyRoute = await deps.routes.get(auth.connectorId, topic.conversationKey)
          if (legacyRoute !== undefined) return legacyRoute
        }
      }
    }
    return undefined
  }

  const eventAuthorization = async (
    auth: ControlPlaneAuthContext,
    input: EventAuthorizationInput,
  ): Promise<boolean> => {
    if (auth.kind === 'owner') return true
    if (auth.kind !== 'connector' || auth.connectorId === undefined || auth.connectorId === '') return false
    const connector = connectorForAuth(deps, auth.connectorId)
    const routes = await routesForAuth(auth)
    const task = input.taskId === undefined ? undefined : await deps.tasks?.get(input.taskId)
    if (task !== undefined) {
      // Once a task exists, its hard scopes (and TaskTree ancestors) are
      // authoritative. Topic cannot rescue a mismatched hard scope.
      return await authorizeTaskTree(auth, task.id, connector, routes, new Set())
    }
    if (input.agentSessionId !== undefined
      && routes.some(route => route.activeAgentSessionId === input.agentSessionId)) {
      return true
    }
    if (input.teamGroupId !== undefined && connector?.groupId === input.teamGroupId) {
      return true
    }
    if (input.workspaceId !== undefined && routes.some(route => route.workspaceId === input.workspaceId)) {
      return true
    }
    if (input.topicId !== undefined) {
      const topic = await deps.topics.get(input.topicId)
      if (topic !== undefined) {
        const entryRoutes = await deps.entryRoutes.listByConnector(auth.connectorId)
        if (legacyTopicAllowsAuth(auth, topic, connector, entryRoutes, routes)) return true
      }
    }
    return false
  }

  return {
    eventScopeMetadata: async (auth, input) => {
      const task = input.taskId === undefined ? undefined : await deps.tasks?.get(input.taskId)
      const sessionId = input.agentSessionId ?? task?.agentSessionId ?? undefined
      const session = sessionId === undefined ? undefined : await deps.sessions?.get(sessionId)
      const route = await resolveRoute(auth, input, task, session)
      if (route !== undefined) {
        const parsed = parsePrincipalConversationKey(route.conversationKey)
        const connectorId = route.connectorId ?? auth.connectorId ?? parsed?.connectorId
        const principalId = auth.principalId ?? parsed?.principalId
        return {
          ...(connectorId === undefined || connectorId === '' ? {} : { connectorId }),
          ...(principalId === undefined || principalId === '' ? {} : { principalId }),
          conversationKey: route.conversationKey,
        }
      }
      const topicId = input.topicId ?? task?.topicId
      const topic = topicId === undefined ? undefined : await deps.topics.get(topicId)
      if (topic !== undefined) {
        const parsed = parsePrincipalConversationKey(topic.conversationKey)
        const connectorId = auth.connectorId ?? parsed?.connectorId
        const principalId = auth.principalId ?? parsed?.principalId
        return {
          ...(connectorId === undefined || connectorId === '' ? {} : { connectorId }),
          ...(principalId === undefined || principalId === '' ? {} : { principalId }),
          conversationKey: topic.conversationKey,
        }
      }
      if (auth.kind === 'connector' && auth.connectorId !== undefined) {
        return {
          connectorId: auth.connectorId,
          ...(auth.principalId === undefined ? {} : { principalId: auth.principalId }),
        }
      }
      return undefined
    },
    eventScopeFor: (auth, url) => {
      const topicIds = url.searchParams.getAll('topicId').map(value => value.trim()).filter(Boolean)
      const taskIds = url.searchParams.getAll('taskId').map(value => value.trim()).filter(Boolean)
      const workspaceIds = url.searchParams.getAll('workspaceId').map(value => value.trim()).filter(Boolean)
      const teamGroupIds = url.searchParams.getAll('teamGroupId').map(value => value.trim()).filter(Boolean)
      const agentSessionIds = [...url.searchParams.getAll('agentSessionId'), ...url.searchParams.getAll('sessionId')]
        .map(value => value.trim())
        .filter(Boolean)
      return {
        ...(topicIds.length === 0 ? {} : { topicIds: new Set(topicIds) }),
        ...(taskIds.length === 0 ? {} : { taskIds: new Set(taskIds) }),
        ...(workspaceIds.length === 0 ? {} : { workspaceIds: new Set(workspaceIds) }),
        ...(teamGroupIds.length === 0 ? {} : { teamGroupIds: new Set(teamGroupIds) }),
        ...(agentSessionIds.length === 0 ? {} : { agentSessionIds: new Set(agentSessionIds) }),
        ...(auth.kind === 'connector' && auth.principalId === undefined ? { redactUserMessageText: true } : {}),
      }
    },
    eventAuthorization,
    eventTopicAuthorization: async (auth, topicId, taskId) =>
      await eventAuthorization(auth, {
        ...(topicId === undefined || topicId === '' ? {} : { topicId }),
        ...(taskId === undefined || taskId === '' ? {} : { taskId }),
      }),
  }
}
