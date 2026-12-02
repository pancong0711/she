import { describe, expect, it } from 'vitest'

// @ts-expect-error dependency-free companion ESM helper
import { defaultSheHomePointerPath, legacyShePaths, readSheHomePointer, resolveSheHome, resolveShePaths } from '../paths.mjs'

describe('SHE_HOME path resolution', () => {
  it('uses one canonical root on Linux and Windows', () => {
    expect(resolveSheHome({ HOME: '/home/user' }, { platform: 'linux' })).toBe('/home/user/.local/share/she')
    expect(resolveSheHome({ HOME: '/home/user', XDG_DATA_HOME: '/data' }, { platform: 'linux' })).toBe('/data/she')
    expect(resolveSheHome({ USERPROFILE: 'C:\\Users\\me', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }, { platform: 'win32' }))
      .toBe('C:\\Users\\me\\AppData\\Local\\SHE')
    expect(resolveSheHome({ SHE_HOME: '/opt/she' }, { platform: 'linux' })).toBe('/opt/she')
  })

  it('uses the unified layout for a fresh install', () => {
    const paths = resolveShePaths({ HOME: '/home/user' }, { platform: 'linux', exists: () => false })
    expect(paths.home).toBe('/home/user/.local/share/she')
    expect(paths.appRoot).toBe('/home/user/.local/share/she/app')
    expect(paths.coreRoot).toBe('/home/user/.local/share/she/core')
    expect(paths.configRoot).toBe('/home/user/.local/share/she/config')
    expect(paths.stateRoot).toBe('/home/user/.local/share/she/state')
  })

  it('keeps existing legacy installations usable', () => {
    const legacy = legacyShePaths({ HOME: '/home/user' }, { platform: 'linux' })
    const existing = new Set([legacy.appRoot, legacy.configRoot, legacy.stateRoot])
    const paths = resolveShePaths({ HOME: '/home/user' }, { platform: 'linux', exists: path => existing.has(path) })
    expect(paths.appRoot).toBe(legacy.appRoot)
    expect(paths.configRoot).toBe(legacy.configRoot)
    expect(paths.stateRoot).toBe(legacy.stateRoot)
  })

  it('resolves the optional relocation pointer outside SHE_HOME', async () => {
    const { mkdir, mkdtemp, rm, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const root = await mkdtemp(join(tmpdir(), 'she-home-pointer-'))
    try {
      const env = { HOME: root, XDG_CONFIG_HOME: join(root, 'config') }
      const pointer = defaultSheHomePointerPath(env, { platform: 'linux' })
      expect(pointer).toContain('/config/she/home.json')
      await mkdir(join(root, 'config', 'she'), { recursive: true })
      await writeFile(pointer, JSON.stringify({ schema: 1, sheHome: join(root, 'Applications', 'SHE') }))
      expect(readSheHomePointer(env, { platform: 'linux' })).toBe(join(root, 'Applications', 'SHE'))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('falls back to a short runtime root when SHE_HOME would exceed Unix socket limits', () => {
    const longHome = `/home/user/${'x'.repeat(140)}`
    const paths = resolveShePaths({ HOME: '/home/user', SHE_HOME: longHome }, { platform: 'linux', exists: () => false })
    expect(paths.runtimeRoot === '/home/user/.she-runtime' || /^\/run\/user\/[0-9]+\/she$/.test(paths.runtimeRoot)).toBe(true)
    for (const name of ['control.sock', 'broker.sock', 'model-proxy.sock']) {
      expect(Buffer.byteLength(`${paths.runtimeRoot}/${name}`, 'utf8')).toBeLessThanOrEqual(100)
    }
    expect(Buffer.byteLength(`${paths.runtimeRoot}/agent-sockets/${'x'.repeat(20)}.sock`, 'utf8')).toBeLessThanOrEqual(100)
  })

  it('honors explicit path overrides', () => {
    const paths = resolveShePaths({
      HOME: '/home/user',
      SHE_COMPANION_ROOT: '/tmp/app',
      SHE_CORE_ROOT: '/tmp/core',
      SHE_CONFIG_HOME: '/tmp/config',
      SHE_STATE_HOME: '/tmp/state',
      SHE_RUNTIME_DIR: '/tmp/run',
      SHE_BIN_DIR: '/tmp/bin',
    }, { platform: 'linux', exists: () => false })
    expect(paths).toMatchObject({
      appRoot: '/tmp/app',
      coreRoot: '/tmp/core',
      configRoot: '/tmp/config',
      stateRoot: '/tmp/state',
      runtimeRoot: '/tmp/run',
      binDir: '/tmp/bin',
    })
  })
})
