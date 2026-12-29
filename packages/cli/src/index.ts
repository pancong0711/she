#!/usr/bin/env node
/** SHE command-line client. Human and AI-friendly control-plane surface. */

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { SandboxBrokerClient, SheClient, SheClientError } from '@she/client'
import { FileCredentialStore, defaultCredentialRoot } from '@she/credential-store'
import type { AgentInstanceView, AgentSessionView, ConversationBindingView, CreateScheduleRequest, ScheduleRunView, ScheduleTriggerView, SandboxView, ScheduleView, TopicSummaryView } from '@she/protocol'
import { runBackupCommand } from './backup-command.js'

interface CliOptions {
  readonly json: boolean
  readonly socket?: string
  readonly brokerSocket?: string
  readonly token?: string
  readonly tokenFile?: string
  readonly brokerTokenFile?: string
  readonly topic?: string
  readonly name?: string
  readonly owner?: string
  readonly rootKind?: string
  readonly rootRef?: string
  readonly status?: string
  readonly title?: string
  readonly description?: string
  readonly workspace?: string
  readonly team?: string
  readonly agent?: string
  readonly adapter?: string
  readonly sandbox?: string
  readonly conversation?: string
  readonly connector?: string
  readonly channel?: string
  readonly displayName?: string
  readonly label?: string
  readonly externalChatId?: string
  readonly externalSessionId?: string
  readonly policy?: string
  readonly tags?: string
  readonly tagAdd?: string
  readonly tagRemove?: string
  readonly tagClear?: boolean
  readonly query?: string
  readonly use?: boolean
  readonly bindingId?: string
  readonly prompt?: string
  readonly session?: string
  readonly mode?: string
  readonly text?: string
  readonly cron?: string
  readonly timezone?: string
  readonly every?: string
  readonly at?: string
  readonly missedPolicy?: string
  readonly priority?: string
  readonly risk?: string
  readonly limit?: string
  readonly provider?: string
  readonly credentialId?: string
  readonly upstream?: string
  readonly ttl?: string
  readonly models?: string
  readonly maxRequests?: string
  readonly maxRequestBytes?: string
  readonly maxTotalTokens?: string
  readonly maxEstimatedCostUsd?: string
  readonly model?: string
  readonly variant?: string
  readonly effort?: string
  readonly clear?: boolean
  readonly offset?: string
  readonly group?: string
  readonly root?: string
  readonly state?: string
  readonly code?: string
  readonly previewId?: string
  readonly scopeDigest?: string
  readonly job?: string
  readonly snapshot?: string
  readonly restore?: string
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
  const options: {
    json: boolean
    socket?: string
    brokerSocket?: string
    token?: string
    tokenFile?: string
    brokerTokenFile?: string
    topic?: string
    name?: string
    owner?: string
    rootKind?: string
    rootRef?: string
    status?: string
    title?: string
    description?: string
    workspace?: string
    team?: string
    agent?: string
    adapter?: string
    sandbox?: string
    conversation?: string
    connector?: string
    channel?: string
    displayName?: string
    label?: string
    externalChatId?: string
    externalSessionId?: string
    policy?: string
    tags?: string
    tagAdd?: string
    tagRemove?: string
    tagClear?: boolean
    query?: string
    use?: boolean
    bindingId?: string
    prompt?: string
    session?: string
    mode?: string
    text?: string
    cron?: string
    timezone?: string
    every?: string
    at?: string
    missedPolicy?: string
    priority?: string
    risk?: string
    limit?: string
    provider?: string
    credentialId?: string
    upstream?: string
    ttl?: string
    models?: string
    maxRequests?: string
    maxRequestBytes?: string
    maxTotalTokens?: string
    maxEstimatedCostUsd?: string
    model?: string
    variant?: string
    effort?: string
    clear?: boolean
    offset?: string
    group?: string
    root?: string
    state?: string
    code?: string
    previewId?: string
    scopeDigest?: string
    job?: string
    snapshot?: string
    restore?: string
  } = { json: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === undefined) break
    const value = (): string => {
      const next = argv[++index]
      if (next === undefined) throw new SheClientError('invalid_request', `missing value for ${arg}`)
      return next
    }
    if (arg === '--json') { options.json = true; continue }
    if (arg === '--clear') { options.clear = true; continue }
    if (arg === '--tag-clear') { options.tagClear = true; continue }
    if (arg === '--use') { options.use = true; continue }
    if (arg === '--socket') { options.socket = value(); continue }
    if (arg === '--broker-socket') { options.brokerSocket = value(); continue }
    if (arg === '--token') { options.token = value(); continue }
    if (arg === '--token-file') { options.tokenFile = value(); continue }
    if (arg === '--broker-token-file') { options.brokerTokenFile = value(); continue }
    if (arg === '--topic') { options.topic = value(); continue }
    if (arg === '--name') { options.name = value(); continue }
    if (arg === '--owner') { options.owner = value(); continue }
    if (arg === '--root-kind') { options.rootKind = value(); continue }
    if (arg === '--root-ref') { options.rootRef = value(); continue }
    if (arg === '--status') { options.status = value(); continue }
    if (arg === '--title') { options.title = value(); continue }
    if (arg === '--description') { options.description = value(); continue }
    if (arg === '--workspace') { options.workspace = value(); continue }
    if (arg === '--team') { options.team = value(); continue }
    if (arg === '--agent') { options.agent = value(); continue }
    if (arg === '--adapter') { options.adapter = value(); continue }
    if (arg === '--sandbox') { options.sandbox = value(); continue }
    if (arg === '--conversation') { options.conversation = value(); continue }
    if (arg === '--connector') { options.connector = value(); continue }
    if (arg === '--channel') { options.channel = value(); continue }
    if (arg === '--display-name') { options.displayName = value(); continue }
    if (arg === '--label') { options.label = value(); continue }
    if (arg === '--external-chat-id') { options.externalChatId = value(); continue }
    if (arg === '--external-session-id') { options.externalSessionId = value(); continue }
    if (arg === '--policy') { options.policy = value(); continue }
    if (arg === '--tags') { options.tags = value(); continue }
    if (arg === '--tag-add') { options.tagAdd = value(); continue }
    if (arg === '--tag-remove') { options.tagRemove = value(); continue }
    if (arg === '--query') { options.query = value(); continue }
    if (arg === '--binding-id') { options.bindingId = value(); continue }
    if (arg === '--prompt') { options.prompt = value(); continue }
    if (arg === '--session') { options.session = value(); continue }
    if (arg === '--mode') { options.mode = value(); continue }
    if (arg === '--text') { options.text = value(); continue }
    if (arg === '--cron') { options.cron = value(); continue }
    if (arg === '--timezone') { options.timezone = value(); continue }
    if (arg === '--every') { options.every = value(); continue }
    if (arg === '--at') { options.at = value(); continue }
    if (arg === '--missed-policy') { options.missedPolicy = value(); continue }
    if (arg === '--priority') { options.priority = value(); continue }
    if (arg === '--risk') { options.risk = value(); continue }
    if (arg === '--limit') { options.limit = value(); continue }
    if (arg === '--provider') { options.provider = value(); continue }
    if (arg === '--credential-id') { options.credentialId = value(); continue }
    if (arg === '--upstream') { options.upstream = value(); continue }
    if (arg === '--ttl') { options.ttl = value(); continue }
    if (arg === '--models') { options.models = value(); continue }
    if (arg === '--max-requests') { options.maxRequests = value(); continue }
    if (arg === '--max-request-bytes') { options.maxRequestBytes = value(); continue }
    if (arg === '--max-total-tokens') { options.maxTotalTokens = value(); continue }
    if (arg === '--max-estimated-cost-usd') { options.maxEstimatedCostUsd = value(); continue }
    if (arg === '--model') { options.model = value(); continue }
    if (arg === '--variant') { options.variant = value(); continue }
    if (arg === '--effort') { options.effort = value(); continue }
    if (arg === '--offset') { options.offset = value(); continue }
    if (arg === '--group') { options.group = value(); continue }
    if (arg === '--root') { options.root = value(); continue }
    if (arg === '--state') { options.state = value(); continue }
    if (arg === '--code') { options.code = value(); continue }
    if (arg === '--preview-id') { options.previewId = value(); continue }
    if (arg === '--scope-digest') { options.scopeDigest = value(); continue }
    if (arg === '--job') { options.job = value(); continue }
    if (arg === '--snapshot') { options.snapshot = value(); continue }
    if (arg === '--restore') { options.restore = value(); continue }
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
  const lines = ['ID\tSTATUS\tTAGS\tAGENTS\tSESSIONS\tTASKS\tTITLE']
  for (const topic of topics) {
    lines.push(`${topic.id}\t${topic.status}\t${(topic.tags ?? []).join(',')}\t${topic.counts.agents}\t${topic.counts.sessions}\t${topic.counts.tasks}\t${topic.title}`)
  }
  return lines.join('\n')
}

function printHumanBindings(bindings: readonly ConversationBindingView[]): string {
  if (bindings.length === 0) return 'No conversation bindings.'
  const lines = ['ID\tACTIVE\tCHANNEL\tCONVERSATION\tNAME']
  for (const binding of bindings) {
    lines.push(`${binding.id}\t${binding.active ? 'yes' : 'no'}\t${binding.channel}\t${binding.conversationKey}\t${binding.displayName ?? ''}`)
  }
  return lines.join('\n')
}

function printHumanSessions(sessions: readonly AgentSessionView[]): string {
  if (sessions.length === 0) return 'No agent sessions.'
  const lines = ['ID\tSTATE\tAGENT\tADAPTER\tSANDBOX\tEXTERNAL']
  for (const session of sessions) {
    lines.push(`${session.id}\t${session.state}\t${session.agentId}\t${session.adapterId}\t${session.sandboxName ?? '-'}\t${session.externalSessionId ?? '-'}`)
  }
  return lines.join('\n')
}

function printHumanAgents(agents: readonly AgentInstanceView[]): string {
  if (agents.length === 0) return 'No agents.'
  const lines = ['ID\tRUNTIME\tHEALTH\tVERSION\tENDPOINT\tSANDBOX']
  for (const agent of agents) {
    lines.push(`${agent.id}\t${agent.runtime}\t${agent.health}\t${agent.version ?? '-'}\t${agent.endpoint ?? '-'}\t${agent.sandboxName ?? '-'}`)
  }
  return lines.join('\n')
}

function printHumanSchedules(schedules: readonly ScheduleView[]): string {
  if (schedules.length === 0) return 'No schedules.'
  const lines = ['ID\tSTATUS\tNEXT\tTRIGGER\tTARGET\tTITLE']
  for (const schedule of schedules) {
    const trigger = schedule.trigger.type === 'cron'
      ? `cron ${schedule.trigger.expression} ${schedule.trigger.timezone}`
      : schedule.trigger.type === 'interval'
        ? `every ${schedule.trigger.everyMs}ms`
        : `once ${new Date(schedule.trigger.at).toISOString()}`
    lines.push(`${schedule.id}\t${schedule.status}\t${schedule.nextRunAt === null ? '-' : new Date(schedule.nextRunAt).toISOString()}\t${trigger}\t${schedule.agentId ?? '-'}\t${schedule.title}`)
  }
  return lines.join('\n')
}

function printHumanScheduleRuns(runs: readonly ScheduleRunView[]): string {
  if (runs.length === 0) return 'No schedule runs.'
  const lines = ['ID\tSTATUS\tSCHEDULED_FOR\tCAUSE\tTASK\tERROR']
  for (const run of runs) {
    lines.push(`${run.id}\t${run.status}\t${new Date(run.scheduledFor).toISOString()}\t${run.cause}\t${run.taskId ?? '-'}\t${run.error ?? '-'}`)
  }
  return lines.join('\n')
}

function parseDuration(value: string): number {
  const match = /^([1-9][0-9]*)(ms|s|m|h|d)$/.exec(value.trim())
  if (match === null) throw new SheClientError('invalid_request', `invalid duration: ${value} (use e.g. 30s, 15m, 2h)`)
  const amount = Number(match[1])
  const unit = match[2]
  const multiplier = unit === 'ms' ? 1 : unit === 's' ? 1_000 : unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000
  return amount * multiplier
}

function parsePositiveInteger(value: string, flag: string): number {
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number < 1) throw new SheClientError('invalid_request', `${flag} requires a positive integer`)
  return number
}

function parsePositiveNumber(value: string, flag: string): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) throw new SheClientError('invalid_request', `${flag} must be a positive number`)
  return parsed
}

function parseScheduleTrigger(options: CliOptions): ScheduleTriggerView | undefined {
  const selected = [options.at, options.every, options.cron].filter(value => value !== undefined)
  if (selected.length === 0) return undefined
  if (selected.length > 1) throw new SheClientError('invalid_request', 'schedule trigger accepts only one of --at, --every or --cron')
  if (options.at !== undefined) {
    const numeric = Number(options.at)
    const at = Number.isSafeInteger(numeric) && numeric > 0 ? numeric : Date.parse(options.at)
    if (!Number.isSafeInteger(at) || at <= 0) throw new SheClientError('invalid_request', `invalid --at timestamp: ${options.at}`)
    return { type: 'once', at }
  }
  if (options.every !== undefined) return { type: 'interval', everyMs: parseDuration(options.every) }
  return { type: 'cron', expression: options.cron!.trim(), timezone: options.timezone?.trim() || 'UTC' }
}

function parseMissedPolicy(value: string | undefined): 'skip' | 'run_once' | undefined {
  if (value === undefined) return undefined
  if (value === 'skip' || value === 'run_once') return value
  throw new SheClientError('invalid_request', `invalid missed policy: ${value}`)
}

function parsePriority(value: string | undefined): 'interactive' | 'background' | 'batch' | undefined {
  if (value === undefined) return undefined
  if (value === 'interactive' || value === 'background' || value === 'batch') return value
  throw new SheClientError('invalid_request', `invalid priority: ${value}`)
}

function parseRisk(value: string | undefined): 'read-only' | 'workspace-write' | 'network' | undefined {
  if (value === undefined) return undefined
  if (value === 'read-only' || value === 'workspace-write' || value === 'network') return value
  throw new SheClientError('invalid_request', `invalid risk: ${value}`)
}

function splitTagList(value: string): readonly string[] {
  return [...new Set(value.split(',').map(tag => tag.trim()).filter(tag => tag !== ''))]
}

/**
 * `undefined` means "flag absent". A present flag with an empty value (`--tags ""`)
 * intentionally yields `[]`, which clears Topic.tags on update.
 */
function parseTags(value: string | undefined): readonly string[] | undefined {
  return value === undefined ? undefined : splitTagList(value)
}

function requireConversationOption(options: CliOptions, commandName: string): string {
  const conversationKey = options.conversation?.trim() ?? ''
  if (conversationKey === '') {
    throw new SheClientError('invalid_request', `${commandName} requires --conversation <conversation-key>`)
  }
  return conversationKey
}

/** Strip paired Markdown/quotes users often copy from `/tag list` or a chat message. */
function normalizeCliTopicRef(ref: string): string {
  let trimmed = ref.trim()
  for (const [open, close] of [['`', '`'], ["'", "'"], ['"', '"'], ['“', '”'], ['‘', '’']] as const) {
    if (trimmed.length >= 2 && trimmed.startsWith(open) && trimmed.endsWith(close)) {
      trimmed = trimmed.slice(open.length, trimmed.length - close.length).trim()
      break
    }
  }
  return trimmed
}

async function resolveCliTopic(
  client: SheClient,
  ref: string,
): Promise<{ readonly id: string; readonly title: string }> {
  const trimmed = normalizeCliTopicRef(ref)
  if (trimmed === '') throw new SheClientError('invalid_request', 'Topic reference must not be empty')
  try {
    const byId = await client.topic(trimmed)
    if (byId.id !== 'topic-system-unfiled') return byId
  } catch (error) {
    if (!(error instanceof SheClientError) || error.code !== 'not_found') throw error
  }
  const wanted = trimmed.toLowerCase()
  const matches = (await client.topics())
    .filter(topic => topic.id !== 'topic-system-unfiled' && topic.title.trim().toLowerCase() === wanted)
  if (matches.length === 0) throw new SheClientError('not_found', `topic not found: ${trimmed}`)
  if (matches.length > 1) {
    throw new SheClientError(
      'conflict',
      `Topic 标题不唯一：${matches.map(topic => `${topic.id}（${topic.title}）`).join('、')}；请使用 topic-id`,
    )
  }
  const match = matches[0]!
  return { id: match.id, title: match.title }
}

async function setCliConversationTopic(
  client: SheClient,
  connectorId: string | undefined,
  conversationKey: string,
  topicId: string | null,
): Promise<import('@she/protocol').ConversationRouteView> {
  let route: import('@she/protocol').ConversationRouteView
  try {
    route = await client.conversationRoute(connectorId, conversationKey)
  } catch (error) {
    if (error instanceof SheClientError && error.code === 'not_found') {
      throw new SheClientError(
        'not_found',
        '该会话还没有路由；请先发送一条消息，或使用 conversation route set <conversation-key> --agent <agent-id> 建立路由。',
      )
    }
    throw error
  }
  return await client.putConversationRoute(connectorId, conversationKey, {
    agentId: route.activeAgentId,
    ...(route.workspaceId === undefined ? {} : { workspaceId: route.workspaceId }),
    ...(route.activeAgentSessionId === undefined ? {} : { agentSessionId: route.activeAgentSessionId }),
    topicId,
    selectedBy: { kind: 'user', id: 'cli' },
  })
}

function printHumanSandboxes(sandboxes: readonly SandboxView[]): string {
  if (sandboxes.length === 0) return 'No sandboxes.'
  const lines = ['NAME\tSTATUS\tAGENT\tIMAGE']
  for (const sandbox of sandboxes) lines.push(`${sandbox.name}\t${sandbox.status}\t${sandbox.agentId}\t${sandbox.image}`)
  return lines.join('\n')
}

async function readSecretFromStdin(): Promise<string> {
  if (process.stdin.isTTY) {
    return await new Promise<string>((resolvePromise, rejectPromise) => {
      process.stderr.write('Credential secret (input hidden): ')
      const stdin = process.stdin
      let value = ''
      const cleanup = (): void => {
        stdin.off('data', onData)
        stdin.setRawMode(false)
        stdin.pause()
        process.stderr.write('\n')
      }
      const onData = (chunk: Buffer | string): void => {
        const text = String(chunk)
        for (const char of text) {
          if (char === '\r' || char === '\n') {
            cleanup()
            resolvePromise(value)
            return
          }
          if (char === '\u0003') {
            cleanup()
            rejectPromise(new SheClientError('cancelled', 'credential input cancelled'))
            return
          }
          if (char === '\u007f' || char === '\b') value = value.slice(0, -1)
          else value += char
        }
      }
      stdin.setRawMode(true)
      stdin.resume()
      stdin.on('data', onData)
    })
  }
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  return Buffer.concat(chunks).toString('utf8').trim()
}

function credentialStoreFromEnv(): FileCredentialStore {
  return new FileCredentialStore(defaultCredentialRoot())
}

async function credentialCommand(args: readonly string[], options: CliOptions): Promise<void> {
  const store = credentialStoreFromEnv()
  try {
    if (args[1] === 'list') {
      const credentials = await store.list()
      output(options, 'credential.list', credentials)
      return
    }
    if (args[1] === 'set' && args[2] !== undefined) {
      if (options.provider === undefined || options.provider.trim() === '') {
        throw new SheClientError('invalid_request', 'credential set requires --provider <provider>')
      }
      const secret = await readSecretFromStdin()
      const metadata = await store.set({
        id: args[2],
        provider: options.provider,
        ...(options.label === undefined ? {} : { label: options.label }),
        secret,
      })
      output(options, 'credential.set', metadata)
      return
    }
    if (args[1] === 'remove' && args[2] !== undefined) {
      const removed = await store.remove(args[2])
      output(options, 'credential.remove', { id: args[2], removed })
      return
    }
    throw new SheClientError('invalid_request', 'usage: she credential list | set <id> --provider <provider> [--label <label>] | remove <id>')
  } catch (error) {
    if (error instanceof SheClientError) throw error
    throw new SheClientError('invalid_request', error instanceof Error ? error.message : String(error))
  }
}

/**
 * Human/AI-readable CLI surface. The CLI is a client of the same control-plane
 * APIs used by the PWA (Unix socket here; companion HTTP proxy there); it is
 * not a separate orchestration implementation.
 */
function helpText(): string {
  return [
    'SHE CLI — control-plane client for humans and AI agents',
    '',
    'Global options:',
    '  --json                  machine-readable envelope (schema she.cli.v1)',
    '  --socket <path>         control-plane Unix socket',
    '  --broker-socket <path>  broker Unix socket',
    '  --token-file <path>     control-plane token file',
    '',
    'Commands:',
    '  status',
    '  credential list|set|remove',
    '  store integrity|stats|backup|topic-migration-dry-run',
    '  workspace list|get|create|update|migration-shadow',
    '  topic list|get|create|update|archive|pause|resume|bind|unbind|bindings',
    '  topic update <id> [--tags a,b | --tag-add a,b | --tag-remove a,b | --tag-clear]',
    '  tag list [关键字] [--query <text>]',
    '  tag current|use|clear --conversation <conversation-key> [--connector <id>]',
    '  tag new <title> [--tags a,b] [--use --conversation <key>]',
    '  tag rename <topic-id|title> <new-title>',
    '  session list|create|resume|close',
    '  agent list|status|health|diagnostics|enable|disable|model',
    '  schedule list|get|create|update|pause|resume|run-now|runs',
    '  proxy credentials|status|list|issue|rotate|revoke',
    '  communications metrics|delivery [--limit <n>]',
    '  task submit|list|get|cancel|retry',
    '  sandbox list|exec',
    '  help',
    '',
    'Notes:',
    '  - PWA and CLI are separate clients of the same control-plane services.',
    '  - Topic is an optional conversation label; Workspace is the hard scope. --tags "" clears Topic.tags.',
    '  - Connector owner/user identity is configured in the Gateway Connector card, not in CLI.',
    '  - Team-scoped authorizations are managed in the PWA Team card or /v1 grant APIs.',
  ].join('\n')
}

async function main(): Promise<void> {
  const { args, options } = parseArgs(process.argv.slice(2))
  if (args[0] === 'help' || args[0] === '--help' || args[0] === '-h') {
    process.stdout.write(`${helpText()}\n`)
    return
  }
  const defaults = defaultPaths()
  const socket = expandHome(options.socket ?? defaults.socket)
  const brokerSocket = expandHome(options.brokerSocket ?? defaults.brokerSocket)
  const token = options.token ?? await readOptionalToken(options.tokenFile ?? defaults.tokenFile)
  const brokerToken = await readOptionalToken(options.brokerTokenFile ?? defaults.brokerTokenFile)
  const client = new SheClient({ socketPath: socket, ...(token === undefined ? {} : { token }) })
  const broker = new SandboxBrokerClient({ socketPath: brokerSocket, ...(brokerToken === undefined ? {} : { token: brokerToken }) })
  const command = args.slice(0, 2).join(' ')
  try {
    const backupResult = await runBackupCommand(client, args, options)
    if (backupResult !== undefined) {
      output(options, backupResult.command, backupResult.data)
      return
    }
    if (args[0] === 'credential') {
      await credentialCommand(args, options)
      return
    }
    if (args[0] === 'status') {
      const health = await client.health()
      output(options, 'status', health)
      return
    }
    if (args[0] === 'communications' && (args[1] === 'metrics' || args[1] === 'delivery')) {
      const limit = options.limit === undefined ? undefined : Number(options.limit)
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 50)) {
        throw new SheClientError('invalid_request', 'communications --limit must be an integer between 1 and 50')
      }
      if (args[1] === 'delivery') {
        output(options, 'communications.delivery', await client.communicationDeliveryStatus())
      } else {
        output(options, 'communications.metrics', await client.communicationMetrics(limit === undefined ? {} : { limit }))
      }
      return
    }
    if (args[0] === 'store' && args[1] === 'integrity') {
      output(options, 'store.integrity', await client.storeIntegrity())
      return
    }
    if (args[0] === 'store' && args[1] === 'stats') {
      output(options, 'store.stats', await client.storeStats())
      return
    }
    if (args[0] === 'store' && args[1] === 'backup') {
      output(options, 'store.backup', await client.storeBackup())
      return
    }
    if (args[0] === 'store' && args[1] === 'topic-migration-dry-run') {
      output(options, 'store.topicMigrationDryRun', await client.topicMigrationDryRun())
      return
    }
    if (args[0] === 'workspace' && args[1] === 'list') {
      output(options, 'workspace.list', await client.workspaces())
      return
    }
    if (args[0] === 'workspace' && args[1] === 'get' && args[2] !== undefined) {
      output(options, 'workspace.get', await client.workspace(args[2]))
      return
    }
    if (args[0] === 'workspace' && args[1] === 'create') {
      if (options.name === undefined || options.name.trim() === '') {
        throw new SheClientError('invalid_request', 'workspace create requires --name <name>')
      }
      let root: import('@she/protocol').WorkspaceRootView | undefined
      if (options.rootKind !== undefined || options.rootRef !== undefined) {
        if (options.rootKind !== 'host-workspace' && options.rootKind !== 'shared-folder') {
          throw new SheClientError('invalid_request', 'workspace create --root-kind must be host-workspace or shared-folder')
        }
        if (options.rootRef === undefined || options.rootRef.trim() === '') {
          throw new SheClientError('invalid_request', 'workspace create --root-kind requires --root-ref <grant-id|resource-id>')
        }
        root = options.rootKind === 'host-workspace'
          ? { kind: 'host-workspace', grantId: options.rootRef.trim() }
          : { kind: 'shared-folder', resourceId: options.rootRef.trim() }
      }
      const workspace = await client.createWorkspace({
        name: options.name.trim(),
        ...(options.owner === undefined ? {} : { ownerPrincipalId: options.owner.trim() }),
        ...(options.agent === undefined ? {} : { defaultAgentId: options.agent.trim() }),
        ...(root === undefined ? {} : { root }),
      })
      output(options, 'workspace.create', workspace)
      return
    }
    if (args[0] === 'workspace' && args[1] === 'update' && args[2] !== undefined) {
      let root: import('@she/protocol').WorkspaceRootView | null | undefined
      if (options.rootKind !== undefined || options.rootRef !== undefined) {
        if (options.rootKind !== 'host-workspace' && options.rootKind !== 'shared-folder') {
          throw new SheClientError('invalid_request', 'workspace update --root-kind must be host-workspace or shared-folder')
        }
        if (options.rootRef === undefined || options.rootRef.trim() === '') {
          throw new SheClientError('invalid_request', 'workspace update --root-kind requires --root-ref <grant-id|resource-id>')
        }
        root = options.rootKind === 'host-workspace'
          ? { kind: 'host-workspace', grantId: options.rootRef.trim() }
          : { kind: 'shared-folder', resourceId: options.rootRef.trim() }
      }
      if (options.status !== undefined && options.status !== 'active' && options.status !== 'archived') {
        throw new SheClientError('invalid_request', 'workspace update --status must be active or archived')
      }
      const status: 'active' | 'archived' | undefined = options.status === 'active' || options.status === 'archived'
        ? options.status
        : undefined
      const patch = {
        ...(options.name === undefined ? {} : { name: options.name.trim() }),
        ...(options.agent === undefined ? {} : { defaultAgentId: options.agent.trim() }),
        ...(status === undefined ? {} : { status }),
        ...(root === undefined ? {} : { root }),
      }
      if (Object.keys(patch).length === 0) throw new SheClientError('invalid_request', 'workspace update requires at least one field flag')
      output(options, 'workspace.update', await client.updateWorkspace(args[2], patch))
      return
    }
    if (args[0] === 'workspace' && args[1] === 'migration-shadow') {
      output(options, 'workspace.migrationShadow', await client.workspaceMigrationShadow())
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
    if (args[0] === 'topic' && args[1] === 'create') {
      if (options.title === undefined || options.title.trim() === '') {
        throw new SheClientError('invalid_request', 'topic create requires --title <title>')
      }
      const tags = parseTags(options.tags)
      const topic = await client.createTopic({
        title: options.title.trim(),
        ...(options.description === undefined ? {} : { description: options.description }),
        ...(options.agent === undefined ? {} : { defaultAgentId: options.agent }),
        ...(tags === undefined || tags.length === 0 ? {} : { tags }),
      })
      output(options, 'topic.create', topic)
      return
    }
    if (args[0] === 'topic' && (args[1] === 'update' || args[1] === 'edit') && args[2] !== undefined) {
      const tagModes = [
        options.tags !== undefined,
        options.tagAdd !== undefined,
        options.tagRemove !== undefined,
        options.tagClear === true,
      ].filter(Boolean).length
      if (tagModes > 1) {
        throw new SheClientError('invalid_request', 'topic update accepts only one of --tags, --tag-add, --tag-remove or --tag-clear')
      }
      let tagsPatch: readonly string[] | undefined
      if (options.tags !== undefined) {
        tagsPatch = parseTags(options.tags)
      } else if (options.tagClear === true) {
        tagsPatch = []
      } else if (options.tagAdd !== undefined || options.tagRemove !== undefined) {
        const current = await client.topic(args[2])
        const next = new Set(current.tags ?? [])
        for (const tag of parseTags(options.tagAdd) ?? []) next.add(tag)
        for (const tag of parseTags(options.tagRemove) ?? []) next.delete(tag)
        tagsPatch = [...next]
      }
      const patch = {
        ...(options.title === undefined ? {} : { title: options.title }),
        ...(options.description === undefined ? {} : { description: options.description }),
        ...(options.agent === undefined ? {} : { defaultAgentId: options.agent }),
        ...(tagsPatch === undefined ? {} : { tags: tagsPatch }),
      }
      if (Object.keys(patch).length === 0) throw new SheClientError('invalid_request', 'topic update requires at least one field flag')
      output(options, 'topic.update', await client.updateTopic(args[2], patch))
      return
    }
    if (args[0] === 'topic' && args[1] === 'archive' && args[2] !== undefined) {
      output(options, 'topic.archive', await client.archiveTopic(args[2]))
      return
    }
    if (args[0] === 'topic' && (args[1] === 'pause' || args[1] === 'resume') && args[2] !== undefined) {
      output(options, `topic.${args[1]}`, await client.updateTopic(args[2], { status: args[1] === 'pause' ? 'paused' : 'active' }))
      return
    }
    if (args[0] === 'topic' && args[1] === 'bind' && args[2] !== undefined) {
      if (options.conversation === undefined || options.conversation.trim() === '') {
        throw new SheClientError('invalid_request', 'topic bind requires --conversation <conversation-key>')
      }
      const binding = await client.createTopicBinding(args[2], {
        conversationKey: options.conversation.trim(),
        ...(options.channel === undefined ? {} : { channel: options.channel }),
        ...(options.displayName === undefined ? {} : { displayName: options.displayName }),
        ...(options.externalChatId === undefined ? {} : { externalChatId: options.externalChatId }),
      })
      output(options, 'topic.bind', binding)
      return
    }
    if (args[0] === 'topic' && args[1] === 'unbind' && args[2] !== undefined) {
      let bindingId = options.bindingId
      if (bindingId === undefined) {
        if (options.conversation === undefined) {
          throw new SheClientError('invalid_request', 'topic unbind requires --binding-id or --conversation')
        }
        const bindings = await client.topicBindings(args[2])
        const binding = bindings.find(item => item.active && item.conversationKey === options.conversation)
        if (binding === undefined) throw new SheClientError('not_found', `active binding not found: ${options.conversation}`)
        bindingId = binding.id
      }
      output(options, 'topic.unbind', await client.unbindConversation(bindingId))
      return
    }
    if (args[0] === 'tag' && args[1] === 'list') {
      const query = (options.query ?? args.slice(2).join(' ')).trim().toLowerCase()
      const topics = await client.topics()
      const filtered = query === ''
        ? topics
        : topics.filter(topic => [
            topic.id,
            topic.title,
            topic.status,
            ...(topic.tags ?? []),
          ].some(value => value.toLowerCase().includes(query)))
      output(options, 'tag.list', options.json ? filtered : printHumanTopics(filtered))
      return
    }
    if (args[0] === 'tag' && (args[1] === 'current' || args[1] === 'show')) {
      const conversationKey = requireConversationOption(options, 'tag current')
      const route = await client.conversationRoute(options.connector, conversationKey)
      if (options.json) {
        output(options, 'tag.current', route)
        return
      }
      let topicTitle: string | undefined
      if (route.topicId !== undefined) {
        topicTitle = await client.topic(route.topicId).then(topic => topic.title).catch(() => undefined)
      }
      const label = route.topicId === undefined
        ? '无（未设置 Topic 标签）'
        : `${route.topicId}${topicTitle === undefined ? '' : ` · ${topicTitle}`}`
      output(options, 'tag.current', `当前会话 Topic 标签：${label}`)
      return
    }
    if (args[0] === 'tag' && (args[1] === 'use' || args[1] === 'set') && args[2] !== undefined) {
      const conversationKey = requireConversationOption(options, 'tag use')
      const topic = await resolveCliTopic(client, args.slice(2).join(' '))
      const route = await setCliConversationTopic(client, options.connector, conversationKey, topic.id)
      output(
        options,
        'tag.use',
        options.json ? route : `已将当前会话 Topic 标签设为 ${topic.id}（${topic.title}）；仅影响后续任务归类。`,
      )
      return
    }
    if (args[0] === 'tag' && args[1] === 'clear') {
      const conversationKey = requireConversationOption(options, 'tag clear')
      const route = await setCliConversationTopic(client, options.connector, conversationKey, null)
      output(
        options,
        'tag.clear',
        options.json ? route : '已清除当前会话的 Topic 标签（写 NULL）；不改变 Workspace/Agent/Session。',
      )
      return
    }
    if (args[0] === 'tag' && args[1] === 'new') {
      const title = args.slice(2).join(' ').trim()
      if (title === '') throw new SheClientError('invalid_request', 'tag new requires <title>')
      const tags = parseTags(options.tags)
      const topic = await client.createTopic({
        title,
        ...(tags === undefined || tags.length === 0 ? {} : { tags }),
      })
      if (options.use === true) {
        const conversationKey = requireConversationOption(options, 'tag new --use')
        const route = await setCliConversationTopic(client, options.connector, conversationKey, topic.id)
        output(options, 'tag.new', options.json ? { topic, route } : `已新建并绑定 Topic 标签 ${topic.id}（${topic.title}）。`)
        return
      }
      output(options, 'tag.new', topic)
      return
    }
    if (args[0] === 'tag' && args[1] === 'rename' && args[2] !== undefined) {
      const title = args.slice(3).join(' ').trim()
      if (title === '') throw new SheClientError('invalid_request', 'tag rename requires <topic-id> <new-title>')
      const topic = await resolveCliTopic(client, args[2])
      output(options, 'tag.rename', await client.updateTopic(topic.id, { title }))
      return
    }
    if (args[0] === 'conversation' && args[1] === 'route' && args[2] !== undefined && args[3] !== 'set') {
      const route = await client.conversationRoute(options.connector, args[2])
      output(options, 'conversation.route', route)
      return
    }
    if (args[0] === 'conversation' && args[1] === 'route' && args[2] === 'set' && args[3] !== undefined) {
      if (options.agent === undefined || options.agent.trim() === '') {
        throw new SheClientError('invalid_request', 'conversation route set requires --agent <agent-id>')
      }
      const route = await client.putConversationRoute(options.connector, args[3], {
        ...(options.topic === undefined ? {} : { topicId: options.topic }),
        ...(options.workspace === undefined ? {} : { workspaceId: options.workspace }),
        agentId: options.agent.trim(),
        ...(options.session === undefined ? {} : { agentSessionId: options.session }),
        selectedBy: { kind: 'user', id: 'cli' },
      })
      output(options, 'conversation.route.set', route)
      return
    }
    if (args[0] === 'topic' && args[1] === 'bindings' && args[2] !== undefined) {
      const bindings = await client.topicBindings(args[2])
      output(options, 'topic.bindings', options.json ? bindings : printHumanBindings(bindings))
      return
    }
    if (args[0] === 'session' && args[1] === 'list') {
      const topicId = options.topic ?? args[2]
      if (topicId === undefined && options.agent === undefined && options.workspace === undefined) {
        throw new SheClientError('invalid_request', 'session list requires --workspace <workspace-id>, --topic <topic-id> or --agent <agent-id>')
      }
      const sessions = topicId === undefined
        ? await client.agentSessions({
            ...(options.workspace === undefined ? {} : { workspaceId: options.workspace }),
            ...(options.agent === undefined ? {} : { agentId: options.agent }),
          })
        : await client.topicSessions(topicId)
      output(options, 'session.list', options.json ? sessions : printHumanSessions(sessions))
      return
    }
    if (args[0] === 'session' && args[1] === 'create') {
      const topicId = options.topic ?? args[2]
      if (topicId === undefined) throw new SheClientError('invalid_request', 'session create requires --topic <topic-id> or positional topic id')
      if (options.agent === undefined) throw new SheClientError('invalid_request', 'session create requires --agent <agent-id>')
      const session = await client.createTopicSession(topicId, {
        agentId: options.agent,
        ...(options.adapter === undefined ? {} : { adapterId: options.adapter }),
        ...(options.sandbox === undefined ? {} : { sandboxName: options.sandbox }),
        ...(options.workspace === undefined ? {} : { workspaceKey: options.workspace }),
        ...(options.externalSessionId === undefined ? {} : { externalSessionId: options.externalSessionId }),
      })
      output(options, 'session.create', session)
      return
    }
    if (args[0] === 'session' && args[1] === 'resume' && args[2] !== undefined) {
      output(options, 'session.resume', await client.resumeAgentSession(args[2]))
      return
    }
    if (args[0] === 'session' && args[1] === 'close' && args[2] !== undefined) {
      output(options, 'session.close', await client.closeAgentSession(args[2]))
      return
    }
    if (args[0] === 'session' && args[1] === 'model' && args[2] !== undefined) {
      if (options.provider === undefined || options.model === undefined) {
        throw new SheClientError('invalid_request', 'session model requires --provider <provider> --model <model>')
      }
      output(options, 'session.model', await client.selectAgentSessionModel(args[2], {
        providerId: options.provider.trim(),
        modelId: options.model.trim(),
        ...(options.variant === undefined || options.variant.trim() === '' ? {} : { variant: options.variant.trim() }),
        ...(options.effort === undefined || options.effort.trim() === '' ? {} : { effort: options.effort.trim() }),
      }))
      return
    }
    if (args[0] === 'agent' && args[1] === 'list') {
      const agents = await client.agentRegistry()
      output(options, 'agent.list', options.json ? agents : printHumanAgents(agents))
      return
    }
    if (args[0] === 'agent' && args[1] === 'status') {
      output(options, 'agent.status', await client.agents())
      return
    }
    if (args[0] === 'agent' && args[1] === 'health' && args[2] !== undefined) {
      output(options, 'agent.health', await client.refreshAgentHealth(args[2]))
      return
    }
    if (args[0] === 'agent' && args[1] === 'diagnostics' && args[2] !== undefined) {
      output(options, 'agent.diagnostics', await client.agentDiagnostics(args[2]))
      return
    }
    if (args[0] === 'agent' && (args[1] === 'enable' || args[1] === 'disable') && args[2] !== undefined) {
      output(options, `agent.${args[1]}`, await client.updateAgent(args[2], { enabled: args[1] === 'enable' }))
      return
    }
    if (args[0] === 'agent' && args[1] === 'models' && args[2] !== undefined) {
      output(options, 'agent.models', await client.agentModels(args[2]))
      return
    }
    if (args[0] === 'agent' && args[1] === 'model' && args[2] !== undefined) {
      if (options.clear === true) {
        output(options, 'agent.model', await client.setAgentModel(args[2], null))
        return
      }
      if (options.provider === undefined || options.model === undefined) {
        throw new SheClientError('invalid_request', 'agent model requires --provider <provider> --model <model> or --clear')
      }
      output(options, 'agent.model', await client.setAgentModel(args[2], {
        providerId: options.provider.trim(),
        modelId: options.model.trim(),
        ...(options.variant === undefined || options.variant.trim() === '' ? {} : { variant: options.variant.trim() }),
        ...(options.effort === undefined || options.effort.trim() === '' ? {} : { effort: options.effort.trim() }),
      }))
      return
    }
    if (args[0] === 'schedule' && args[1] === 'list') {
      const schedules = await client.schedules({
        ...(options.topic === undefined ? {} : { topicId: options.topic }),
        ...(options.workspace === undefined ? {} : { workspaceId: options.workspace }),
        ...(options.team === undefined ? {} : { teamGroupId: options.team }),
      })
      output(options, 'schedule.list', options.json ? schedules : printHumanSchedules(schedules))
      return
    }
    if (args[0] === 'schedule' && args[1] === 'get' && args[2] !== undefined) {
      output(options, 'schedule.get', await client.schedule(args[2]))
      return
    }
    if (args[0] === 'schedule' && args[1] === 'create') {
      if (options.prompt === undefined || options.prompt.trim() === '') throw new SheClientError('invalid_request', 'schedule create requires --prompt <text>')
      const trigger = parseScheduleTrigger(options)
      if (trigger === undefined) throw new SheClientError('invalid_request', 'schedule create requires --at, --every or --cron')
      const missedRunPolicy = parseMissedPolicy(options.missedPolicy)
      const priority = parsePriority(options.priority)
      const risk = parseRisk(options.risk)
      const sessionMode = options.mode
      if (sessionMode !== undefined && sessionMode !== 'new' && sessionMode !== 'reuse' && sessionMode !== 'resume') {
        throw new SheClientError('invalid_request', `invalid session mode: ${sessionMode}`)
      }
      const input: CreateScheduleRequest = {
        ...(options.topic === undefined ? {} : { topicId: options.topic }),
        ...(options.workspace === undefined ? {} : { workspaceId: options.workspace }),
        ...(options.team === undefined ? {} : { teamGroupId: options.team }),
        title: options.title?.trim() || options.prompt.trim().slice(0, 40),
        request: options.prompt,
        trigger,
        ...(missedRunPolicy === undefined ? {} : { missedRunPolicy }),
        ...(options.agent === undefined ? {} : { agentId: options.agent }),
        ...(options.session === undefined ? {} : { agentSessionId: options.session }),
        ...(sessionMode === undefined ? {} : { sessionMode }),
        ...(priority === undefined ? {} : { priority }),
        ...(risk === undefined ? {} : { risk }),
      }
      output(options, 'schedule.create', await client.createSchedule(input))
      return
    }
    if (args[0] === 'schedule' && args[1] === 'update' && args[2] !== undefined) {
      const trigger = parseScheduleTrigger(options)
      const missedRunPolicy = parseMissedPolicy(options.missedPolicy)
      const priority = parsePriority(options.priority)
      const risk = parseRisk(options.risk)
      const patch = {
        ...(options.topic === undefined ? {} : { topicId: options.topic }),
        ...(options.workspace === undefined ? {} : { workspaceId: options.workspace }),
        ...(options.team === undefined ? {} : { teamGroupId: options.team }),
        ...(options.title === undefined ? {} : { title: options.title }),
        ...(options.prompt === undefined ? {} : { request: options.prompt }),
        ...(trigger === undefined ? {} : { trigger }),
        ...(missedRunPolicy === undefined ? {} : { missedRunPolicy }),
        ...(options.agent === undefined ? {} : { agentId: options.agent }),
        ...(options.session === undefined ? {} : { agentSessionId: options.session }),
        ...(options.mode === undefined ? {} : { sessionMode: options.mode as 'new' | 'reuse' | 'resume' }),
        ...(priority === undefined ? {} : { priority }),
        ...(risk === undefined ? {} : { risk }),
      }
      if (Object.keys(patch).length === 0) throw new SheClientError('invalid_request', 'schedule update requires at least one field flag')
      output(options, 'schedule.update', await client.updateSchedule(args[2], patch))
      return
    }
    if (args[0] === 'schedule' && (args[1] === 'pause' || args[1] === 'resume' || args[1] === 'run-now') && args[2] !== undefined) {
      const value = args[1] === 'pause'
        ? await client.pauseSchedule(args[2])
        : args[1] === 'resume'
          ? await client.resumeSchedule(args[2])
          : await client.runScheduleNow(args[2])
      output(options, `schedule.${args[1]}`, value)
      return
    }
    if (args[0] === 'schedule' && args[1] === 'runs' && args[2] !== undefined) {
      const runs = await client.scheduleRuns(args[2])
      output(options, 'schedule.runs', options.json ? runs : printHumanScheduleRuns(runs))
      return
    }
    if (args[0] === 'proxy' && args[1] === 'credentials') {
      output(options, 'proxy.credentials', await client.modelCredentials())
      return
    }
    if (args[0] === 'proxy' && args[1] === 'status') {
      output(options, 'proxy.status', await client.modelProxyStatus())
      return
    }
    if (args[0] === 'proxy' && args[1] === 'list') {
      output(options, 'proxy.list', await client.modelProxyCapabilities())
      return
    }
    if (args[0] === 'proxy' && args[1] === 'issue') {
      if (options.sandbox === undefined || options.sandbox.trim() === '') throw new SheClientError('invalid_request', 'proxy issue requires --sandbox <name>')
      if (options.provider === undefined || options.provider.trim() === '') throw new SheClientError('invalid_request', 'proxy issue requires --provider <provider>')
      if (options.credentialId === undefined || options.credentialId.trim() === '') throw new SheClientError('invalid_request', 'proxy issue requires --credential-id <id>')
      if (options.upstream === undefined || options.upstream.trim() === '') throw new SheClientError('invalid_request', 'proxy issue requires --upstream <http(s)-url>')
      const issued = await client.issueModelProxyCapability({
        sandboxName: options.sandbox.trim(),
        provider: options.provider.trim(),
        credentialId: options.credentialId.trim(),
        upstreamBaseUrl: options.upstream.trim(),
        ...(options.ttl === undefined ? {} : { ttlMs: parseDuration(options.ttl) }),
        ...(options.models === undefined || options.models.trim() === ''
          ? {}
          : { allowedModels: options.models.split(',').map(value => value.trim()).filter(value => value !== '') }),
        ...(options.maxRequests === undefined ? {} : { maxRequests: parsePositiveInteger(options.maxRequests, '--max-requests') }),
        ...(options.maxRequestBytes === undefined ? {} : { maxRequestBytes: parsePositiveInteger(options.maxRequestBytes, '--max-request-bytes') }),
        ...(options.maxTotalTokens === undefined ? {} : { maxTotalTokens: parsePositiveInteger(options.maxTotalTokens, '--max-total-tokens') }),
        ...(options.maxEstimatedCostUsd === undefined ? {} : { maxEstimatedCostUsd: parsePositiveNumber(options.maxEstimatedCostUsd, '--max-estimated-cost-usd') }),
      })
      output(options, 'proxy.issue', issued)
      return
    }
    if (args[0] === 'proxy' && args[1] === 'rotate' && args[2] !== undefined) {
      output(options, 'proxy.rotate', await client.rotateModelProxyCapability(args[2]))
      return
    }
    if (args[0] === 'proxy' && args[1] === 'revoke' && args[2] !== undefined) {
      output(options, 'proxy.revoke', await client.revokeModelProxyCapability(args[2]))
      return
    }
    if (args[0] === 'task' && args[1] === 'submit') {
      if (options.prompt === undefined || options.prompt.trim() === '') {
        throw new SheClientError('invalid_request', 'task submit requires --prompt <text>')
      }
      if (options.topic === undefined && options.workspace === undefined) {
        throw new SheClientError('invalid_request', 'task submit requires --workspace <workspace-id> or --topic <topic-id>')
      }
      const sessionMode = options.mode === undefined
        ? (options.session === undefined ? 'new' : 'reuse')
        : options.mode
      if (sessionMode !== 'new' && sessionMode !== 'reuse' && sessionMode !== 'resume') {
        throw new SheClientError('invalid_request', `invalid session mode: ${sessionMode}`)
      }
      const result = await client.submitTask({
        request: options.prompt,
        ...(options.topic === undefined ? {} : { topicId: options.topic }),
        ...(options.workspace === undefined ? {} : { workspaceId: options.workspace }),
        ...(options.agent === undefined ? {} : { agentId: options.agent }),
        ...(options.session === undefined ? {} : { agentSessionId: options.session }),
        sessionMode,
      })
      output(options, 'task.submit', result)
      return
    }
    if (args[0] === 'task' && args[1] === 'list') {
      const limit = options.limit === undefined ? 100 : Number(options.limit)
      const offset = options.offset === undefined ? 0 : Number(options.offset)
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
        throw new SheClientError('invalid_request', 'task list --limit must be between 1 and 500')
      }
      if (!Number.isSafeInteger(offset) || offset < 0) {
        throw new SheClientError('invalid_request', 'task list --offset must be a non-negative integer')
      }
      const tasks = await client.tasks({
        ...(options.topic === undefined ? {} : { topicId: options.topic }),
        ...(options.workspace === undefined ? {} : { workspaceId: options.workspace }),
        ...(options.team === undefined ? {} : { teamGroupId: options.team }),
        limit,
        offset,
      })
      output(options, 'task.list', tasks)
      return
    }
    if (args[0] === 'task' && args[1] === 'get' && args[2] !== undefined) {
      output(options, 'task.get', await client.task(args[2]))
      return
    }
    if (args[0] === 'task' && args[1] === 'cancel' && args[2] !== undefined) {
      output(options, 'task.cancel', await client.cancelTask(args[2], { reason: options.text ?? 'CLI cancel' }))
      return
    }
    if (args[0] === 'task' && args[1] === 'retry' && args[2] !== undefined) {
      const sessionMode = options.mode ?? 'new'
      if (sessionMode !== 'new' && sessionMode !== 'reuse' && sessionMode !== 'resume') {
        throw new SheClientError('invalid_request', `invalid session mode: ${sessionMode}`)
      }
      output(options, 'task.retry', await client.retryTask(args[2], {
        ...(options.prompt === undefined ? {} : { request: options.prompt }),
        ...(options.agent === undefined ? {} : { agentId: options.agent }),
        ...(options.session === undefined ? {} : { agentSessionId: options.session }),
        sessionMode,
      }))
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
