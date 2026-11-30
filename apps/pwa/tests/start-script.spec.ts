import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const cleanup: string[] = []

async function mkdirGenerated(path: string): Promise<void> {
  await mkdir(path, { recursive: true })
}

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

describe.skipIf(process.platform === 'win32')('start.sh bootstrap', () => {
  it('uses an installed launcher immediately without touching the network', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-start-local-'))
    cleanup.push(root)
    const installRoot = join(root, 'install')
    await writeFile(join(root, 'marker'), '')
    await mkdirGenerated(installRoot)
    const launcher = "import { writeFileSync } from 'node:fs'\nwriteFileSync(process.env.SHE_COMPANION_ROOT + '/launcher-run-local', 'ok')\n"
    await writeFile(join(installRoot, 'launcher.mjs'), launcher, { mode: 0o755 })

    const { stdout } = await execFileAsync('bash', ['apps/pwa/public/start.sh'], {
      cwd: process.cwd(),
      timeout: 30_000,
      env: {
        ...process.env,
        HOME: root,
        SHE_COMPANION_ROOT: installRoot,
        SHE_BIN_DIR: join(root, 'bin'),
        SHE_COMPANION_MANIFEST_URL: 'file:///definitely/not/present/manifest.json',
      },
    })
    expect(stdout).toContain('using installed launcher')
    expect(stdout).not.toContain('fetching launcher manifest')
    expect(await readFile(join(installRoot, 'launcher-run-local'), 'utf8')).toBe('ok')
  })

  it('installs beside a downloaded start.sh by default', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-start-beside-'))
    cleanup.push(root)
    const appFolder = join(root, 'SHE')
    const installRoot = join(appFolder, 'app')
    await mkdirGenerated(installRoot)
    await copyFile('apps/pwa/public/start.sh', join(appFolder, 'start.sh'))
    const launcher = "import { writeFileSync } from 'node:fs'\nwriteFileSync(process.env.SHE_COMPANION_ROOT + '/launcher-run-beside', 'ok')\n"
    await writeFile(join(installRoot, 'launcher.mjs'), launcher, { mode: 0o755 })
    const { stdout } = await execFileAsync('bash', [join(appFolder, 'start.sh')], {
      cwd: process.cwd(),
      timeout: 30_000,
      env: {
        ...process.env,
        HOME: root,
        SHE_HOME_POINTER: join(root, 'missing-pointer.json'),
        SHE_BIN_DIR: join(appFolder, 'bin'),
        SHE_COMPANION_MANIFEST_URL: 'file:///definitely/not/present/manifest.json',
      },
    })
    expect(stdout).toContain('using installed launcher')
    expect(await readFile(join(installRoot, 'launcher-run-beside'), 'utf8')).toBe('ok')
  })

  it('follows the relocation pointer written by the PWA', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-start-pointer-'))
    cleanup.push(root)
    const targetHome = join(root, 'Applications', 'SHE')
    const installRoot = join(targetHome, 'app')
    await mkdirGenerated(installRoot)
    const pointer = join(root, 'config', 'she', 'home.json')
    await mkdir(join(root, 'config', 'she'), { recursive: true })
    await writeFile(pointer, JSON.stringify({ schema: 1, sheHome: targetHome }))
    const launcher = "import { writeFileSync } from 'node:fs'\nwriteFileSync(process.env.SHE_COMPANION_ROOT + '/launcher-run-pointer', 'ok')\n"
    await writeFile(join(installRoot, 'launcher.mjs'), launcher, { mode: 0o755 })
    const { stdout } = await execFileAsync('bash', ['apps/pwa/public/start.sh'], {
      cwd: process.cwd(),
      timeout: 30_000,
      env: {
        ...process.env,
        HOME: root,
        XDG_CONFIG_HOME: join(root, 'config'),
        SHE_BIN_DIR: join(targetHome, 'bin'),
        SHE_COMPANION_MANIFEST_URL: 'file:///definitely/not/present/manifest.json',
      },
    })
    expect(stdout).toContain('using installed launcher')
    expect(await readFile(join(installRoot, 'launcher-run-pointer'), 'utf8')).toBe('ok')
  })

  it('finds the app under the unified SHE_HOME layout', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-start-home-'))
    cleanup.push(root)
    const sheHome = join(root, 'SHE')
    const installRoot = join(sheHome, 'app')
    await mkdirGenerated(installRoot)
    const launcher = "import { writeFileSync } from 'node:fs'\nwriteFileSync(process.env.SHE_COMPANION_ROOT + '/launcher-run-home', 'ok')\n"
    await writeFile(join(installRoot, 'launcher.mjs'), launcher, { mode: 0o755 })
    const { stdout } = await execFileAsync('bash', ['apps/pwa/public/start.sh'], {
      cwd: process.cwd(),
      timeout: 30_000,
      env: {
        ...process.env,
        HOME: root,
        SHE_HOME: sheHome,
        SHE_BIN_DIR: join(sheHome, 'bin'),
        SHE_COMPANION_MANIFEST_URL: 'file:///definitely/not/present/manifest.json',
      },
    })
    expect(stdout).toContain('using installed launcher')
    expect(await readFile(join(installRoot, 'launcher-run-home'), 'utf8')).toBe('ok')
  })

  it('falls back to the Pages launcher mirror when the release URL fails', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-start-script-'))
    cleanup.push(root)
    const installRoot = join(root, 'install')
    const binDir = join(root, 'bin')
    const launcherPath = join(root, 'she-launcher.mjs')
    const launcher = "import { writeFileSync } from 'node:fs'\nwriteFileSync(process.env.SHE_COMPANION_ROOT + '/launcher-run', 'ok')\n"
    await writeFile(launcherPath, launcher, { mode: 0o755 })
    const sha256 = createHash('sha256').update(launcher).digest('hex')
    const manifestPath = join(root, 'companion-release-manifest.json')
    await writeFile(manifestPath, JSON.stringify({
      schema: 1,
      name: 'she-companion',
      version: '0.0.1',
      bundle: { file: 'she-companion-0.0.1.tar.gz', sha256: 'a'.repeat(64) },
      launcher: {
        file: 'she-launcher.mjs',
        url: `file://${join(root, 'missing', 'she-launcher.mjs')}`,
        sha256,
      },
    }))

    const { stdout } = await execFileAsync('bash', ['apps/pwa/public/start.sh'], {
      cwd: process.cwd(),
      timeout: 30_000,
      env: {
        ...process.env,
        HOME: root,
        SHE_COMPANION_ROOT: installRoot,
        SHE_BIN_DIR: binDir,
        SHE_COMPANION_MANIFEST_URL: `file://${manifestPath}`,
      },
    })
    expect(stdout).toContain('trying channel mirror')
    expect(await readFile(join(installRoot, 'launcher-run'), 'utf8')).toBe('ok')
  })
})
