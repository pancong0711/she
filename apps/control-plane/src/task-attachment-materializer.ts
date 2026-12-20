/** Materializes durable inbound attachments where the target Agent can read them. */

import { mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { SandboxBrokerClient } from '@she/client'
import type { PreparedTaskAttachment } from '@she/control'
import type { Task } from '@she/core'
import type { AttachmentStore } from './attachment-store.js'

export interface TaskAttachmentMaterializer {
  prepare(input: {
    readonly task: Task
    readonly agentId: string
    readonly sandboxName?: string
    readonly workspacePath?: string
  }): Promise<readonly PreparedTaskAttachment[]>
}

export interface TaskAttachmentMaterializerDeps {
  readonly attachments: AttachmentStore
  readonly broker?: Pick<SandboxBrokerClient, 'stageInboxFile'>
}

function safeFileName(fileName: string): string {
  const base = fileName.replace(/\\/g, '/').split('/').pop()?.trim() ?? ''
  const cleaned = base
    .replace(/[\x00-\x1f<>:"|?*]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 120)
  return cleaned === '' ? 'attachment.bin' : cleaned
}

/**
 * Sandbox Agents receive attachments under read-only `/inbox/attachments/<taskId>/`.
 * Host Agents using an explicit host workspace receive them under
 * `<workspace>/.she/attachments/<taskId>/` and the prompt uses a workspace-relative
 * path. No host absolute path is injected into the sandbox prompt.
 */
export function createTaskAttachmentMaterializer(
  deps: TaskAttachmentMaterializerDeps,
): TaskAttachmentMaterializer {
  return {
    async prepare(input) {
      if (input.task.attachments.length === 0) return []
      const prepared: PreparedTaskAttachment[] = []
      for (const [index, ref] of input.task.attachments.entries()) {
        const stored = await deps.attachments.get(ref.id)
        if (stored === undefined) {
          throw new Error(`task attachment ${ref.id} is no longer available in the control-plane store`)
        }
        let agentPath: string
        if (input.sandboxName !== undefined && input.sandboxName.trim() !== '') {
          if (deps.broker === undefined) {
            throw new Error(`cannot stage attachment ${ref.id}: sandbox broker is not configured`)
          }
          const receipt = await deps.broker.stageInboxFile(input.sandboxName, {
            taskId: input.task.id,
            attachmentId: stored.ref.id,
            fileName: stored.ref.fileName,
            ...(stored.ref.mediaType === undefined ? {} : { mediaType: stored.ref.mediaType }),
            bytesBase64: Buffer.from(stored.bytes).toString('base64'),
            ...(stored.ref.sha256 === undefined ? {} : { sha256: stored.ref.sha256 }),
          })
          agentPath = receipt.containerPath
        } else {
          const workspacePath = input.workspacePath
          if (workspacePath === undefined || !isAbsolute(workspacePath)) {
            throw new Error(`cannot materialize attachment ${ref.id}: target workspace path is unavailable`)
          }
          const relativeDir = `.she/attachments/${input.task.id}`
          const storedName = `${String(index + 1).padStart(2, '0')}-${safeFileName(stored.ref.fileName)}`
          const directory = join(workspacePath, '.she', 'attachments', input.task.id)
          await mkdir(directory, { recursive: true, mode: 0o700 })
          await writeFile(join(directory, storedName), stored.bytes, { mode: 0o600 })
          agentPath = `${relativeDir}/${storedName}`
        }
        prepared.push({
          attachmentId: stored.ref.id,
          fileName: stored.ref.fileName,
          ...(stored.ref.mediaType === undefined ? {} : { mediaType: stored.ref.mediaType }),
          bytes: stored.ref.bytes,
          path: agentPath,
        })
      }
      return prepared
    },
  }
}
