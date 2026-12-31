import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

describe('companion dws connector env/token API', () => {
  it('writes dws env files, mints scoped tokens, and registers SHA-256 hashes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-dws-connector-server-'))
    const sheHome = join(root, 'she')
    const configRoot = join(sheHome, 'config')
    const xdgConfig = join(root, 'xdg-config')
    const envRoot = join(xdgConfig, 'feishu4dsh')
    const legacyEnvFile = join(envRoot, '20261231-dws-legacy.env')
    const apiEnvFile = join(envRoot, '20261231-dws-owner.env')
    await mkdir(configRoot, { recursive: true })
    await mkdir(envRoot, { recursive: true })
    await writeFile(legacyEnvFile, [
      'SHE_DWS_CONNECTOR_ID=dws-legacy',
      'SHE_DWS_ACTOR_ID=staff-legacy',
      'SHE_DWS_CONVERSATION_KEY=dws:dws-legacy',
      'DWS_CLIENT_ID=legacy-client',
      'DWS_CLIENT_SECRET=legacy-secret',
      '',
    ].join('\n'), { mode: 0o600 })
    await writeFile(join(configRoot, 'connectors.json'), JSON.stringify({
      schema: 1,
      connectors: [
        {
          id: 'dws-owner', channel: 'dws', label: '钉钉 (dws)', ownerPlatformUserId: 'staff-owner',
          accessRole: 'owner', accessMode: 'owner-only', processMode: 'external',
          envFile: apiEnvFile, capabilities: ['text.inbound', 'text.outbound'], enabled: false,
        },
        {
          id: 'dws-legacy', channel: 'dws', label: 'dws legacy', processMode: 'external',
          envFile: legacyEnvFile, capabilities: ['text.inbound'], enabled: false,
        },
      ],
    }), { mode: 0o600 })

    const fakeBin = join(root, 'fake-bin')
    const fakeNpmEnvLog = join(root, 'fake-npm-env.log')
    const fakeNpmArgsLog = join(root, 'fake-npm-args.log')
    await mkdir(fakeBin, { recursive: true })
    if (process.platform !== 'win32') {
      const fakeNpm = join(fakeBin, 'npm')
      await writeFile(fakeNpm, `#!${process.execPath}\nconst fs = require('node:fs')\nconst path = require('node:path')\nfs.writeFileSync(${JSON.stringify(join(root, 'fake-npm-env.log'))}, JSON.stringify(process.env))\nconst args = process.argv.slice(2)\nfs.appendFileSync(${JSON.stringify(join(root, 'fake-npm-args.log'))}, JSON.stringify(args) + '\\n')\nif (args.includes('--help')) { console.log('npm install options: --allow-scripts=<pkg>'); process.exit(0) }\nconst prefixIndex = args.indexOf('--prefix')\nconst prefix = prefixIndex >= 0 ? args[prefixIndex + 1] : ''\nif (prefix !== '') {\n  const binDir = path.join(prefix, 'bin')\n  fs.mkdirSync(binDir, { recursive: true })\n  const dws = path.join(binDir, 'dws')\n  fs.writeFileSync(dws, '#!${process.execPath}\\nconst args=process.argv.slice(2); if(args.includes("--version")){console.log("dws 1.0.74");process.exit(0)} process.exit(2)\\n', { mode: 0o755 })\n  fs.chmodSync(dws, 0o755)\n}\nprocess.exit(0)\n`, { mode: 0o755 })
      await stat(fakeNpm)
    }
    const port = await freePort()
    const child = spawn(process.execPath, ['apps/companion/server.mjs'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        SHE_HOME: sheHome,
        XDG_CONFIG_HOME: xdgConfig,
        SHE_PWA_PORT: String(port),
        SHE_PAIRING_TOKEN: 'dws-connector-test-token',
        SHE_CONTROL_SOCKET: join(root, 'missing-control.sock'),
        SHE_BROKER_SOCKET: join(root, 'missing-broker.sock'),
        PATH: process.platform === 'win32' ? process.env.PATH : `${fakeBin}:${process.env.PATH ?? ''}`,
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

    const base = `http://127.0.0.1:${port}`
    const tokenRoot = join(configRoot, 'connector-tokens')
    const tokenRegistryPath = join(configRoot, 'connector-tokens.json')
    const expectedLegacyToken = join(tokenRoot, 'dws-legacy.token')
    const legacyText = await readFile(legacyEnvFile, 'utf8')
    expect(legacyText).toContain(`SHE_CONNECTOR_TOKEN_FILE=${expectedLegacyToken}`)
    expect((await stat(expectedLegacyToken)).mode & 0o777).toBe(0o600)

    const saveResponse = await fetch(`${base}/api/connectors/dws-owner/env`, {
      method: 'POST',
      headers: { 'x-she-local-action': '1', 'content-type': 'application/json' },
      body: JSON.stringify({
        channel: 'dws',
        clientId: 'dws-client-id',
        clientSecret: 'dws-client-secret',
        allowedUsers: 'staff-a, staff-b',
        allowedGroups: 'group-1\ngroup-2',
        actorId: 'staff-owner',
        conversationKey: 'dws:dws-owner',
        compactTimeoutMs: '240000',
      }),
    })
    expect(saveResponse.status).toBe(200)
    const saved = await saveResponse.json() as {
      ok: boolean
      value: {
        path: string; exists: boolean; channel: string; connectorId: string
        clientId: string; clientIdConfigured: boolean; clientSecretConfigured: boolean
        allowedUsers: string; allowedGroups: string; actorId: string; conversationKey: string
        compactTimeoutMs: number | null; sheControlSocketConfigured: boolean
        sheTokenFileConfigured: boolean; credentialsConfigured: boolean; permissionsOk: boolean
      }
    }
    expect(saved).toMatchObject({
      ok: true,
      value: {
        path: apiEnvFile, exists: true, channel: 'dws', connectorId: 'dws-owner',
        clientId: 'dws-client-id', clientIdConfigured: true, clientSecretConfigured: true,
        allowedUsers: 'staff-a,staff-b', allowedGroups: 'group-1,group-2', actorId: 'staff-owner',
        conversationKey: 'dws:dws-owner', compactTimeoutMs: 240000,
        sheControlSocketConfigured: true, sheTokenFileConfigured: true,
        credentialsConfigured: true, permissionsOk: true,
      },
    })
    expect(JSON.stringify(saved)).not.toContain('dws-client-secret')

    const envText = await readFile(apiEnvFile, 'utf8')
    const scopedTokenFile = join(tokenRoot, 'dws-owner.token')
    expect(envText).toContain('DWS_CLIENT_ID=dws-client-id')
    expect(envText).toContain('DWS_CLIENT_SECRET=dws-client-secret')
    expect(envText).toContain(`SHE_CONNECTOR_TOKEN_FILE=${scopedTokenFile}`)
    expect(envText).toContain('SHE_DWS_CONNECTOR_ID=dws-owner')
    expect(envText).toContain('SHE_DWS_ACTOR_ID=staff-owner')
    expect(envText).toContain('SHE_DWS_CONVERSATION_KEY=dws:dws-owner')
    expect(envText).toContain('DWS_ALLOWED_USERS=staff-a,staff-b')
    expect(envText).toContain('DWS_ALLOWED_GROUPS=group-1,group-2')
    expect(envText).toContain('SHE_CONTROL_SOCKET=')
    expect((await stat(apiEnvFile)).mode & 0o777).toBe(0o600)
    expect((await stat(scopedTokenFile)).mode & 0o777).toBe(0o600)

    const token = (await readFile(scopedTokenFile, 'utf8')).trim()
    expect(token).toMatch(/^[0-9a-f]{64}$/)
    const tokenHash = createHash('sha256').update(token, 'utf8').digest('hex')
    const tokenRegistry = JSON.parse(await readFile(tokenRegistryPath, 'utf8')) as {
      schema: number
      tokens: { connectorId: string; tokenHash: string }[]
    }
    expect(tokenRegistry.tokens).toEqual(expect.arrayContaining([
      { connectorId: 'dws-owner', tokenHash },
      { connectorId: 'dws-legacy', tokenHash: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]))

    const envGet = await fetch(`${base}/api/connectors/dws-owner/env`, { headers: { accept: 'application/json' } })
    const envPayload = await envGet.json() as { ok: boolean; value: Record<string, unknown> }
    expect(envPayload.value).toMatchObject({ channel: 'dws', clientIdConfigured: true, clientSecretConfigured: true })
    expect(JSON.stringify(envPayload)).not.toContain('dws-client-secret')

    const dwsStatus = await fetch(`${base}/api/dws/status`, { headers: { accept: 'application/json' } })
    const statusPayload = await dwsStatus.json() as {
      ok: boolean
      value: { installed: boolean; installHint: string; targetVersion: string; installRoot: string }
    }
    expect(statusPayload).toMatchObject({
      ok: true,
      value: {
        installed: expect.any(Boolean),
        targetVersion: '1.0.74',
        installRoot: join(sheHome, 'tools', 'dws'),
        installHint: expect.stringContaining('dingtalk-workspace-cli'),
      },
    })

    if (process.platform !== 'win32') {
      const installResponse = await fetch(`${base}/api/jobs`, {
        method: 'POST',
        headers: { 'x-she-local-action': '1', 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'dws-cli-install' }),
      })
      expect(installResponse.status).toBe(202)
      const installedJob = await installResponse.json() as { ok: boolean; value: { id: string } }
      expect(installedJob.ok).toBe(true)
      const installEvents = await fetch(`${base}/api/jobs/${encodeURIComponent(installedJob.value.id)}/events`, {
        headers: { accept: 'application/x-ndjson' },
      })
      const eventText = await installEvents.text()
      expect(eventText).toContain('"type":"done"')
      expect(eventText).toContain('"exitCode":0')

      const markerText = await readFile(join(sheHome, 'tools', 'dws', 'current.json'), 'utf8')
      expect(JSON.parse(markerText)).toMatchObject({
        schema: 1,
        packageName: 'dingtalk-workspace-cli',
        version: '1.0.74',
      })
      expect(JSON.stringify(JSON.parse(markerText))).not.toContain('dws-client-secret')
      expect((await stat(join(sheHome, 'tools', 'dws', 'current.json'))).mode & 0o777).toBe(0o600)
      expect(JSON.parse(await readFile(fakeNpmEnvLog, 'utf8'))).toMatchObject({ DWS_NO_SKILLS: '1' })
      const npmInvocations = (await readFile(fakeNpmArgsLog, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[])
      expect(npmInvocations.some(args => args.includes('--allow-scripts=dingtalk-workspace-cli'))).toBe(true)

      const managedStatus = await fetch(`${base}/api/dws/status`, { headers: { accept: 'application/json' } })
      const managedPayload = await managedStatus.json() as {
        ok: boolean
        value: { installed: boolean; version: string; managed: boolean; needsUpdate: boolean; targetVersion: string }
      }
      expect(managedPayload).toMatchObject({
        ok: true,
        value: {
          installed: true,
          version: '1.0.74',
          managed: true,
          needsUpdate: false,
          targetVersion: '1.0.74',
        },
      })
    }

    await rm(root, { recursive: true, force: true })
  }, 25_000)
})
