import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { chmod, lstat, mkdir, readdir, readlink, rename, rm, stat } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { DEFAULT_BACKUP_EXCLUDES, matchesBackupExclude } from './excludes.js'
import { BackupSnapshotError } from './errors.js'
import { buildBackupCatalog } from './catalog.js'
import { writeBackupManifest } from './manifest.js'
import { normalizeLogicalRoot } from './paths.js'
import type {
  BackupFileEntry,
  BackupManifest,
  BackupSourceInput,
  BackupSourceSummary,
  BuildSnapshotInput,
  BuildSnapshotResult,
} from './types.js'

interface MutableSourceSummary {
  id: string
  kind: BackupSourceInput['kind']
  logicalRoot: string
  agentId?: string
  agentSessionId?: string
  taskId?: string
  sandboxName?: string
  status: 'available' | 'missing' | 'unavailable'
  fileCount: number
  totalBytes: number
  warnings: string[]
}

interface ObjectStats {
  readonly sha256: string
  readonly size: number
  readonly mode: number
  readonly mtimeMs: number
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal !== undefined && signal.aborted) throw signal.reason
}

export function computeBackupScopeDigest(sources: readonly BackupSourceInput[]): string {
  const canonical = sources.map(source => ({
    id: source.id,
    kind: source.kind,
    rootPath: resolve(source.rootPath),
    logicalRoot: normalizeLogicalRoot(source.logicalRoot),
    ...(source.agentId === undefined ? {} : { agentId: source.agentId }),
    ...(source.agentSessionId === undefined ? {} : { agentSessionId: source.agentSessionId }),
    ...(source.taskId === undefined ? {} : { taskId: source.taskId }),
    ...(source.sandboxName === undefined ? {} : { sandboxName: source.sandboxName }),
  }))
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex')
}

async function copyFileToObject(sourcePath: string, objectsRoot: string): Promise<{ objectPath: string; entry: Omit<BackupFileEntry, 'sourceId' | 'logicalPath' | 'relativePath'> }> {
  const temporary = join(objectsRoot, `.tmp-${randomUUID()}`)
  let before = await stat(sourcePath)
  let hash = createHash('sha256')
  let bytes = 0
  for (let attempt = 0; attempt < 3; attempt += 1) {
    hash = createHash('sha256')
    bytes = 0
    await rm(temporary, { force: true })
    await new Promise<void>((resolvePromise, reject) => {
      const input = createReadStream(sourcePath)
      const output = createWriteStream(temporary, { flags: 'wx', mode: 0o600 })
      input.on('data', chunk => {
        const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        hash.update(data)
        bytes += data.byteLength
      })
      input.on('error', reject)
      output.on('error', reject)
      output.on('finish', resolvePromise)
      input.pipe(output)
    })
    const after = await stat(sourcePath)
    if (after.size === before.size && after.mtimeMs === before.mtimeMs && bytes === before.size) {
      const sha256 = hash.digest('hex')
      const objectPath = join(objectsRoot, `${sha256}.blob`)
      await rename(temporary, objectPath).catch(async error => {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST' || (error as NodeJS.ErrnoException).code === 'ENOTEMPTY') {
          await rm(temporary, { force: true })
          return
        }
        throw error
      })
      return {
        objectPath,
        entry: {
          type: 'file',
          size: before.size,
          sha256,
          mode: before.mode & 0o777,
          mtimeMs: before.mtimeMs,
        },
      }
    }
    before = after
  }
  await rm(temporary, { force: true })
  throw new BackupSnapshotError(`workspace file changed while snapshotting: ${sourcePath}`, 'unstable_source')
}

async function walkSource(
  source: BackupSourceInput,
  excludes: readonly string[],
  objectsRoot: string,
  files: BackupFileEntry[],
  objectIds: Set<string>,
  summary: MutableSourceSummary,
  signal?: AbortSignal,
): Promise<void> {
  const root = resolve(source.rootPath)
  const logicalRoot = normalizeLogicalRoot(source.logicalRoot)

  const visit = async (absoluteDir: string, relativeDir: string): Promise<void> => {
    throwIfAborted(signal)
    const entries = await readdir(absoluteDir, { withFileTypes: true })
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const dirent of entries) {
      throwIfAborted(signal)
      const absolutePath = join(absoluteDir, dirent.name)
      const relativePath = relativeDir === '' ? dirent.name : `${relativeDir}/${dirent.name}`
      if (matchesBackupExclude(relativePath, excludes)) continue
      const info = await lstat(absolutePath)
      if (info.isDirectory()) {
        await visit(absolutePath, relativePath)
        continue
      }
      if (info.isSymbolicLink()) {
        const linkTarget = await readlink(absolutePath)
        if (linkTarget.startsWith('/') || linkTarget.replace(/\\/g, '/').split('/').includes('..')) {
          summary.warnings.push(`skipped unsafe symlink: ${relativePath}`)
          continue
        }
        files.push({
          sourceId: source.id,
          logicalPath: `${logicalRoot}/${relativePath}`,
          relativePath,
          type: 'symlink',
          size: Buffer.byteLength(linkTarget),
          sha256: createHash('sha256').update(linkTarget).digest('hex'),
          mode: info.mode & 0o777,
          mtimeMs: info.mtimeMs,
          linkTarget,
        })
        summary.fileCount += 1
        continue
      }
      if (!info.isFile()) {
        summary.warnings.push(`skipped unsupported entry: ${relativePath}`)
        continue
      }
      try {
        const copied = await copyFileToObject(absolutePath, objectsRoot)
        files.push({
          sourceId: source.id,
          logicalPath: `${logicalRoot}/${relativePath}`,
          relativePath,
          ...copied.entry,
        })
        objectIds.add(copied.entry.sha256)
        summary.fileCount += 1
        summary.totalBytes += copied.entry.size
      } catch (error) {
        if (error instanceof BackupSnapshotError) throw error
        summary.warnings.push(`skipped unreadable file ${relativePath}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  const rootInfo = await stat(root).catch(() => undefined)
  if (rootInfo === undefined) {
    summary.status = 'missing'
    summary.warnings.push(`workspace source does not exist: ${source.id}`)
    return
  }
  if (!rootInfo.isDirectory()) {
    summary.status = 'unavailable'
    summary.warnings.push(`workspace source is not a directory: ${source.id}`)
    return
  }
  await visit(root, '')
  summary.status = 'available'
}

export async function buildBackupSnapshot(input: BuildSnapshotInput): Promise<BuildSnapshotResult> {
  if (input.sources.length === 0) throw new BackupSnapshotError('backup requires at least one workspace source', 'empty_scope')
  const stagingRoot = resolve(input.stagingRoot)
  const objectsRoot = join(stagingRoot, 'objects')
  await mkdir(objectsRoot, { recursive: true, mode: 0o700 })
  await chmod(stagingRoot, 0o700)
  await chmod(objectsRoot, 0o700)
  const summaries: MutableSourceSummary[] = []
  const files: BackupFileEntry[] = []
  const objectIds = new Set<string>()
  const logicalRoots = new Set<string>()
  for (const source of input.sources) {
    const logicalRoot = normalizeLogicalRoot(source.logicalRoot)
    if (logicalRoots.has(logicalRoot)) throw new BackupSnapshotError(`duplicate logicalRoot: ${logicalRoot}`, 'invalid_scope')
    logicalRoots.add(logicalRoot)
    const summary: MutableSourceSummary = {
      id: source.id,
      kind: source.kind,
      logicalRoot,
      ...(source.agentId === undefined ? {} : { agentId: source.agentId }),
      ...(source.agentSessionId === undefined ? {} : { agentSessionId: source.agentSessionId }),
      ...(source.taskId === undefined ? {} : { taskId: source.taskId }),
      ...(source.sandboxName === undefined ? {} : { sandboxName: source.sandboxName }),
      status: 'available',
      fileCount: 0,
      totalBytes: 0,
      warnings: [],
    }
    await walkSource(source, input.exclude ?? DEFAULT_BACKUP_EXCLUDES, objectsRoot, files, objectIds, summary, input.signal)
    summaries.push(summary)
  }
  const manifest: BackupManifest = {
    schema: 1,
    snapshotId: input.snapshotId,
    groupId: input.groupId,
    createdAt: (input.now ?? Date.now)(),
    sources: summaries as readonly BackupSourceSummary[],
    files,
    objectCount: objectIds.size,
    totalBytes: summaries.reduce((total, source) => total + source.totalBytes, 0),
    scopeDigest: computeBackupScopeDigest(input.sources),
  }
  const manifestPath = join(stagingRoot, 'manifest.json')
  await writeBackupManifest(manifestPath, manifest)
  const catalog = await buildBackupCatalog(stagingRoot)
  return { manifest, manifestPath, catalogPath: catalog.catalogPath, objectsRoot }
}
