#!/usr/bin/env node
/** SHE command-line client. Human and AI-friendly control-plane surface. */

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { SandboxBrokerClient, SheClient, SheClientError } from '@she/client'
import type { SandboxView, TopicSummaryView } from '@she/protocol'

interface CliOptions {
  readonly json: boolean
  readonly socket?: string
  readonly brokerSocket?: string
  readonly token?: string
  readonly tokenFile?: string
  readonly brokerTokenFile?: string
  readonly topic?: string
}

function expandHome(path: string): string {
  if (path === '~') return homedir()
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : path
}

function defaultPaths(): { socket: string; brokerSocket: string; tokenFile: string; brokerTokenFile: string } {
  const sheHome = process.env.SHE_HOME?.trim()
  const xdgRuntime = process.env.XDG_RUNTIME_DIR?.trim()
  const runtimeDir = process.env.SHE_RUNTIME_DIR?.trim()
    || (xdgRuntime !== undefined && xdgRuntime !== '' ? join(xdgRuntime, 'she') : sheHome !== undefined ? join(sheHome, 'run') : join(homedir(), '.local', 'run', 'she'))
  const configHome = process.env.SHE_CONFIG_HOME?.trim()
    || (sheHome !== undefined ? join(sheHome, 'config') : join(homedir(), '.config', 'she'))
  return {
    socket: process.env.SHE_CONTROL_SOCKET?.trim() || join(runtimeDir, 'control.sock'),
    brokerSocket: process.env.SHE_BROKER_SOCKET?.trim() || join(runtimeDir, 'broker.sock'),
    tokenFile: process.env.SHE_TOKEN_FILE?.trim() || join(configHome, 'token'),
    brokerTokenFile: process.env.SHE_BROKER_TOKEN_FILE?.trim() || join(configHome, 'broker-token'),
  }
}

async function readOptionalToken(path: string | undefined): Promise<string | undefined> {
  if (path === undefined) return undefined
  try {
    const value = (await readFile(expandHome(path), 'utf8')).trim()
    return value === '' ? undefined : value
  } catch {
    return undefined
  }
}

function parseArgs(argv: readonly string[]): { args: string[]; options: CliOptions } {
  const args: string[] = []
  const options: { json: boolean; socket?: string; brokerSocket?: string; token?: string; tokenFile?: string; brokerTokenFile?: string; topic?: string } = { json: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === undefined) break
    const value = (): string => {
      const next = argv[++index]
      if (next === undefined) throw new SheClientError('invalid_request', `missing value for ${arg}`)
      return next
    }
    if (arg === '--json') { options.json = true; continue }
    if (arg === '--socket') { options.socket = value(); continue }
    if (arg === '--broker-socket') { options.brokerSocket = value(); continue }
    if (arg === '--token') { options.token = value(); continue }
    if (arg === '--token-file') { options.tokenFile = value(); continue }
    if (arg === '--broker-token-file') { options.brokerTokenFile = value(); continue }
    if (arg === '--topic') { options.topic = value(); continue }
    args.push(arg)
  }
  return { args, options }
}

function output(options: CliOptions, command: string, data: unknown, meta: Record<string, unknown> = {}): void {
  if (options.json) {
    process.stdout.write(`${JSON.stringify({ schema: 'she.cli.v1', ok: true, command, data, meta }, null, 2)}\n`)
    return
  }
  if (typeof data === 'string') process.stdout.write(`${data}\n`)
  else process.stdout.write(`${JSON.stringify(data, null, 2)}\n`)
}

function printHumanTopics(topics: readonly TopicSummaryView[]): string {
  if (topics.length === 0) return 'No topics.'
  const lines = ['ID\tSTATUS\tAGENTS\tSESSIONS\tTASKS\tTITLE']
  for (const topic of topics) {
    lines.push(`${topic.id}\t${topic.status}\t${topic.counts.agents}\t${topic.counts.sessions}\t${topic.counts.tasks}\t${topic.title}`)
  }
  return lines.join('\n')
}

function printHumanSandboxes(sandboxes: readonly SandboxView[]): string {
  if (sandboxes.length === 0) return 'No sandboxes.'
  const lines = ['NAME\tSTATUS\tAGENT\tIMAGE']
  for (const sandbox of sandboxes) lines.push(`${sandbox.name}\t${sandbox.status}\t${sandbox.agentId}\t${sandbox.image}`)
  return lines.join('\n')
}

async function main(): Promise<void> {
  const { args, options } = parseArgs(process.argv.slice(2))
  const defaults = defaultPaths()
  const socket = expandHome(options.socket ?? defaults.socket)
  const brokerSocket = expandHome(options.brokerSocket ?? defaults.brokerSocket)
  const token = options.token ?? await readOptionalToken(options.tokenFile ?? defaults.tokenFile)
  const brokerToken = await readOptionalToken(options.brokerTokenFile ?? defaults.brokerTokenFile)
  const client = new SheClient({ socketPath: socket, ...(token === undefined ? {} : { token }) })
  const broker = new SandboxBrokerClient({ socketPath: brokerSocket, ...(brokerToken === undefined ? {} : { token: brokerToken }) })
  const command = args.slice(0, 2).join(' ')
  try {
    if (args[0] === 'status') {
      const health = await client.health()
      output(options, 'status', health)
      return
    }
    if (args[0] === 'topic' && args[1] === 'list') {
      const topics = await client.topics()
      output(options, 'topic.list', options.json ? topics : printHumanTopics(topics))
      return
    }
    if (args[0] === 'topic' && args[1] === 'get' && args[2] !== undefined) {
      const topic = await client.topic(args[2])
      output(options, 'topic.get', topic)
      return
    }
    if (args[0] === 'session' && args[1] === 'list') {
      const topicId = options.topic ?? args[2]
      if (topicId === undefined) throw new SheClientError('invalid_request', 'session list requires --topic <topic-id>')
      const sessions = await client.topicSessions(topicId)
      output(options, 'session.list', sessions)
      return
    }
    if (args[0] === 'agent' && args[1] === 'list') {
      const agents = await client.agents()
      output(options, 'agent.list', agents)
      return
    }
    if (args[0] === 'task' && args[1] === 'list') {
      const snapshot = await client.snapshot()
      const tasks = options.topic === undefined ? snapshot.tasks : snapshot.tasks.filter(task => task.topicId === options.topic)
      output(options, 'task.list', tasks)
      return
    }
    if (args[0] === 'task' && args[1] === 'get' && args[2] !== undefined) {
      const snapshot = await client.snapshot()
      const task = snapshot.tasks.find(item => item.taskId === args[2])
      if (task === undefined) throw new SheClientError('not_found', `task not found: ${args[2]}`)
      output(options, 'task.get', task)
      return
    }
    if (args[0] === 'sandbox' && args[1] === 'list') {
      const sandboxes = await broker.list()
      output(options, 'sandbox.list', options.json ? sandboxes : printHumanSandboxes(sandboxes))
      return
    }
    if (args[0] === 'sandbox' && args[1] === 'exec' && args[2] !== undefined) {
      const separator = args.indexOf('--')
      const commandArgs = separator >= 0 ? args.slice(separator + 1) : []
      if (commandArgs.length === 0) throw new SheClientError('invalid_request', 'sandbox exec requires -- <command...>')
      const result = await broker.exec(args[2], { command: commandArgs, cwd: '/workspace', timeoutMs: 30_000 })
      output(options, 'sandbox.exec', result)
      return
    }
    throw new SheClientError('invalid_request', `unknown command: ${command || '(empty)'}`)
  } finally {
    await client.close().catch(() => undefined)
  }
}

main().catch(error => {
  const clientError = error instanceof SheClientError ? error : undefined
  const code = clientError?.code
  const exitCode = code === 'not_found' ? 3
    : code === 'conflict' ? 4
      : code === 'unauthorized' || code === 'forbidden' ? 5
        : code === 'unavailable' || code === 'transport_error' ? 6
          : code === 'timeout' ? 7
            : code === 'cancelled' ? 8
              : code === 'invalid_request' ? 2 : 1
  const payload = {
    schema: 'she.cli.v1',
    ok: false,
    command: process.argv.slice(2).slice(0, 2).join(' '),
    error: {
      code: code ?? 'internal',
      message: error instanceof Error ? error.message : String(error),
      retryable: clientError?.retryable ?? false,
      ...(clientError?.details === undefined ? {} : { details: clientError.details }),
    },
  }
  process.stderr.write(`${JSON.stringify(payload, null, 2)}\n`)
  process.exitCode = exitCode
})
