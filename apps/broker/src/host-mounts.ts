/** Host-mount path policy and resolution for broker sandbox specs. */

import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, parse, relative, resolve } from 'node:path'
import type { SandboxHostMount, SandboxSharedMount } from '@she/protocol'
import { BrokerError } from './errors.js'
import type { DockerExtraMount } from './docker-runtime.js'
import { assertSafeRelative } from './paths.js'

export interface ResolvedHostMounts {
  readonly workspacePath: string
  readonly workspaceReadOnly: boolean
  readonly extraMounts: readonly DockerExtraMount[]
}

export interface SharedResourceLocation {
  readonly id: string
}

const SHARED_RESOURCE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/

export function assertSharedResourceId(value: string): string {
  const id = value.trim()
  if (!SHARED_RESOURCE_ID_PATTERN.test(id)) {
    throw new BrokerError('invalid_request', 'shared resource id must match [a-z0-9][a-z0-9._-]{0,63}')
  }
  return id
}

export function sharedResourceMountPath(id: string): string {
  return `/shared/${assertSharedResourceId(id)}`
}

/**
 * Resolve broker-managed shared resources into extra Docker bind mounts.
 * Every source is realpath-checked and must stay under the broker's shared
 * root; callers never pass a host path. Mount destinations are fixed to
 * `/shared/<resourceId>`.
 */
export async function resolveSharedMounts(
  mounts: readonly SandboxSharedMount[] | undefined,
  resources: readonly SharedResourceLocation[],
  sharedRoot: string,
): Promise<readonly DockerExtraMount[]> {
  if (mounts === undefined || mounts.length === 0) return []
  if (mounts.length > 16) throw new BrokerError('invalid_request', 'too many shared mounts')
  const available = new Set(resources.map(item => item.id))
  const realRoot = await realpath(sharedRoot).catch(() => {
    throw new BrokerError('unavailable', `shared resource root is unavailable: ${sharedRoot}`)
  })
  const seen = new Set<string>()
  const extraMounts: DockerExtraMount[] = []
  for (const mount of mounts) {
    if (mount === null || typeof mount !== 'object') {
      throw new BrokerError('invalid_request', 'shared mount entry is invalid')
    }
    const id = assertSharedResourceId(String(mount.resourceId ?? ''))
    if (seen.has(id)) throw new BrokerError('invalid_request', `duplicate shared mount: ${id}`)
    seen.add(id)
    if (!available.has(id)) throw new BrokerError('not_found', `shared resource not found: ${id}`)
    const candidate = resolve(realRoot, id)
    const realSource = await realpath(candidate).catch(() => {
      throw new BrokerError('not_found', `shared resource directory does not exist: ${id}`)
    })
    const rel = relative(realRoot, realSource)
    if (rel !== id) {
      throw new BrokerError('forbidden', `shared resource path is not a direct child of the broker shared root: ${id}`)
    }
    const info = await stat(realSource)
    if (!info.isDirectory()) throw new BrokerError('invalid_request', `shared resource is not a directory: ${id}`)
    const destination = sharedResourceMountPath(id)
    if (extraMounts.some(item => item.destination === destination)) {
      throw new BrokerError('invalid_request', `duplicate shared mount destination: ${destination}`)
    }
    extraMounts.push({ source: realSource, destination, readOnly: mount.readOnly !== false })
  }
  return extraMounts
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

/**
 * A protected path is unsafe in both directions: the source may not be the
 * protected path itself, a descendant of it, or an ancestor containing it.
 * Ancestor sources would otherwise expose protected credential/config
 * children to the sandbox (for example mounting `~/.config` exposes
 * `~/.config/she`, `~/.config/gcloud`, and `~/.config/gh`).
 */
function conflictsWithProtectedPath(realSource: string, forbidden: string): boolean {
  return samePath(realSource, forbidden)
    || isWithin(forbidden, realSource)
    || isWithin(realSource, forbidden)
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
      if (conflictsWithProtectedPath(realSource, forbidden)) {
        throw new BrokerError('forbidden', `host mount source is a protected system path: ${forbidden}`)
      }
    }
  }
  for (const relativePath of FORBIDDEN_HOME_RELATIVE_PATHS) {
    const forbidden = resolve(home, relativePath)
    if (conflictsWithProtectedPath(realSource, forbidden)) {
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
