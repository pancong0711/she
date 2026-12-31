#!/usr/bin/env node
/**
 * Companion-side launcher shim for dws (`dingtalk-workspace-cli`) connectors.
 *
 * The companion process never reads connector secrets. It passes only the env
 * file path to this shim; the shim parses the 0600 file and:
 *   1. passes DWS_CLIENT_ID/DWS_CLIENT_SECRET (or --unified-app-id) to dws as
 *      CLI flags without exporting the secret into the dws process environment
 *      or the bridge subprocess;
 *   2. passes --allowed-users/--allowed-groups from the env template;
 *   3. for `dws dev connect ... --daemon --alwayson`, supervises the detached
 *      dws daemon: tails its log into companion process logs, exits non-zero
 *      when the daemon supervisor dies (so companion on-failure restarts it),
 *      and stops the daemon cleanly on SIGTERM.
 *   4. supports `--status-json` for companion health probes.
 */

import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { open, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { parseConnectorEnvText } from './connector-env.mjs'
import {
  augmentDwsArgs,
  buildDwsChildEnv,
  dwsDaemonDirKey,
  parseDwsEnvConfig,
  resolveDwsBinary,
} from './dws-connector.mjs'

function fail(message) {
  process.stderr.write(`[she-dws] ${message}\n`)
  process.exit(1)
}

function parseArgv(argv) {
  let envFile = ''
  let dwsPath = ''
  let statusJson = false
  let rest = []
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--env-file') {
      envFile = argv[index + 1] ?? ''
      index += 1
    } else if (arg === '--dws') {
      dwsPath = argv[index + 1] ?? ''
      index += 1
    } else if (arg === '--status-json') {
      statusJson = true
    } else if (arg === '--') {
      rest = argv.slice(index + 1)
      break
    } else {
      fail(`unknown launcher argument: ${arg}`)
    }
  }
  return { envFile, dwsPath, statusJson, rest }
}

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false
  try {
    process.kill(pid, 0)
  } catch (error) {
    return error?.code === 'EPERM'
  }
  // Containers with a non-reaping PID 1 can leave zombies that still answer
  // signal 0; treat them as dead so the supervisor monitor/adoption logic
  // does not wait forever on an exited daemon.
  if (process.platform === 'linux') {
    try {
      const stat = readFileSync(`/proc/${String(pid)}/stat`, 'utf8')
      const close = stat.lastIndexOf(')')
      const state = close >= 0 ? stat.slice(close + 2, close + 3) : ''
      if (state === 'Z' || state === 'X' || state === 'x') return false
    } catch {
      return false
    }
  }
  return true
}

function sleep(ms) {
  return new Promise(resolvePromise => setTimeout(resolvePromise, ms))
}

async function sizeOf(path) {
  try {
    return (await stat(path)).size
  } catch {
    return 0
  }
}

function configDirOf(rawEnv) {
  const explicit = typeof rawEnv.DWS_CONFIG_DIR === 'string' && rawEnv.DWS_CONFIG_DIR.trim() !== ''
    ? rawEnv.DWS_CONFIG_DIR.trim()
    : typeof process.env.DWS_CONFIG_DIR === 'string' && process.env.DWS_CONFIG_DIR.trim() !== ''
      ? process.env.DWS_CONFIG_DIR.trim()
      : ''
  if (explicit !== '') return explicit
  const home = typeof process.env.HOME === 'string' && process.env.HOME.trim() !== '' ? process.env.HOME : homedir()
  return join(home, '.dws')
}

function daemonPaths(rawEnv) {
  const dirKey = dwsDaemonDirKey(rawEnv)
  if (dirKey === '') return undefined
  const dir = join(configDirOf(rawEnv), 'connect', dirKey)
  return {
    dir,
    statePath: join(dir, 'daemon-state.json'),
    logPath: join(dir, 'daemon.log'),
  }
}

async function readDaemonState(rawEnv) {
  const paths = daemonPaths(rawEnv)
  if (paths === undefined) return undefined
  try {
    const parsed = JSON.parse(await readFile(paths.statePath, 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const pid = typeof parsed.pid === 'number' && Number.isSafeInteger(parsed.pid) ? parsed.pid : undefined
    const logPath = typeof parsed.logPath === 'string' && parsed.logPath.trim() !== '' ? parsed.logPath.trim() : paths.logPath
    return { pid, logPath, paths }
  } catch {
    return { paths }
  }
}

async function readEnvFile(envFile) {
  if (envFile === '') fail('missing --env-file')
  if (!isAbsolute(envFile)) fail('--env-file must be an absolute path')
  let info
  try {
    info = await stat(envFile)
  } catch (error) {
    fail(`connector envFile is not readable: ${envFile}${error?.code === 'ENOENT' ? ' (ENOENT)' : ''}`)
  }
  if (!info.isFile()) fail(`connector envFile is not a regular file: ${envFile}`)
  if ((info.mode & 0o777) !== 0o600 && (info.mode & 0o777) !== 0o400) {
    fail(`connector envFile must have mode 0600 or 0400: ${envFile}`)
  }
  const text = await readFile(envFile, 'utf8')
  return parseConnectorEnvText(text)
}

function spawnDws(dwsPath, args, childEnv, stdio) {
  return spawn(dwsPath, args, { env: childEnv, stdio, windowsHide: true, shell: false })
}

function runInherited(dwsPath, args, childEnv) {
  return new Promise(resolvePromise => {
    let settled = false
    const finish = code => {
      if (settled) return
      settled = true
      resolvePromise(code)
    }
    const child = spawnDws(dwsPath, args, childEnv, ['ignore', 'inherit', 'inherit'])
    child.once('error', error => {
      process.stderr.write(`[she-dws] failed to start dws: ${error.message}\n`)
      finish(1)
    })
    child.once('close', (code, signal) => finish(typeof code === 'number' ? code : signal === null ? 1 : 1))
  })
}

async function runStatusJson(dwsPath, args, childEnv, rawEnv) {
  const effectiveArgs = augmentDwsArgs(['dev', 'connect', 'status', '--json', ...args], parseDwsEnvConfig(rawEnv))
  const result = await new Promise(resolvePromise => {
    let settled = false
    const finish = value => {
      if (settled) return
      settled = true
      resolvePromise(value)
    }
    let stdout = ''
    let stderr = ''
    const child = spawnDws(dwsPath, effectiveArgs, childEnv, ['ignore', 'pipe', 'pipe'])
    child.stdout?.on('data', chunk => { stdout += String(chunk) })
    child.stderr?.on('data', chunk => { stderr += String(chunk) })
    child.once('error', error => finish({ code: 1, stdout, stderr: error.message }))
    child.once('close', (code, signal) => finish({ code: typeof code === 'number' ? code : 1, stdout, stderr, signal }))
  })
  if (result.stderr !== '') process.stderr.write(result.stderr)
  if (result.code !== 0) {
    if (result.stdout !== '') process.stdout.write(result.stdout)
    process.exit(result.code)
  }
  let parsed
  try {
    parsed = JSON.parse(result.stdout)
  } catch {
    process.stdout.write(result.stdout)
    process.exit(0)
  }
  if (typeof parsed === 'object' && parsed !== null && parsed.error === undefined) {
    const state = await readDaemonState(rawEnv)
    if (parsed.logPath === undefined && state?.logPath !== undefined) parsed.logPath = state.logPath
    const supervisorAlive = isAlive(state?.pid)
    if (state?.pid !== undefined && supervisorAlive) parsed.daemonSupervisorPid = state.pid
    if (parsed.supervised === true && !supervisorAlive) parsed.supervised = false
    process.stdout.write(`${JSON.stringify(parsed, null, 2)}\n`)
    process.exit(0)
  }
  process.stdout.write(result.stdout)
  process.exit(0)
}

async function main() {
  const { envFile, dwsPath: dwsPathArg, statusJson, rest } = parseArgv(process.argv.slice(2))
  const rawEnv = await readEnvFile(envFile)
  const config = parseDwsEnvConfig(rawEnv)
  const childEnv = buildDwsChildEnv(process.env, rawEnv)
  const dwsPath = dwsPathArg !== ''
    ? dwsPathArg
    : resolveDwsBinary({ command: config.rawEnv?.command, env: childEnv })

  if (statusJson) {
    await runStatusJson(dwsPath, [], childEnv, rawEnv)
    return
  }

  const args = rest.length > 0 ? rest : ['dev', 'connect', '--channel', 'custom', '--daemon', '--alwayson']
  const isConnect = args[0] === 'dev' && args[1] === 'connect'
  const subcommand = typeof args[2] === 'string' && !args[2].startsWith('-') ? args[2] : undefined
  const isLaunch = isConnect && subcommand === undefined
  const isDaemonLaunch = isLaunch && args.includes('--daemon')
  const augmented = augmentDwsArgs(args, config)

  if (!isDaemonLaunch) {
    const code = await runInherited(dwsPath, augmented, childEnv)
    process.exit(code)
  }
  await superviseDaemon(dwsPath, augmented, childEnv, rawEnv)
}

async function superviseDaemon(dwsPath, args, childEnv, rawEnv) {
  const paths = daemonPaths(rawEnv)
  const monitorMs = Number(rawEnv.SHE_DWS_MONITOR_MS) > 100 ? Number(rawEnv.SHE_DWS_MONITOR_MS) : 2_000
  const stopWaitMs = 4_000
  const initialPpid = process.ppid
  let supervisorPid
  let logPath
  let offset = 0
  let stopping = false
  let launchChild
  let tailTimer
  let ticking = false

  const readState = async () => await readDaemonState(rawEnv)

  const flushLog = async () => {
    if (logPath === undefined || logPath === '') return
    let handle
    try {
      const info = await stat(logPath)
      if (info.size < offset) offset = 0
      if (info.size <= offset) return
      handle = await open(logPath, 'r')
      let remaining = Math.min(info.size - offset, 256 * 1024)
      const buffer = Buffer.alloc(Math.min(64 * 1024, remaining))
      while (remaining > 0) {
        const length = Math.min(buffer.length, remaining)
        const { bytesRead } = await handle.read(buffer, 0, length, offset)
        if (bytesRead <= 0) break
        offset += bytesRead
        remaining -= bytesRead
        process.stdout.write(buffer.subarray(0, bytesRead))
      }
    } catch {
      // Log rotation/removal is non-fatal; the next tick retries.
    } finally {
      await handle?.close().catch(() => undefined)
    }
  }

  const finish = async code => {
    if (stopping && code !== 0) code = 0
    stopping = true
    if (tailTimer !== undefined) clearInterval(tailTimer)
    await flushLog().catch(() => undefined)
    process.exit(code)
  }

  const stopSupervisor = async () => {
    let pid = supervisorPid
    if (!isAlive(pid)) {
      const state = await readState()
      if (isAlive(state?.pid)) pid = state.pid
    }
    if (!isAlive(pid)) return
    try { process.kill(pid, 'SIGTERM') } catch { return }
    const deadline = Date.now() + stopWaitMs
    while (Date.now() < deadline) {
      if (!isAlive(pid)) return
      await sleep(100)
    }
    try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
    await sleep(100)
  }

  const shutdown = () => {
    if (stopping) return
    stopping = true
    if (tailTimer !== undefined) clearInterval(tailTimer)
    void (async () => {
      if (launchChild !== undefined && isAlive(launchChild.pid)) {
        try { launchChild.kill('SIGTERM') } catch { /* ignore */ }
      }
      await flushLog().catch(() => undefined)
      await stopSupervisor().catch(() => undefined)
      await flushLog().catch(() => undefined)
      process.exit(0)
    })()
  }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)

  const existing = await readState()
  let baseline = 0
  if (isAlive(existing?.pid)) {
    supervisorPid = existing.pid
    logPath = existing.logPath ?? paths?.logPath
    baseline = await sizeOf(logPath)
    offset = baseline
    process.stdout.write(`[she-dws] adopting existing dws daemon pid=${supervisorPid} log=${logPath ?? ''}\n`)
  } else {
    const defaultLogPath = paths?.logPath ?? existing?.logPath
    baseline = await sizeOf(defaultLogPath)
    parseAndStart: {
      const parsed = await launchDaemon(dwsPath, args, childEnv, () => baseline)
      supervisorPid = parsed.pid
      logPath = parsed.logPath ?? defaultLogPath
      offset = baseline
    }
    if (!isAlive(supervisorPid)) {
      const state = await readState()
      if (isAlive(state?.pid)) {
        supervisorPid = state.pid
        logPath = state.logPath ?? logPath
      }
    }
    if (!isAlive(supervisorPid)) {
      process.stderr.write(`[she-dws] dws daemon did not stay running (pid ${String(supervisorPid)})\n`)
      process.exit(1)
    }
  }

  const tick = async () => {
    if (ticking || stopping) return
    ticking = true
    try {
      await flushLog()
      if (!isAlive(supervisorPid)) {
        await flushLog()
        if (!stopping) {
          process.stdout.write(`[she-dws] dws daemon supervisor exited (pid ${String(supervisorPid)})\n`)
          await finish(1)
        }
      }
      if (process.ppid !== initialPpid && !stopping) {
        // Companion died without a clean stop: release the daemon so a new
        // companion can adopt or start it without duplicate connectors.
        await shutdown()
      }
    } finally {
      ticking = false
    }
  }
  // Keep the interval referenced: the wrapper must stay alive exactly as long
  // as the dws daemon it supervises (companion tracks this process).
  tailTimer = setInterval(() => { void tick() }, monitorMs)
  await new Promise(() => {})
}

async function launchDaemon(dwsPath, args, childEnv, baselineGetter) {
  return await new Promise((resolvePromise, rejectPromise) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    let launchChild
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error !== undefined) rejectPromise(error)
      else resolvePromise(value)
    }
    const timer = setTimeout(() => {
      try { launchChild?.kill('SIGKILL') } catch { /* ignore */ }
      finish(new Error('dws dev connect --daemon did not return within 30s'))
    }, 30_000)
    timer.unref?.()
    launchChild = spawnDws(dwsPath, args, childEnv, ['ignore', 'pipe', 'pipe'])
    launchChild.stdout?.on('data', chunk => {
      stdout += String(chunk)
      process.stdout.write(chunk)
    })
    launchChild.stderr?.on('data', chunk => {
      stderr += String(chunk)
      process.stderr.write(chunk)
    })
    launchChild.once('error', error => finish(error))
    launchChild.once('close', code => {
      if (code !== 0) {
        const detail = (stderr.trim() || stdout.trim() || `exit code ${String(code)}`).slice(0, 600)
        finish(new Error(`dws dev connect --daemon failed: ${detail}`))
        return
      }
      const pidMatch = /connect daemon started \(pid (\d+)\)/.exec(stdout)
      const logsMatch = /logs:\s+(\S.*)/.exec(stdout)
      if (pidMatch === null) {
        finish(new Error(`dws dev connect --daemon did not print a daemon pid: ${stdout.slice(0, 300)}`))
        return
      }
      finish(undefined, {
        pid: Number(pidMatch[1]),
        logPath: logsMatch === null ? undefined : logsMatch[1].trim(),
        baseline: baselineGetter(),
      })
    })
  })
}

const entry = main()
entry.catch(error => {
  process.stderr.write(`[she-dws] ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
