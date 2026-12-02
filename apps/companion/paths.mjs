/**
 * Canonical SHE user-level path resolution.
 *
 * SHE_HOME is the single app root:
 *   Linux/macOS: ${XDG_DATA_HOME:-~/.local/share}/she
 *   Windows:     %LOCALAPPDATA%\SHE
 *
 * Existing installations used a mix of XDG and LOCALAPPDATA paths. The
 * resolver prefers already existing legacy directories so an upgrade does not
 * silently strand an installed app/config/state. New installations use the
 * unified layout. A one-time migration can replace the legacy links later.
 */

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'

function valueOf(env, key) {
  const value = env?.[key]
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function pathApi(platform) {
  return platform === 'win32' ? win32 : posix
}

/** Compute the canonical SHE_HOME. */
export function resolveSheHome(env = process.env, options = {}) {
  const platform = options.platform ?? process.platform
  const api = pathApi(platform)
  const home = options.home ?? valueOf(env, 'HOME') ?? valueOf(env, 'USERPROFILE') ?? homedir()
  const explicit = valueOf(env, 'SHE_HOME')
  if (explicit !== undefined) return api.resolve(explicit)
  if (platform === 'win32') {
    const localAppData = valueOf(env, 'LOCALAPPDATA') ?? api.join(home, 'AppData', 'Local')
    return api.resolve(localAppData, 'SHE')
  }
  const dataHome = valueOf(env, 'XDG_DATA_HOME') ?? api.join(home, '.local', 'share')
  return api.resolve(dataHome, 'she')
}

/** Legacy locations used before SHE_HOME was introduced. */
export function legacyShePaths(env = process.env, options = {}) {
  const platform = options.platform ?? process.platform
  const api = pathApi(platform)
  const home = options.home ?? valueOf(env, 'HOME') ?? valueOf(env, 'USERPROFILE') ?? homedir()
  const localAppData = valueOf(env, 'LOCALAPPDATA') ?? api.join(home, 'AppData', 'Local')
  const dataHome = valueOf(env, 'XDG_DATA_HOME') ?? api.join(home, '.local', 'share')
  const configHome = valueOf(env, 'XDG_CONFIG_HOME') ?? api.join(home, '.config')
  const stateHome = valueOf(env, 'XDG_STATE_HOME') ?? api.join(home, '.local', 'state')
  const appRoot = platform === 'win32'
    ? api.resolve(localAppData, 'she', 'companion')
    : api.resolve(dataHome, 'she', 'companion')
  return {
    appRoot,
    coreRoot: api.resolve(dataHome, 'she', 'core'),
    configRoot: api.resolve(configHome, 'she'),
    stateRoot: api.resolve(stateHome, 'she'),
    binDir: platform === 'win32' ? api.resolve(localAppData, 'she', 'bin') : api.resolve(home, '.local', 'bin'),
    workspaceRoot: api.resolve(dataHome, 'she', 'workspaces'),
    sandboxRoot: api.resolve(dataHome, 'she', 'sandboxes'),
    migrationRecordRoot: api.resolve(dataHome, 'she', 'migrations'),
  }
}

function existingOr(defaultPath, legacyPath, exists) {
  return exists(defaultPath) || !exists(legacyPath) ? defaultPath : legacyPath
}

const UNIX_SOCKET_PATH_MAX_BYTES = 100

function runtimeDirectoryFits(api, directory) {
  if (!api.isAbsolute(directory)) return false
  const sockets = [
    api.join(directory, 'model-proxy.sock'),
    api.join(directory, 'control.sock'),
    api.join(directory, 'broker.sock'),
    api.join(directory, 'agent-sockets', `${'x'.repeat(20)}.sock`),
  ]
  return sockets.every(path => Buffer.byteLength(path, 'utf8') <= UNIX_SOCKET_PATH_MAX_BYTES)
}

/**
 * Keep runtime sockets under the platform sun_path limit. A long SHE_HOME or
 * explicit runtime override falls back to the user's short hidden runtime dir;
 * explicit individual socket path overrides are not changed here.
 */
function chooseRuntimeRoot(api, candidate, home, platform) {
  if (platform === 'win32' || runtimeDirectoryFits(api, candidate)) return candidate
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined
  const fallbacks = [
    uid === undefined ? undefined : api.join(`/run/user/${uid}`, 'she'),
    api.join(home, '.she-runtime'),
  ].filter(value => value !== undefined)
  for (const fallback of fallbacks) {
    if (runtimeDirectoryFits(api, fallback) && (existsSync(fallback) || existsSync(api.dirname(fallback)))) return fallback
  }
  return candidate
}

/**
 * Resolve every local runtime path from SHE_HOME and the documented overrides.
 * Explicit SHE_* overrides always win.
 */
export function resolveShePaths(env = process.env, options = {}) {
  const platform = options.platform ?? process.platform
  const api = pathApi(platform)
  const exists = options.exists ?? existsSync
  const home = options.home ?? valueOf(env, 'HOME') ?? valueOf(env, 'USERPROFILE') ?? homedir()
  const sheHome = resolveSheHome(env, { platform, home })
  const legacy = legacyShePaths(env, { platform, home })
  const envPath = (key, fallback) => {
    const override = valueOf(env, key)
    return override === undefined ? fallback : api.resolve(override)
  }
  const appRoot = envPath('SHE_COMPANION_ROOT', existingOr(api.join(sheHome, 'app'), legacy.appRoot, exists))
  const coreRoot = envPath('SHE_CORE_ROOT', existingOr(api.join(sheHome, 'core'), legacy.coreRoot, exists))
  const configRoot = envPath('SHE_CONFIG_HOME', existingOr(api.join(sheHome, 'config'), legacy.configRoot, exists))
  const stateRoot = envPath('SHE_STATE_HOME', existingOr(api.join(sheHome, 'state'), legacy.stateRoot, exists))
  const workspaceRoot = envPath('SHE_WORKSPACE_ROOT', existingOr(api.join(sheHome, 'workspaces'), legacy.workspaceRoot, exists))
  const sandboxRoot = envPath('SHE_SANDBOX_ROOT', existingOr(api.join(sheHome, 'sandboxes'), legacy.sandboxRoot, exists))
  const migrationRecordRoot = envPath('SHE_MIGRATION_RECORD_ROOT', existingOr(api.join(sheHome, 'migrations'), legacy.migrationRecordRoot, exists))
  const runtimeOverride = valueOf(env, 'SHE_RUNTIME_DIR')
  const xdgRuntime = valueOf(env, 'XDG_RUNTIME_DIR')
  const runtimeCandidate = runtimeOverride !== undefined
    ? api.resolve(runtimeOverride)
    : xdgRuntime !== undefined
      ? api.resolve(xdgRuntime, 'she')
      : api.join(sheHome, 'run')
  const runtimeRoot = chooseRuntimeRoot(api, runtimeCandidate, home, platform)
  const legacyAppSelected = appRoot === legacy.appRoot
  const binDir = envPath('SHE_BIN_DIR', legacyAppSelected && exists(legacy.binDir)
    ? legacy.binDir
    : api.join(sheHome, 'bin'))
  return {
    home: sheHome,
    appRoot,
    coreRoot,
    configRoot,
    stateRoot,
    runtimeRoot,
    workspaceRoot,
    sandboxRoot,
    migrationRecordRoot,
    binDir,
    legacy,
  }
}

/** Small pointer outside SHE_HOME so a relocated app can be found by launchers. */
export function defaultSheHomePointerPath(env = process.env, options = {}) {
  const platform = options.platform ?? process.platform
  const api = pathApi(platform)
  const home = options.home ?? valueOf(env, 'HOME') ?? valueOf(env, 'USERPROFILE') ?? homedir()
  const explicit = valueOf(env, 'SHE_HOME_POINTER')
  if (explicit !== undefined) return api.resolve(explicit)
  if (platform === 'win32') {
    const appData = valueOf(env, 'APPDATA') ?? api.join(home, 'AppData', 'Roaming')
    return api.resolve(appData, 'SHE', 'home.json')
  }
  const configHome = valueOf(env, 'XDG_CONFIG_HOME') ?? api.join(home, '.config')
  return api.resolve(configHome, 'she', 'home.json')
}

/** Read the optional SHE_HOME relocation pointer. Invalid pointers are ignored. */
export function readSheHomePointer(env = process.env, options = {}) {
  try {
    const parsed = JSON.parse(readFileSync(defaultSheHomePointerPath(env, options), 'utf8'))
    if (parsed?.schema !== 1 || typeof parsed?.sheHome !== 'string' || parsed.sheHome.trim() === '') return undefined
    return pathApi(options.platform ?? process.platform).resolve(parsed.sheHome)
  } catch {
    return undefined
  }
}
