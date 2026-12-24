/**
 * Per-Agent personal shared folders and Team read-only mount orchestration.
 *
 * The broker owns the actual shared resources; this service supplies the
 * stable resource-id convention, creates/reuses each Agent's personal folder,
 * and expands `share2team` into ordinary per-Agent broker bindings:
 *
 * - own folder: read-write on the owner's sandbox;
 * - other enabled Team members' folders: read-only on every member sandbox.
 *
 * No broker schema field is added: ownership uses the existing
 * `ownerAgentId` and visibility remains the set of mounted resources.
 */

import { createHash } from 'node:crypto'
import type { AgentGroupRepository } from '@she/core'
import { TopicManagementError } from '@she/control'
import type {
  AgentInstanceView,
  SandboxSharedMount,
  SharedWorkspaceView,
} from '@she/protocol'
import type { SharedWorkspaceService } from './shared-workspace-service.js'

/** Broker hard limit for one sandbox, mirrored here for fail-closed planning. */
export const MAX_AGENT_SHARED_MOUNTS = 16

const personalIdPattern = /^agent-[0-9a-f]{16}-shared$/

/** Deterministic broker shared-resource id for one Agent's personal folder. */
export function personalSharedResourceId(agentId: string): string {
  const normalized = agentId.trim()
  if (normalized === '') throw new TopicManagementError('invalid_request', 'agentId is required')
  const digest = createHash('sha256').update(normalized).digest('hex').slice(0, 16)
  return `agent-${digest}-shared`
}

/** Container-visible mount path for one Agent's personal shared folder. */
export function personalSharedMountPath(agentId: string): string {
  return `/shared/${personalSharedResourceId(agentId)}`
}

export interface ResolvedAgentSharedMount {
  readonly resourceId: string
  readonly mountPath: string
  readonly readOnly: boolean
  /** False when the canonical personal resource exists but is not yet bound. */
  readonly mounted: boolean
}

/**
 * Resolve the shared folder an Agent is actually using, including its mount
 * mode. The deterministic `agent-<hash>-shared` resource remains the canonical
 * personal folder, but shared resources may also be created manually through
 * the PWA/API with generated ids (for example `shr-...`). Team prompts must
 * point at the real container mount rather than a guessed path when an Agent
 * has an owner-bound or read-write mounted shared folder.
 */
export function resolveAgentSharedMount(
  agentId: string,
  workspaces: readonly SharedWorkspaceView[],
): ResolvedAgentSharedMount | undefined {
  const normalized = agentId.trim()
  if (normalized === '') return undefined
  const personalId = personalSharedResourceId(normalized)
  const personal = workspaces.find(workspace => workspace.id === personalId)
  const bindingFor = (workspace: SharedWorkspaceView) =>
    workspace.bindings.find(binding => binding.agentId === normalized)
  const mounted = workspaces.filter(workspace => bindingFor(workspace) !== undefined)
  const resolveMounted = (workspace: SharedWorkspaceView): ResolvedAgentSharedMount => ({
    resourceId: workspace.id,
    mountPath: workspace.mountPath,
    readOnly: bindingFor(workspace)?.mode !== 'rw',
    mounted: true,
  })

  const mountedPersonal = personal === undefined ? undefined : mounted.find(workspace => workspace.id === personal.id)
  if (mountedPersonal !== undefined) return resolveMounted(mountedPersonal)

  const mountedOwnedRw = mounted.find(workspace =>
    workspace.ownerAgentId === normalized && bindingFor(workspace)?.mode === 'rw')
  if (mountedOwnedRw !== undefined) return resolveMounted(mountedOwnedRw)
  const mountedRw = mounted.find(workspace => bindingFor(workspace)?.mode === 'rw')
  if (mountedRw !== undefined) return resolveMounted(mountedRw)
  const mountedOwned = mounted.find(workspace => workspace.ownerAgentId === normalized)
  if (mountedOwned !== undefined) return resolveMounted(mountedOwned)
  // Projection fallback: a canonical personal resource may exist while its
  // sandbox binding is pending reconciliation.
  if (personal !== undefined) {
    return {
      resourceId: personal.id,
      mountPath: personal.mountPath,
      readOnly: false,
      mounted: false,
    }
  }
  return undefined
}

/** Resolve only the shared folder mount path an Agent is actually using. */
export function resolveAgentSharedMountPath(
  agentId: string,
  workspaces: readonly SharedWorkspaceView[],
): string | undefined {
  return resolveAgentSharedMount(agentId, workspaces)?.mountPath
}

function pathSegment(value: string, field: string): string {
  const normalized = value.trim()
  if (normalized === '' || normalized === '.' || normalized === '..' || /[/\\\0]/.test(normalized)) {
    throw new TopicManagementError('invalid_request', `${field} must be a single safe path segment`)
  }
  return normalized
}

function sharedMountBasePath(mountPath: string): string {
  const normalized = mountPath.trim().replace(/\/+$/, '')
  if (normalized === '' || !normalized.startsWith('/')) {
    throw new TopicManagementError('invalid_request', 'shared mount path must be an absolute path')
  }
  return normalized
}

/**
 * Directory holding task subdirectories inside one shared folder mount.
 * Workspace-scoped tasks use a stable project namespace:
 *
 *   /shared/<agentSharedId>/projects/<workspaceId>/tasks/
 *
 * Legacy tasks without a Workspace keep `/shared/<agentSharedId>/tasks/`.
 */
export function personalTaskRootAtMountPath(mountPath: string, workspaceId?: string): string {
  const base = sharedMountBasePath(mountPath)
  const normalizedWorkspaceId = workspaceId?.trim()
  if (normalizedWorkspaceId === undefined || normalizedWorkspaceId === '') return `${base}/tasks`
  return `${base}/projects/${pathSegment(normalizedWorkspaceId, 'workspaceId')}/tasks`
}

/** Conventional task directory inside one Agent's deterministic shared folder. */
export function personalTaskRoot(agentId: string, workspaceId?: string): string {
  return personalTaskRootAtMountPath(personalSharedMountPath(agentId), workspaceId)
}

/** Conventional task directory inside an already-resolved shared folder mount. */
export function personalTaskDirAtMountPath(
  mountPath: string,
  taskId: string,
  workspaceId?: string,
): string {
  return `${personalTaskRootAtMountPath(mountPath, workspaceId)}/${pathSegment(taskId, 'taskId')}`
}

/** Conventional task directory inside one Agent's personal shared folder. */
export function personalTaskDir(agentId: string, taskId: string, workspaceId?: string): string {
  return personalTaskDirAtMountPath(personalSharedMountPath(agentId), taskId, workspaceId)
}

export interface AgentSharedFolderResult {
  readonly agentId: string
  readonly resourceId: string
  readonly mountPath: string
  readonly sandboxName?: string
  readonly status: 'ok' | 'skipped' | 'failed'
  readonly changed?: boolean
  readonly folderCreated?: boolean
  readonly reason?: string
}

export interface TeamSharedFolderSyncResult {
  readonly teamGroupId: string
  readonly memberCount: number
  readonly results: readonly AgentSharedFolderResult[]
}

export interface AgentSharedFolderServiceDeps {
  readonly sharedWorkspaces: Pick<
    SharedWorkspaceService,
    'list' | 'create' | 'bind' | 'setAgentMounts'
  >
  readonly groups: Pick<AgentGroupRepository, 'get' | 'listMembers' | 'listGroupsForAgent'>
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined> | AgentInstanceView | undefined
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function sameMounts(left: readonly SandboxSharedMount[], right: readonly SandboxSharedMount[]): boolean {
  if (left.length !== right.length) return false
  const byId = new Map(left.map(mount => [mount.resourceId, mount.readOnly !== false]))
  return right.every(mount => byId.get(mount.resourceId) === (mount.readOnly !== false))
}

function dedupeMounts(mounts: readonly SandboxSharedMount[]): readonly SandboxSharedMount[] {
  const seen = new Set<string>()
  const result: SandboxSharedMount[] = []
  for (const mount of mounts) {
    if (seen.has(mount.resourceId)) continue
    seen.add(mount.resourceId)
    result.push({ resourceId: mount.resourceId, readOnly: mount.readOnly !== false })
  }
  return result
}

/**
 * Orchestrates stable personal shared folders and Team `share2x` / `share2team`
 * bindings over the existing shared-workspace API.
 */
export class AgentSharedFolderService {
  constructor(private readonly deps: AgentSharedFolderServiceDeps) {}

  /**
   * Ensure one Agent's personal folder exists and is owned by that Agent.
   * Idempotent; the deterministic id is reused across sandbox recreates.
   */
  async ensurePersonalFolder(
    agentId: string,
    options: { readonly allowMissingAgent?: boolean } = {},
  ): Promise<{ readonly workspace: SharedWorkspaceView; readonly created: boolean }> {
    const normalized = agentId.trim()
    if (normalized === '') throw new TopicManagementError('invalid_request', 'agentId is required')
    const resourceId = personalSharedResourceId(normalized)
    const existing = (await this.deps.sharedWorkspaces.list()).find(item => item.id === resourceId)
    if (existing !== undefined) {
      if (existing.ownerAgentId !== normalized) {
        throw new TopicManagementError(
          'conflict',
          `personal shared folder ${resourceId} is not owned by agent ${normalized}`,
        )
      }
      return { workspace: existing, created: false }
    }

    let agent: AgentInstanceView | undefined
    if (options.allowMissingAgent === true) {
      agent = await Promise.resolve(this.deps.getAgent(normalized)).catch(() => undefined)
    } else {
      agent = await this.deps.getAgent(normalized)
      if (agent === undefined) throw new TopicManagementError('not_found', `agent not found: ${normalized}`)
    }
    try {
      const workspace = await this.deps.sharedWorkspaces.create({
        id: resourceId,
        name: `Agent shared folder · ${agent?.displayName ?? normalized}`,
        ownerAgentId: normalized,
      }, { allowMissingOwnerAgent: options.allowMissingAgent === true })
      return { workspace, created: true }
    } catch (error) {
      // Concurrent ensure calls may race on the deterministic id. Re-read once
      // so idempotent reconciliation does not fail spuriously.
      if (errorCode(error) === 'conflict') {
        const raced = (await this.deps.sharedWorkspaces.list()).find(item => item.id === resourceId)
        if (raced !== undefined && raced.ownerAgentId === normalized) {
          return { workspace: raced, created: false }
        }
      }
      throw error
    }
  }

  /**
   * Share an Agent's personal folder with another Agent read-only (`share2x`).
   * Team membership normally expands this automatically; this explicit form is
   * for control-plane owner/admin use and future cross-Team sharing.
   */
  async sharePersonalFolderWithAgent(
    ownerAgentId: string,
    targetAgentId: string,
    options: { readonly rebind?: boolean } = {},
  ): Promise<SharedWorkspaceView> {
    const owner = ownerAgentId.trim()
    const target = targetAgentId.trim()
    if (owner === '' || target === '') throw new TopicManagementError('invalid_request', 'ownerAgentId and targetAgentId are required')
    if (owner === target) throw new TopicManagementError('conflict', 'agent already owns its personal shared folder')
    const { workspace } = await this.ensurePersonalFolder(owner)
    return await this.deps.sharedWorkspaces.bind(workspace.id, target, {
      mode: 'ro',
      rebind: options.rebind ?? true,
    })
  }

  /**
   * One-click Team shared-space creation. Idempotently creates each member's
   * personal folder and applies the star bindings:
   *   - each Agent owns its folder rw;
   *   - the Coordinator reads every Worker folder ro;
   *   - every Worker reads the Coordinator folder ro.
   *
   * Unlike the earlier mesh, Workers do not mount each other's folders, so a
   * Worker needs only two shared mounts regardless of Team size.
   */
  async ensureTeamSharedSpace(
    teamGroupId: string,
    options: { readonly rebind?: boolean; readonly prunePersonalAgentIds?: readonly string[] } = {},
  ): Promise<TeamSharedFolderSyncResult> {
    return await this.syncTeam(teamGroupId, options)
  }

  /**
   * Recompute the complete shared-mount list for an existing Agent using all
   * enabled Team memberships. Non-personal resources and explicit cross-Team
   * personal shares are preserved. Used by batch recreate when
   * `refreshSharedMounts=true`.
   */
  async planAgentMounts(
    agentId: string,
    options: { readonly existingMounts?: readonly SandboxSharedMount[] } = {},
  ): Promise<readonly SandboxSharedMount[]> {
    const normalized = agentId.trim()
    if (normalized === '') throw new TopicManagementError('invalid_request', 'agentId is required')
    const groups = (await this.deps.groups.listGroupsForAgent(normalized))
      .filter(group => group.kind === 'team' && group.enabled && group.archivedAt === undefined)
    const teamMembers = new Map<string, readonly string[]>()
    const allMembers = new Set<string>([normalized])
    for (const group of groups) {
      const members = await this.enabledTeamMembers(group.id)
      // listGroupsForAgent returns the group even when this Agent's membership
      // row was disabled; only an enabled membership contributes mounts.
      if (!members.includes(normalized)) continue
      teamMembers.set(group.id, members)
      for (const memberId of members) allMembers.add(memberId)
    }

    const personalFolders = new Map<string, string>()
    for (const memberId of allMembers) {
      const ensured = await this.ensurePersonalFolder(memberId, {
        allowMissingAgent: memberId !== normalized,
      })
      personalFolders.set(memberId, ensured.workspace.id)
    }

    const resources = await this.deps.sharedWorkspaces.list()
    const current = options.existingMounts ?? currentMountsForAgent(resources, normalized)
    const personalOwnerById = managedPersonalOwnerMap(resources)
    const preserved = current.filter(mount => {
      const owner = personalOwnerById.get(mount.resourceId)
      // Keep non-personal resources and explicit cross-Team personal shares.
      // Personal folders of members of this Agent's Teams are rebuilt in the
      // Star topology below so stale Worker↔Worker mesh mounts disappear.
      return owner === undefined || !allMembers.has(owner)
    })

    const managed = new Map<string, SandboxSharedMount>()
    const ownResourceId = personalFolders.get(normalized)
    if (ownResourceId !== undefined) {
      managed.set(ownResourceId, { resourceId: ownResourceId, readOnly: false })
    }
    for (const [groupId, members] of teamMembers) {
      const coordinator = await this.resolveTeamCoordinator(groupId, members)
      if (coordinator === normalized) {
        for (const memberId of members) {
          if (memberId === normalized) continue
          const resourceId = personalFolders.get(memberId)
          if (resourceId !== undefined) managed.set(resourceId, { resourceId, readOnly: true })
        }
      } else if (coordinator !== undefined) {
        const resourceId = personalFolders.get(coordinator)
        if (resourceId !== undefined) managed.set(resourceId, { resourceId, readOnly: true })
      }
    }

    const desired = dedupeMounts([...preserved, ...managed.values()])
    if (desired.length > MAX_AGENT_SHARED_MOUNTS) {
      throw new TopicManagementError(
        'conflict',
        `sandbox ${normalized} would require ${String(desired.length)} shared mounts, exceeding the ${String(MAX_AGENT_SHARED_MOUNTS)} limit`,
      )
    }
    return desired
  }

  /**
   * Prepare the complete shared-mount list for a Team Agent before its sandbox
   * container is created. Existing Team members' personal folders are mounted
   * read-only; the new Agent's own folder is mounted read-write.
   */
  async prepareTeamAgentMounts(input: {
    readonly teamGroupId: string
    readonly agentId: string
    readonly existingMounts?: readonly SandboxSharedMount[]
  }): Promise<readonly SandboxSharedMount[]> {
    const members = await this.enabledTeamMembers(input.teamGroupId)
    const newAgentId = input.agentId.trim()
    const memberIds = [...new Set([...members, newAgentId])].filter(id => id !== '')
    const resourceIds = new Map<string, string>()
    for (const memberId of memberIds) {
      const { workspace } = await this.ensurePersonalFolder(memberId, {
        allowMissingAgent: memberId === newAgentId,
      })
      resourceIds.set(memberId, workspace.id)
    }

    const group = await this.deps.groups.get(input.teamGroupId)
    const configured = group?.coordinatorAgentId?.trim()
    const coordinator = configured !== undefined && configured !== '' && memberIds.includes(configured)
      ? configured
      : (members[0] ?? newAgentId)
    const teamPersonalIds = new Set(resourceIds.values())
    // Drop only this Team's managed personal folders from a caller-supplied list
    // so explicit cross-Team shares survive provisioning.
    const preserved = (input.existingMounts ?? []).filter(mount =>
      !teamPersonalIds.has(mount.resourceId))

    const ownId = resourceIds.get(newAgentId)!
    const managed: SandboxSharedMount[] = [{ resourceId: ownId, readOnly: false }]
    if (coordinator === newAgentId) {
      for (const memberId of members) {
        if (memberId === newAgentId) continue
        const resourceId = resourceIds.get(memberId)
        if (resourceId !== undefined) managed.push({ resourceId, readOnly: true })
      }
    } else {
      const coordinatorResourceId = resourceIds.get(coordinator)
      if (coordinatorResourceId !== undefined) {
        managed.push({ resourceId: coordinatorResourceId, readOnly: true })
      }
    }

    const desired = dedupeMounts([...preserved, ...managed])
    if (desired.length > MAX_AGENT_SHARED_MOUNTS) {
      throw new TopicManagementError(
        'conflict',
        `sandbox ${newAgentId} would require ${String(desired.length)} shared mounts, exceeding the ${String(MAX_AGENT_SHARED_MOUNTS)} limit`,
      )
    }
    return desired
  }

  /**
   * Reconcile all enabled members of a Team so every Agent has:
   * - its own personal folder mounted read-write;
   * - every other member's personal folder mounted read-only.
   *
   * Existing non-personal shared workspace mounts are preserved. Busy
   * sandboxes are skipped (fail-closed) and reported instead of being
   * silently interrupted; callers can retry later or use batch recreate.
   */
  async syncTeam(
    teamGroupId: string,
    options: { readonly rebind?: boolean; readonly prunePersonalAgentIds?: readonly string[] } = {},
  ): Promise<TeamSharedFolderSyncResult> {
    const memberIds = await this.enabledTeamMembers(teamGroupId)
    if (memberIds.length === 0) {
      return { teamGroupId, memberCount: 0, results: [] }
    }

    const personalFolders = new Map<string, { resourceId: string; created: boolean }>()
    for (const agentId of memberIds) {
      const ensured = await this.ensurePersonalFolder(agentId)
      personalFolders.set(agentId, {
        resourceId: ensured.workspace.id,
        created: ensured.created,
      })
    }

    // Read once after creation so current bindings include all just-created
    // folders and every non-personal mount can be preserved.
    const coordinator = await this.resolveTeamCoordinator(teamGroupId, memberIds)
    const resources = await this.deps.sharedWorkspaces.list()
    const personalOwnerById = managedPersonalOwnerMap(resources)
    const pruneOwners = new Set(options.prunePersonalAgentIds ?? [])
    const results: AgentSharedFolderResult[] = []

    for (const agentId of memberIds) {
      const personal = personalFolders.get(agentId)!
      const mountPath = `/shared/${personal.resourceId}`
      const agent = await this.deps.getAgent(agentId)
      if (agent === undefined) {
        results.push({
          agentId,
          resourceId: personal.resourceId,
          mountPath,
          status: 'failed',
          folderCreated: personal.created,
          reason: 'agent_not_found',
        })
        continue
      }
      if (agent.sandboxName === undefined || agent.sandboxName.trim() === '') {
        results.push({
          agentId,
          resourceId: personal.resourceId,
          mountPath,
          status: 'skipped',
          folderCreated: personal.created,
          reason: 'agent_has_no_sandbox',
        })
        continue
      }

      const current = currentMountsForAgent(resources, agentId)
      const desired = desiredTeamMounts(
        agentId,
        memberIds,
        coordinator,
        personalFolders,
        current,
        personalOwnerById,
        pruneOwners,
      )
      if (desired.length > MAX_AGENT_SHARED_MOUNTS) {
        results.push({
          agentId,
          resourceId: personal.resourceId,
          mountPath,
          sandboxName: agent.sandboxName,
          status: 'failed',
          folderCreated: personal.created,
          reason: `mount_limit_exceeded: ${String(desired.length)} > ${String(MAX_AGENT_SHARED_MOUNTS)}`,
        })
        continue
      }
      if (sameMounts(current, desired)) {
        results.push({
          agentId,
          resourceId: personal.resourceId,
          mountPath,
          sandboxName: agent.sandboxName,
          status: 'ok',
          changed: false,
          folderCreated: personal.created,
        })
        continue
      }

      try {
        const applied = await this.deps.sharedWorkspaces.setAgentMounts(agentId, desired, {
          rebind: options.rebind ?? true,
        })
        results.push({
          agentId,
          resourceId: personal.resourceId,
          mountPath,
          sandboxName: applied.sandboxName,
          status: 'ok',
          changed: applied.changed,
          folderCreated: personal.created,
        })
      } catch (error) {
        const code = errorCode(error)
        results.push({
          agentId,
          resourceId: personal.resourceId,
          mountPath,
          sandboxName: agent.sandboxName,
          status: code === 'conflict' ? 'skipped' : 'failed',
          changed: false,
          folderCreated: personal.created,
          reason: errorMessage(error),
        })
      }
    }

    return { teamGroupId, memberCount: memberIds.length, results }
  }

  /**
   * Reconcile remaining members after one Agent leaves a Team and remove the
   * departed member's now-stale teammate personal mounts from that sandbox.
   * Its own personal folder stays mounted read-write so work is not lost.
   */
  async reconcileAfterMemberRemoved(
    teamGroupId: string,
    removedAgentId: string,
    options: { readonly rebind?: boolean } = {},
  ): Promise<TeamSharedFolderSyncResult> {
    const removed = removedAgentId.trim()
    const remaining = await this.syncTeam(teamGroupId, {
      ...options,
      ...(removed === '' ? {} : { prunePersonalAgentIds: [removed] }),
    })
    if (removed === '') return remaining

    const resources = await this.deps.sharedWorkspaces.list()
    const personalOwnerById = managedPersonalOwnerMap(resources)
    const remainingAgentIds = new Set(remaining.results.map(item => item.agentId))
    const ownPersonalId = personalSharedResourceId(removed)
    const current = currentMountsForAgent(resources, removed)
    const agent = await this.deps.getAgent(removed)
    const baseResult = {
      agentId: removed,
      resourceId: ownPersonalId,
      mountPath: `/shared/${ownPersonalId}`,
      ...(agent?.sandboxName === undefined ? {} : { sandboxName: agent.sandboxName }),
    }
    if (agent === undefined || agent.sandboxName === undefined || agent.sandboxName.trim() === '') {
      return {
        ...remaining,
        results: [...remaining.results, { ...baseResult, status: 'skipped', reason: 'agent_has_no_sandbox' }],
      }
    }

    const desired = dedupeMounts([
      // Drop only folders owned by remaining teammates. Keep non-personal
      // resources and any explicit cross-Team personal share.
      ...current.filter(mount => {
        const owner = personalOwnerById.get(mount.resourceId)
        return owner === undefined || owner === removed || !remainingAgentIds.has(owner)
      }),
      ...(personalOwnerById.has(ownPersonalId)
        ? [{ resourceId: ownPersonalId, readOnly: false }]
        : []),
    ])
    if (sameMounts(current, desired)) {
      return {
        ...remaining,
        results: [...remaining.results, { ...baseResult, status: 'ok', changed: false }],
      }
    }
    try {
      const applied = await this.deps.sharedWorkspaces.setAgentMounts(removed, desired, {
        rebind: options.rebind ?? true,
      })
      return {
        ...remaining,
        results: [...remaining.results, {
          ...baseResult,
          sandboxName: applied.sandboxName,
          status: 'ok',
          changed: applied.changed,
        }],
      }
    } catch (error) {
      const code = errorCode(error)
      return {
        ...remaining,
        results: [...remaining.results, {
          ...baseResult,
          status: code === 'conflict' ? 'skipped' : 'failed',
          reason: errorMessage(error),
        }],
      }
    }
  }

  /**
   * Resolve the Team's current Coordinator for star-topology bindings. The
   * group field is authoritative; when a Team has no explicit Coordinator yet
   * the first enabled member is used as a bootstrap hub (matching the
   * TeamGroup first-member auto-assignment rule).
   */
  private async resolveTeamCoordinator(
    teamGroupId: string,
    memberIds: readonly string[],
  ): Promise<string | undefined> {
    if (memberIds.length === 0) return undefined
    const group = await this.deps.groups.get(teamGroupId)
    const configured = group?.coordinatorAgentId?.trim()
    if (configured !== undefined && configured !== '' && memberIds.includes(configured)) return configured
    return memberIds[0]
  }

  private async enabledTeamMembers(teamGroupId: string): Promise<readonly string[]> {
    const members = await this.deps.groups.listMembers(teamGroupId)
    return [...new Set(
      members
        .filter(member => member.enabled)
        .map(member => member.agentId.trim())
        .filter(agentId => agentId !== ''),
    )]
  }
}

function managedPersonalOwnerMap(resources: readonly SharedWorkspaceView[]): ReadonlyMap<string, string> {
  const owners = new Map<string, string>()
  for (const resource of resources) {
    if (resource.ownerAgentId === undefined) continue
    if (!personalIdPattern.test(resource.id)) continue
    if (resource.id === personalSharedResourceId(resource.ownerAgentId)) {
      owners.set(resource.id, resource.ownerAgentId)
    }
  }
  return owners
}

function currentMountsForAgent(
  resources: readonly SharedWorkspaceView[],
  agentId: string,
): readonly SandboxSharedMount[] {
  const mounts: SandboxSharedMount[] = []
  for (const resource of resources) {
    const binding = resource.bindings.find(item => item.agentId === agentId)
    if (binding === undefined) continue
    mounts.push({ resourceId: resource.id, readOnly: binding.mode === 'ro' })
  }
  return mounts
}

function desiredTeamMounts(
  agentId: string,
  memberIds: readonly string[],
  coordinatorAgentId: string | undefined,
  personalFolders: ReadonlyMap<string, { readonly resourceId: string }>,
  current: readonly SandboxSharedMount[],
  personalOwnerById: ReadonlyMap<string, string>,
  pruneOwners: ReadonlySet<string>,
): readonly SandboxSharedMount[] {
  const memberIdsSet = new Set(memberIds)
  const preserved = current.filter(mount => {
    const owner = personalOwnerById.get(mount.resourceId)
    // Non-personal resources are always preserved. A personal folder is
    // replaced/rebuilt only when its owner belongs to this Team, or when a
    // caller explicitly prunes a departed member.
    if (owner === undefined) return true
    if (memberIdsSet.has(owner)) return false
    return !pruneOwners.has(owner)
  })

  // Star topology:
  // - every Agent mounts its own folder rw;
  // - the Coordinator mounts every Worker folder ro;
  // - each Worker mounts only the Coordinator folder ro (no Worker↔Worker mesh).
  const teamMounts: SandboxSharedMount[] = []
  const ownFolder = personalFolders.get(agentId)
  if (ownFolder !== undefined) teamMounts.push({ resourceId: ownFolder.resourceId, readOnly: false })
  if (coordinatorAgentId === agentId) {
    for (const memberId of memberIds) {
      if (memberId === agentId) continue
      const folder = personalFolders.get(memberId)
      if (folder !== undefined) teamMounts.push({ resourceId: folder.resourceId, readOnly: true })
    }
  } else if (coordinatorAgentId !== undefined) {
    const coordinatorFolder = personalFolders.get(coordinatorAgentId)
    if (coordinatorFolder !== undefined) {
      teamMounts.push({ resourceId: coordinatorFolder.resourceId, readOnly: true })
    }
  }
  return dedupeMounts([...preserved, ...teamMounts])
}
