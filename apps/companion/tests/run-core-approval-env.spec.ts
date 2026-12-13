import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const cleanup: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

describe('run-core local approval principal', () => {
  it('injects the explicit local PWA principal for local approval actions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-run-core-'))
    cleanup.push(async () => rm(dir, { recursive: true, force: true }))
    const probe = join(dir, 'probe.mjs')
    const output = join(dir, 'env.json')
    await writeFile(probe, `
      import { writeFileSync } from 'node:fs'
      writeFileSync(process.env.OUT_FILE, JSON.stringify({
        approvalPrincipalId: process.env.SHE_APPROVAL_PRINCIPAL_ID,
        version: process.env.SHE_VERSION,
      }))
    `)
    const child = spawn(process.execPath, [join(repoRoot, 'run-core.mjs')], {
      cwd: repoRoot,
      env: {
        ...process.env,
        SHE_CONTROL_PLANE_ENTRY: probe,
        SHE_CORE_SKIP_BROKER: '1',
        SHE_APPROVAL_PRINCIPAL_ID: '',
        OUT_FILE: output,
      },
      stdio: 'ignore',
    })
    await new Promise<void>(resolvePromise => child.once('exit', () => resolvePromise()))
    await expect(readFile(output, 'utf8').then(value => JSON.parse(value))).resolves.toMatchObject({
      approvalPrincipalId: 'pwa:local-user',
    })
  })
})
