import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { createInterface } from 'node:readline'
import { afterEach, describe, expect, it } from 'vitest'

const children: ReturnType<typeof spawn>[] = []

function freePort(): Promise<number> {
  return new Promise((resolvePromise, rejectPromise) => {
    const probe = createServer()
    probe.once('error', rejectPromise)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      if (address === null || typeof address === 'string') {
        probe.close()
        rejectPromise(new Error('cannot allocate test port'))
        return
      }
      const port = address.port
      probe.close(error => error === undefined ? resolvePromise(port) : rejectPromise(error))
    })
  })
}

afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGTERM')
})

async function waitForListening(child: ReturnType<typeof spawn>): Promise<void> {
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const lines = createInterface({ input: child.stdout! })
    const timer = setTimeout(() => rejectPromise(new Error('companion did not start')), 10_000)
    lines.on('line', line => {
      if (line.includes('she-pwa listening')) {
        clearTimeout(timer)
        resolvePromise()
      }
    })
    child.once('exit', code => {
      clearTimeout(timer)
      rejectPromise(new Error(`companion exited before startup: ${String(code)}`))
    })
  })
}

async function waitForJob(base: string, jobId: string): Promise<{ status: string; exitCode: number | null }> {
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    const response = await fetch(`${base}/api/jobs/${jobId}`)
    const payload = await response.json() as { ok: boolean; value?: { status: string; exitCode: number | null } }
    if (payload.ok && payload.value !== undefined && payload.value.status !== 'queued' && payload.value.status !== 'running') {
      return payload.value
    }
    await new Promise(resolvePromise => setTimeout(resolvePromise, 25))
  }
  throw new Error(`job ${jobId} did not finish`)
}

async function startCompanion(env: Record<string, string>): Promise<{ base: string; child: ReturnType<typeof spawn> }> {
  const port = await freePort()
  const child = spawn(process.execPath, ['apps/companion/server.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, ...env, SHE_PWA_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(child)
  await waitForListening(child)
  return { base: `http://127.0.0.1:${port}`, child }
}

async function fixtureRoot(): Promise<{ root: string; sheHome: string; companionVersion: string; coreVersion: string }> {
  const root = await mkdtemp(join(tmpdir(), 'she-updates-apply-'))
  const sheHome = join(root, 'she')
  const companionVersion = JSON.parse(await readFile(join(process.cwd(), 'apps/companion/package.json'), 'utf8')).version as string
  const coreVersion = JSON.parse(await readFile(join(process.cwd(), 'apps/control-plane/package.json'), 'utf8')).version as string
  const coreDir = join(sheHome, 'core')
  await mkdir(join(coreDir, 'versions', coreVersion), { recursive: true })
  await writeFile(join(coreDir, 'versions', coreVersion, 'VERSION'), `${coreVersion}\n`)
  await symlink(join('versions', coreVersion), join(coreDir, 'current'))
  return { root, sheHome, companionVersion, coreVersion }
}

async function writeManifests(root: string, companionVersion: string, coreVersion: string): Promise<{ companionManifest: string; coreManifest: string }> {
  const companionManifest = join(root, 'companion-release-manifest.json')
  const coreManifest = join(root, 'core-release-manifest.json')
  await writeFile(companionManifest, JSON.stringify({
    schema: 1,
    name: 'she-companion',
    version: companionVersion,
    channel: 'dev',
    bundle: { file: `she-companion-${companionVersion}.tar.gz`, sha256: 'a'.repeat(64) },
  }))
  await writeFile(coreManifest, JSON.stringify({
    schema: 1,
    name: 'she',
    version: coreVersion,
    channel: 'dev',
    bundle: { file: `she-core-${coreVersion}.tar.gz`, sha256: 'b'.repeat(64) },
  }))
  return { companionManifest, coreManifest }
}

describe('companion gateway update API', () => {
  it('returns status and runs a no-op she-update job when bundles are up to date', async () => {
    const { root, sheHome, companionVersion, coreVersion } = await fixtureRoot()
    try {
      const { companionManifest, coreManifest } = await writeManifests(root, companionVersion, coreVersion)
      const { base } = await startCompanion({
        SHE_HOME: sheHome,
        SHE_UPDATE_CHANNEL: 'dev',
        SHE_COMPANION_MANIFEST_URL: `file://${companionManifest}`,
        SHE_CORE_MANIFEST_URL: `file://${coreManifest}`,
        SHE_CONTROL_SOCKET: join(root, 'missing-control.sock'),
        SHE_BROKER_SOCKET: join(root, 'missing-broker.sock'),
      })

      const statusResponse = await fetch(`${base}/api/updates/status`)
      const statusPayload = await statusResponse.json() as {
        ok: boolean
        value?: { channel: string; app: { needsUpdate: boolean; current: string }; core: { needsUpdate: boolean; current: string } }
      }
      expect(statusResponse.status).toBe(200)
      expect(statusPayload.value).toMatchObject({
        channel: 'dev',
        app: { current: companionVersion, needsUpdate: false },
        core: { current: coreVersion, needsUpdate: false },
      })

      const applyResponse = await fetch(`${base}/api/updates/apply`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-she-local-action': '1' },
        body: JSON.stringify({ component: 'all' }),
      })
      const applyPayload = await applyResponse.json() as { ok: boolean; value?: { jobId: string; status: string } }
      expect(applyResponse.status).toBe(202)
      expect(['queued', 'running']).toContain(applyPayload.value?.status)

      const job = await waitForJob(base, applyPayload.value!.jobId)
      expect(job).toMatchObject({ status: 'succeeded', exitCode: 0 })

      const afterResponse = await fetch(`${base}/api/updates/status`)
      const afterPayload = await afterResponse.json() as {
        ok: boolean
        value?: { job?: { status: string; detail?: string } }
      }
      expect(afterPayload.value?.job?.status).toBe('succeeded')
      expect(afterPayload.value?.job?.detail).toContain('already up to date')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('fails the update job when a requested component manifest cannot be checked', async () => {
    const { root, sheHome, companionVersion, coreVersion } = await fixtureRoot()
    try {
      const { companionManifest } = await writeManifests(root, companionVersion, coreVersion)
      const { base } = await startCompanion({
        SHE_HOME: sheHome,
        SHE_UPDATE_CHANNEL: 'dev',
        SHE_COMPANION_MANIFEST_URL: `file://${companionManifest}`,
        SHE_CORE_MANIFEST_URL: `file://${join(root, 'missing-core-manifest.json')}`,
        SHE_CONTROL_SOCKET: join(root, 'missing-control.sock'),
        SHE_BROKER_SOCKET: join(root, 'missing-broker.sock'),
      })

      const applyResponse = await fetch(`${base}/api/updates/apply`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-she-local-action': '1' },
        body: JSON.stringify({ component: 'all' }),
      })
      const applyPayload = await applyResponse.json() as { ok: boolean; value?: { jobId: string } }
      expect(applyResponse.status).toBe(202)

      const job = await waitForJob(base, applyPayload.value!.jobId)
      expect(job).toMatchObject({ status: 'failed', exitCode: 1 })
      const eventsResponse = await fetch(`${base}/api/jobs/${applyPayload.value!.jobId}/events`)
      const eventsText = await eventsResponse.text()
      expect(eventsText).toContain('core update check failed')
      const afterResponse = await fetch(`${base}/api/updates/status`)
      const afterPayload = await afterResponse.json() as {
        ok: boolean
        value?: { job?: { status: string; detail?: string }; core?: { current?: string | null; error?: string } }
      }
      expect(afterPayload.value?.job?.status).toBe('failed')
      expect(afterPayload.value?.job?.detail).toContain('core update check failed')
      // Even when the online manifest is unreachable, status must still report
      // the local Core version so /update status can compare local vs online.
      expect(afterPayload.value?.core?.current).toBe(coreVersion)
      expect(afterPayload.value?.core?.error).toContain('missing-core-manifest')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
