/** Publish validated sandbox `/outbox` files as durable user-facing task artifacts. */

import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  Artifact,
  ArtifactRepository,
  Clock,
  EventStore,
  IdGenerator,
  TaskRepository,
  UnitOfWork,
} from '@she/core'
import { taskEventIdentity, TopicManagementError } from '@she/control'
import type {
  AgentInstanceView,
  SandboxOutboxFileExportReceipt,
  SandboxOutboxFileExportRequest,
  TaskPublishArtifactFileInput,
  TaskPublishArtifactInput,
  TaskPublishArtifactResult,
  TaskPublishedArtifactView,
} from '@she/protocol'
import { mediaTypeForFileName } from './artifact-media.js'

export const TASK_ARTIFACT_MAX_FILES = 32
export const TASK_ARTIFACT_MAX_TOTAL_BYTES = 64 * 1024 * 1024

export interface TaskArtifactOutboxExporter {
  exportOutboxFile(
    sandboxName: string,
    request: SandboxOutboxFileExportRequest,
  ): Promise<SandboxOutboxFileExportReceipt>
}

export interface TaskArtifactServiceDeps {
  readonly clock: Clock
  readonly ids: IdGenerator
  readonly tasks: TaskRepository
  readonly artifacts: ArtifactRepository
  readonly events: EventStore
  readonly broker: TaskArtifactOutboxExporter
  /** Host-side artifact files root; storageRef values are relative to this root. */
  readonly root: string
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined> | AgentInstanceView | undefined
  readonly unitOfWork?: UnitOfWork
  readonly maxFiles?: number
  readonly maxTotalBytes?: number
}

export interface PublishTaskArtifactRequest {
  readonly taskId: string
  readonly agentId: string
  readonly files: readonly TaskPublishArtifactFileInput[]
  readonly caption?: string
  readonly delivery?: TaskPublishArtifactInput['delivery']
}

function safeStorageSegment(value: string): string {
  const cleaned = value.trim().replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '')
  return cleaned === '' ? 'artifact' : cleaned.slice(0, 120)
}

function safeDisplayName(value: string): string {
  const base = value.replace(/\\/g, '/').split('/').pop()?.trim() ?? ''
  const cleaned = base
    .replace(/[\x00-\x1f<>:"|?*]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 120)
  return cleaned === '' ? 'artifact.bin' : cleaned
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function viewOf(artifact: Artifact, mediaType: string, caption: string | undefined, delivery: 'auto' | 'inline' | 'on-demand', final: boolean): TaskPublishedArtifactView {
  return {
    id: artifact.id,
    taskId: artifact.taskId,
    fileName: artifact.fileName,
    bytes: artifact.bytes,
    sha256: artifact.sha256,
    mediaType,
    ...(caption === undefined ? {} : { caption }),
    delivery,
    final,
  }
}

/**
 * Host-mediated publishing path for sandbox-produced files.
 *
 * The agent never chooses a recipient. It only names files under its own
 * `/outbox`; the broker validates and returns bytes, and this service binds
 * the resulting artifact to the actor's current task (which already carries
 * the authorized Topic/conversation/origin). Delivery to a human user is then
 * performed by the connector through a connector-scoped artifact download.
 */
export class TaskArtifactService {
  private readonly maxFiles: number
  private readonly maxTotalBytes: number

  constructor(private readonly deps: TaskArtifactServiceDeps) {
    this.maxFiles = deps.maxFiles ?? TASK_ARTIFACT_MAX_FILES
    this.maxTotalBytes = deps.maxTotalBytes ?? TASK_ARTIFACT_MAX_TOTAL_BYTES
  }

  async publish(request: PublishTaskArtifactRequest): Promise<TaskPublishArtifactResult> {
    const taskId = request.taskId.trim()
    const agentId = request.agentId.trim()
    if (taskId === '') throw new TopicManagementError('invalid_request', 'taskId is required')
    if (agentId === '') throw new TopicManagementError('invalid_request', 'agentId is required')
    if (request.files.length === 0) throw new TopicManagementError('invalid_request', 'files must be a non-empty array')
    if (request.files.length > this.maxFiles) {
      throw new TopicManagementError('invalid_request', `files must contain at most ${String(this.maxFiles)} entries`)
    }
    const task = await this.deps.tasks.get(taskId)
    if (task === undefined) throw new TopicManagementError('not_found', `task not found: ${taskId}`)
    const agent = await this.deps.getAgent(agentId)
    if (agent === undefined || !agent.enabled) {
      throw new TopicManagementError('conflict', `agent is unavailable: ${agentId}`)
    }
    if (agent.sandboxName === undefined || agent.sandboxName === '') {
      throw new TopicManagementError('conflict', 'task_publish_artifact requires a sandbox-backed agent with /outbox access')
    }
    const ownsTask = task.agentId === agentId
      || (task.agentId === undefined && task.sandboxName !== undefined && task.sandboxName === agent.sandboxName)
    if (!ownsTask) {
      throw new TopicManagementError('forbidden', 'agent may only publish artifacts for its own task')
    }

    const delivery = request.delivery ?? 'auto'
    const final = delivery !== 'on-demand'
    const caption = request.caption?.trim() || undefined
    if (caption !== undefined && caption.length > 1_000) {
      throw new TopicManagementError('invalid_request', 'caption must be at most 1000 characters')
    }

    const pending: Array<{
      readonly artifact: Artifact
      readonly bytes: Buffer
      readonly mediaType: string
      readonly storageRef: string
    }> = []
    let totalBytes = 0

    for (const file of request.files) {
      const receipt = await this.deps.broker.exportOutboxFile(agent.sandboxName, {
        fromOutbox: file.fromOutbox,
      })
      const bytes = Buffer.from(receipt.dataBase64, 'base64')
      const digest = sha256(bytes)
      if (bytes.byteLength !== receipt.bytes || digest !== receipt.sha256) {
        throw new TopicManagementError('conflict', 'outbox export bytes do not match broker receipt')
      }
      totalBytes += bytes.byteLength
      if (totalBytes > this.maxTotalBytes) {
        throw new TopicManagementError('invalid_request', `published artifacts exceed total size limit ${String(this.maxTotalBytes)} bytes`)
      }
      const artifactId = this.deps.ids.next('artifact')
      const fileName = safeDisplayName(file.as ?? receipt.fileName)
      const storageRef = `outbox/${safeStorageSegment(task.id)}/${safeStorageSegment(artifactId)}-${fileName}`
      const mediaType = mediaTypeForFileName(fileName)
      const artifact: Artifact = {
        id: artifactId,
        taskId: task.id,
        kind: 'output',
        fileName,
        bytes: bytes.byteLength,
        sha256: digest,
        storageRef,
        createdAt: this.deps.clock.now(),
      }
      pending.push({ artifact, bytes, mediaType, storageRef })
    }

    await mkdir(join(this.deps.root, 'outbox', safeStorageSegment(task.id)), { recursive: true, mode: 0o700 })
    for (const item of pending) {
      await writeFile(join(this.deps.root, item.storageRef), item.bytes, { mode: 0o600 })
    }
    const persist = async (): Promise<void> => {
      for (const item of pending) {
        await this.deps.artifacts.save(item.artifact)
        await this.deps.events.append([{
          eventId: this.deps.ids.next('event'),
          aggregateType: 'artifact',
          aggregateId: item.artifact.id,
          type: 'artifact.created',
          occurredAt: item.artifact.createdAt,
          payload: {
            ...taskEventIdentity(task),
            artifactId: item.artifact.id,
            taskId: task.id,
            ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
            ...(task.workspaceId === undefined ? {} : { workspaceId: task.workspaceId }),
            ...(task.teamGroupId === undefined ? {} : { teamGroupId: task.teamGroupId }),
            ...(task.agentSessionId === null ? {} : { agentSessionId: task.agentSessionId }),
            kind: item.artifact.kind,
            fileName: item.artifact.fileName,
            bytes: item.artifact.bytes,
            sha256: item.artifact.sha256,
            mediaType: item.mediaType,
            ...(caption === undefined ? {} : { caption }),
            final,
            delivery,
          },
        }])
      }
    }
    if (this.deps.unitOfWork === undefined) await persist()
    else await this.deps.unitOfWork.run(persist)

    return {
      taskId: task.id,
      artifacts: pending.map(item => viewOf(item.artifact, item.mediaType, caption, delivery, final)),
    }
  }
}
