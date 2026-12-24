import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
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

describe('companion cross-origin API', () => {
  it('answers CORS preflight with the headers used by GitHub Pages', async () => {
    const port = await freePort()
    const sheHome = await mkdtemp(join(tmpdir(), 'she-operational-health-'))
    const child = spawn(process.execPath, ['apps/companion/server.mjs'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        SHE_HOME: sheHome,
        SHE_PWA_PORT: String(port),
        SHE_PAIRING_TOKEN: 'companion-test-pairing-token',
        SHE_CONTROL_SOCKET: '/tmp/she-test-missing-control.sock',
        SHE_BROKER_SOCKET: '/tmp/she-test-missing-broker.sock',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    children.push(child)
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

    const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://pancong0711.github.io',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'accept,cache-control,if-none-match',
        'access-control-request-private-network': 'true',
      },
    })
    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-origin')).toBe('https://pancong0711.github.io')
    expect(response.headers.get('access-control-allow-headers')).toContain('cache-control')
    expect(response.headers.get('access-control-allow-headers')).toContain('if-none-match')
    expect(response.headers.get('access-control-allow-private-network')).toBe('true')

    for (const path of ['/v1/health', '/broker/v1/health']) {
      const proxyError = await fetch(`http://127.0.0.1:${port}${path}`, {
        headers: { origin: 'https://pancong0711.github.io', accept: 'application/json' },
      })
      expect(proxyError.status).toBe(503)
      expect(proxyError.headers.get('access-control-allow-origin')).toBe('https://pancong0711.github.io')
    }

    const blockedProxyWrite = await fetch(`http://127.0.0.1:${port}/v1/commands`, {
      method: 'POST',
      headers: { origin: 'https://pancong0711.github.io', 'content-type': 'application/json' },
      body: '{}',
    })
    expect(blockedProxyWrite.status).toBe(400)
    const unpairedProxyWrite = await fetch(`http://127.0.0.1:${port}/v1/commands`, {
      method: 'POST',
      headers: {
        origin: 'https://pancong0711.github.io',
        'content-type': 'application/json',
        'x-she-local-action': '1',
      },
      body: '{}',
    })
    expect(unpairedProxyWrite.status).toBe(403)
    const allowedProxyWrite = await fetch(`http://127.0.0.1:${port}/v1/commands`, {
      method: 'POST',
      headers: {
        origin: 'https://pancong0711.github.io',
        'content-type': 'application/json',
        'x-she-local-action': '1',
        'x-she-pairing-token': 'companion-test-pairing-token',
      },
      body: '{}',
    })
    expect(allowedProxyWrite.status).toBe(503)

    const blockedUpdate = await fetch(`http://127.0.0.1:${port}/api/updates/apply`, {
      method: 'POST',
      headers: { origin: 'https://pancong0711.github.io', 'content-type': 'application/json' },
      body: '{}',
    })
    expect(blockedUpdate.status).toBe(400)

    const operational = await fetch(`http://127.0.0.1:${port}/api/operational-health`, {
      headers: { origin: 'https://pancong0711.github.io', accept: 'application/json' },
    })
    expect(operational.status).toBe(200)
    expect(operational.headers.get('access-control-allow-origin')).toBe('https://pancong0711.github.io')
    const payload = await operational.json() as {
      ok: boolean
      value: {
        schema: number
        status: string
        checks: { id: string; status: string; remediation: string; target?: string; route?: string }[]
        components: { companion: { version: string }; control: { reachable: boolean }; broker: { reachable: boolean } }
      }
    }
    expect(payload).toMatchObject({
      ok: true,
      value: {
        schema: 1,
        status: 'fail',
        components: { control: { reachable: false }, broker: { reachable: false } },
      },
    })
    expect(payload.value.checks.find(item => item.id === 'companion')?.status).toBe('ok')
    expect(payload.value.checks.find(item => item.id === 'control-plane')).toMatchObject({
      status: 'fail', target: 'setup', route: '#/setup',
    })
    expect(payload.value.checks.every(item => item.remediation.length > 0)).toBe(true)
    await rm(sheHome, { recursive: true, force: true })
  })

  it('migrates legacy connector env files to scoped gateway tokens at startup', async () => {
    const port = await freePort()
    const root = await mkdtemp(join(tmpdir(), 'she-connector-token-migration-'))
    const sheHome = join(root, 'she')
    const xdgConfig = join(root, 'xdg-config')
    const configRoot = join(sheHome, 'config')
    const envRoot = join(xdgConfig, 'feishu4dsh')
    const envFile = join(envRoot, '20261216-feishu-owner.env')
    const inheritedEnvFile = join(envRoot, '20261216-feishu-owner-2.env')
    const copiedTokenEnvFile = join(envRoot, '20261216-feishu-owner-3.env')
    const controlTokenFile = join(configRoot, 'token')
    const copiedOwnerTokenFile = join(root, 'legacy-owner-token')
    await mkdir(configRoot, { recursive: true })
    await mkdir(envRoot, { recursive: true })
    await writeFile(controlTokenFile, 'full-control-token\n', { mode: 0o600 })
    // Simulate a legacy copied token file with identical content but a
    // different path: path-only migration would miss it.
    await writeFile(copiedOwnerTokenFile, 'full-control-token\n', { mode: 0o600 })
    await writeFile(envFile, [
      'FEISHU4DSH_BACKEND=she',
      'FEISHU4DSH_CONNECTOR_ID=feishu-owner',
      'SHE_TOKEN_FILE=' + controlTokenFile,
      '',
    ].join('\n'), { mode: 0o600 })
    await writeFile(inheritedEnvFile, [
      'FEISHU4DSH_BACKEND=she',
      'FEISHU4DSH_CONNECTOR_ID=feishu-owner-2',
      '',
    ].join('\n'), { mode: 0o600 })
    await writeFile(copiedTokenEnvFile, [
      'FEISHU4DSH_BACKEND=she',
      'FEISHU4DSH_CONNECTOR_ID=feishu-owner-3',
      'SHE_TOKEN_FILE=' + copiedOwnerTokenFile,
      '',
    ].join('\n'), { mode: 0o600 })
    await writeFile(join(configRoot, 'connectors.json'), JSON.stringify({
      schema: 1,
      connectors: [
        {
          id: 'feishu-owner', channel: 'feishu', label: 'Owner', envFile,
          statusEndpoint: 'http://127.0.0.1:9090/status', capabilities: ['text.inbound'], enabled: true,
        },
        {
          id: 'feishu-owner-2', channel: 'feishu', label: 'Owner 2', envFile: inheritedEnvFile,
          statusEndpoint: 'http://127.0.0.1:9091/status', capabilities: ['text.inbound'], enabled: true,
        },
        {
          id: 'feishu-owner-3', channel: 'feishu', label: 'Owner 3', envFile: copiedTokenEnvFile,
          statusEndpoint: 'http://127.0.0.1:9092/status', capabilities: ['text.inbound'], enabled: true,
        },
      ],
    }), { mode: 0o600 })
    const child = spawn(process.execPath, ['apps/companion/server.mjs'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        SHE_HOME: sheHome,
        XDG_CONFIG_HOME: xdgConfig,
        SHE_TOKEN_FILE: controlTokenFile,
        SHE_PWA_PORT: String(port),
        SHE_CONTROL_SOCKET: join(root, 'missing-control.sock'),
        SHE_BROKER_SOCKET: join(root, 'missing-broker.sock'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    children.push(child)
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
    const expectedScoped = [
      ['feishu-owner', envFile],
      ['feishu-owner-2', inheritedEnvFile],
      ['feishu-owner-3', copiedTokenEnvFile],
    ] as const
    for (const [connectorId, path] of expectedScoped) {
      const envText = await readFile(path, 'utf8')
      const scopedTokenFile = join(configRoot, 'connector-tokens', `${connectorId}.token`)
      expect(envText).toContain(`SHE_TOKEN_FILE=${scopedTokenFile}`)
      expect(envText).not.toContain('full-control-token')
      expect(envText).not.toContain(copiedOwnerTokenFile)
      expect((await stat(scopedTokenFile)).mode & 0o777).toBe(0o600)
    }
    const registry = JSON.parse(await readFile(join(configRoot, 'connector-tokens.json'), 'utf8')) as {
      tokens: { connectorId: string; tokenHash: string }[]
    }
    expect(registry.tokens).toHaveLength(3)
    for (const connectorId of ['feishu-owner', 'feishu-owner-2', 'feishu-owner-3']) {
      expect(registry.tokens).toContainEqual(
        expect.objectContaining({ connectorId, tokenHash: expect.stringMatching(/^[0-9a-f]{64}$/) }),
      )
    }
    await rm(root, { recursive: true, force: true })
  })

})
