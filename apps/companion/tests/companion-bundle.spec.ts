import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

// @ts-expect-error dependency-free release verification script
import { verifyCompanionBundle } from '../../../scripts/verify-companion-bundle.mjs'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

async function stagedBundle(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'she-companion-bundle-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'apps/companion'), { recursive: true })
  await mkdir(join(root, 'apps/pwa/dist'), { recursive: true })
  await writeFile(join(root, 'VERSION'), '1.2.3\n')
  await writeFile(join(root, 'apps/companion/package.json'), JSON.stringify({ version: '1.2.3' }))
  await writeFile(join(root, 'apps/companion/server.mjs'), "import './credentials.mjs'\n")
  await writeFile(join(root, 'apps/pwa/dist/index.html'), '<!doctype html>\n')
  return root
}

describe('companion bundle verification', () => {
  it('rejects a bundle whose runtime import was omitted from packaging', async () => {
    const root = await stagedBundle()
    await expect(verifyCompanionBundle(root, { expectedVersion: '1.2.3' })).rejects.toThrow(/credentials\.mjs/)
  })

  it('accepts a self-contained bundle with matching versions', async () => {
    const root = await stagedBundle()
    await writeFile(join(root, 'apps/companion/credentials.mjs'), 'export const ok = true\n')
    await expect(verifyCompanionBundle(root, { expectedVersion: '1.2.3' })).resolves.toMatchObject({ version: '1.2.3' })
  })

  it('rejects a version mismatch', async () => {
    const root = await stagedBundle()
    await writeFile(join(root, 'apps/companion/credentials.mjs'), 'export const ok = true\n')
    await expect(verifyCompanionBundle(root, { expectedVersion: '1.2.4' })).rejects.toThrow(/VERSION mismatch/)
  })
})
