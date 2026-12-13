/** CLI adapter for the shared group backup control-plane API. */

import type { SheClient } from '@she/client'
import { SheClientError } from '@she/client'

export interface BackupCommandOptions {
  readonly group?: string
  readonly root?: string
  readonly state?: string
  readonly code?: string
  readonly previewId?: string
  readonly scopeDigest?: string
  readonly job?: string
  readonly snapshot?: string
  readonly restore?: string
  readonly mode?: string
  readonly channel?: string
}

export interface BackupCommandResult {
  readonly command: string
  readonly data: unknown
}

function required(value: string | undefined, field: string): string {
  const text = value?.trim()
  if (text === undefined || text === '') throw new SheClientError('invalid_request', `${field} is required`)
  return text
}

function channel(value: string | undefined): 'pwa' | 'cli' | 'feishu' | 'dingtalk' | 'api' | 'agent' {
  return value === 'pwa' || value === 'feishu' || value === 'dingtalk' || value === 'api' || value === 'agent'
    ? value
    : 'cli'
}

export async function runBackupCommand(
  client: SheClient,
  args: readonly string[],
  options: BackupCommandOptions,
): Promise<BackupCommandResult | undefined> {
  if (args[0] !== 'backup') return undefined
  const groupId = () => required(options.group ?? args[2], '--group <team-group-id>')
  switch (args[1]) {
    case 'connection':
      return { command: 'backup.connection', data: await client.getGroupBackupConnection(groupId()) }
    case 'connections':
      return { command: 'backup.connections', data: await client.listGroupBackupConnections() }
    case 'connect': {
      const result = await client.startGroupBackupAuthorization(groupId(), {
        ...(options.root === undefined ? {} : { remoteRoot: options.root }),
      })
      return { command: 'backup.connect', data: result }
    }
    case 'complete': {
      const result = await client.completeGroupBackupAuthorization(groupId(), {
        state: required(options.state, '--state'),
        code: required(options.code, '--code'),
      })
      return { command: 'backup.complete', data: result }
    }
    case 'root':
      return {
        command: 'backup.root',
        data: await client.updateGroupBackupConnection(groupId(), { remoteRoot: required(options.root, '--root') }),
      }
    case 'disconnect':
      return { command: 'backup.disconnect', data: { disconnected: await client.disconnectGroupBackup(groupId()) } }
    case 'preview':
      return { command: 'backup.preview', data: await client.previewGroupBackup(groupId()) }
    case 'run':
      return {
        command: 'backup.run',
        data: await client.startGroupBackup(groupId(), {
          previewId: required(options.previewId, '--preview-id'),
          scopeDigest: required(options.scopeDigest, '--scope-digest'),
        }, channel(options.channel)),
      }
    case 'list':
      return { command: 'backup.list', data: await client.listGroupBackupJobs(groupId()) }
    case 'status':
      return { command: 'backup.status', data: await client.getGroupBackupJob(groupId(), required(options.job, '--job')) }
    case 'restore':
      return {
        command: 'backup.restore',
        data: await client.requestGroupRestore(groupId(), {
          snapshotId: required(options.snapshot, '--snapshot'),
          mode: options.mode === 'download-only' ? 'download-only' : 'restore-to-new-path',
        }),
      }
    case 'restore-approve':
      return { command: 'backup.restore-approve', data: await client.approveGroupRestore(groupId(), required(options.restore, '--restore')) }
    case 'restore-reject':
      return { command: 'backup.restore-reject', data: await client.rejectGroupRestore(groupId(), required(options.restore, '--restore')) }
    case 'restores':
      return { command: 'backup.restores', data: await client.listGroupRestores(groupId()) }
    case 'restore-status':
      return { command: 'backup.restore-status', data: await client.getGroupRestore(groupId(), required(options.restore, '--restore')) }
    default:
      throw new SheClientError('invalid_request', 'usage: she backup connection|connections|connect|complete|root|disconnect|preview|run|list|status|restore|restore-approve|restore-reject|restores|restore-status')
  }
}
