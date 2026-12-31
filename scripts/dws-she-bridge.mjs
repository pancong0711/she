#!/usr/bin/env node
/**
 * dws-she-bridge — `dws dev connect --channel custom --agent-cmd` adapter.
 *
 * One DingTalk message becomes one SHE gateway turn:
 *
 *   dws (Stream) --agent-cmd--> this bridge --POST /v1/messages--> SHE task
 *                                                            (Codex sandbox)
 *   stdout <----------- final assistant text <--GET /v1/tasks/:id/wait---+
 *
 * The bridge uses a scoped connector token and the SHE control-plane Unix
 * socket. It never holds model keys or DingTalk credentials; dws keeps the
 * DingTalk Stream connection and passes the question as the last argument.
 *
 * Conversation identity:
 *   dws v1.0.74 custom channels pass only the question text to the agent
 *   command (no conversationId/msgId env or arg). When a future dws exposes
 *   `DWS_CONVERSATION_ID` / `DWS_SENDER_STAFF_ID`, this bridge uses them.
 *   Otherwise all chats share `SHE_DWS_CONVERSATION_KEY` (default
 *   `dws:<connectorId>`), which still preserves multi-turn context inside one
 *   SHE AgentSession. Use `--allowed-users` / `--allowed-groups` on dws to
 *   keep that shared conversation owner-only.
 *
 * Configuration is env-only so dws can launch a fixed `--agent-cmd`:
 *   SHE_CONTROL_SOCKET             control-plane Unix socket (default from SHE_HOME)
 *   SHE_CONNECTOR_TOKEN / SHE_CONNECTOR_TOKEN_FILE / SHE_TOKEN_FILE
 *   SHE_DWS_CONNECTOR_ID           registered connector id (default dingtalk-owner)
 *   SHE_DWS_ACTOR_ID               actor.id; must match connector ownerPlatformUserId
 *   SHE_DWS_CONVERSATION_KEY       fallback fixed conversation key
 *   SHE_DWS_TIMEOUT_MS             overall wait budget (default 1800000)
 *   SHE_DWS_WAIT_TIMEOUT_MS        per HTTP wait window (default 30000, max 120000)
 *   SHE_DWS_COMPACT_TIMEOUT_MS     `/compact` command HTTP timeout (default 240000, max 900000)
 *   SHE_DWS_MAX_REPLY_CHARS        reply truncation cap (default 16000)
 *   SHE_DWS_ALLOW_ANONYMOUS=1       allow running without a connector token (dev only)
 *   SHE_DWS_LOG_FILE               optional append-only debug log
 */

import { appendFile, readFile } from 'node:fs/promises'
import { existsSync, realpathSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const GATEWAY_PROTOCOL_VERSION = 'gateway.v1'
const DEFAULT_CONNECTOR_ID = 'dingtalk-owner'
const DEFAULT_WAIT_TIMEOUT_MS = 30_000
const MAX_WAIT_TIMEOUT_MS = 120_000
const DEFAULT_COMMAND_TIMEOUT_MS = 30_000
const DEFAULT_COMPACT_TIMEOUT_MS = 240_000
const MAX_COMPACT_TIMEOUT_MS = 900_000
const DEFAULT_TIMEOUT_MS = 1_800_000
const DEFAULT_MAX_REPLY_CHARS = 16_000

export class SheBridgeError extends Error {
  constructor(code, message, options = {}) {
    super(message)
    this.name = 'SheBridgeError'
    this.code = code
    this.status = options.status
    this.detail = options.detail
  }
}

function textEnv(env, key) {
  const value = env[key]
  return typeof value === 'string' ? value.trim() : ''
}

function positiveInt(value, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  const integer = Math.trunc(number)
  if (integer < min) return fallback
  return Math.min(max, integer)
}

function expandHome(value) {
  if (value === '~') return homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2))
  return value
}

function defaultSheHome(env) {
  const explicit = textEnv(env, 'SHE_HOME')
  if (explicit !== '') return resolve(expandHome(explicit))
  if (process.platform === 'win32') {
    const local = textEnv(env, 'LOCALAPPDATA') || join(homedir(), 'AppData', 'Local')
    return resolve(local, 'SHE')
  }
  const dataHome = textEnv(env, 'XDG_DATA_HOME') || join(homedir(), '.local', 'share')
  return resolve(dataHome, 'she')
}

function defaultConfigRoot(env, sheHome) {
  const explicit = textEnv(env, 'SHE_CONFIG_HOME')
  if (explicit !== '') return resolve(expandHome(explicit))
  const legacy = resolve(textEnv(env, 'XDG_CONFIG_HOME') || join(homedir(), '.config'), 'she')
  if (existsSync(legacy)) return legacy
  return join(sheHome, 'config')
}

export function resolveBridgeConfig(env = process.env) {
  const sheHome = defaultSheHome(env)
  const connectorId = textEnv(env, 'SHE_DWS_CONNECTOR_ID') || DEFAULT_CONNECTOR_ID
  const runtimeRoot = textEnv(env, 'SHE_RUNTIME_DIR')
    ? resolve(expandHome(textEnv(env, 'SHE_RUNTIME_DIR')))
    : textEnv(env, 'XDG_RUNTIME_DIR')
      ? join(resolve(expandHome(textEnv(env, 'XDG_RUNTIME_DIR'))), 'she')
      : join(sheHome, 'run')
  const socketPath = textEnv(env, 'SHE_CONTROL_SOCKET')
    ? resolve(expandHome(textEnv(env, 'SHE_CONTROL_SOCKET')))
    : join(runtimeRoot, 'control.sock')
  const configRoot = defaultConfigRoot(env, sheHome)
  const safeConnectorId = connectorId.replace(/[^A-Za-z0-9._-]/g, '_')
  const defaultTokenFile = join(configRoot, 'connector-tokens', `${safeConnectorId}.token`)
  const tokenFile = textEnv(env, 'SHE_CONNECTOR_TOKEN_FILE')
    || textEnv(env, 'SHE_TOKEN_FILE')
    || defaultTokenFile
  const hasExplicitTokenFile = textEnv(env, 'SHE_CONNECTOR_TOKEN_FILE') !== ''
    || textEnv(env, 'SHE_TOKEN_FILE') !== ''
  return {
    sheHome,
    configRoot,
    socketPath,
    connectorId,
    actorId: textEnv(env, 'SHE_DWS_ACTOR_ID') || connectorId,
    inlineToken: textEnv(env, 'SHE_CONNECTOR_TOKEN'),
    tokenFile,
    defaultTokenFile,
    hasExplicitTokenFile,
    allowAnonymous: textEnv(env, 'SHE_DWS_ALLOW_ANONYMOUS') === '1',
    configuredConversationKey: textEnv(env, 'SHE_DWS_CONVERSATION_KEY'),
    timeoutMs: positiveInt(textEnv(env, 'SHE_DWS_TIMEOUT_MS'), DEFAULT_TIMEOUT_MS, { min: 1_000 }),
    waitTimeoutMs: positiveInt(textEnv(env, 'SHE_DWS_WAIT_TIMEOUT_MS'), DEFAULT_WAIT_TIMEOUT_MS, {
      min: 1_000,
      max: MAX_WAIT_TIMEOUT_MS,
    }),
    compactTimeoutMs: positiveInt(textEnv(env, 'SHE_DWS_COMPACT_TIMEOUT_MS'), DEFAULT_COMPACT_TIMEOUT_MS, {
      min: 5_000,
      max: MAX_COMPACT_TIMEOUT_MS,
    }),
    maxReplyChars: positiveInt(textEnv(env, 'SHE_DWS_MAX_REPLY_CHARS'), DEFAULT_MAX_REPLY_CHARS, { min: 256 }),
    logFile: textEnv(env, 'SHE_DWS_LOG_FILE'),
  }
}

/** Resolve the inbound DingTalk context exposed by dws (when available). */
export function resolveDingTalkContext(env = process.env) {
  const conversationId = textEnv(env, 'DWS_CONVERSATION_ID')
    || textEnv(env, 'DWS_OPEN_CONVERSATION_ID')
    || textEnv(env, 'DWS_CHAT_ID')
  const senderId = textEnv(env, 'DWS_SENDER_STAFF_ID')
  const conversationType = textEnv(env, 'DWS_CONVERSATION_TYPE')
  const messageId = textEnv(env, 'DWS_MESSAGE_ID')
  return {
    ...(conversationId === '' ? {} : { conversationId }),
    ...(senderId === '' ? {} : { senderId }),
    ...(conversationType === '' ? {} : { conversationType }),
    ...(messageId === '' ? {} : { messageId }),
  }
}

async function readTokenFile(path) {
  try {
    const token = (await readFile(path, 'utf8')).trim()
    return token === '' ? undefined : token
  } catch (error) {
    if (error && typeof error === 'object' && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return undefined
    throw error
  }
}

async function resolveToken(config, env) {
  if (config.inlineToken !== '') return config.inlineToken
  const token = await readTokenFile(config.tokenFile)
  if (token !== undefined) return token
  if (config.allowAnonymous) return undefined
  if (!config.hasExplicitTokenFile) {
    throw new SheBridgeError(
      'config',
      `SHE connector token not found (${config.defaultTokenFile}); mint a scoped connector token or set SHE_CONNECTOR_TOKEN_FILE`,
    )
  }
  throw new SheBridgeError('config', `SHE connector token file is empty or missing: ${config.tokenFile}`)
}

function bridgeRequest(config, token, method, path, body, timeoutMs) {
  return new Promise((resolvePromise, rejectPromise) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8')
    const headers = { accept: 'application/json' }
    if (payload !== undefined) {
      headers['content-type'] = 'application/json'
      headers['content-length'] = String(payload.byteLength)
    }
    if (token !== undefined && token !== '') headers.authorization = `Bearer ${token}`
    const req = httpRequest({
      socketPath: config.socketPath,
      path,
      method,
      headers,
      timeout: timeoutMs,
    }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(Buffer.from(chunk)))
      response.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        let parsed
        try {
          parsed = raw === '' ? undefined : JSON.parse(raw)
        } catch {
          rejectPromise(new SheBridgeError('invalid_response', `SHE returned non-JSON (${String(response.statusCode ?? '?')})`, {
            status: response.statusCode,
            detail: raw.slice(0, 300),
          }))
          return
        }
        if (response.statusCode === undefined || response.statusCode < 200 || response.statusCode >= 300 || parsed?.ok === false) {
          const error = parsed && typeof parsed === 'object' && parsed.error && typeof parsed.error === 'object'
            ? parsed.error
            : undefined
          rejectPromise(new SheBridgeError(error?.code ?? 'unavailable', error?.message ?? `SHE HTTP ${String(response.statusCode ?? '?')}`, {
            status: response.statusCode,
          }))
          return
        }
        if (parsed && typeof parsed === 'object' && 'value' in parsed) resolvePromise(parsed.value)
        else resolvePromise(parsed)
      })
    })
    req.on('timeout', () => {
      req.destroy(new SheBridgeError('timeout', `SHE request timed out after ${String(timeoutMs)}ms`))
    })
    req.on('error', error => {
      if (error instanceof SheBridgeError) rejectPromise(error)
      else rejectPromise(new SheBridgeError('transport_error', `cannot reach SHE control plane at ${config.socketPath}: ${error.message}`))
    })
    if (payload !== undefined) req.write(payload)
    req.end()
  })
}

function logLine(config, line) {
  if (config.logFile === '') return
  const entry = `${new Date().toISOString()} ${line}\n`
  void appendFile(config.logFile, entry, { encoding: 'utf8', mode: 0o600 }).catch(() => undefined)
}

function renderCardBlock(block) {
  if (block === null || typeof block !== 'object') return ''
  switch (block.type) {
    case 'text':
      return typeof block.text === 'string' ? block.text.trim() : ''
    case 'fields': {
      if (!Array.isArray(block.fields)) return ''
      return block.fields
        .filter(field => field !== null && typeof field === 'object')
        .map(field => {
          const label = typeof field.label === 'string' ? field.label.trim() : ''
          const value = typeof field.value === 'string' ? field.value.trim() : ''
          if (label === '') return value
          if (value === '') return label
          return `${label}: ${value}`
        })
        .filter(Boolean)
        .join('\n')
    }
    case 'list': {
      if (!Array.isArray(block.items)) return ''
      return block.items
        .filter(item => item !== null && typeof item === 'object')
        .map(item => {
          const primary = typeof item.primary === 'string' ? item.primary.trim() : ''
          const secondary = typeof item.secondary === 'string' ? item.secondary.trim() : ''
          if (primary === '' && secondary === '') return ''
          if (primary === '') return `- ${secondary}`
          if (secondary === '') return `- ${primary}`
          return `- ${primary}\n  ${secondary.replace(/\n/g, '\n  ')}`
        })
        .filter(Boolean)
        .join('\n')
    }
    case 'divider':
      return '---'
    default:
      return typeof block.text === 'string' ? block.text.trim() : ''
  }
}

/** Flatten a semantic card into readable plain text for text-only channels. */
function renderCardToText(card) {
  const sections = []
  if (typeof card.title === 'string' && card.title.trim() !== '') sections.push(card.title.trim())
  if (typeof card.subtitle === 'string' && card.subtitle.trim() !== '') sections.push(card.subtitle.trim())
  if (Array.isArray(card.blocks)) {
    for (const block of card.blocks) {
      const rendered = renderCardBlock(block)
      if (rendered !== '') sections.push(rendered)
    }
  }
  if (sections.length === 0 && Array.isArray(card.actions)) {
    const labels = card.actions
      .filter(action => action !== null && typeof action === 'object' && typeof action.label === 'string' && action.label.trim() !== '')
      .map(action => action.label.trim())
    if (labels.length > 0) sections.push(`可选操作：${labels.join(' / ')}`)
  }
  return sections.join('\n\n').trim()
}

function renderIntentsToText(intents) {
  if (!Array.isArray(intents)) return ''
  const blocks = []
  for (const intent of intents) {
    if (intent === null || typeof intent !== 'object') continue
    switch (intent.kind) {
      case 'text':
        if (typeof intent.text === 'string' && intent.text.trim() !== '') blocks.push(intent.text.trim())
        break
      case 'card': {
        const rendered = renderCardToText(intent)
        if (rendered !== '') blocks.push(rendered)
        break
      }
      case 'status': {
        const label = typeof intent.label === 'string' && intent.label.trim() !== '' ? intent.label.trim() : String(intent.status ?? '')
        const detail = typeof intent.detail === 'string' && intent.detail.trim() !== '' ? `\n${intent.detail.trim()}` : ''
        if (label !== '' || detail !== '') blocks.push(`${label}${detail}`.trim())
        break
      }
      case 'progress': {
        const label = typeof intent.label === 'string' && intent.label.trim() !== '' ? intent.label.trim() : String(intent.stage ?? '')
        const detail = typeof intent.detail === 'string' && intent.detail.trim() !== '' ? `\n${intent.detail.trim()}` : ''
        if (label !== '' || detail !== '') blocks.push(`[${label || 'progress'}]${detail}`)
        break
      }
      case 'approval':
        blocks.push(`审批请求：${typeof intent.title === 'string' ? intent.title : ''}${typeof intent.body === 'string' && intent.body.trim() !== '' ? `\n${intent.body.trim()}` : ''}`.trim())
        break
      case 'form':
        blocks.push(`交互表单：${typeof intent.title === 'string' ? intent.title : ''}（请在 SHE 工作台填写）`)
        break
      case 'file':
        blocks.push(`文件：${typeof intent.artifact?.fileName === 'string' ? intent.artifact.fileName : ''}`)
        break
      default:
        if (typeof intent.text === 'string' && intent.text.trim() !== '') blocks.push(intent.text.trim())
        break
    }
  }
  return blocks.join('\n\n').trim()
}

function truncateReply(text, maxChars) {
  const characters = Array.from(text)
  if (characters.length <= maxChars) return text
  return `${characters.slice(0, maxChars).join('')}…（内容过长已截断）`
}

function errorMessageOf(task) {
  if (task && typeof task.error === 'object' && task.error !== null && typeof task.error.message === 'string') {
    return task.error.message.trim()
  }
  return ''
}

export function formatTerminalResult(result, { maxReplyChars = DEFAULT_MAX_REPLY_CHARS } = {}) {
  const task = result?.task && typeof result.task === 'object' ? result.task : {}
  const taskId = typeof task.taskId === 'string' ? task.taskId : ''
  const status = typeof task.status === 'string' ? task.status : 'unknown'
  const reply = typeof result?.replyText === 'string' ? result.replyText.trim() : ''
  if (reply !== '') {
    const truncatedLocally = Array.from(reply).length > maxReplyChars
    const text = truncateReply(reply, maxReplyChars)
    if (result?.replyTruncated === true || truncatedLocally) {
      return `${text}${taskId === '' ? '' : `\n\n（完整结果见 SHE taskId: ${taskId}）`}`
    }
    return text
  }
  const error = errorMessageOf(task)
  const taskRef = taskId === '' ? '' : `（taskId: ${taskId}）`
  if (status === 'succeeded') {
    const resultPath = typeof task.resultPath === 'string' && task.resultPath.trim() !== ''
      ? `，产物路径：${task.resultPath.trim()}`
      : ''
    return `任务已完成${taskRef}${resultPath}`
  }
  if (status === 'failed') return `任务执行失败${error === '' ? '' : `：${error}`}${taskRef}`
  if (status === 'needs_attention') {
    return `任务等待补充信息或审批${error === '' ? '' : `：${error}`}${taskRef}，请到 SHE 工作台处理`
  }
  if (status === 'cancelled') return `任务已取消${error === '' ? '' : `：${error}`}${taskRef}`
  if (status === 'interrupted') return `任务已中断${error === '' ? '' : `：${error}`}${taskRef}`
  return `任务状态：${status}${error === '' ? '' : `（${error}）`}${taskRef}`
}

async function waitForTaskResult(config, token, taskId, deadline) {
  for (;;) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      return {
        taskId,
        timedOutBudget: true,
        message: `任务仍在执行（taskId: ${taskId}）。可稍后发送 /status ${taskId} 查看进度。`,
      }
    }
    const waitTimeoutMs = Math.min(config.waitTimeoutMs, remaining)
    const result = await bridgeRequest(
      config,
      token,
      'GET',
      `/v1/tasks/${encodeURIComponent(taskId)}/wait?timeoutMs=${String(waitTimeoutMs)}`,
      undefined,
      waitTimeoutMs + 5_000,
    )
    if (result?.terminal === true) return { taskId, result }
    if (Date.now() >= deadline) {
      return {
        taskId,
        timedOutBudget: true,
        message: `任务仍在执行（taskId: ${taskId}）。可稍后发送 /status ${taskId} 查看进度。`,
      }
    }
  }
}

function baseEnvelope(config, context, prompt) {
  return {
    requestId: `dws-${String(Date.now())}-${randomUUID()}`,
    connectorId: config.connectorId,
    actor: { id: context.actorId, kind: 'user' },
    conversation: { id: context.conversationKey, kind: context.conversationKind },
    ...(context.messageId === undefined ? {} : { idempotencyKey: `dws:${context.messageId}` }),
  }
}

/**
 * Run one bridge turn. Returns the plain-text reply for stdout.
 * `argv` follows the dws contract: the question is the final argument.
 */
export async function runBridge({ env = process.env, argv = process.argv.slice(2), stdinText = '' } = {}) {
  const config = resolveBridgeConfig(env)
  const context = resolveDingTalkContext(env)
  const token = await resolveToken(config, env)
  const conversationKey = context.conversationId !== undefined
    ? context.conversationId
    : (config.configuredConversationKey || `dws:${config.connectorId}`)
  const conversationKind = context.conversationType === '2'
    || (context.conversationType ?? '').toLowerCase().includes('group')
    ? 'group'
    : 'dm'
  let prompt = argv.length > 0 ? String(argv[argv.length - 1]) : stdinText
  prompt = prompt.trim()
  if (prompt === '') return '收到空消息，未提交 SHE 任务。'
  if (context.conversationId === undefined) {
    logLine(config, `no DWS_CONVERSATION_ID; using shared conversationKey=${conversationKey}`)
  }
  const identity = {
    ...context,
    actorId: context.senderId !== undefined ? context.senderId : config.actorId,
    conversationKey,
    conversationKind,
  }
  const deadline = Date.now() + config.timeoutMs

  if (prompt.startsWith('/')) {
    // `/compact` synchronously summarizes the current session and archives the
    // summary before resetting, so it needs a longer HTTP window than other
    // commands. The SHE side keeps its own 180s summary-generation timeout.
    const isCompact = prompt === '/compact' || prompt.startsWith('/compact ')
    const commandTimeoutMs = isCompact ? config.compactTimeoutMs : DEFAULT_COMMAND_TIMEOUT_MS
    const response = await bridgeRequest(
      config,
      token,
      'POST',
      '/v1/commands',
      {
        protocolVersion: GATEWAY_PROTOCOL_VERSION,
        command: { kind: 'command', rawCommand: prompt, ...baseEnvelope(config, identity, prompt) },
      },
      commandTimeoutMs,
    )
    const rendered = renderIntentsToText(response?.commandResult?.renderIntents)
    if (typeof response?.taskId === 'string' && response.taskId !== '') {
      const waited = await waitForTaskResult(config, token, response.taskId, deadline)
      if (waited.timedOutBudget === true) return waited.message
      return formatTerminalResult(waited.result, { maxReplyChars: config.maxReplyChars })
    }
    if (rendered !== '') return rendered
    if (response?.accepted === false) return `SHE 未接受该命令：${prompt}`
    return `已处理命令 ${prompt}${response?.requestId ? `（requestId: ${response.requestId}）` : ''}。`
  }

  const response = await bridgeRequest(
    config,
    token,
    'POST',
    '/v1/messages',
    {
      protocolVersion: GATEWAY_PROTOCOL_VERSION,
      message: { kind: 'message', text: prompt, ...baseEnvelope(config, identity, prompt) },
    },
    30_000,
  )
  if (response?.accepted !== true || typeof response?.taskId !== 'string' || response.taskId === '') {
    throw new SheBridgeError('invalid_response', 'SHE did not accept the message as a Task')
  }
  const waited = await waitForTaskResult(config, token, response.taskId, deadline)
  if (waited.timedOutBudget === true) return waited.message
  return formatTerminalResult(waited.result, { maxReplyChars: config.maxReplyChars })
}

async function readStdinIfPiped() {
  if (process.stdin.isTTY) return ''
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks).toString('utf8')
}

async function main() {
  const argv = process.argv.slice(2)
  const stdinText = argv.length === 0 ? await readStdinIfPiped() : ''
  try {
    const reply = await runBridge({ env: process.env, argv, stdinText })
    const text = String(reply ?? '').trim()
    process.stdout.write(`${text === '' ? '（SHE 无文本回复）' : text}\n`)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    const code = error instanceof SheBridgeError ? error.code : (error && typeof error === 'object' && typeof error.code === 'string' ? error.code : 'internal')
    const config = resolveBridgeConfig(process.env)
    logLine(config, `ERROR ${code}: ${detail}`)
    process.stderr.write(`[dws-she-bridge] ${detail}\n`)
    // Print a concise, safe message to stdout and exit 0 so dws forwards it
    // verbatim instead of replacing it with a generic "custom 调用失败".
    const friendly = code === 'config'
      ? `SHE 桥接配置错误：${detail}`
      : code === 'transport_error' || code === 'timeout'
        ? 'SHE 控制面暂时不可用，请稍后重试。'
        : `SHE 调用失败：${detail}`
    process.stdout.write(`${friendly}\n`)
  }
}

const invokedDirectly = (() => {
  if (process.argv[1] === undefined) return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()

if (invokedDirectly) await main()
