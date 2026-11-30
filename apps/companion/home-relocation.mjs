/** Relocate the complete user-level SHE_HOME and write a stable pointer. */

import { cp, mkdir, readdir, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, parse, relative, resolve } from 'node:path'
import { defaultSheHomePointerPath } from './paths.mjs'
import { writeCompanionCommand } from './companion-installer.mjs'

function samePath(left, right, platform = process.platform) {
  const a = resolve(left)
  const b = resolve(right)
  return platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

function isWithin(parent, child, platform = process.platform) {
  const rel = relative(resolve(parent), resolve(child))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && !rel.startsWith(`..${platform === 'win32' ? '\\' : '/'}`)
}

async function pathInfo(path) {
  try { return await stat(path) } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
}

export async function validateSheHomeTarget(currentHome, targetHome, options = {}) {
  const platform = options.platform ?? process.platform
  const home = options.homeDirectory ?? homedir()
  const current = resolve(String(currentHome ?? ''))
  const target = resolve(String(targetHome ?? '').trim())
  if (target === '' || !isAbsolute(target)) throw new Error('new SHE_HOME must be an absolute path')
  if (samePath(current, target, platform)) throw new Error('new SHE_HOME must differ from the current directory')
  if (samePath(target, parse(target).root, platform)) throw new Error('new SHE_HOME must not be a filesystem root')
  if (samePath(target, home, platform)) throw new Error('new SHE_HOME must not be the user home directory itself')
  if (isWithin(current, target, platform)) throw new Error('new SHE_HOME must not be inside the current SHE_HOME')
  if (isWithin(target, current, platform)) throw new Error('new SHE_HOME must not contain the current SHE_HOME')
  const info = await pathInfo(target)
  if (info !== undefined) {
    if (!info.isDirectory()) throw new Error('new SHE_HOME exists and is not a directory')
    const entries = await readdir(target)
    if (entries.length > 0) throw new Error('new SHE_HOME must be empty or not exist')
  }
  return target
}

/**
 * Copy all persistent SHE data to a new root, create the bin command and write
 * the cross-launch pointer. The old root is intentionally not deleted.
 */
export async function relocateSheHome(options) {
  const currentHome = resolve(String(options.currentHome ?? ''))
  const targetHome = await validateSheHomeTarget(currentHome, options.targetHome, options)
  const pointerPath = options.pointerPath ?? defaultSheHomePointerPath()
  await mkdir(targetHome, { recursive: true, mode: 0o700 })
  const entries = await readdir(currentHome, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.name === 'run') continue
    const source = join(currentHome, entry.name)
    const destination = join(targetHome, entry.name)
    const rel = relative(currentHome, source).replace(/\\/g, '/')
    if (rel === 'app/staging' || rel === 'core/staging') continue
    await cp(source, destination, {
      recursive: true,
      force: false,
      errorOnExist: true,
      preserveTimestamps: true,
      filter: src => {
        const childRel = relative(currentHome, src).replace(/\\/g, '/')
        return childRel !== 'run' && childRel !== 'app/staging' && childRel !== 'core/staging'
      },
    })
  }
  await mkdir(join(targetHome, 'app'), { recursive: true, mode: 0o700 })
  await writeCompanionCommand({
    installRoot: join(targetHome, 'app'),
    binDir: join(targetHome, 'bin'),
    platform: options.platform ?? process.platform,
  })
  await mkdir(dirname(pointerPath), { recursive: true, mode: 0o700 })
  await writeFile(pointerPath, `${JSON.stringify({ schema: 1, sheHome: targetHome, updatedAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 })
  const report = {
    schema: 1,
    from: currentHome,
    to: targetHome,
    pointerPath,
    migratedAt: new Date().toISOString(),
    note: 'Old SHE_HOME was retained. Restart SHE and verify data before deleting it.',
  }
  await writeFile(join(targetHome, 'relocation.json'), `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
  return report
}
