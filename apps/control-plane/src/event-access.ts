/**
 * Connector-scoped event-stream authorization.
 *
 * Topic is only a legacy fallback/filter after demotion. Authorization is
 * derived from hard ownership: Principal/Connector, AgentSession, Task/TaskTree,
 * TeamGroup and Workspace. A stale Topic label cannot grant visibility to a
 * task that belongs to another hard scope.
 */

import type { ControlPlaneAuthContext, EventAuthorizationInput, EventStreamScope } from './server.js'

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
  /** Immutable ingress origin persisted when the task was created. */
  readonly originConnectorId?: string
  readonly originPrincipalId?: string
  readonly originConversationKey?: string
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
  readonly accessRole?: 'owner' | 'user'
  readonly accessMode?: 'owner-only' | 'allowlist' | 'open' | 'legacy-grant'
  readonly allowedPlatformUserIds?: readonly string[]
  readonly groupConversationMode?: 'per-user' | 'shared'
}

export interface EventAccessDeps {
  readonly entryRoutes: {
    listByConnector(connectorId: string): Promise<readonly EventAccessEntryRoute[]>
  }
  readonly routes: {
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
  if (parsed !== undefined) {
    return parsed.connectorId === auth.connectorId
      && parsed.principalId === auth.principalId
  }
  // Group-shared user connector routes intentionally drop the per-principal
  // prefix (connectorId + conversationId). Allowlisted/open members of the
  // connector may read the shared conversation; private routes keep using the
  // principal-scoped prefix branch above.
  if (connector?.accessRole === 'user' && connector.groupConversationMode === 'shared') {
    if (connector.accessMode === 'open') return true
    if (connector.accessMode === 'allowlist') {
      return connector.allowedPlatformUserIds?.includes(auth.principalId) === true
    }
  }
  return false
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
  topicId: string,
  connector: EventAccessConnector | undefined,
  entryRoutes: readonly EventAccessEntryRoute[],
  routes: readonly EventAccessRoute[],
): boolean {
  if (auth.kind !== 'connector' || auth.connectorId === undefined || auth.connectorId === '') return false
  if (entryRoutes.some(route => route.topicId !== undefined && route.topicId === topicId && entryRouteAllowsAuth(auth, route, connector))) {
    return true
  }
  // ConversationRoute is authoritative for new records; Topic on the route is
  // only a label, so this fallback is limited to records that lack hard scope.
  return routes.some(route => route.topicId !== undefined && route.topicId === topicId && routeAllowsAuth(auth, route, connector))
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
      const entryRoutes = auth.connectorId === undefined ? [] : await deps.entryRoutes.listByConnector(auth.connectorId)
      if (legacyTopicAllowsAuth(auth, task.topicId, connector, entryRoutes, routes)) return true
    }
    return false
  }

  /**
   * Resolve a route only when the current key selects exactly one candidate.
   * Two Feishu windows may deliberately share a Team, Topic and AgentSession;
   * picking the first route in that case would stamp the wrong conversationKey
   * onto task/approval events and route them into the wrong window. Callers
   * should fall through to a more specific key or fail closed.
   */
  const uniqueRoute = (
    candidates: readonly EventAccessRoute[],
    predicate: (route: EventAccessRoute) => boolean,
  ): EventAccessRoute | undefined => {
    const matches = new Map<string, EventAccessRoute>()
    for (const route of candidates) {
      if (!predicate(route)) continue
      matches.set(`${route.connectorId ?? ''}\u0000${route.conversationKey}`, route)
    }
    return matches.size === 1 ? matches.values().next().value : undefined
  }

  /**
   * Walk a task tree to find the closest persisted immutable Origin. Team
   * children copy Origin at creation time, but historical or partially
   * backfilled rows may only carry it on an ancestor. This walk never invents
   * an Origin from the current route.
   */
  const findTaskOrigin = async (
    task: EventAccessTask,
  ): Promise<{ readonly task: EventAccessTask; readonly conversationKey: string } | undefined> => {
    const queue: EventAccessTask[] = [task]
    const visited = new Set<string>()
    while (queue.length > 0 && visited.size < 16) {
      const current = queue.shift()
      if (current === undefined || visited.has(current.id)) continue
      visited.add(current.id)
      const conversationKey = current.originConversationKey?.trim()
      if (conversationKey !== undefined && conversationKey !== '') {
        return { task: current, conversationKey }
      }
      for (const ancestorId of [current.parentTaskId, current.rootTaskId]) {
        if (ancestorId === undefined || ancestorId === '' || visited.has(ancestorId)) continue
        const ancestor = await deps.tasks?.get(ancestorId)
        if (ancestor !== undefined) queue.push(ancestor)
      }
    }
    return undefined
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
      const bySession = uniqueRoute(candidates, route => route.activeAgentSessionId === sessionId)
      if (bySession !== undefined) return bySession
    }
    const workspaceId = input.workspaceId ?? task?.workspaceId ?? session?.workspaceId
    const agentId = task?.agentId
    if (workspaceId !== undefined && agentId !== undefined) {
      const byWorkspaceAgent = uniqueRoute(candidates, route =>
        route.workspaceId === workspaceId && route.activeAgentId === agentId)
      if (byWorkspaceAgent !== undefined) return byWorkspaceAgent
    }
    const topicId = input.topicId ?? task?.topicId
    if (topicId !== undefined) {
      const byTopic = uniqueRoute(candidates, route => route.topicId === topicId)
      if (byTopic !== undefined) return byTopic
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
      const entryRoutes = await deps.entryRoutes.listByConnector(auth.connectorId)
      if (legacyTopicAllowsAuth(auth, input.topicId, connector, entryRoutes, routes)) return true
    }
    return false
  }

  return {
    eventScopeMetadata: async (auth, input) => {
      const task = input.taskId === undefined ? undefined : await deps.tasks?.get(input.taskId)
      const origin = task === undefined ? undefined : await findTaskOrigin(task)
      // The Task Origin (direct or inherited from the task tree) is immutable
      // and more authoritative than any current route lookup. This is essential
      // for approval events (which do not persist origin fields themselves) and
      // for two Feishu windows sharing one Topic/AgentSession.
      if (origin !== undefined) {
        const parsed = parsePrincipalConversationKey(origin.conversationKey)
        // Origin metadata must come from the persisted task/key itself. Do not
        // backfill from the stream's auth context: a connector token receiving
        // a task created by another connector must not relabel that task as its
        // own window.
        const connectorId = origin.task.originConnectorId?.trim()
          || task?.originConnectorId?.trim()
          || parsed?.connectorId
          || undefined
        const principalId = origin.task.originPrincipalId?.trim()
          || task?.originPrincipalId?.trim()
          || parsed?.principalId
          || undefined
        return {
          ...(connectorId === undefined || connectorId === '' ? {} : { connectorId }),
          ...(principalId === undefined || principalId === '' ? {} : { principalId }),
          conversationKey: origin.conversationKey,
        }
      }
      // A persisted task with no Origin (for example a PWA/background task) has
      // no channel window to return to. Falling back to the current route here
      // would let a connector scoped token inherit a Feishu conversationKey and
      // render the PWA task into a Feishu chat. Fail closed; only events without
      // a task row (for example standalone approvals) keep the legacy route
      // resolver below.
      if (task !== undefined) return undefined
      const sessionId = input.agentSessionId
      const session = sessionId === undefined ? undefined : await deps.sessions?.get(sessionId)
      const route = await resolveRoute(auth, input, undefined, session)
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
      // No route could be resolved. Topic no longer stores a conversation key,
      // so emit only the authenticated connector/principal metadata.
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
