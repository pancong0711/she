import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

// @ts-expect-error dependency-free relocation helper
import { relocateSheHome, validateSheHomeTarget } from '../home-relocation.mjs'

const cleanup: string[] = []
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

describe('SHE_HOME relocation', () => {
  it('rejects roots, home and nested targets', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-relocate-'))
    cleanup.push(root)
    const current = join(root, 'old')
    await mkdir(current, { recursive: true })
    await expect(validateSheHomeTarget(current, '/', { homeDirectory: '/home/user', platform: 'linux' })).rejects.toThrow(/root/)
    await expect(validateSheHomeTarget(current, '/home/user', { homeDirectory: '/home/user', platform: 'linux' })).rejects.toThrow(/home/)
    await expect(validateSheHomeTarget(current, join(current, 'nested'), { homeDirectory: '/home/user', platform: 'linux' })).rejects.toThrow(/inside/)
  })

  it('copies persistent data, excludes run/staging and writes a pointer', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-relocate-'))
    cleanup.push(root)
    const current = join(root, 'old')
    const target = join(root, 'new-home')
    const pointer = join(root, 'config', 'she', 'home.json')
    await mkdir(join(current, 'app', 'versions', '1.0.0'), { recursive: true })
    await mkdir(join(current, 'app', 'staging'), { recursive: true })
    await mkdir(join(current, 'core', 'staging'), { recursive: true })
    await mkdir(join(current, 'config'), { recursive: true })
    await mkdir(join(current, 'run'), { recursive: true })
    await writeFile(join(current, 'app', 'launcher.mjs'), '// launcher\n')
    await writeFile(join(current, 'app', 'staging', 'bundle.tgz'), 'staged')
    await writeFile(join(current, 'core', 'staging', 'core.tgz'), 'staged')
    await writeFile(join(current, 'config', 'token'), 'secret\n')
    await writeFile(join(current, 'run', 'control.sock'), 'socket')

    const report = await relocateSheHome({ currentHome: current, targetHome: target, pointerPath: pointer, platform: 'linux' })
    expect(report.to).toBe(target)
    expect(await readFile(join(target, 'app', 'launcher.mjs'), 'utf8')).toBe('// launcher\n')
    expect(await readFile(join(target, 'config', 'token'), 'utf8')).toBe('secret\n')
    await expect(readFile(join(target, 'app', 'staging', 'bundle.tgz'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(join(target, 'run', 'control.sock'))).rejects.toMatchObject({ code: 'ENOENT' })
    const pointerData = JSON.parse(await readFile(pointer, 'utf8'))
    expect(pointerData).toMatchObject({ schema: 1, sheHome: target })
  })
})
