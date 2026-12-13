import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { join } from 'node:path'
import { readBackupManifest } from './manifest.js'
import type { VerifySnapshotResult } from './types.js'

async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(path)
    stream.on('data', chunk => hash.update(chunk))
    stream.once('error', reject)
    stream.once('end', resolve)
  })
  return hash.digest('hex')
}

export async function verifyBackupSnapshot(stagingRoot: string): Promise<VerifySnapshotResult> {
  const manifest = await readBackupManifest(join(stagingRoot, 'manifest.json'))
  const issues: string[] = []
  const objects = new Set<string>()
  let checkedFiles = 0
  for (const file of manifest.files) {
    checkedFiles += 1
    if (file.type === 'symlink') {
      if (file.linkTarget === undefined) {
        issues.push(`symlink missing target: ${file.logicalPath}`)
        continue
      }
      const actual = createHash('sha256').update(file.linkTarget).digest('hex')
      if (actual !== file.sha256) issues.push(`symlink digest mismatch: ${file.logicalPath}`)
      continue
    }
    const objectPath = join(stagingRoot, 'objects', `${file.sha256}.blob`)
    try {
      const actual = await hashFile(objectPath)
      if (actual !== file.sha256) issues.push(`object digest mismatch: ${file.sha256}`)
      objects.add(file.sha256)
    } catch {
      issues.push(`missing object: ${file.sha256}`)
    }
  }
  if (objects.size !== manifest.objectCount) {
    issues.push(`object count mismatch: manifest=${String(manifest.objectCount)} actual=${String(objects.size)}`)
  }
  return { ok: issues.length === 0, checkedFiles, checkedObjects: objects.size, issues }
}
