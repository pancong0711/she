/** Workspace lifecycle, legacy Topic derivation, backfill and shadow comparison. */

import { createHash } from 'node:crypto'
import {
  deriveWorkspaceFromTopic,
  legacyWorkspaceIdForTopic,
  type AgentSessionRepository,
  type Clock,
  type ConversationRouteRepository,
  type IdGenerator,
  type ScheduleRepository,
  type TaskExecutionGrantRepository,
  type TaskProposalRepository,
  type TaskRepository,
  type Topic,
  type TopicRepository,
  type WorkTaskRepository,
  type Workspace,
  type WorkspaceRepository,
} from '@she/core'
import { TopicManagementError } from '@she/control'
import type {
  CreateWorkspaceRequest,
  UpdateWorkspaceRequest,
  WorkspaceMigrationShadowDiffView,
  WorkspaceMigrationShadowReportView,
  WorkspaceRootView,
  WorkspaceView,
} from '@she/protocol'

export interface WorkspaceServiceDeps {
  readonly clock: Clock
  readonly ids?: IdGenerator
  readonly workspaces: WorkspaceRepository
  /**
   * Resolve a broker-managed shared-folder root. When present, Create/Update
   * validates the resource exists and read views may include its mountPath.
   */
  readonly resolveSharedFolder?: (resourceId: string) =>
    Promise<{ readonly mountPath?: string } | undefined> | { readonly mountPath?: string } | undefined
  readonly topics?: TopicRepository
  readonly sessions?: AgentSessionRepository
  readonly tasks?: TaskRepository
  readonly schedules?: ScheduleRepository
  readonly proposals?: Pick<TaskProposalRepository, 'listAll' | 'save'>
  readonly workTasks?: Pick<WorkTaskRepository, 'listAll' | 'save'>
  readonly executionGrants?: Pick<TaskExecutionGrantRepository, 'listAll' | 'save'>
  readonly routes?: Pick<ConversationRouteRepository, 'listAll' | 'save'>
}

export interface WorkspaceBackfillResult {
  readonly workspacesEnsured: number
  readonly sessionsUpdated: number
  readonly tasksUpdated: number
  readonly schedulesUpdated: number
  readonly proposalsUpdated: number
  readonly workTasksUpdated: number
  readonly executionGrantsUpdated: number
  readonly conversationRoutesUpdated: number
}

function requiredText(value: string | undefined, field: string): string {
  const text = value?.trim() ?? ''
  if (text === '') throw new TopicManagementError('invalid_request', `${field} must not be empty`)
  return text
}

function optionalText(value: string | undefined): string | undefined {
  const text = value?.trim()
  return text === undefined || text === '' ? undefined : text
}

function normalizeRoot(root: WorkspaceRootView | null | undefined): Workspace['root'] | null | undefined {
  if (root === undefined || root === null) return root
  if (root.kind === 'host-workspace') {
    return { kind: 'host-workspace', grantId: requiredText(root.grantId, 'root.grantId') }
  }
  if (root.kind === 'shared-folder') {
    return { kind: 'shared-folder', resourceId: requiredText(root.resourceId, 'root.resourceId') }
  }
  throw new TopicManagementError('invalid_request', 'root.kind must be host-workspace or shared-folder')
}

export const CONNECTOR_DEFAULT_WORKSPACE_PREFIX = 'workspace-connector-'

/**
 * Deterministic, path-safe virtual Workspace id for one Connector. Used only
 * as a bootstrap scope when a connector conversation has no ConversationRoute
 * and no explicit connector-level Workspace.
 */
export function connectorDefaultWorkspaceId(connectorId: string, scopeKey?: string): string {
  const normalized = connectorId.trim()
  if (normalized === '') throw new TopicManagementError('invalid_request', 'connectorId must not be empty')
  const scope = scopeKey?.trim() ?? ''
  const slug = normalized
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'default'
  const hashInput = scope === '' ? normalized : `${normalized}\u0000${scope}`
  const digest = createHash('sha256').update(hashInput, 'utf8').digest('hex').slice(0, 12)
  return `${CONNECTOR_DEFAULT_WORKSPACE_PREFIX}${slug}-${digest}`
}

export function workspaceView(
  workspace: Workspace,
  extras: { readonly mountPath?: string } = {},
): WorkspaceView {
  return {
    id: workspace.id,
    name: workspace.name,
    ownerPrincipalId: workspace.ownerPrincipalId,
    ...(workspace.root === undefined ? {} : {
      root: workspace.root.kind === 'host-workspace'
        ? { kind: 'host-workspace' as const, grantId: workspace.root.grantId }
        : { kind: 'shared-folder' as const, resourceId: workspace.root.resourceId },
    }),
    ...(extras.mountPath === undefined || extras.mountPath === '' ? {} : { mountPath: extras.mountPath }),
    ...(workspace.defaultAgentId === undefined ? {} : { defaultAgentId: workspace.defaultAgentId }),
    status: workspace.status,
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt,
  }
}

export class WorkspaceService {
  constructor(private readonly deps: WorkspaceServiceDeps) {}

  async get(id: string): Promise<Workspace | undefined> {
    return await this.deps.workspaces.get(id)
  }

  async list(): Promise<readonly Workspace[]> {
    return await this.deps.workspaces.listAll()
  }

  /**
   * Ensure the deterministic virtual default Workspace used to bootstrap a
   * connector conversation before any ConversationRoute exists. Explicit
   * ConversationRoute/Connector Workspace choices always take precedence.
   */
  async ensureConnectorDefault(input: {
    readonly connectorId: string
    readonly connectorLabel?: string
    readonly defaultAgentId?: string
    readonly ownerPrincipalId?: string
    /** Optional isolation scope (e.g. external user principal) for the auto default Workspace. */
    readonly scopeKey?: string
  }): Promise<Workspace> {
    const id = connectorDefaultWorkspaceId(input.connectorId, input.scopeKey)
    const existing = await this.deps.workspaces.get(id)
    if (existing !== undefined) {
      if (existing.status !== 'active') {
        throw new TopicManagementError('conflict', `connector default Workspace is archived: ${existing.id}`)
      }
      return existing
    }
    const label = optionalText(input.connectorLabel) ?? input.connectorId.trim()
    const defaultAgentId = optionalText(input.defaultAgentId)
    const now = this.deps.clock.now()
    const workspace: Workspace = {
      id,
      name: `${label.slice(0, 100)} 默认工作区`,
      ownerPrincipalId: optionalText(input.ownerPrincipalId) ?? 'local-owner',
      ...(defaultAgentId === undefined ? {} : { defaultAgentId }),
      status: 'active',
      createdAt: now,
      updatedAt: now,
    }
    await this.deps.workspaces.save(workspace)
    return workspace
  }

  private async assertSharedFolderRoot(root: Workspace['root'] | null | undefined): Promise<void> {
    if (root?.kind !== 'shared-folder' || this.deps.resolveSharedFolder === undefined) return
    const resolved = await this.deps.resolveSharedFolder(root.resourceId)
    if (resolved === undefined) {
      throw new TopicManagementError('not_found', `shared folder resource not found: ${root.resourceId}`)
    }
  }

  async create(input: CreateWorkspaceRequest, ownerPrincipalId?: string): Promise<Workspace> {
    const name = requiredText(input.name, 'name')
    const owner = optionalText(input.ownerPrincipalId) ?? optionalText(ownerPrincipalId) ?? 'local-owner'
    const root = normalizeRoot(input.root)
    await this.assertSharedFolderRoot(root)
    const defaultAgentId = optionalText(input.defaultAgentId)
    const now = this.deps.clock.now()
    const id = this.deps.ids?.next('workspace') ?? `workspace-${String(now)}`
    if (await this.deps.workspaces.get(id) !== undefined) {
      throw new TopicManagementError('conflict', `workspace already exists: ${id}`)
    }
    const workspace: Workspace = {
      id,
      name,
      ownerPrincipalId: owner,
      ...(root === undefined || root === null ? {} : { root }),
      ...(defaultAgentId === undefined ? {} : { defaultAgentId }),
      status: 'active',
      createdAt: now,
      updatedAt: now,
    }
    await this.deps.workspaces.save(workspace)
    return workspace
  }

  async update(id: string, input: UpdateWorkspaceRequest): Promise<Workspace> {
    const current = await this.deps.workspaces.get(id)
    if (current === undefined) throw new TopicManagementError('not_found', `workspace not found: ${id}`)
    const name = input.name === undefined ? current.name : requiredText(input.name, 'name')
    const root = input.root === undefined ? current.root : normalizeRoot(input.root)
    if (input.root !== undefined) await this.assertSharedFolderRoot(root)
    const defaultAgentId = input.defaultAgentId === undefined
      ? current.defaultAgentId
      : (optionalText(input.defaultAgentId ?? undefined))
    if (input.status !== undefined && input.status !== 'active' && input.status !== 'archived') {
      throw new TopicManagementError('invalid_request', 'status must be active or archived')
    }
    const now = this.deps.clock.now()
    const updated: Workspace = {
      id: current.id,
      name,
      ownerPrincipalId: current.ownerPrincipalId,
      ...(root === undefined || root === null ? {} : { root }),
      ...(defaultAgentId === undefined ? {} : { defaultAgentId }),
      status: input.status ?? current.status,
      createdAt: current.createdAt,
      updatedAt: now,
    }
    await this.deps.workspaces.save(updated)
    return updated
  }

  /** Resolve optional presentation data such as a shared-folder mount path. */
  async view(workspace: Workspace): Promise<WorkspaceView> {
    if (workspace.root?.kind !== 'shared-folder' || this.deps.resolveSharedFolder === undefined) {
      return workspaceView(workspace)
    }
    const resolved = await Promise.resolve(this.deps.resolveSharedFolder(workspace.root.resourceId)).catch(() => undefined)
    return workspaceView(workspace, resolved?.mountPath === undefined ? {} : { mountPath: resolved.mountPath })
  }

  /** Ensure the deterministic virtual Workspace derived from one legacy Topic exists. */
  async ensureForTopic(topic: Topic, ownerPrincipalId?: string): Promise<Workspace> {
    const id = legacyWorkspaceIdForTopic(topic.id)
    const existing = await this.deps.workspaces.get(id)
    if (existing !== undefined) return existing
    const derived = deriveWorkspaceFromTopic(topic)
    const workspace: Workspace = {
      ...derived,
      ...(ownerPrincipalId === undefined || ownerPrincipalId.trim() === '' ? {} : { ownerPrincipalId: ownerPrincipalId.trim() }),
    }
    await this.deps.workspaces.save(workspace)
    return workspace
  }

  /** Dual-write helper: resolve (and lazily create) the Workspace for a Topic. */
  async workspaceIdForTopic(topic: Topic): Promise<string> {
    return (await this.ensureForTopic(topic)).id
  }

  /**
   * Idempotently ensure derived Workspaces and fill missing additive
   * workspaceId fields on legacy rows. Safe to run on startup or in dry-run.
   */
  async backfill(): Promise<WorkspaceBackfillResult> {
    const topics = this.deps.topics === undefined ? [] : await this.deps.topics.listAll()
    let workspacesEnsured = 0
    for (const topic of topics) {
      const before = await this.deps.workspaces.get(legacyWorkspaceIdForTopic(topic.id))
      await this.ensureForTopic(topic)
      if (before === undefined) workspacesEnsured += 1
    }
    const workspaceIdFor = (topicId: string): string => legacyWorkspaceIdForTopic(topicId)

    let sessionsUpdated = 0
    for (const session of await this.deps.sessions?.listAll() ?? []) {
      if (session.workspaceId !== undefined || session.topicId === undefined) continue
      await this.deps.sessions!.save({ ...session, workspaceId: workspaceIdFor(session.topicId) })
      sessionsUpdated += 1
    }
    let tasksUpdated = 0
    for (const task of await this.deps.tasks?.listAll() ?? []) {
      if (task.workspaceId !== undefined || task.topicId === undefined) continue
      await this.deps.tasks!.save({ ...task, workspaceId: workspaceIdFor(task.topicId) })
      tasksUpdated += 1
    }
    let schedulesUpdated = 0
    for (const schedule of await this.deps.schedules?.listAll() ?? []) {
      if (schedule.workspaceId !== undefined || schedule.topicId === undefined) continue
      await this.deps.schedules!.save({ ...schedule, workspaceId: workspaceIdFor(schedule.topicId) })
      schedulesUpdated += 1
    }
    let proposalsUpdated = 0
    for (const proposal of await this.deps.proposals?.listAll() ?? []) {
      if (proposal.workspaceId !== undefined || proposal.topicId === undefined) continue
      await this.deps.proposals!.save({ ...proposal, workspaceId: workspaceIdFor(proposal.topicId) })
      proposalsUpdated += 1
    }
    let workTasksUpdated = 0
    for (const task of await this.deps.workTasks?.listAll() ?? []) {
      if (task.workspaceId !== undefined || task.topicId === undefined) continue
      await this.deps.workTasks!.save({ ...task, workspaceId: workspaceIdFor(task.topicId) })
      workTasksUpdated += 1
    }
    let executionGrantsUpdated = 0
    for (const grant of await this.deps.executionGrants?.listAll() ?? []) {
      if (grant.workspaceId !== undefined || grant.topicId === undefined) continue
      await this.deps.executionGrants!.save({ ...grant, workspaceId: workspaceIdFor(grant.topicId) })
      executionGrantsUpdated += 1
    }
    let conversationRoutesUpdated = 0
    for (const route of await this.deps.routes?.listAll() ?? []) {
      if (route.workspaceId !== undefined || route.topicId === undefined) continue
      await this.deps.routes!.save({ ...route, workspaceId: workspaceIdFor(route.topicId) })
      conversationRoutesUpdated += 1
    }
    return {
      workspacesEnsured,
      sessionsUpdated,
      tasksUpdated,
      schedulesUpdated,
      proposalsUpdated,
      workTasksUpdated,
      executionGrantsUpdated,
      conversationRoutesUpdated,
    }
  }

  /**
   * Read-only shadow comparison for Expand/backfill. Missing workspaceIds are
   * unexplained; a different id is explained only when it references a known
   * Workspace (an explicit assignment), otherwise it is reported as mismatch.
   */
  async shadowReport(): Promise<WorkspaceMigrationShadowReportView> {
    const [topics, workspaces] = await Promise.all([
      this.deps.topics?.listAll() ?? Promise.resolve([]),
      this.deps.workspaces.listAll(),
    ])
    const knownWorkspaceIds = new Set(workspaces.map(workspace => workspace.id))
    const expectedByTopic = new Map(topics.map(topic => [topic.id, legacyWorkspaceIdForTopic(topic.id)]))
    const missingDerivedWorkspaces = topics
      .filter(topic => !knownWorkspaceIds.has(legacyWorkspaceIdForTopic(topic.id)))
      .length
    const diffs: WorkspaceMigrationShadowDiffView[] = []
    let checkedRecords = 0
    const check = (
      entity: WorkspaceMigrationShadowDiffView['entity'],
      recordId: string,
      topicId: string | undefined,
      actualWorkspaceId: string | undefined,
    ): void => {
      // Label-free rows are out of scope for the legacy Topic -> Workspace
      // shadow check; they already carry Workspace/Team/TaskTree scopes.
      if (topicId === undefined) return
      checkedRecords += 1
      const expectedWorkspaceId = expectedByTopic.get(topicId) ?? legacyWorkspaceIdForTopic(topicId)
      if (actualWorkspaceId === expectedWorkspaceId) return
      if (actualWorkspaceId === undefined) {
        diffs.push({ entity, recordId, topicId, expectedWorkspaceId, reason: 'missing' })
        return
      }
      if (!knownWorkspaceIds.has(actualWorkspaceId)) {
        diffs.push({ entity, recordId, topicId, expectedWorkspaceId, actualWorkspaceId, reason: 'mismatch' })
      }
    }

    for (const session of await this.deps.sessions?.listAll() ?? []) {
      check('agent_session', session.id, session.topicId, session.workspaceId)
    }
    for (const task of await this.deps.tasks?.listAll() ?? []) {
      check('task', task.id, task.topicId, task.workspaceId)
    }
    for (const schedule of await this.deps.schedules?.listAll() ?? []) {
      check('schedule', schedule.id, schedule.topicId, schedule.workspaceId)
    }
    for (const proposal of await this.deps.proposals?.listAll() ?? []) {
      check('task_proposal', proposal.proposalId, proposal.topicId, proposal.workspaceId)
    }
    for (const task of await this.deps.workTasks?.listAll() ?? []) {
      check('work_task', task.taskId, task.topicId, task.workspaceId)
    }
    for (const grant of await this.deps.executionGrants?.listAll() ?? []) {
      check('task_execution_grant', grant.grantId, grant.topicId, grant.workspaceId)
    }
    for (const route of await this.deps.routes?.listAll() ?? []) {
      check('conversation_route', `${route.connectorId ?? ''}:${route.conversationKey}`, route.topicId, route.workspaceId)
    }

    const missingWorkspaceIds = diffs.filter(diff => diff.reason === 'missing').length
    const mismatchedWorkspaceIds = diffs.filter(diff => diff.reason === 'mismatch').length
    return {
      schema: 1,
      generatedAt: this.deps.clock.now(),
      summary: {
        topics: topics.length,
        workspaces: workspaces.length,
        missingDerivedWorkspaces,
        checkedRecords,
        missingWorkspaceIds,
        mismatchedWorkspaceIds,
        unexplainedDiffs: diffs.length,
      },
      diffs,
    }
  }
}
