import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error dependency-free companion ESM helper
import {
  augmentDwsArgs,
  buildDwsChildEnv,
  DWS_CLI_VERSION,
  describeDwsCli,
  parseDwsEnvConfig,
  parseDwsStatusJson,
  probeDwsConnectorStatus,
  resolveDwsBinary,
} from '../dws-connector.mjs'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

async function tempDir(prefix = 'she-dws-connector-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  cleanup.push(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function fakeDws(dir: string, name = 'dws'): Promise<string> {
  const path = join(dir, name)
  const script = `#!${process.execPath}
const fs = require('node:fs')
if (process.env.FAKE_DWS_LOG) fs.appendFileSync(process.env.FAKE_DWS_LOG, JSON.stringify(process.argv.slice(2)) + '\\n')
const args = process.argv.slice(2)
if (args.includes('--version')) {
  console.log('fake dws v9.9.9')
  process.exit(0)
}
if (args[0] === 'dev' && args[1] === 'connect' && args[2] === 'status') {
  console.log(JSON.stringify({
    state: 'healthy', pid: 4321, channel: 'custom', clientId: 'dws-client-id',
    supervised: true, uptimeSec: 120, connectedAgoSec: 100, lastPushAgoSec: 7, lastReplyAgoSec: 3,
    lastError: ''
  }))
  process.exit(0)
}
process.exit(2)
`
  await writeFile(path, script, { mode: 0o755 })
  await chmod(path, 0o755)
  return path
}

describe('dws connector helpers', () => {
  it('resolves explicit, PATH, and ~/.local/bin dws binaries with clear errors', async () => {
    const root = await tempDir()
    const bin = await fakeDws(root)
    const pathDir = join(root, 'path-bin')
    const homeDir = join(root, 'home')
    const localBin = join(homeDir, '.local', 'bin')
    await mkdir(pathDir, { recursive: true })
    await mkdir(localBin, { recursive: true })
    const onPath = await fakeDws(pathDir)
    const inHome = await fakeDws(localBin)

    expect(resolveDwsBinary({ command: bin, env: { PATH: '' }, home: homeDir })).toBe(bin)
    expect(resolveDwsBinary({ env: { PATH: pathDir }, home: homeDir })).toBe(onPath)
    expect(resolveDwsBinary({ env: { PATH: '' }, home: homeDir })).toBe(inHome)
    expect(() => resolveDwsBinary({ env: { PATH: '' }, home: join(root, 'empty-home') })).toThrow(/dws CLI was not found/)
    expect(() => resolveDwsBinary({ command: join(root, 'missing-dws'), env: { PATH: '' }, home: homeDir }))
      .toThrow(/configured dws launcher is not executable/)
    expect(() => resolveDwsBinary({ command: 'dws-not-on-path', env: { PATH: pathDir }, home: homeDir }))
      .toThrow(/not found in PATH/)
  })

  it('augments dws connect/status args without putting secrets into the child environment', () => {
    const text = [
      'DWS_CLIENT_ID=dws-client-id',
      'DWS_CLIENT_SECRET=dws-client-secret',
      'DWS_ALLOWED_USERS=staff-a,staff-b',
      'DWS_ALLOWED_GROUPS=group-1',
      'SHE_CONTROL_SOCKET=/run/she/control.sock',
      'SHE_CONNECTOR_TOKEN_FILE=/tmp/token',
    ].join('\n')
    const config = parseDwsEnvConfig(text)
    const launch = augmentDwsArgs(['dev', 'connect', '--channel', 'custom', '--agent-memory=false', '--daemon', '--alwayson'], config)
    expect(launch).toEqual([
      'dev', 'connect', '--channel', 'custom', '--agent-memory=false', '--daemon', '--alwayson',
      '--robot-client-id', 'dws-client-id',
      '--robot-client-secret', 'dws-client-secret',
      '--allowed-users', 'staff-a,staff-b',
      '--allowed-groups', 'group-1',
    ])
    const status = augmentDwsArgs(['dev', 'connect', 'status', '--json'], config)
    expect(status).toEqual(['dev', 'connect', 'status', '--json', '--robot-client-id', 'dws-client-id'])
    expect(status).not.toContain('dws-client-secret')

    const unified = parseDwsEnvConfig('DWS_CLIENT_ID=id\nDWS_CLIENT_SECRET=secret\nDWS_UNIFIED_APP_ID=app-1\n')
    expect(augmentDwsArgs(['dev', 'connect', '--daemon'], unified)).toEqual([
      'dev', 'connect', '--daemon', '--unified-app-id', 'app-1',
    ])
    expect(augmentDwsArgs(['dev', 'connect', 'status', '--json'], unified))
      .toEqual(['dev', 'connect', 'status', '--json', '--unified-app-id', 'app-1'])

    const childEnv = buildDwsChildEnv({ PATH: '/usr/bin' }, parseDwsEnvConfig(text).rawEnv)
    expect(childEnv).toMatchObject({
      PATH: '/usr/bin',
      SHE_CONTROL_SOCKET: '/run/she/control.sock',
      SHE_CONNECTOR_TOKEN_FILE: '/tmp/token',
    })
    expect(childEnv.DWS_CLIENT_SECRET).toBeUndefined()
    expect(childEnv.DWS_CLIENT_ID).toBeUndefined()
  })

  it('parses healthy/degraded/not_running reports and surfaces dws error payloads', () => {
    expect(parseDwsStatusJson(JSON.stringify({
      state: 'healthy', pid: 42, channel: 'custom', clientId: 'cid', supervised: true,
      uptimeSec: 10, connectedAgoSec: 8, lastPushAgoSec: 3, lastReplyAgoSec: 2, lastError: '',
    }))).toMatchObject({
      state: 'healthy', healthy: true, pid: 42, clientId: 'cid', supervised: true,
      lastPushAgoSec: 3, lastReplyAgoSec: 2,
    })
    expect(parseDwsStatusJson('{"state":"degraded","detail":"process alive but never established a Stream connection"}'))
      .toMatchObject({ state: 'degraded', healthy: false, detail: expect.stringContaining('never established') })
    expect(parseDwsStatusJson('{"state":"not_running","supervised":false,"detail":"no connector heartbeat found"}'))
      .toMatchObject({ state: 'not_running', healthy: false, supervised: false })
    expect(() => parseDwsStatusJson('{"error":{"category":"validation","code":3,"message":"需要 --robot-client-id 或 --unified-app-id 以定位守护进程"}}'))
      .toThrow(/robot-client-id/)
    expect(() => parseDwsStatusJson('not json')).toThrow(/invalid JSON/)
  })

  it('probes dws status through the launcher shim without leaking the secret into argv or env', async () => {
    const root = await tempDir()
    const dws = await fakeDws(root)
    const envFile = join(root, 'dws.env')
    const logFile = join(root, 'args.log')
    await writeFile(envFile, [
      'DWS_CLIENT_ID=dws-client-id',
      'DWS_CLIENT_SECRET=dws-client-secret',
      'DWS_ALLOWED_USERS=staff-a',
      '',
    ].join('\n'), { mode: 0o600 })
    await chmod(envFile, 0o600)
    const configDir = join(root, 'dws-config')
    await mkdir(join(configDir, 'connect', 'dws-client-id'), { recursive: true })
    await writeFile(join(configDir, 'connect', 'dws-client-id', 'daemon-state.json'), JSON.stringify({
      pid: process.pid,
      logPath: join(configDir, 'connect', 'dws-client-id', 'daemon.log'),
      dirKey: 'dws-client-id',
      clientId: 'dws-client-id',
    }))
    const probe = await probeDwsConnectorStatus({
      id: 'dws-owner', channel: 'dws', label: 'dws', capabilities: [], enabled: true,
      envFile, command: dws,
    }, { env: { ...process.env, FAKE_DWS_LOG: logFile, DWS_CONFIG_DIR: configDir } })
    expect(probe).toMatchObject({
      state: 'healthy', healthy: true, pid: 4321, clientId: 'dws-client-id',
      lastPushAgoSec: 7, lastReplyAgoSec: 3, supervised: true,
    })
    expect(probe.logPath).toContain('daemon.log')
    const argv = JSON.parse((await readFile(logFile, 'utf8')).trim()) as string[]
    expect(argv).toEqual(['dev', 'connect', 'status', '--json', '--robot-client-id', 'dws-client-id'])
    expect(argv).not.toContain('dws-client-secret')
  })

  it('prefers the companion-managed pinned dws install and reports target version', async () => {
    const root = await tempDir()
    const home = join(root, 'home')
    const sheHome = join(root, 'she')
    const prefix = join(sheHome, 'tools', 'dws', DWS_CLI_VERSION)
    const prefixBin = join(prefix, 'bin')
    await mkdir(prefixBin, { recursive: true })
    const managed = await fakeDws(prefixBin)
    const pathDir = join(root, 'path-bin')
    await mkdir(pathDir, { recursive: true })
    const onPath = await fakeDws(pathDir)
    await writeFile(join(sheHome, 'tools', 'dws', 'current.json'), JSON.stringify({
      schema: 1,
      packageName: 'dingtalk-workspace-cli',
      version: DWS_CLI_VERSION,
      binary: managed,
    }), { mode: 0o600 })

    expect(resolveDwsBinary({ env: { SHE_HOME: sheHome, PATH: pathDir }, home })).toBe(managed)
    expect(resolveDwsBinary({ env: { SHE_HOME: join(root, 'empty-she'), PATH: pathDir }, home })).toBe(onPath)
    const status = await describeDwsCli({ env: { SHE_HOME: sheHome, PATH: pathDir }, home })
    expect(status).toMatchObject({
      installed: true,
      command: managed,
      targetVersion: DWS_CLI_VERSION,
      managed: true,
      needsUpdate: true,
    })
  })

  it('reports dws CLI availability and version without throwing', async () => {
    const root = await tempDir()
    const dws = await fakeDws(root)
    expect(await describeDwsCli({ command: dws, env: { PATH: '' } })).toMatchObject({
      installed: true, command: dws, version: '9.9.9', error: '',
    })
    const missing = await describeDwsCli({ env: { PATH: '' }, home: join(root, 'empty-home') })
    expect(missing).toMatchObject({ installed: false, command: null, version: null })
    expect(missing.error).toContain('dws CLI was not found')
    expect(missing.installHint).toContain('dingtalk-workspace-cli')
  })
})
