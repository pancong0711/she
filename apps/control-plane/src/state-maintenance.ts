/** Startup migration, connector-token loading and complete local-state backups. */

import { existsSync } from 'node:fs'
import { chmod, cp, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { FileTaskExecutionGrantStore, FileTaskProposalRepository, FileWorkTaskStore } from '@she/control'
import type { FileCredentialStore } from '@she/credential-store'
import type { SqliteStore } from '@she/store-sqlite'
import { pruneBackups } from '@she/store-sqlite'
import type { StoreBackupResultView } from '@she/protocol'
import type { ControlPlaneConfig } from './config.js'

export interface ScopedConnectorTokenRecord {
  readonly connectorId: string
  readonly tokenHash: string
  readonly principalId?: string
}

export async function loadScopedConnectorTokens(path: string): Promise<readonly ScopedConnectorTokenRecord[]> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(path, 'utf8')) as unknown
  } catch {
    return []
  }
  if (typeof parsed !== 'object' || parsed === null) return []
  const raw = (parsed as { readonly tokens?: unknown }).tokens
  if (!Array.isArray(raw)) return []
  const records: ScopedConnectorTokenRecord[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue
    const candidate = item as { readonly connectorId?: unknown; readonly tokenHash?: unknown; readonly principalId?: unknown }
    if (typeof candidate.connectorId !== 'string' || candidate.connectorId.trim() === '') continue
    if (typeof candidate.tokenHash !== 'string' || !/^[0-9a-f]{64}$/i.test(candidate.tokenHash)) continue
    records.push({
      connectorId: candidate.connectorId.trim(),
      tokenHash: candidate.tokenHash.toLowerCase(),
      ...(typeof candidate.principalId === 'string' && candidate.principalId.trim() !== ''
        ? { principalId: candidate.principalId.trim() }
        : {}),
    })
  }
  return records
}

async function directoryBytes(path: string): Promise<number> {
  try {
    const info = await stat(path)
    if (info.isFile()) return info.size
    if (!info.isDirectory()) return 0
    let total = 0
    for (const entry of await readdir(path, { withFileTypes: true })) {
      total += await directoryBytes(join(path, entry.name))
    }
    return total
  } catch {
    return 0
  }
}

export async function migrateLegacyTaskStores(store: SqliteStore, config: ControlPlaneConfig, now: () => number): Promise<number> {
  let imported = 0
  if ((await store.proposals.listAll()).length === 0 && existsSync(config.proposalStorePath)) {
    const file = new FileTaskProposalRepository(config.proposalStorePath, { now })
    const proposals = await file.listAll()
    await store.run(async () => {
      for (const proposal of proposals) await store.proposals.save(proposal)
    })
    imported += proposals.length
  }
  if ((await store.workTasks.listAll()).length === 0 && existsSync(config.workTaskStorePath)) {
    const file = new FileWorkTaskStore(config.workTaskStorePath, { now })
    const tasks = await file.listAll()
    const links = (await Promise.all(tasks.map(async task => await file.listByTask(task.taskId)))).flat()
    // One transaction keeps the marker (non-empty work_tasks table) consistent
    // with all links; a crash rolls back and retries on next startup.
    await store.run(async () => {
      for (const task of tasks) await store.workTasks.save(task)
      for (const link of links) await store.proposalTaskLinks.saveLink(link)
    })
    imported += tasks.length + links.length
  }
  if ((await store.taskExecutionGrants.listAll()).length === 0 && existsSync(config.taskExecutionGrantsPath)) {
    const file = new FileTaskExecutionGrantStore(config.taskExecutionGrantsPath, { now })
    const grants = await file.listAll()
    await store.run(async () => {
      for (const grant of grants) await store.taskExecutionGrants.save(grant)
    })
    imported += grants.length
  }
  return imported
}


export interface FullStateBackupDeps {
  readonly config: ControlPlaneConfig
  readonly store: Pick<SqliteStore, 'backupTo'>
  readonly approvalStore: { backupTo(path: string): { readonly path: string; readonly bytes: number; readonly createdAt: number } }
  readonly groupBackupRuntime: { backupTo(path: string): { readonly path: string; readonly bytes: number; readonly createdAt: number } }
  readonly credentialStore: Pick<FileCredentialStore, 'root'>
}

/** Build a complete, self-describing SHE_HOME bundle for admin backups. */
export async function createFullStateBackup(deps: FullStateBackupDeps): Promise<StoreBackupResultView> {
  const { config, store, approvalStore, groupBackupRuntime, credentialStore } = deps
  const backupDir = join(dirname(config.databasePath), 'backups')
  const createdAt = Date.now()
  const timestamp = new Date(createdAt).toISOString().replace(/[:.]/g, '-')
  const bundleDir = join(backupDir, `she-${timestamp}.bundle`)
  await mkdir(bundleDir, { recursive: true, mode: 0o700 })
  await chmod(bundleDir, 0o700)
  const components: Array<{ readonly name: string; readonly kind: string; readonly bytes: number }> = []
  const mainBackup = await store.backupTo(join(bundleDir, 'she.db'))
  components.push({ name: 'she.db', kind: 'sqlite', bytes: mainBackup.bytes })
  try {
    const approvalBackup = approvalStore.backupTo(join(bundleDir, 'approvals.db'))
    components.push({ name: 'approvals.db', kind: 'sqlite', bytes: approvalBackup.bytes })
  } catch (error) {
    process.stderr.write(`she-control-plane backup skipped approvals.db: ${error instanceof Error ? error.message : String(error)}\n`)
  }
  try {
    const groupBackup = groupBackupRuntime.backupTo(join(bundleDir, 'group-backups.db'))
    components.push({ name: 'group-backups.db', kind: 'sqlite', bytes: groupBackup.bytes })
  } catch (error) {
    process.stderr.write(`she-control-plane backup skipped group-backups.db: ${error instanceof Error ? error.message : String(error)}\n`)
  }
  const configFiles: readonly [string, string][] = [
    ['connectors.json', config.connectorsPath],
    ['workspace-registry.json', config.workspaceRegistryPath],
    ['secretary-routes.json', config.secretaryRoutesPath],
    ['approval-grants.json', config.approvalGrantsPath],
    ['task-execution-grants.json', config.taskExecutionGrantsPath],
    ['proposals.json', config.proposalStorePath],
    ['work-tasks.json', config.workTaskStorePath],
  ]
  for (const [name, source] of configFiles) {
    if (!existsSync(source)) continue
    const target = join(bundleDir, name)
    await cp(source, target, { mode: 0o600 })
    components.push({ name, kind: 'config', bytes: (await stat(target)).size })
  }
  if (existsSync(credentialStore.root)) {
    const target = join(bundleDir, 'credentials')
    await cp(credentialStore.root, target, { recursive: true, mode: 0o600 })
    await chmod(target, 0o700).catch(() => undefined)
    components.push({ name: 'credentials/', kind: 'credential-store', bytes: await directoryBytes(target) })
  }
  const manifest = {
    schema: 1,
    createdAt,
    components,
    note: 'Complete SHE local state backup. Contains credential material; keep mode 0700/0600 and restrict access.',
  }
  await writeFile(join(bundleDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
  const bytes = await directoryBytes(bundleDir)
  await pruneBackups(backupDir, config.backupRetention)
  return { path: bundleDir, bytes, createdAt }
}
