/** Host-mount path policy and resolution for broker sandbox specs. */

import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, parse, relative, resolve } from 'node:path'
import type { SandboxHostMount } from '@she/protocol'
import { BrokerError } from './errors.js'
import type { DockerExtraMount } from './docker-runtime.js'
import { assertSafeRelative } from './paths.js'

export interface ResolvedHostMounts {
  readonly workspacePath: string
  readonly workspaceReadOnly: boolean
  readonly extraMounts: readonly DockerExtraMount[]
}

const FORBIDDEN_SYSTEM_PATHS = [
  '/etc', '/usr', '/bin', '/sbin', '/lib', '/lib64', '/boot', '/dev',
  '/proc', '/sys', '/run', '/var/run', '/var/lib/docker',
]

/** Credential/config directories that must never be bind-mounted into a sandbox. */
const FORBIDDEN_HOME_RELATIVE_PATHS = [
  '.ssh',
  '.aws',
  '.azure',
  '.gnupg',
  '.kube',
  '.docker',
  '.config/gcloud',
  '.config/gh',
  '.config/she',
  '.config/opencode',
  '.local/share/she',
  '.local/state/she',
  '.netrc',
  '.npmrc',
  '.git-credentials',
]

function samePath(left: string, right: string): boolean {
  return process.platform === 'win32'
    ? resolve(left).toLowerCase() === resolve(right).toLowerCase()
    : resolve(left) === resolve(right)
}

function isWithin(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

export function assertUsableHostSource(realSource: string, home: string): void {
  if (samePath(realSource, parse(realSource).root)) {
    throw new BrokerError('forbidden', 'host mount source must not be a filesystem root')
  }
  if (samePath(realSource, home)) {
    throw new BrokerError('forbidden', 'host mount source must not be the user home directory itself')
  }
  if (process.platform !== 'win32') {
    for (const forbidden of FORBIDDEN_SYSTEM_PATHS) {
      if (samePath(realSource, forbidden) || isWithin(forbidden, realSource)) {
        throw new BrokerError('forbidden', `host mount source is a protected system path: ${forbidden}`)
      }
    }
  }
  for (const relativePath of FORBIDDEN_HOME_RELATIVE_PATHS) {
    const forbidden = resolve(home, relativePath)
    if (samePath(realSource, forbidden) || isWithin(forbidden, realSource)) {
      throw new BrokerError('forbidden', `host mount source is a protected credential/config path: ~/${relativePath}`)
    }
  }
}

export async function resolveHostMounts(
  mounts: readonly SandboxHostMount[] | undefined,
  defaultWorkspacePath: string,
  homeDir: string,
): Promise<ResolvedHostMounts> {
  if (mounts === undefined || mounts.length === 0) {
    return { workspacePath: defaultWorkspacePath, workspaceReadOnly: false, extraMounts: [] }
  }
  if (mounts.length > 16) throw new BrokerError('invalid_request', 'too many host mounts')
  const home = await realpath(homeDir).catch(() => resolve(homeDir))
  const destinations = new Set<string>(['/workspace', '/inbox', '/outbox', '/home/agent', '/cache', '/tmp'])
  let workspacePath = defaultWorkspacePath
  let workspaceReadOnly = false
  let sawWorkspace = false
  let sawLegacy = false
  const extraMounts: DockerExtraMount[] = []
  for (const mount of mounts) {
    if (typeof mount.source !== 'string' || mount.source.trim() === '' || !isAbsolute(mount.source)) {
      throw new BrokerError('invalid_request', 'host mount source must be an absolute path')
    }
    const realSource = await realpath(mount.source).catch(() => {
      throw new BrokerError('not_found', `host mount source does not exist: ${mount.source}`)
    })
    assertUsableHostSource(realSource, home)
    const info = await stat(realSource)
    if (!info.isDirectory()) throw new BrokerError('invalid_request', 'host mount source must be a directory in v1')
    const readOnly = mount.readOnly !== false
    if (mount.target.kind === 'workspace') {
      if (sawWorkspace) throw new BrokerError('invalid_request', 'only one workspace host mount is allowed')
      sawWorkspace = true
      workspacePath = realSource
      workspaceReadOnly = readOnly
      continue
    }
    if (mount.target.kind === 'legacy') {
      if (sawLegacy) throw new BrokerError('invalid_request', 'only one legacy host mount is allowed')
      if (!readOnly) throw new BrokerError('invalid_request', 'legacy host mount must be read-only')
      sawLegacy = true
      const destination = '/legacy'
      if (destinations.has(destination)) throw new BrokerError('invalid_request', 'duplicate host mount destination')
      destinations.add(destination)
      extraMounts.push({ source: realSource, destination, readOnly: true })
      continue
    }
    if (mount.target.kind !== 'home') throw new BrokerError('invalid_request', 'unknown host mount target')
    if (!isWithin(home, realSource)) throw new BrokerError('forbidden', 'credential host mount source must be inside the user home directory')
    if (!readOnly) throw new BrokerError('invalid_request', 'credential host mounts are read-only in v1')
    const relativeTarget = assertSafeRelative(mount.target.path, 'home mount target')
    const destination = `/home/agent/${relativeTarget}`
    if (destinations.has(destination)) throw new BrokerError('invalid_request', 'duplicate host mount destination')
    destinations.add(destination)
    extraMounts.push({ source: realSource, destination, readOnly: true })
  }
  return { workspacePath, workspaceReadOnly, extraMounts }
}
