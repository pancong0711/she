/** Control-plane orchestration for broker-managed shared workspaces. */

import type { SandboxBrokerClient } from '@she/client'
import { KeyedAsyncLock } from './keyed-async-lock.js'
import { TopicManagementError } from '@she/control'
import type {
  AgentInstanceView,
  CreateSharedWorkspaceRequest,
  SandboxSharedMount,
  SandboxSharedMountDetachRequest,
  SandboxSharedResourceDeletionView,
  SandboxSharedResourceView,
  SandboxView,
  SharedWorkspaceBindingView,
  SharedWorkspaceDeletionBlockerView,
  SharedWorkspaceDeletionView,
  SharedWorkspaceFileView,
  SharedWorkspaceMountMode,
  SharedWorkspacePolicyDetachRequest,
  SharedWorkspaceView,
  UpdateSharedWorkspaceBindingRequest,
} from '@she/protocol'

export type SharedWorkspaceBroker = Pick<
  SandboxBrokerClient,
  | 'listSharedResources'
  | 'inspectSharedResource'
  | 'createSharedResource'
  | 'writeSharedResourceFile'
  | 'deleteSharedResource'
  | 'list'
  | 'inspect'
  | 'stop'
  | 'recreate'
  | 'start'
> & {
  /** Optional for older test doubles; the production broker client provides both. */
  readonly inspectSharedResourceDeletion?: (id: string) => Promise<SandboxSharedResourceDeletionView>
  readonly detachSharedMountsPolicyOnly?: (
    name: string,
    input: SandboxSharedMountDetachRequest,
  ) => Promise<SandboxView>
}

export interface SharedWorkspaceServiceDeps {
  readonly broker: SharedWorkspaceBroker
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined> | AgentInstanceView | undefined
  /** Active-turn/session/task probe. Rebinding a running sandbox must wait for idle. */
  readonly hasActiveAgentWork: (
    agentId: string,
  ) => Promise<{ readonly active: boolean; readonly detail?: string }> | { readonly active: boolean; readonly detail?: string }
  /** Shared control-plane lifecycle mutex for one sandbox. */
  readonly sandboxLock?: KeyedAsyncLock
}

function mountMode(readOnly: boolean): SharedWorkspaceMountMode {
  return readOnly ? 'ro' : 'rw'
}

function normalizeMode(value: unknown): SharedWorkspaceMountMode {
  if (value === 'ro' || value === 'rw') return value
  throw new TopicManagementError('invalid_request', 'mode must be ro or rw')
}

function sharedMountFor(sandbox: SandboxView): readonly SandboxSharedMount[] {
  return (sandbox.sharedMounts ?? []).map(mount => ({
    resourceId: mount.resourceId,
    readOnly: mount.readOnly,
  }))
}

function upsertSharedMount(
  current: readonly SandboxSharedMount[],
  resourceId: string,
  readOnly: boolean,
): readonly SandboxSharedMount[] {
  const next = current.filter(mount => mount.resourceId !== resourceId)
  next.push({ resourceId, readOnly })
  return next
}

function sameSharedMounts(left: readonly SandboxSharedMount[], right: readonly SandboxSharedMount[]): boolean {
  if (left.length !== right.length) return false
  const leftById = new Map(left.map(mount => [mount.resourceId, mount.readOnly !== false]))
  return right.every(mount => leftById.get(mount.resourceId) === (mount.readOnly !== false))
}

function normalizeDesiredMounts(
  mounts: readonly SandboxSharedMount[],
): readonly SandboxSharedMount[] {
  if (mounts.length > 16) {
    throw new TopicManagementError('conflict', 'a sandbox may mount at most 16 shared workspaces')
  }
  const seen = new Set<string>()
  return mounts.map(mount => {
    const resourceId = mount.resourceId.trim()
    if (resourceId === '' || seen.has(resourceId)) {
      throw new TopicManagementError('invalid_request', `duplicate or empty shared mount: ${resourceId}`)
    }
    seen.add(resourceId)
    return { resourceId, readOnly: mount.readOnly !== false }
  })
}

export class SharedWorkspaceService {
  private readonly sandboxLock: KeyedAsyncLock

  constructor(private readonly deps: SharedWorkspaceServiceDeps) {
    this.sandboxLock = deps.sandboxLock ?? new KeyedAsyncLock()
  }

  async list(): Promise<readonly SharedWorkspaceView[]> {
    const [resources, sandboxes] = await Promise.all([
      this.deps.broker.listSharedResources(),
      this.deps.broker.list(),
    ])
    const sandboxByName = new Map(sandboxes.map(sandbox => [sandbox.name, sandbox]))
    return resources.map(resource => this.toView(resource, sandboxByName))
  }

  async get(resourceId: string): Promise<SharedWorkspaceView | undefined> {
    const resource = await this.deps.broker.inspectSharedResource(resourceId)
    if (resource === undefined) return undefined
    const sandboxes = await this.deps.broker.list()
    return this.toView(resource, new Map(sandboxes.map(sandbox => [sandbox.name, sandbox])))
  }

  async create(
    input: CreateSharedWorkspaceRequest,
    options: { readonly allowMissingOwnerAgent?: boolean } = {},
  ): Promise<SharedWorkspaceView> {
    if (input === null || typeof input !== 'object') {
      throw new TopicManagementError('invalid_request', 'shared workspace input is required')
    }
    const ownerAgentId = typeof input.ownerAgentId === 'string' && input.ownerAgentId.trim() !== ''
      ? input.ownerAgentId.trim()
      : undefined
    if (input.expiresAt !== undefined && (typeof input.expiresAt !== 'number' || !Number.isFinite(input.expiresAt) || input.expiresAt <= 0)) {
      throw new TopicManagementError('invalid_request', 'expiresAt must be a positive epoch millisecond timestamp')
    }
    if (ownerAgentId !== undefined && options.allowMissingOwnerAgent !== true) {
      const owner = await this.deps.getAgent(ownerAgentId)
      if (owner === undefined) throw new TopicManagementError('not_found', `owner agent not found: ${ownerAgentId}`)
    }
    const created = await this.deps.broker.createSharedResource({
      ...(typeof input.id === 'string' && input.id.trim() !== '' ? { id: input.id.trim() } : {}),
      ...(typeof input.name === 'string' && input.name.trim() !== '' ? { name: input.name.trim() } : {}),
      ...(ownerAgentId === undefined ? {} : { ownerAgentId }),
      ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
    })
    return await this.viewAfterMutation(created.id)
  }

  async delete(resourceId: string, options: { readonly purge?: boolean } = {}): Promise<void> {
    await this.deps.broker.deleteSharedResource(resourceId, options)
  }

  /**
   * Structured deletion preflight. The broker owns mount truth; the control
   * plane adds active-work facts so UI/API callers can choose between normal
   * unbind, stop-then-policy-detach, or deleting the sandbox itself.
   */
  async deletionPlan(resourceId: string): Promise<SharedWorkspaceDeletionView> {
    const resource = await this.deps.broker.inspectSharedResource(resourceId)
    if (resource === undefined) throw new TopicManagementError('not_found', `shared workspace not found: ${resourceId}`)
    const sandboxes = await this.deps.broker.list()
    const sandboxByName = new Map(sandboxes.map(sandbox => [sandbox.name, sandbox]))
    const rawBlockers: readonly {
      readonly sandboxName?: string
      readonly agentId?: string
      readonly sandboxStatus?: SandboxView['status']
      readonly requiresStop?: boolean
      readonly canPolicyDetach?: boolean
      readonly pendingRecreate?: boolean
      readonly detail?: string
      readonly readOnly?: boolean
    }[] = this.deps.broker.inspectSharedResourceDeletion === undefined
      ? resource.mounts.map(mount => {
          const sandbox = sandboxByName.get(mount.sandboxName)
          return {
            sandboxName: mount.sandboxName,
            agentId: mount.agentId,
            readOnly: mount.readOnly,
            ...(sandbox === undefined ? {} : { sandboxStatus: sandbox.status }),
            pendingRecreate: sandbox?.pendingRecreate === true,
          }
        })
      : (await this.deps.broker.inspectSharedResourceDeletion(resourceId)).blockers

    const blockers: SharedWorkspaceDeletionBlockerView[] = await Promise.all(rawBlockers.map(async blocker => {
      const sandboxName = blocker.sandboxName ?? 'unknown'
      const agentId = blocker.agentId ?? 'unknown'
      const sandbox = sandboxByName.get(sandboxName)
      const sandboxStatus = blocker.sandboxStatus ?? sandbox?.status ?? 'unknown'
      const pendingRecreate = blocker.pendingRecreate === true || sandbox?.pendingRecreate === true
      const requiresStop = blocker.requiresStop ?? sandboxStatus === 'running'
      const canPolicyDetach = blocker.canPolicyDetach ?? !requiresStop
      let activeWork = false
      let activeDetail: string | undefined
      if (sandboxStatus === 'running') {
        try {
          const active = await this.deps.hasActiveAgentWork(agentId)
          activeWork = active.active
          activeDetail = active.detail
        } catch {
          activeWork = true
          activeDetail = 'active-work probe failed closed'
        }
      }
      const mount = resource.mounts.find(item => item.agentId === agentId && item.sandboxName === sandboxName)
      const mode: SharedWorkspaceMountMode = blocker.readOnly === undefined
        ? (mount?.readOnly === false ? 'rw' : 'ro')
        : (blocker.readOnly ? 'ro' : 'rw')
      const detail = blocker.detail
        ?? (sandboxStatus === 'running'
          ? `sandbox is running${activeDetail === undefined ? '' : ` (${activeDetail})`}; stop it, then policy-detach the mount`
          : sandboxStatus === 'stopped'
            ? 'sandbox is stopped; policy-detach removes the old container and marks pendingRecreate'
            : pendingRecreate
              ? 'sandbox is pending recreate; its policy mount can be detached immediately'
              : `sandbox state is ${sandboxStatus}; detach the mount before deleting the resource`)
      return {
        agentId,
        sandboxName,
        mode,
        sandboxStatus,
        pendingRecreate,
        canPolicyDetach,
        requiresStop,
        activeWork,
        ...(detail === '' ? {} : { detail }),
      }
    }))
    return {
      resourceId: resource.id,
      deletable: blockers.length === 0,
      blockers,
    }
  }

  /**
   * Remove one shared-mount policy without recreating a stale image. A
   * running sandbox must be stopped explicitly via `stopIfRunning`, and
   * active Agent work requires `force` (which is recorded in broker audit).
   */
  async detachPolicy(
    resourceId: string,
    input: SharedWorkspacePolicyDetachRequest,
  ): Promise<SharedWorkspaceView> {
    if (input === null || typeof input !== 'object') {
      throw new TopicManagementError('invalid_request', 'policy detach input is required')
    }
    const agentId = typeof input.agentId === 'string' ? input.agentId.trim() : ''
    if (agentId === '') throw new TopicManagementError('invalid_request', 'agentId is required')
    if (input.stopIfRunning !== undefined && typeof input.stopIfRunning !== 'boolean') {
      throw new TopicManagementError('invalid_request', 'stopIfRunning must be a boolean')
    }
    if (input.force !== undefined && typeof input.force !== 'boolean') {
      throw new TopicManagementError('invalid_request', 'force must be a boolean')
    }
    const detach = this.deps.broker.detachSharedMountsPolicyOnly?.bind(this.deps.broker)
    if (detach === undefined) {
      throw new TopicManagementError('unavailable', 'broker does not support policy-only shared-mount detach')
    }
    const resource = await this.deps.broker.inspectSharedResource(resourceId)
    if (resource === undefined) throw new TopicManagementError('not_found', `shared workspace not found: ${resourceId}`)
    const agent = await this.deps.getAgent(agentId)
    if (agent === undefined) throw new TopicManagementError('not_found', `agent not found: ${agentId}`)
    const sandboxName = agent.sandboxName?.trim() ?? ''
    if (sandboxName === '') {
      throw new TopicManagementError('conflict', `agent ${agentId} has no sandbox-backed workspace to detach`)
    }
    await this.runSandboxExclusive(sandboxName, async () => {
      const sandbox = await this.deps.broker.inspect(sandboxName)
      if (sandbox === undefined) throw new TopicManagementError('not_found', `sandbox not found: ${sandboxName}`)
      const wasRunning = sandbox.status === 'running'
      if (wasRunning) {
        if (input.stopIfRunning !== true) {
          throw new TopicManagementError(
            'conflict',
            `sandbox ${sandboxName} is running; stop it first or set stopIfRunning=true`,
          )
        }
        if (input.force !== true) {
          const active = await this.deps.hasActiveAgentWork(agentId)
          if (active.active) {
            throw new TopicManagementError(
              'conflict',
              `agent ${agentId} is not idle (${active.detail ?? 'active work'}); retry policy detach after its work finishes or set force=true`,
            )
          }
        }
        await this.deps.broker.stop(sandboxName)
      }
      try {
        await detach(sandboxName, {
          resourceIds: [resource.id],
          reason: input.force === true
            ? 'policy_detach_force'
            : wasRunning
              ? 'policy_detach_after_stop'
              : 'policy_detach_stopped',
        })
      } catch (error) {
        if (wasRunning) await this.deps.broker.start(sandboxName).catch(() => undefined)
        throw error
      }
    })
    return await this.viewAfterMutation(resource.id)
  }

  async uploadFile(
    resourceId: string,
    input: { readonly relativePath: string; readonly bytes: Uint8Array },
  ): Promise<SharedWorkspaceFileView> {
    const relativePath = input.relativePath.trim()
    if (relativePath === '') throw new TopicManagementError('invalid_request', 'relativePath is required')
    const receipt = await this.deps.broker.writeSharedResourceFile(resourceId, {
      relativePath,
      bytesBase64: Buffer.from(input.bytes).toString('base64'),
    })
    return {
      resourceId: receipt.resourceId,
      relativePath: receipt.relativePath,
      bytes: receipt.bytes,
      sha256: receipt.sha256,
    }
  }

  async bind(
    resourceId: string,
    agentId: string,
    input: UpdateSharedWorkspaceBindingRequest,
  ): Promise<SharedWorkspaceView> {
    if (input === null || typeof input !== 'object') {
      throw new TopicManagementError('invalid_request', 'shared workspace binding input is required')
    }
    const mode = normalizeMode(input.mode)
    if (input.rebind !== undefined && typeof input.rebind !== 'boolean') {
      throw new TopicManagementError('invalid_request', 'rebind must be a boolean')
    }
    const resource = await this.deps.broker.inspectSharedResource(resourceId)
    if (resource === undefined) throw new TopicManagementError('not_found', `shared workspace not found: ${resourceId}`)
    const agent = await this.deps.getAgent(agentId)
    if (agent === undefined) throw new TopicManagementError('not_found', `agent not found: ${agentId}`)
    const sandboxName = agent.sandboxName?.trim() ?? ''
    if (sandboxName === '') {
      throw new TopicManagementError('conflict', `agent ${agentId} has no sandbox-backed workspace to bind`)
    }
    if (mode === 'rw') {
      if (resource.ownerAgentId !== undefined && resource.ownerAgentId !== agentId) {
        throw new TopicManagementError(
          'forbidden',
          `shared workspace ${resourceId} is owned by agent ${resource.ownerAgentId}; ${agentId} may only bind it read-only`,
        )
      }
      const otherWriter = resource.mounts.find(mount => !mount.readOnly && mount.agentId !== agentId)
      if (otherWriter !== undefined) {
        throw new TopicManagementError(
          'conflict',
          `shared workspace ${resourceId} already has a read-write mount in sandbox ${otherWriter.sandboxName}`,
        )
      }
    }

    await this.runSandboxExclusive(sandboxName, async () => {
      const sandbox = await this.deps.broker.inspect(sandboxName)
      if (sandbox === undefined) throw new TopicManagementError('not_found', `sandbox not found: ${sandboxName}`)
      const current = sharedMountFor(sandbox)
      const desired = upsertSharedMount(current, resourceId, mode === 'ro')
      if (sameSharedMounts(current, desired)) return
      await this.applySharedMounts(sandboxName, agentId, sandbox.status, desired, input.rebind === true)
    })
    return await this.viewAfterMutation(resource.id)
  }

  async unbind(
    resourceId: string,
    agentId: string,
    options: { readonly rebind?: boolean } = {},
  ): Promise<SharedWorkspaceView> {
    const resource = await this.deps.broker.inspectSharedResource(resourceId)
    if (resource === undefined) throw new TopicManagementError('not_found', `shared workspace not found: ${resourceId}`)
    const agent = await this.deps.getAgent(agentId)
    if (agent === undefined) throw new TopicManagementError('not_found', `agent not found: ${agentId}`)
    const sandboxName = agent.sandboxName?.trim() ?? ''
    if (sandboxName === '') {
      throw new TopicManagementError('conflict', `agent ${agentId} has no sandbox-backed workspace to unbind`)
    }

    await this.runSandboxExclusive(sandboxName, async () => {
      const sandbox = await this.deps.broker.inspect(sandboxName)
      if (sandbox === undefined) throw new TopicManagementError('not_found', `sandbox not found: ${sandboxName}`)
      const current = sharedMountFor(sandbox)
      const desired = current.filter(mount => mount.resourceId !== resourceId)
      if (desired.length === current.length) return
      await this.applySharedMounts(sandboxName, agentId, sandbox.status, desired, options.rebind === true)
    })
    return await this.viewAfterMutation(resource.id)
  }

  /**
   * Apply an explicit, complete mount policy for one Agent. This is used by
   * per-agent shared-folder orchestration (own folder rw + Team folders ro).
   * Non-running sandboxes are recreated; running sandboxes require rebind=true
   * and an idle Agent. Existing non-policy mount decisions are the caller's
   * responsibility: this method replaces the complete mount list.
   */
  async setAgentMounts(
    agentId: string,
    desiredMounts: readonly SandboxSharedMount[],
    options: { readonly rebind?: boolean } = {},
  ): Promise<{ readonly changed: boolean; readonly sandboxName: string }> {
    const normalized = normalizeDesiredMounts(desiredMounts)
    const agent = await this.deps.getAgent(agentId)
    if (agent === undefined) throw new TopicManagementError('not_found', `agent not found: ${agentId}`)
    const sandboxName = agent.sandboxName?.trim() ?? ''
    if (sandboxName === '') {
      throw new TopicManagementError('conflict', `agent ${agentId} has no sandbox-backed workspace`)
    }
    return await this.runSandboxExclusive(sandboxName, async () => {
      const sandbox = await this.deps.broker.inspect(sandboxName)
      if (sandbox === undefined) throw new TopicManagementError('not_found', `sandbox not found: ${sandboxName}`)
      const current = sharedMountFor(sandbox)
      if (sameSharedMounts(current, normalized)) return { changed: false, sandboxName }
      await this.applySharedMounts(sandboxName, agentId, sandbox.status, normalized, options.rebind === true)
      return { changed: true, sandboxName }
    })
  }

  private async applySharedMounts(
    sandboxName: string,
    agentId: string,
    status: SandboxView['status'],
    desired: readonly SandboxSharedMount[],
    rebind: boolean,
  ): Promise<void> {
    if (status === 'running') {
      if (!rebind) {
        throw new TopicManagementError(
          'conflict',
          `sandbox ${sandboxName} is running; stop it first or set rebind=true to recreate it after the agent becomes idle`,
        )
      }
      const active = await this.deps.hasActiveAgentWork(agentId)
      if (active.active) {
        throw new TopicManagementError(
          'conflict',
          `agent ${agentId} is not idle (${active.detail ?? 'active work'}); retry shared workspace rebind after its current work finishes`,
        )
      }
      await this.deps.broker.stop(sandboxName)
      try {
        await this.deps.broker.recreate(sandboxName, { sharedMounts: desired })
      } catch (error) {
        await this.deps.broker.start(sandboxName).catch(() => undefined)
        throw error
      }
      await this.deps.broker.start(sandboxName)
      return
    }
    if (status !== 'stopped') {
      throw new TopicManagementError(
        'conflict',
        `sandbox ${sandboxName} must be running or stopped to change shared mounts (current status: ${status})`,
      )
    }
    await this.deps.broker.recreate(sandboxName, { sharedMounts: desired })
  }

  private async viewAfterMutation(resourceId: string): Promise<SharedWorkspaceView> {
    const [resource, sandboxes] = await Promise.all([
      this.deps.broker.inspectSharedResource(resourceId),
      this.deps.broker.list(),
    ])
    if (resource === undefined) throw new TopicManagementError('not_found', `shared workspace not found: ${resourceId}`)
    return this.toView(resource, new Map(sandboxes.map(sandbox => [sandbox.name, sandbox])))
  }

  private toView(
    resource: SandboxSharedResourceView,
    sandboxByName: ReadonlyMap<string, SandboxView>,
  ): SharedWorkspaceView {
    const bindings: SharedWorkspaceBindingView[] = resource.mounts.map(mount => ({
      agentId: mount.agentId,
      sandboxName: mount.sandboxName,
      mode: mountMode(mount.readOnly),
      sandboxStatus: sandboxByName.get(mount.sandboxName)?.status ?? 'unknown',
    }))
    return {
      id: resource.id,
      name: resource.name,
      ...(resource.ownerAgentId === undefined ? {} : { ownerAgentId: resource.ownerAgentId }),
      mountPath: resource.mountPath,
      createdAt: resource.createdAt,
      updatedAt: resource.updatedAt,
      ...(resource.expiresAt === undefined ? {} : { expiresAt: resource.expiresAt }),
      bindings,
    }
  }

  private async runSandboxExclusive<T>(sandboxName: string, operation: () => Promise<T>): Promise<T> {
    return await this.sandboxLock.run(sandboxName, operation)
  }
}
