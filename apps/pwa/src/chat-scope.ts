/** Pure helpers for the Workspace-first Chat scope and optional Topic labels. */

export interface ChatScopeWorkspaceRef {
  readonly id: string
  readonly status?: string
}

export interface ChatScopeTopicRef {
  readonly id: string
}

export interface ResolveChatScopeInput {
  readonly workspaces: readonly ChatScopeWorkspaceRef[]
  readonly topics: readonly ChatScopeTopicRef[]
  readonly requestedWorkspaceId?: string
  readonly requestedTopicId?: string
}

export interface ChatScopeSelection {
  /** Hard Workspace scope; empty only when no Workspace is available. */
  readonly workspaceId: string
  /** Optional Topic label. Topic never acts as an execution/permission boundary. */
  readonly tagTopicId: string
  /** True when a legacy `#/chat/<topicId>` link was interpreted as a Topic tag. */
  readonly legacyTopicAlias: boolean
}

/**
 * Resolve the initial Chat scope without depending on Topic navigation.
 *
 * `#/chat/<id>` was historically a Topic deep link. If `<id>` is not a known
 * Workspace but does match a Topic, treat it as a legacy Topic tag and pick a
 * default Workspace instead. Topic is never used as a Workspace substitute.
 */
export function resolveChatScope(input: ResolveChatScopeInput): ChatScopeSelection {
  const requestedWorkspace = input.requestedWorkspaceId?.trim() ?? ''
  const requestedTopic = input.requestedTopicId?.trim() ?? ''
  const workspaceIds = new Set(input.workspaces.map(workspace => workspace.id))
  const topicIds = new Set(input.topics.map(topic => topic.id))

  if (requestedWorkspace !== '' && workspaceIds.has(requestedWorkspace)) {
    return {
      workspaceId: requestedWorkspace,
      tagTopicId: requestedTopic !== '' && topicIds.has(requestedTopic) ? requestedTopic : '',
      legacyTopicAlias: false,
    }
  }

  const legacyTopicAlias = requestedWorkspace !== '' && topicIds.has(requestedWorkspace)
  const tagTopicId = legacyTopicAlias
    ? requestedWorkspace
    : (requestedTopic !== '' && topicIds.has(requestedTopic) ? requestedTopic : '')
  const preferred = input.workspaces.find(workspace => workspace.status !== 'archived') ?? input.workspaces[0]
  return {
    workspaceId: preferred?.id ?? '',
    tagTopicId,
    legacyTopicAlias,
  }
}

export interface ChatSubmitTarget {
  readonly workspaceId?: string
  readonly topicId?: string
  readonly conversationKey?: string
}

/**
 * Build the submit scope fields. Workspace is the hard scope; Topic is an
 * optional label. The legacy conversationKey fallback is retained only when
 * neither a Workspace nor a Topic tag is selected.
 */
export function chatSubmitTarget(workspaceId: string, tagTopicId: string): ChatSubmitTarget {
  const workspace = workspaceId.trim()
  const tag = tagTopicId.trim()
  if (workspace !== '') {
    return {
      workspaceId: workspace,
      ...(tag === '' ? {} : { topicId: tag }),
    }
  }
  if (tag !== '') return { topicId: tag }
  return { conversationKey: 'pwa:local' }
}
