/** Default SHE command semantics exposed through gateway.v1. */

import { randomUUID } from 'node:crypto'
import type { Clock, EventStore, Task, TaskRepository } from '@she/core'
import type {
  CardAction,
  CardBlock,
  CardRenderIntent,
  FormField,
  FormRenderIntent,
  GatewayCommandInvocation,
  GatewayCommandResult,
  GatewayInteractionResponse,
  GatewayInteractionResult,
  GatewayMessageEvent,
  GatewayMessageResult,
  GatewaySnapshot,
  GatewayTaskSnapshot,
  RenderIntent,
  RuntimeActivityView,
  SheError,
  AgentModelOptionView,
  AgentModelRef,
  AgentModelCatalogView,
  AnyApprovalView,
  CommunicationMessageDetailView,
  CommunicationMessageView,
  GroupBackupJobView,
  GroupBackupPreviewView,
  StartGroupBackupRequest,
} from '@she/protocol'
import { GATEWAY_PROTOCOL_VERSION, sheError } from '@she/protocol'
import { HELP_SECTIONS, parseSheCommand, parseSingleTaskReference, taskErrorOf, taskLabel, taskSnapshotOf, textRender } from './command-format.js'

export { parseSheCommand } from './command-format.js'
import { TaskService, TaskServiceError, TopicManagementError } from '@she/control'
import type { ControlPlaneHandlers } from './server.js'
import type { ControlPlaneAuthContext } from './routes/types.js'
import type { GatewayAccessContext } from './gateway-principal-resolver.js'
import {
  parseCompactCommandArgs,
  type CompactCommandOptions,
  type CompactionRoute,
  type ContextCompactionOutcome,
} from './context-compaction-service.js'

export interface GatewayMessageRoute {
  readonly agentId?: string
  readonly agentSessionId?: string
  /** Active ConversationRoute hard scope for Topic-free sessions. */
  readonly topicId?: string
  readonly workspaceId?: string
  /** Connector-level default preset for newly-created sessions. */
  readonly agentPreset?: string
  readonly workspaceKey?: string
  readonly routeId?: string
  /** Principal-scoped Topic/conversation key. Absent means the platform id. */
  readonly conversationKey?: string
  /** Group-shared user route: all members share one conversation/session. */
  readonly groupShared?: boolean
  /** Resolved owner/user principal for command and message authorization. */
  readonly access?: GatewayAccessContext
}

export interface GatewayMessageSubmission {
  readonly taskId: string
  readonly topicId?: string
  readonly agentSessionId?: string
  /** Principal-scoped conversation key persisted as the task origin. */
  readonly conversationKey?: string
}

/** Outcome returned by the unified task cancellation service. */
export interface GatewayCancelTaskResult {
  readonly task: GatewayTaskSnapshot
  readonly affectedTaskIds?: readonly string[]
  readonly alreadyTerminal?: boolean
}

export interface GatewayModelCatalog {
  readonly agentId?: string
  readonly agentDisplayName?: string
  readonly agentAlias?: string
  readonly current?: AgentModelRef
  readonly models: readonly AgentModelOptionView[]
  readonly supportsLiveSwitch: boolean
}

export interface GatewayModelSelectionResult {
  readonly live: boolean
  readonly model: AgentModelRef
  readonly sessionId?: string
}

export interface GatewayTeamAgentMemberView {
  readonly agentId: string
  /** Optional owner-managed short alias usable in place of the long agent id. */
  readonly alias?: string
  readonly displayName: string
  readonly role?: string
  readonly enabled: boolean
  readonly model?: AgentModelRef
}

export interface GatewayTeamAgentGroupView {
  readonly groupId: string
  readonly name: string
  readonly topicId?: string
  readonly members: readonly GatewayTeamAgentMemberView[]
}

export interface GatewayAgentSessionView {
  readonly sessionId: string
  readonly topicId?: string
  readonly workspaceId?: string
  readonly agentId: string
  readonly state: string
  /** Fixed composition preset captured when the session was created. */
  readonly agentPreset?: string
  readonly updatedAt: number
  readonly preferred: boolean
}

export interface GatewayAgentSessionList {
  readonly topicId?: string
  readonly workspaceId?: string
  readonly agentId?: string
  readonly preferredSessionId?: string
  readonly sessions: readonly GatewayAgentSessionView[]
}

export interface GatewayAgentSessionCommands {
  list(command: GatewayCommandInvocation): Promise<GatewayAgentSessionList>
  create(command: GatewayCommandInvocation): Promise<GatewayAgentSessionView>
  use(command: GatewayCommandInvocation, sessionId: string): Promise<GatewayAgentSessionView>
  resume(command: GatewayCommandInvocation, sessionId: string): Promise<GatewayAgentSessionView>
}

export interface GatewayAgentTargetView {
  readonly agentId: string
  readonly alias?: string
  readonly displayName: string
  readonly canCoordinate: boolean
}

export interface GatewayAgentModeView {
  readonly connectorId?: string
  readonly agentId?: string
  readonly sessionId?: string
  /** Mode fixed on the active session at creation time. */
  readonly sessionPreset?: string
  /** Connector-level default for new sessions. */
  readonly connectorPreset?: string
  /** Agent-level default for new sessions. */
  readonly agentPreset?: string
}

/** `/compact` context compaction backed by the AgentSession/EventStore history. */
export interface GatewayContextCompactionCommands {
  compact(
    command: GatewayCommandInvocation,
    route: CompactionRoute,
    options: CompactCommandOptions,
  ): Promise<ContextCompactionOutcome>
  isCompacting(route: CompactionRoute, command?: { readonly connectorId?: string; readonly conversation: { readonly id: string } }): boolean
  cancel(
    route: CompactionRoute,
    reason?: string,
    command?: { readonly connectorId?: string; readonly conversation: { readonly id: string } },
  ): boolean
}

export interface GatewayAgentModeCommands {
  show(command: GatewayCommandInvocation): Promise<GatewayAgentModeView>
  /** Set or clear (`null`) the Connector default for future new sessions. */
  setConnectorPreset(
    command: GatewayCommandInvocation,
    preset: 'standard' | 'minimal' | null,
  ): Promise<GatewayAgentModeView>
}

export interface GatewayTopicTagView {
  /** Conversation's optional Topic label. Undefined means no user-visible label. */
  readonly topicId?: string
  readonly title?: string
  readonly status?: string
  /** Optional topic metadata (`Topic.tags`), distinct from the conversation label. */
  readonly tags?: readonly string[]
}

export interface GatewayTopicTagCreateInput {
  readonly title: string
  readonly tags?: readonly string[]
}

/** Optional Topic label management for the active gateway conversation. */
export interface GatewayTopicTagCommands {
  show(command: GatewayCommandInvocation): Promise<GatewayTopicTagView>
  set(command: GatewayCommandInvocation, topicId: string): Promise<GatewayTopicTagView>
  clear(command: GatewayCommandInvocation): Promise<GatewayTopicTagView>
  list?(command: GatewayCommandInvocation, query?: string): Promise<readonly GatewayTopicTagView[]>
  /** Resolve a user-supplied Topic ID or exact title. */
  resolve?(command: GatewayCommandInvocation, ref: string): Promise<GatewayTopicTagView>
  /** Create a Topic and bind it as the current conversation label. */
  create?(command: GatewayCommandInvocation, input: GatewayTopicTagCreateInput): Promise<GatewayTopicTagView>
  /** Rename a Topic by ID, title, or `current` (the conversation label). */
  rename?(command: GatewayCommandInvocation, ref: string, title: string): Promise<GatewayTopicTagView>
  /** Archive/restore a Topic by ID, title, or `current`. */
  archive?(command: GatewayCommandInvocation, ref: string): Promise<GatewayTopicTagView>
  restore?(command: GatewayCommandInvocation, ref: string): Promise<GatewayTopicTagView>
}

export interface GatewayAgentAliasView {
  readonly agentId: string
  readonly alias?: string
  readonly displayName: string
  readonly enabled: boolean
}

/** Owner-managed short names for long Agent IDs. */
export interface GatewayAgentAliasCommands {
  list(command: GatewayCommandInvocation): Promise<readonly GatewayAgentAliasView[]>
  /** Resolve an alias to its canonical Agent ID; unknown references are returned as-is. */
  resolve(command: GatewayCommandInvocation, reference: string): Promise<string>
  set(command: GatewayCommandInvocation, agentId: string, alias: string): Promise<GatewayAgentAliasView>
  remove(command: GatewayCommandInvocation, reference: string): Promise<GatewayAgentAliasView | undefined>
}

/** Owner-only gateway target selection. Users never receive this capability. */
export interface GatewayAgentRouteCommands {
  list(command: GatewayCommandInvocation): Promise<readonly GatewayAgentTargetView[]>
  select(command: GatewayCommandInvocation, agentId: string): Promise<{ readonly agentId: string; readonly routeId: string }>
}

export interface GatewayMailboxListResult {
  readonly agentId: string
  readonly displayName?: string
  readonly messages: readonly CommunicationMessageView[]
}

/** Owner-only inspection of the currently selected Agent's durable mailbox. */
export interface GatewayMailboxCommands {
  list(
    command: GatewayCommandInvocation,
    input: { readonly direction: 'inbox' | 'sent' | 'all'; readonly limit: number },
  ): Promise<GatewayMailboxListResult>
  get(command: GatewayCommandInvocation, messageId: string): Promise<CommunicationMessageDetailView | undefined>
}

export interface SheCommandServiceDeps {
  readonly commands: TaskService
  readonly tasks: TaskRepository
  readonly events: EventStore
  readonly clock: Clock
  /** Active host turns/waits for `/status` diagnostics. */
  readonly runtimeActivity?: () => Promise<RuntimeActivityView> | RuntimeActivityView
  /** Resolve a secretary target from the connector message. */
  readonly resolveMessageRoute?: (message: GatewayMessageEvent) => Promise<GatewayMessageRoute> | GatewayMessageRoute
  /** Resolve the same connector binding for write commands such as `/submit`. */
  readonly resolveCommandRoute?: (command: GatewayCommandInvocation) => Promise<GatewayMessageRoute> | GatewayMessageRoute
  /**
   * Preferred message submitter. It can reuse the task submission service so a
   * conversation keeps the same secretary AgentSession across turns.
   */
  readonly submitMessage?: (
    message: GatewayMessageEvent,
    route: GatewayMessageRoute,
    auth?: ControlPlaneAuthContext,
  ) => Promise<GatewayMessageSubmission>
  /** Preferred submitter for /submit so commands and ordinary messages share session selection. */
  readonly submitCommand?: (
    command: GatewayCommandInvocation,
    route: GatewayMessageRoute,
    request: string,
    auth?: ControlPlaneAuthContext,
  ) => Promise<GatewayMessageSubmission>
  /**
   * Unified cancellation lifecycle used by `/cancel` and `/stop`. Production
   * must provide this; when omitted (unit-test legacy wiring) the service
   * falls back to the TaskService status transition only.
   */
  readonly cancelTaskLifecycle?: (
    taskId: string,
    input: { readonly reason?: string; readonly cancelChildren?: boolean },
  ) => Promise<GatewayCancelTaskResult>
  readonly resolveModelCatalog?: (command: GatewayCommandInvocation) => Promise<GatewayModelCatalog | undefined>
  readonly selectModel?: (command: GatewayCommandInvocation, model: AgentModelRef) => Promise<GatewayModelSelectionResult | undefined>
  /** Resolve a model catalog for another Group Agent. */
  readonly resolveAgentModelCatalog?: (
    command: GatewayCommandInvocation,
    agentId: string,
  ) => Promise<AgentModelCatalogView | undefined>
  /** Set the default model for another Group Agent with owner authorization. */
  readonly selectAgentModel?: (
    command: GatewayCommandInvocation,
    agentId: string,
    model: AgentModelRef,
  ) => Promise<AgentModelCatalogView | undefined>
  /** Switch the active Agent for this gateway conversation. */
  readonly switchConversationAgent?: (
    command: GatewayCommandInvocation,
    input: { readonly agentId: string; readonly newSession: boolean },
  ) => Promise<{ readonly agentId: string; readonly topicId?: string; readonly sessionId?: string }>
  /** Persist the resolved Agent/Topic after a write command creates a task. */
  readonly rememberCommandTask?: (
    command: GatewayCommandInvocation,
    result: {
      readonly taskId: string
      readonly topicId?: string
      readonly agentId?: string
      readonly workspaceId?: string
      readonly agentSessionId?: string
    },
  ) => Promise<void>
  /** TeamGroups for the connector-bound Agent, used by /agent and /model agent listings. */
  readonly resolveTeamAgentGroups?: (command: GatewayCommandInvocation) => Promise<readonly GatewayTeamAgentGroupView[] | undefined>
  /** Session list/create/select/resume operations for the current connector conversation. */
  readonly agentSessions?: GatewayAgentSessionCommands
  /** `/compact` summarize/archive/reset/handover flow. */
  readonly contextCompaction?: GatewayContextCompactionCommands
  /** Read/update the dsh Agent composition mode for this conversation. */
  readonly agentModes?: GatewayAgentModeCommands
  /** Optional Topic label commands; labels never affect execution or permissions. */
  readonly topicTags?: GatewayTopicTagCommands
  /** Owner-only /connect target selection. */
  readonly agentRoutes?: GatewayAgentRouteCommands
  /** Owner-only Agent alias listing/resolution for /agent alias and command inputs. */
  readonly agentAliases?: GatewayAgentAliasCommands
  /** Owner-only mailbox inspection for the currently selected Agent. */
  readonly mailbox?: GatewayMailboxCommands
  readonly groupBackup?: GroupBackupCommandHandlers
  /** Owner/local-only companion update bridge (App Shell + Core). */
  readonly systemUpdate?: GatewaySystemUpdateCommands
  /** Text-command fallback for approvals in connectors without rich cards. */
  readonly approvals?: GatewayApprovalCommands
}

export interface GatewayApprovalCommands {
  list(
    command: GatewayCommandInvocation,
    access?: GatewayAccessContext,
  ): Promise<readonly AnyApprovalView[]>
  resolve(
    command: GatewayCommandInvocation,
    approvalId: string,
    decision: 'approve' | 'reject',
    access?: GatewayAccessContext,
  ): Promise<AnyApprovalView>
}

export interface GroupBackupCommandHandlers {
  preview(groupId: string, actor: { readonly kind: 'user' | 'agent'; readonly id: string; readonly channel: 'feishu' | 'dingtalk' | 'api' | 'pwa' | 'cli' | 'agent' }): Promise<GroupBackupPreviewView>
  start(groupId: string, input: StartGroupBackupRequest, actor: { readonly kind: 'user' | 'agent'; readonly id: string; readonly channel: 'feishu' | 'dingtalk' | 'api' | 'pwa' | 'cli' | 'agent' }): Promise<GroupBackupJobView>
  list(groupId: string): Promise<readonly GroupBackupJobView[]>
  get(groupId: string, jobId: string): Promise<GroupBackupJobView | undefined>
}

export interface GatewaySystemUpdateItem {
  readonly current?: string | null
  readonly available?: string | null
  readonly needsUpdate: boolean
  readonly error?: string
}

export interface GatewaySystemUpdateJob {
  readonly id: string
  readonly status: string
  readonly exitCode?: number | null
  readonly detail?: string
}

export interface GatewaySystemUpdateStatus {
  readonly channel?: string
  readonly app: GatewaySystemUpdateItem
  readonly core: GatewaySystemUpdateItem
  readonly job?: GatewaySystemUpdateJob
}

export interface GatewaySystemUpdateStartResult {
  readonly jobId: string
  readonly channel?: string
  readonly component?: string
  readonly status?: string
}

/** Owner/local-only update bridge to the companion App Shell process. */
export interface GatewaySystemUpdateCommands {
  status(
    command: GatewayCommandInvocation,
    input?: { readonly channel?: 'stable' | 'dev' },
  ): Promise<GatewaySystemUpdateStatus>
  apply(
    command: GatewayCommandInvocation,
    input: { readonly component: 'all' | 'core' | 'app'; readonly channel?: 'stable' | 'dev' },
  ): Promise<GatewaySystemUpdateStartResult>
}

/**
 * Minimal command layer for the first gateway contract.
 *
 * Primary commands are direct slash commands (`/help`, `/list`, `/status`,
 * `/submit`, `/cancel`, `/model`, `/session`, `/update`, ...). Legacy
 * `/she <command>` input is still parsed for backwards compatibility.
 *
 * Richer command semantics and card UX will be layered on this service without
 * changing the gateway transport.
 */
const HELP_CATEGORY_ALIASES: Readonly<Record<string, string>> = {
  task: 'tasks',
  tasks: 'tasks',
  submit: 'tasks',
  list: 'tasks',
  status: 'tasks',
  cancel: 'tasks',
  stop: 'tasks',
  agent: 'agents',
  agents: 'agents',
  mailbox: 'mailbox',
  mail: 'mailbox',
  model: 'models',
  models: 'models',
  session: 'sessions',
  sessions: 'sessions',
  tag: 'tags',
  tags: 'tags',
  topic: 'tags',
  topics: 'tags',
  mode: 'modes',
  modes: 'modes',
  'agent-mode': 'modes',
  agentmode: 'modes',
  routing: 'routing',
  route: 'routing',
  connect: 'routing',
  'owner-routing': 'routing',
  update: 'updates',
  updates: 'updates',
  system: 'updates',
  'system-updates': 'updates',
  backup: 'backup',
  team: 'backup',
  'team-backup': 'backup',
  approval: 'approvals',
  approvals: 'approvals',
  approve: 'approvals',
  reject: 'approvals',
  grant: 'approvals',
  grants: 'approvals',
  general: 'general',
  help: 'general',
}

/**
 * `/xx help` is treated as an alias for `/help xx` so every command exposes
 * exactly one canonical help card regardless of which spelling the owner uses.
 */
function helpCategoryForCommandHelp(args: string): string | undefined {
  const tokens = args.trim().split(/\s+/).filter(token => token !== '')
  // Only accept the exact `/xx help` form. Do not treat arbitrary trailing
  // words (for example `/submit please help`) as a help request.
  if (tokens.length !== 2) return undefined
  const flag = tokens[1]!.toLowerCase()
  if (flag !== 'help' && flag !== '--help' && flag !== '-h') return undefined
  const command = tokens[0]!.replace(/^\/+/, '').toLowerCase()
  // `/submit <request>` carries free-form task text; `help` there is a valid
  // request and must not be hijacked by command help.
  if (command === 'submit') return undefined
  return HELP_CATEGORY_ALIASES[command]
}

const AGENT_ALIAS_PATTERN = /^[^\s/|:`'"*<>\[\]{}()#]{1,40}$/

/**
 * Feishu's SDK renders un-downloaded media as placeholder text while the
 * actual bytes live behind a platform file key. A connector that has not
 * uploaded the bytes must not make the Agent believe a file is in its sandbox.
 */
const PLATFORM_MEDIA_PLACEHOLDER = /<(?:file|image|audio|video|sticker)\s+[^>]*key="[^"]+"[^>]*>|!\[image\]\([^)]+\)/

const CANCELLATION_NOOP_STATUSES = new Set<Task['status']>(['succeeded', 'failed', 'interrupted', 'cancelled'])

const RESERVED_AGENT_ALIASES = new Set([
  'agent', 'agents', 'alias', 'aliases', 'all', 'backup', 'cancel', 'clear',
  'connect', 'delete', 'dev', 'effort', 'help', 'list', 'mail', 'mailbox', 'mode', 'model', 'new',
  'approval', 'approvals', 'approve', 'reject', 'grant', 'grants',
  'pick', 'remove', 'select', 'session', 'sessions', 'stable', 'status', 'stop',
  'submit', 'tag', 'tags', 'update',
])

function parseTopicTagDelimitedTags(value: string): readonly string[] {
  return [...new Set(value.split(',').map(tag => tag.trim()).filter(tag => tag !== ''))]
}

/** Parse `/tag new <title> [--tags a,b]` while preserving spaces in the title. */
function parseTopicTagNewArgs(raw: string): GatewayTopicTagCreateInput | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  const marker = /(?:^|\s)--tags(?:\s+|=)([\s\S]*)$/i.exec(trimmed)
  const title = (marker === null ? trimmed : trimmed.slice(0, marker.index)).trim()
  if (title === '') return undefined
  const tags = marker === null ? undefined : parseTopicTagDelimitedTags(marker[1] ?? '')
  return {
    title,
    ...(tags === undefined || tags.length === 0 ? {} : { tags }),
  }
}

/** Parse `/tag rename <topic-id|current> <new title>`. */
function parseTopicTagRenameArgs(raw: string): { readonly ref: string; readonly title: string } | undefined {
  const match = /^(\S+)\s+(.+)$/.exec(raw.trim())
  if (match === null) return undefined
  const ref = match[1]?.trim() ?? ''
  const title = match[2]?.trim() ?? ''
  if (ref === '' || title === '') return undefined
  return { ref, title }
}

interface PendingModelInteraction {
  /**
   * `card-pick-agent` is the multi-step card wizard used by channels whose
   * card interaction buttons are safe to render (for example Feishu). Its
   * token stays alive across page/agent navigation and is consumed only when
   * a model is chosen.
   */
  readonly kind: 'pick-agent' | 'pick-model' | 'set-model' | 'card-pick-agent'
  readonly connectorId?: string
  readonly actorId: string
  readonly agentId?: string
  readonly expiresAt: number
}

/** Feishu cards may render only a compact number of buttons cleanly. */
const MODEL_PICKER_PAGE_SIZE = 4
const MODEL_CARD_TOKEN_PREFIX = 'model-pick:'

interface ModelCardActionPayload {
  readonly token: string
  readonly action: 'a' | 'ap' | 'm' | 'mp'
  readonly args: readonly string[]
}

/**
 * Encode one card button action. The token stays in the first segment so the
 * server can keep the pending wizard scoped to the actor/connector; the
 * remaining segments are server-validated values (agent and model ids), never
 * trusted without the owner/Team checks in the model-control handlers.
 */
function encodeModelCardAction(token: string, action: ModelCardActionPayload['action'], ...args: string[]): string {
  return [token, action, ...args.map(value => encodeURIComponent(value))].join('|')
}

function decodeModelCardAction(value: string): ModelCardActionPayload | undefined {
  if (!value.startsWith(MODEL_CARD_TOKEN_PREFIX) || !value.includes('|')) return undefined
  const [token, action, ...encodedArgs] = value.split('|')
  if (token === undefined || action === undefined) return undefined
  if (action !== 'a' && action !== 'ap' && action !== 'm' && action !== 'mp') return undefined
  try {
    return { token, action, args: encodedArgs.map(argument => decodeURIComponent(argument)) }
  } catch {
    return undefined
  }
}

function cardActionLabel(value: string, fallback: string): string {
  const normalized = value.trim() === '' ? fallback : value.trim()
  return normalized.length > 80 ? `${normalized.slice(0, 79)}…` : normalized
}

function cardPageNumber(value: string | undefined): number {
  const parsed = Number(value ?? '0')
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0
}

interface ConnectorMetaView {
  readonly connectorId?: string
  readonly channel?: string
  readonly capabilities: readonly string[]
}

function connectorMetaOf(event: {
  readonly connectorId?: string
  readonly extensions?: Readonly<Record<string, unknown>>
}): ConnectorMetaView {
  const raw = event.extensions?.connector
  const record = raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : undefined
  const direct = typeof event.connectorId === 'string' ? event.connectorId.trim() : ''
  const nested = typeof record?.connectorId === 'string' ? record.connectorId.trim() : ''
  const connectorId = direct !== '' ? direct : nested !== '' ? nested : undefined
  const channel = typeof record?.channel === 'string' && record.channel.trim() !== ''
    ? record.channel.trim()
    : undefined
  const capabilities = Array.isArray(record?.capabilities)
    ? record.capabilities.filter((value): value is string => typeof value === 'string')
    : []
  return {
    ...(connectorId === undefined ? {} : { connectorId }),
    ...(channel === undefined ? {} : { channel }),
    capabilities,
  }
}

function interactionString(
  values: Readonly<Record<string, import('@she/protocol').InteractionValue>>,
  key: string,
): string | undefined {
  const raw = values[key]
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    return trimmed === '' ? undefined : trimmed
  }
  if (Array.isArray(raw)) {
    const first = raw.find((item): item is string => typeof item === 'string' && item.trim() !== '')
    return first?.trim()
  }
  return undefined
}

export class SheCommandService implements ControlPlaneHandlers {
  private readonly pendingModelInteractions = new Map<string, PendingModelInteraction>()

  constructor(private readonly deps: SheCommandServiceDeps) {}

  async command(command: GatewayCommandInvocation, auth?: ControlPlaneAuthContext): Promise<GatewayCommandResult> {
    const renderId = `${command.requestId}:0`
    const args = parseSheCommand(command.rawCommand)
    if (args === undefined) {
      return {
        accepted: false,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(renderId, 'Expected a SHE command such as `/help`.')] },
      }
    }

    // Help and pure syntax errors must remain available even when connector
    // route resolution is unbound or broken.
    if (args === '' || args === 'help' || args === '?') return this.help(command.requestId, renderId)
    if (args.startsWith('help ')) return this.help(command.requestId, renderId, args.slice('help '.length).trim())
    // `/model help`, `/update help`, `/status help`, ... must render the exact
    // same help card as `/help model`, `/help update`, `/help status`, ...
    const commandHelpCategory = helpCategoryForCommandHelp(args)
    if (commandHelpCategory !== undefined) return this.help(command.requestId, renderId, commandHelpCategory)
    if (args === 'submit') return this.invalid(command.requestId, renderId, '/submit <request>')
    if (args === 'approve') return this.invalid(command.requestId, renderId, '/approve <approval-id>')
    if (args === 'reject') return this.invalid(command.requestId, renderId, '/reject <approval-id>')
    if (args === 'agent new') return this.invalid(command.requestId, renderId, '/agent new <agent-id|alias>')

    let route: GatewayMessageRoute = {}
    if (this.deps.resolveCommandRoute !== undefined) {
      try {
        route = await this.deps.resolveCommandRoute(command)
      } catch (error) {
        const code = error instanceof TaskServiceError || error instanceof TopicManagementError
          ? error.code
          : 'conflict'
        return this.error(
          command.requestId,
          renderId,
          code,
          error instanceof Error ? error.message : '无法解析当前 Connector 会话路由；请先发送一条消息或检查 Connector 绑定。',
        )
      }
    }
    const access = route.access
    if (args === 'list') return this.list(command, renderId, access, route)
    if (args === 'stop') {
      this.cancelCompaction(command, route, 'stop')
      return this.stopLatest(command, renderId, access, route)
    }
    if (args.startsWith('stop ')) {
      this.cancelCompaction(command, route, 'stop')
      return this.cancelById(command.requestId, renderId, args.slice('stop '.length).trim(), access, route, 'gateway /stop', '/stop [task-id]')
    }
    if (args === 'status' || args.startsWith('status ')) {
      return this.status(command.requestId, renderId, args === 'status' ? '' : args.slice('status '.length).trim(), access, route)
    }
    if (args.startsWith('submit ')) return this.submit(command, renderId, args.slice('submit '.length), route, auth)
    // Bare /cancel is the documented alias of /stop: cancel the latest active
    // task in this conversation. Exact cancellation uses /cancel <task-id>.
    if (args === 'cancel') {
      this.cancelCompaction(command, route, 'stop')
      return this.stopLatest(command, renderId, access, route)
    }
    if (args.startsWith('cancel ')) {
      this.cancelCompaction(command, route, 'stop')
      return this.cancelById(command.requestId, renderId, args.slice('cancel '.length).trim(), access, route, 'gateway /cancel', '/cancel [task-id]')
    }
    if (args === 'agent' || args === 'model agent') {
      if (access?.kind === 'user') {
        return this.error(command.requestId, renderId, 'forbidden', '普通 user 不能查看整个 TeamGroup 或切换 Agent。')
      }
      return this.teamAgents(command, renderId, args === 'model agent')
    }
    if (args === 'mode' || args.startsWith('mode ')) {
      return await this.agentMode(command, renderId, args.slice('mode'.length).trim())
    }
    if (args === 'mailbox' || args.startsWith('mailbox ')) {
      return await this.mailboxCommand(command, renderId, args === 'mailbox' ? '' : args.slice('mailbox '.length).trim(), access)
    }
    if (args === 'agent list') return this.teamAgents(command, renderId, false)
    if (args === 'agent alias' || args === 'agent aliases' || args.startsWith('agent alias ') || args.startsWith('agent aliases ')) {
      const body = args.startsWith('agent alias ')
        ? args.slice('agent alias '.length).trim()
        : args.startsWith('agent aliases ')
          ? args.slice('agent aliases '.length).trim()
          : ''
      return await this.agentAlias(command, renderId, body, access)
    }
    if (args.startsWith('agent new ')) {
      if (access?.kind === 'user') {
        return this.error(command.requestId, renderId, 'forbidden', '普通 user 不能切换 Agent。')
      }
      this.cancelCompaction(command, route, 'agent')
      return this.agent(command, renderId, args.slice('agent'.length).trim())
    }
    if (args.startsWith('agent ')) {
      if (access?.kind === 'user') {
        return this.error(command.requestId, renderId, 'forbidden', '普通 user 不能切换 Agent。')
      }
      this.cancelCompaction(command, route, 'agent')
      // Canonical entry-switch path. Kept as a compatibility alias for older
      // clients that still send /agent <id>; /connect is the documented form.
      return this.ownerConnect(command, renderId, args.slice('agent'.length).trim(), access)
    }
    if (args === 'compact' || args.startsWith('compact ')) {
      return await this.compactCommand(
        command,
        renderId,
        args === 'compact' ? '' : args.slice('compact '.length).trim(),
        route,
      )
    }
    if (args === 'session' || args === 'sessions' || args === 'session list') return this.sessionCommand(command, renderId, 'list')
    if (args === 'session new' || args === 'new') {
      this.cancelCompaction(command, route, 'session')
      return this.sessionCommand(command, renderId, 'create')
    }
    if (args.startsWith('session use ')) {
      this.cancelCompaction(command, route, 'session')
      return this.sessionCommand(command, renderId, 'use', args.slice('session use '.length).trim())
    }
    if (args.startsWith('session resume ')) {
      this.cancelCompaction(command, route, 'session')
      return this.sessionCommand(command, renderId, 'resume', args.slice('session resume '.length).trim())
    }
    if (args.startsWith('session ')) return this.invalid(command.requestId, renderId, '/session [list|new|use <session-id>|resume <session-id>]')
    if (args === 'tag' || args.startsWith('tag ')) {
      return await this.topicTagCommand(
        command,
        renderId,
        args === 'tag' ? '' : args.slice('tag '.length).trim(),
        access,
      )
    }
    if (args === 'model' || args.startsWith('model ')) {
      if (access?.kind === 'user') {
        return this.error(command.requestId, renderId, 'forbidden', '普通 user 不能切换模型；请联系 owner。')
      }
      return this.model(command, renderId, args.slice('model'.length).trim())
    }
    if (args === 'approvals' || args.startsWith('approvals ')) {
      return await this.approvalsCommand(command, renderId, access)
    }
    if (args.startsWith('approve ')) {
      return await this.approvalDecisionCommand(command, renderId, 'approve', args.slice('approve '.length).trim(), access)
    }
    if (args.startsWith('reject ')) {
      return await this.approvalDecisionCommand(command, renderId, 'reject', args.slice('reject '.length).trim(), access)
    }
    if (args === 'backup' || args.startsWith('backup ')) return this.backup(command, renderId, args.slice('backup'.length).trim(), access)
    if (args === 'update' || args.startsWith('update ')) return await this.updateCommand(command, renderId, args.slice('update'.length).trim(), access)
    if (args === 'connect') return this.ownerConnect(command, renderId, '', access)
    if (args.startsWith('connect ')) {
      this.cancelCompaction(command, route, 'agent')
      return this.ownerConnect(command, renderId, args.slice('connect '.length).trim(), access)
    }
    return {
      accepted: false,
      requestId: command.requestId,
      commandResult: {
        renderIntents: [textRender(renderId, `Unknown SHE command: \`${args}\`. Try \`/help\`.`)],
      },
    }
  }

  /**
   * Accept one ordinary gateway message and enqueue it as a task in the
   * conversation's own topic. The task runner uses the topic id as its agent
   * session key, so each Feishu chat/thread gets an isolated persistent
   * session even while this first phase uses the configured default agent.
   */
  async message(message: GatewayMessageEvent, auth?: ControlPlaneAuthContext): Promise<GatewayMessageResult> {
    const attachments = message.attachments ?? []
    if (message.text.trim() === '' && attachments.length === 0) {
      throw new TaskServiceError('invalid_request', 'message text must not be empty')
    }
    if (attachments.length === 0 && PLATFORM_MEDIA_PLACEHOLDER.test(message.text)) {
      throw new TaskServiceError(
        'invalid_request',
        '检测到平台附件占位符，但 connector 没有上传附件内容。请升级 connector 到支持入站附件上传的版本；文件尚未进入 SHE 或 Agent 沙箱。',
      )
    }
    const effectiveMessage: GatewayMessageEvent = message.text.trim() !== '' || attachments.length === 0
      ? message
      : { ...message, text: `[附件] ${attachments.map(item => item.fileName).join(', ')}` }
    const route = this.deps.resolveMessageRoute === undefined
      ? {}
      : await this.deps.resolveMessageRoute(effectiveMessage)
    if (this.deps.contextCompaction?.isCompacting(route, effectiveMessage) === true) {
      throw new TaskServiceError('conflict', '当前会话正在压缩上下文（/compact 进行中），请稍候再发消息。')
    }
    if (this.deps.submitMessage !== undefined) {
      const submitted = await this.deps.submitMessage(effectiveMessage, route, auth)
      return {
        accepted: true,
        requestId: message.requestId,
        taskId: submitted.taskId,
        ...(submitted.topicId === undefined ? {} : { topicId: submitted.topicId }),
        ...(submitted.conversationKey === undefined ? {} : { conversationKey: submitted.conversationKey }),
      }
    }
    const result = await this.deps.commands.submit({
      ...(route.topicId === undefined ? {} : { topicId: route.topicId }),
      ...(route.workspaceId === undefined ? {} : { workspaceId: route.workspaceId }),
      request: effectiveMessage.text,
      ...(route.agentId === undefined ? {} : { agentId: route.agentId }),
      ...(attachments.length === 0 ? {} : { attachments }),
      ...(effectiveMessage.idempotencyKey === undefined ? {} : { idempotencyKey: effectiveMessage.idempotencyKey }),
    })
    return {
      accepted: true,
      requestId: message.requestId,
      taskId: result.task.id,
      ...(result.topic === undefined ? {} : { topicId: result.topic.id }),
      ...(route.conversationKey === undefined ? {} : { conversationKey: route.conversationKey }),
    }
  }

  async interaction(input: GatewayInteractionResponse): Promise<GatewayInteractionResult> {
    const modelResult = await this.handleModelInteraction(input)
    if (modelResult !== undefined) return modelResult
    return {
      accepted: true,
      interactionId: input.interactionId,
      commandResult: {
        renderIntents: [textRender(`${input.requestId}:0`, 'Interaction received.')],
      },
    }
  }

  async snapshot(): Promise<GatewaySnapshot> {
    // Snapshots are bounded recovery/dashboard surfaces, not history exports.
    // Full task pages remain available through the paginated /v1/tasks API.
    const [tasks, bounds, taskSummary] = await Promise.all([
      this.deps.tasks.listPage({ limit: 50, offset: 0 }),
      this.deps.events.bounds(),
      this.deps.tasks.summarizeStatusCounts?.(),
    ])
    return {
      protocolVersion: GATEWAY_PROTOCOL_VERSION,
      generatedAt: this.deps.clock.now(),
      cursor: bounds.newestSequence === null ? null : `evt:${bounds.newestSequence}`,
      tasks: tasks.map(taskSnapshotOf),
      ...(taskSummary === undefined ? {} : { taskSummary }),
    }
  }

  private async approvalsCommand(
    command: GatewayCommandInvocation,
    renderId: string,
    access?: GatewayAccessContext,
  ): Promise<GatewayCommandResult> {
    if (access?.kind === 'user' || (access === undefined && (command.connectorId?.trim() ?? '') !== '')) {
      return this.error(command.requestId, renderId, 'forbidden', '普通 user 或未解析 principal 的 Connector 不能查看或处理 Owner 审批。')
    }
    if (this.deps.approvals === undefined) {
      return this.error(command.requestId, renderId, 'unavailable', '审批文字命令未配置。')
    }
    try {
      const approvals = await this.deps.approvals.list(command, access)
      if (approvals.length === 0) {
        return {
          accepted: true,
          requestId: command.requestId,
          commandResult: { renderIntents: [textRender(renderId, '当前没有待处理审批。')] },
        }
      }
      const lines = ['待处理审批：']
      for (const approval of approvals) {
        const routing = approval.request.routing
        const parts = [
          `- ${approval.request.approvalId}`,
          approval.request.kind,
          `risk=${approval.request.risk}`,
          approval.status,
          ...(routing === undefined ? [] : [`routed=${routing.target}`, `reason=${routing.reason}`]),
          ...(routing?.grantId === undefined ? [] : [`grant=${routing.grantId}`]),
          ...(approval.request.context?.taskId === undefined ? [] : [`task=${approval.request.context.taskId}`]),
        ]
        lines.push(parts.join(' · '))
        lines.push(`  ${approval.request.summary}`)
        if (routing?.detail !== undefined && routing.detail.trim() !== '') lines.push(`  note: ${routing.detail}`)
        lines.push(`  approve: /approve ${approval.request.approvalId} · reject: /reject ${approval.request.approvalId}`)
      }
      lines.push('', 'ApprovalGrant 是 Coordinator 代批 Worker 工具权限的授权；TeamLeadGrant 与 TaskExecutionGrant 不能替代。可用 /help approvals 查看说明。')
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(renderId, lines.join('\n'))] },
      }
    } catch (error) {
      return this.error(command.requestId, renderId, 'conflict', error instanceof Error ? error.message : String(error))
    }
  }

  private async approvalDecisionCommand(
    command: GatewayCommandInvocation,
    renderId: string,
    decision: 'approve' | 'reject',
    rawApprovalId: string,
    access?: GatewayAccessContext,
  ): Promise<GatewayCommandResult> {
    if (access?.kind === 'user' || (access === undefined && (command.connectorId?.trim() ?? '') !== '')) {
      return this.error(command.requestId, renderId, 'forbidden', '普通 user 或未解析 principal 的 Connector 不能处理 Owner 审批。')
    }
    const approvalId = rawApprovalId.split(/\s+/)[0]?.trim() ?? ''
    if (approvalId === '') {
      return this.invalid(command.requestId, renderId, `/${decision} <approval-id>`)
    }
    if (this.deps.approvals === undefined) {
      return this.error(command.requestId, renderId, 'unavailable', '审批文字命令未配置。')
    }
    try {
      const view = await this.deps.approvals.resolve(command, approvalId, decision, access)
      const summary = view.resolution === undefined
        ? view.status
        : `${view.status} (${view.resolution.decision}, option ${view.resolution.optionId})`
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: {
          renderIntents: [textRender(renderId, `审批 ${approvalId} 已处理：${summary}`)],
        },
      }
    } catch (error) {
      return this.error(command.requestId, renderId, 'conflict', error instanceof Error ? error.message : String(error))
    }
  }

  private help(requestId: string, renderId: string, rawTopic = ''): GatewayCommandResult {
    const normalized = rawTopic.trim().toLowerCase().replace(/^\/+/, '').replace(/^she\s+/, '').trim()
    const sectionById = (id: string): (typeof HELP_SECTIONS)[number] | undefined =>
      HELP_SECTIONS.find(section => section.id === id)

    if (normalized === 'all') {
      const blocks: CardBlock[] = []
      for (const section of HELP_SECTIONS) {
        blocks.push({ type: 'text', text: `**${section.title}** · \`${section.id}\` — ${section.summary}`, format: 'markdown' })
        for (const command of section.commands) {
          blocks.push({ type: 'text', text: `\`${command.usage}\` — ${command.description}`, format: 'markdown' })
        }
      }
      return {
        accepted: true,
        requestId,
        commandResult: { renderIntents: [{ kind: 'card', renderId, sequence: 1, title: 'SHE help · all', blocks }] },
      }
    }

    if (normalized === '') {
      const blocks: CardBlock[] = [
        { type: 'text', text: 'SHE 一级命令总览。发送 `/help <分类>` 查看该分类下的命令、参数和说明；`/help all` 展开全部。', format: 'markdown' },
      ]
      for (const section of HELP_SECTIONS) {
        blocks.push({
          type: 'text',
          text: `**${section.title}** · \`${section.id}\` — ${section.topLevelCommands.map(command => `\`${command}\``).join(' ')}`,
          format: 'markdown',
        })
      }
      blocks.push({ type: 'text', text: '提示：直连 SHE 的飞书/钉钉 connector 都直接发送 `/...` 命令；`/she <command>` 仅为旧版兼容别名。`/help all` 可展开全部分类。', format: 'markdown' })
      return {
        accepted: true,
        requestId,
        commandResult: { renderIntents: [{ kind: 'card', renderId, sequence: 1, title: 'SHE help', blocks }] },
      }
    }

    const resolvedId = HELP_CATEGORY_ALIASES[normalized] ?? normalized
    const section = sectionById(resolvedId)
    if (section === undefined) {
      const available = HELP_SECTIONS.map(item => `\`${item.id}\``).join('、')
      return {
        accepted: false,
        requestId,
        commandResult: {
          renderIntents: [textRender(renderId, `未知 help 分类：\`${rawTopic}\`。可用分类：${available}。`)],
        },
      }
    }

    const blocks: CardBlock[] = [
      { type: 'text', text: `**${section.title}** · \`${section.id}\` — ${section.summary}`, format: 'markdown' },
    ]
    for (const command of section.commands) {
      blocks.push({ type: 'text', text: `\`${command.usage}\` — ${command.description}`, format: 'markdown' })
    }
    blocks.push({ type: 'text', text: '返回分类总览：`/help`', format: 'markdown' })
    return {
      accepted: true,
      requestId,
      commandResult: { renderIntents: [{ kind: 'card', renderId, sequence: 1, title: `SHE help · ${section.title}`, blocks }] },
    }
  }

  private async teamAgents(
    command: GatewayCommandInvocation,
    renderId: string,
    includeModels: boolean,
  ): Promise<GatewayCommandResult> {
    if (this.deps.resolveTeamAgentGroups === undefined) {
      return {
        accepted: false,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(renderId, 'TeamGroup agent listing is not configured.')] },
      }
    }
    const groups = await this.deps.resolveTeamAgentGroups(command)
    if (groups === undefined || groups.length === 0) {
      return {
        accepted: false,
        requestId: command.requestId,
        commandResult: {
          renderIntents: [textRender(renderId, 'The connected Secretary Agent does not belong to an enabled TeamGroup.')],
        },
      }
    }
    const blocks: CardBlock[] = []
    for (const group of groups) {
      blocks.push({
        type: 'text',
        text: `**${group.name}** · \`${group.groupId}\`${group.topicId === undefined ? '' : ` · topic \`${group.topicId}\``}`,
        format: 'markdown',
      })
      if (group.members.length === 0) {
        blocks.push({ type: 'text', text: 'No enabled agents in this TeamGroup.', format: 'markdown' })
        continue
      }
      for (const member of group.members) {
        const role = member.role === undefined || member.role === '' ? 'agent' : member.role
        const status = member.enabled ? '' : ' · disabled'
        const alias = member.alias === undefined || member.alias === '' ? '' : ` · alias \`${member.alias}\``
        const model = includeModels
          ? ` · model ${member.model === undefined
              ? 'not configured'
              : `\`${member.model.providerId}/${member.model.modelId}${member.model.effort === undefined ? '' : ` · ${member.model.effort}`}\``}`
            : ''
        blocks.push({
          type: 'text',
          text: `\`${member.agentId}\` · ${member.displayName} · ${role}${alias}${status}${model}`,
          format: 'markdown',
        })
      }
    }
    const card: CardRenderIntent = {
      kind: 'card',
      renderId,
      sequence: 1,
      title: includeModels ? 'SHE agent models' : 'SHE agents',
      blocks,
    }
    return { accepted: true, requestId: command.requestId, commandResult: { renderIntents: [card] } }
  }

  private async agentMode(
    command: GatewayCommandInvocation,
    renderId: string,
    body: string,
  ): Promise<GatewayCommandResult> {
    if (this.deps.agentModes === undefined) {
      return {
        accepted: false,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(renderId, 'Agent mode management is not configured.')] },
      }
    }
    const action = body.trim().toLowerCase()
    if (action !== '' && action !== 'standard' && action !== 'minimal' && action !== 'default' && action !== 'clear' && action !== 'auto') {
      return this.invalid(command.requestId, renderId, '/mode [standard|minimal|default]')
    }
    try {
      if (action === '') {
        const view = await this.deps.agentModes.show(command)
        const nextDefault = view.connectorPreset ?? view.agentPreset ?? '运行时默认'
        const activeSession = view.sessionId === undefined
          ? '无活跃 Session'
          : `${view.sessionId} · ${view.sessionPreset ?? '运行时默认'}`
        const card: CardRenderIntent = {
          kind: 'card',
          renderId,
          sequence: 1,
          title: 'SHE dsh Agent mode',
          blocks: [
            {
              type: 'fields',
              fields: [
                { label: 'Current session', value: activeSession },
                { label: 'Next new session', value: nextDefault },
                { label: 'Connector default', value: view.connectorPreset ?? '未设置（跟随 Agent）' },
                { label: 'Agent default', value: view.agentPreset ?? '未设置（运行时默认）' },
              ],
            },
            {
              type: 'text',
              text: '优先级：Session 创建时显式模式 > Connector 默认 > Agent 默认 > 运行时默认。已有 Session 不会切换模式。',
              format: 'plain',
            },
          ],
        }
        return { accepted: true, requestId: command.requestId, commandResult: { renderIntents: [card] } }
      }
      const preset = action === 'standard' || action === 'minimal' ? action : null
      const view = await this.deps.agentModes.setConnectorPreset(command, preset)
      const summary = preset === null
        ? 'Connector 默认 Agent 模式已清除；之后新建的会话将跟随 Agent 默认或运行时默认。'
        : `Connector 默认 Agent 模式已设为 \`${preset}\`；仅影响之后新建的会话。可用 \`/session new\` 立即新建。`
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: {
          renderIntents: [textRender(
            renderId,
            `${summary} 当前 Connector 默认：\`${view.connectorPreset ?? '未设置'}\`。已有 Session 模式不变。`,
          )],
        },
      }
    } catch (error) {
      if (error instanceof TaskServiceError || error instanceof TopicManagementError) {
        return this.error(command.requestId, renderId, error.code, error.message)
      }
      throw error
    }
  }

  private async topicTagCommand(
    command: GatewayCommandInvocation,
    renderId: string,
    body: string,
    access?: GatewayAccessContext,
  ): Promise<GatewayCommandResult> {
    if (this.deps.topicTags === undefined) {
      return {
        accepted: false,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(renderId, 'Topic label management is not configured.')] },
      }
    }
    const raw = body.trim()
    const normalized = raw.toLowerCase()
    const topicTags = this.deps.topicTags
    try {
      if (normalized === 'list' || normalized === 'ls' || normalized.startsWith('list ') || normalized.startsWith('ls ')) {
        if (topicTags.list === undefined) {
          return this.error(command.requestId, renderId, 'unavailable', 'Topic 标签列表不可用。')
        }
        const prefixLength = normalized.startsWith('list') ? 'list'.length : 'ls'.length
        const query = raw.slice(prefixLength).trim()
        const tags = await topicTags.list(command, query === '' ? undefined : query)
        if (tags.length === 0) {
          return {
            accepted: true,
            requestId: command.requestId,
            commandResult: {
              renderIntents: [textRender(
                renderId,
                query === ''
                  ? '当前没有可用的用户 Topic 标签。owner 可发送 `/tag new <标题>` 创建，或先在 Topics 页创建标签。'
                  : `没有匹配“${query}”的 Topic 标签。可发送 \`/tag list\` 查看全部。`,
              )],
            },
          }
        }
        const blocks: CardBlock[] = tags.slice(0, 100).map(tag => {
          const topicTagsText = tag.tags === undefined || tag.tags.length === 0 ? '' : ` · topic.tags: ${tag.tags.join(', ')}`
          return {
            type: 'text',
            text: `\`${tag.topicId ?? '-'}\`${tag.title === undefined ? '' : ` · ${tag.title}`}${tag.status === undefined ? '' : ` · ${tag.status}`}${topicTagsText}`,
            format: 'markdown',
          }
        })
        if (tags.length > 100) {
          blocks.push({
            type: 'text',
            text: `仅显示前 100 条（共 ${String(tags.length)} 条）。请使用 \`/tag list <关键字>\` 过滤。`,
            format: 'markdown',
          })
        }
        return {
          accepted: true,
          requestId: command.requestId,
          commandResult: {
            renderIntents: [{
              kind: 'card',
              renderId,
              sequence: 1,
              title: 'SHE Topic tags',
              blocks: [
                { type: 'text', text: 'Topic 仅作可选归类标签；不会改变 Workspace、Session、队列、权限或文件可见性。', format: 'plain' },
                ...blocks,
              ],
            }],
          },
        }
      }
      if (normalized === 'clear' || normalized === 'none' || normalized === 'off' || normalized === 'reset') {
        await topicTags.clear(command)
        return {
          accepted: true,
          requestId: command.requestId,
          commandResult: { renderIntents: [textRender(renderId, '已清除当前会话的 Topic 标签（写 NULL）；后续任务不再带 Topic 标签，Workspace/Session/权限不变。')] },
        }
      }
      if (normalized === 'new' || normalized.startsWith('new ')) {
        const denied = this.ownerMutationDenied(command, access, 'Topic 标签')
        if (denied !== undefined) return this.error(command.requestId, renderId, 'forbidden', denied)
        if (topicTags.create === undefined) {
          return this.error(command.requestId, renderId, 'unavailable', '新建 Topic 标签尚未配置。')
        }
        const parsed = parseTopicTagNewArgs(raw.slice(3).trim())
        if (parsed === undefined) return this.invalid(command.requestId, renderId, '/tag new <标题> [--tags a,b]')
        const created = await topicTags.create(command, parsed)
        return {
          accepted: true,
          requestId: command.requestId,
          commandResult: {
            renderIntents: [textRender(
              renderId,
              `已新建 Topic 标签 \`${created.topicId ?? '-'}\`${created.title === undefined ? '' : `（${created.title}）`}并绑定到当前会话。仅影响后续任务归类，不改变 Workspace/Session/权限。`,
            )],
          },
        }
      }
      if (normalized === 'rename' || normalized.startsWith('rename ')) {
        const denied = this.ownerMutationDenied(command, access, 'Topic 标签')
        if (denied !== undefined) return this.error(command.requestId, renderId, 'forbidden', denied)
        if (topicTags.rename === undefined) {
          return this.error(command.requestId, renderId, 'unavailable', '重命名 Topic 标签尚未配置。')
        }
        const target = parseTopicTagRenameArgs(raw.slice('rename'.length).trim())
        if (target === undefined) return this.invalid(command.requestId, renderId, '/tag rename <topic-id|current> <新标题>')
        const renamed = await topicTags.rename(command, target.ref, target.title)
        return {
          accepted: true,
          requestId: command.requestId,
          commandResult: {
            renderIntents: [textRender(
              renderId,
              `已将 Topic 标签 \`${renamed.topicId ?? target.ref}\` 重命名为“${renamed.title ?? target.title}”。`,
            )],
          },
        }
      }
      if (normalized === 'archive' || normalized.startsWith('archive ') || normalized === 'restore' || normalized.startsWith('restore ')) {
        const restoring = normalized === 'restore' || normalized.startsWith('restore ')
        const subject = 'Topic 标签'
        const denied = this.ownerMutationDenied(command, access, subject)
        if (denied !== undefined) return this.error(command.requestId, renderId, 'forbidden', denied)
        const handler = restoring ? topicTags.restore : topicTags.archive
        if (handler === undefined) {
          return this.error(command.requestId, renderId, 'unavailable', `${restoring ? '恢复' : '归档'} Topic 标签尚未配置。`)
        }
        const ref = raw.slice(restoring ? 'restore'.length : 'archive'.length).trim()
        if (ref === '') return this.invalid(command.requestId, renderId, restoring ? '/tag restore <topic-id|current>' : '/tag archive <topic-id|current>')
        const updated = await handler.call(topicTags, command, ref)
        return {
          accepted: true,
          requestId: command.requestId,
          commandResult: {
            renderIntents: [textRender(
              renderId,
              `已将 Topic 标签 \`${updated.topicId ?? ref}\`${updated.title === undefined ? '' : `（${updated.title}）`}${restoring ? '恢复为 active' : '归档'}。`,
            )],
          },
        }
      }
      if (normalized === 'use' || normalized === 'set' || normalized.startsWith('use ') || normalized.startsWith('set ')) {
        const prefixLength = normalized.startsWith('use') ? 'use'.length : 'set'.length
        const ref = raw.slice(prefixLength).trim()
        if (ref === '') return this.invalid(command.requestId, renderId, '/tag use <topic-id|标题>')
        const view = await this.setTopicTagRef(command, ref)
        return {
          accepted: true,
          requestId: command.requestId,
          commandResult: {
            renderIntents: [textRender(
              renderId,
              `已将当前会话 Topic 标签设为 \`${view.topicId ?? ref}\`${view.title === undefined ? '' : `（${view.title}）`}。仅影响后续任务归类，不改变 Workspace/Session/权限。`,
            )],
          },
        }
      }
      if (raw === '') {
        const view = await topicTags.show(command)
        const label = view.topicId === undefined
          ? '无（未设置 Topic 标签）'
          : `\`${view.topicId}\`${view.title === undefined ? '' : ` · ${view.title}`}${view.status === undefined ? '' : ` · ${view.status}`}${view.tags === undefined || view.tags.length === 0 ? '' : ` · topic.tags: ${view.tags.join(', ')}`}`
        return {
          accepted: true,
          requestId: command.requestId,
          commandResult: {
            renderIntents: [textRender(
              renderId,
              `当前 Topic 标签：${label}。Topic 仅作归类标签，不限制 Workspace/Session/队列/权限。\n用法：\`/tag <topic-id|标题>\` | \`/tag list [关键字]\` | \`/tag new <标题>\` | \`/tag clear\``,
            )],
          },
        }
      }
      // Backwards-compatible bare `/tag <topic-id>` (or title) form.
      const view = await this.setTopicTagRef(command, raw)
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: {
          renderIntents: [textRender(
            renderId,
            `已将当前会话 Topic 标签设为 \`${view.topicId ?? raw}\`${view.title === undefined ? '' : `（${view.title}）`}。仅影响后续任务归类，不改变 Workspace/Session/权限。`,
          )],
        },
      }
    } catch (error) {
      if (error instanceof TaskServiceError || error instanceof TopicManagementError) {
        return this.error(command.requestId, renderId, error.code, error.message)
      }
      throw error
    }
  }

  private async setTopicTagRef(
    command: GatewayCommandInvocation,
    ref: string,
  ): Promise<GatewayTopicTagView> {
    const topicTags = this.deps.topicTags
    if (topicTags === undefined) throw new TopicManagementError('unavailable', 'Topic 标签管理未配置')
    const resolved = topicTags.resolve === undefined
      ? undefined
      : await topicTags.resolve(command, ref)
    const topicId = resolved?.topicId ?? ref
    const assigned = await topicTags.set(command, topicId)
    return {
      ...resolved,
      ...assigned,
      ...(assigned.topicId === undefined && resolved?.topicId !== undefined ? { topicId: resolved.topicId } : {}),
    }
  }

  private cancelCompaction(
    command: GatewayCommandInvocation,
    route: GatewayMessageRoute,
    reason: string,
  ): boolean {
    const compaction = this.deps.contextCompaction
    if (compaction === undefined) return false
    const merged: CompactionRoute = {
      ...route,
      conversationKey: route.conversationKey?.trim() || command.conversation.id,
    }
    return compaction.cancel(merged, reason, command)
  }

  private async compactCommand(
    command: GatewayCommandInvocation,
    renderId: string,
    rawArgs: string,
    route: GatewayMessageRoute,
  ): Promise<GatewayCommandResult> {
    const compaction = this.deps.contextCompaction
    if (compaction === undefined) {
      return {
        accepted: false,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(renderId, 'Context compaction is not configured.')] },
      }
    }
    const options = parseCompactCommandArgs(rawArgs)
    const merged: CompactionRoute = {
      ...route,
      conversationKey: route.conversationKey?.trim() || command.conversation.id,
    }
    try {
      const outcome = await compaction.compact(command, merged, options)
      if (outcome.status === 'compacted') {
        const tailNote = outcome.tailTurns > 0 ? `与最近 ${String(outcome.tailTurns)} 轮原文` : ''
        const text = outcome.taskId === undefined
          ? `已压缩并开启新会话。摘要文件：${outcome.archivePath}（新会话：${outcome.newSessionId}）。下一条消息会自动带入摘要${tailNote}。`
          : `已压缩并开启新会话并提交交接问题。摘要文件：${outcome.archivePath}（新会话：${outcome.newSessionId}，taskId: ${outcome.taskId}）。`
        return {
          accepted: true,
          requestId: command.requestId,
          ...(outcome.taskId === undefined ? {} : { taskId: outcome.taskId }),
          commandResult: { renderIntents: [textRender(renderId, text)] },
        }
      }
      return {
        accepted: false,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(renderId, outcome.message)] },
      }
    } catch (error) {
      if (error instanceof TaskServiceError || error instanceof TopicManagementError) {
        return this.error(command.requestId, renderId, error.code, error.message)
      }
      throw error
    }
  }

  private async sessionCommand(
    command: GatewayCommandInvocation,
    renderId: string,
    action: 'list' | 'create' | 'use' | 'resume',
    sessionId?: string,
  ): Promise<GatewayCommandResult> {
    if (this.deps.agentSessions === undefined) {
      return {
        accepted: false,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(renderId, 'Session management is not configured.')] },
      }
    }
    if ((action === 'use' || action === 'resume') && (sessionId === undefined || sessionId === '')) {
      return this.invalid(command.requestId, renderId, `/session ${action} <session-id>`)
    }
    try {
      if (action === 'list') {
        const result = await this.deps.agentSessions.list(command)
        if (result.topicId === undefined && result.workspaceId === undefined) {
          return {
            accepted: false,
            requestId: command.requestId,
            commandResult: { renderIntents: [textRender(renderId, 'No active Workspace or Topic for this conversation. Send a normal message first.')] },
          }
        }
        if (result.agentId === undefined) {
          return {
            accepted: false,
            requestId: command.requestId,
            commandResult: { renderIntents: [textRender(renderId, 'This connector is not bound to an Agent.')] },
          }
        }
        const blocks: CardBlock[] = [
          {
            type: 'fields',
            fields: [
              ...(result.topicId === undefined ? [] : [{ label: 'Topic', value: result.topicId }]),
              ...(result.workspaceId === undefined ? [] : [{ label: 'Workspace', value: result.workspaceId }]),
              { label: 'Agent', value: result.agentId },
              { label: 'Active session', value: result.preferredSessionId ?? 'none' },
            ],
          },
          { type: 'text', text: '**Sessions**', format: 'markdown' },
        ]
        if (result.sessions.length === 0) {
          blocks.push({ type: 'text', text: 'No sessions yet. Use `/session new` to create one.', format: 'markdown' })
        } else {
          for (const session of result.sessions) {
            blocks.push({
              type: 'text',
              text: `${session.preferred ? '✓' : '•'} \`${session.sessionId}\` · ${session.state}${session.agentPreset === undefined ? '' : ` · ${session.agentPreset}`} · ${new Date(session.updatedAt).toISOString()}`,
              format: 'markdown',
            })
          }
        }
        const card: CardRenderIntent = {
          kind: 'card',
          renderId,
          sequence: 1,
          title: 'SHE sessions',
          blocks,
        }
        return { accepted: true, requestId: command.requestId, commandResult: { renderIntents: [card] } }
      }
      const session = action === 'create'
        ? await this.deps.agentSessions.create(command)
        : action === 'use'
          ? await this.deps.agentSessions.use(command, sessionId as string)
          : await this.deps.agentSessions.resume(command, sessionId as string)
      const verb = action === 'create' ? 'created' : action === 'resume' ? 'resumed' : 'selected'
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: {
          renderIntents: [textRender(renderId, `Session ${verb}: \`${session.sessionId}\` (${session.state}). This is now the active session for the conversation and Agent.`)],
        },
      }
    } catch (error) {
      if (error instanceof TaskServiceError || error instanceof TopicManagementError) {
        return this.error(command.requestId, renderId, error.code, error.message)
      }
      throw error
    }
  }

  /**
   * Task listing for the current conversation scope.
   *
   * ConversationRoute Workspace/Session are the hard scope for label-free
   * tasks. Topic conversation lookup is kept only for legacy callers whose
   * route carries neither a Workspace nor a Topic label.
   */
  private async listRouteTasks(route: GatewayMessageRoute): Promise<readonly Task[]> {
    const collected = new Map<string, Task>()
    const add = (tasks: readonly Task[]): void => {
      for (const task of tasks) collected.set(task.id, task)
    }
    const workspaceId = route.workspaceId?.trim() || undefined
    const topicId = route.topicId?.trim() || undefined
    const sessionId = route.agentSessionId?.trim() || undefined
    const userScoped = route.access?.kind === 'user'
    if (userScoped) {
      const access = route.access!
      const originConversationKey = route.conversationKey?.trim() || undefined
      // Group-shared user routes review one shared conversation across all
      // members; sender identity stays on each TaskOrigin/audit row.
      const principalFilter = route.groupShared === true ? undefined : access.principalId
      if (this.deps.tasks.listByOrigin !== undefined) {
        add(await this.deps.tasks.listByOrigin({
          connectorId: access.connectorId,
          ...(principalFilter === undefined ? {} : { principalId: principalFilter }),
          ...(originConversationKey === undefined ? {} : { conversationKey: originConversationKey }),
        }))
      } else {
        add((await this.deps.tasks.listAll()).filter(task =>
          (principalFilter === undefined || task.originPrincipalId === principalFilter)
          && (task.originConnectorId === undefined || task.originConnectorId === access.connectorId)
          && (originConversationKey === undefined
            || task.originConversationKey === undefined
            || task.originConversationKey === originConversationKey)))
      }
    }
    if (workspaceId !== undefined) {
      if (this.deps.tasks.listByWorkspace !== undefined) {
        add(await this.deps.tasks.listByWorkspace(workspaceId))
      } else {
        add((await this.deps.tasks.listAll()).filter(task => task.workspaceId === workspaceId))
      }
    }
    if (sessionId !== undefined) {
      add(await this.deps.tasks.listByAgentSession(sessionId))
    }
    // Topic is only a label. It may narrow an owner convenience view, but must
    // never expand an external user's hard Workspace/Session scope.
    if (topicId !== undefined && !userScoped) {
      add(await this.deps.tasks.listByTopic(topicId))
    }
    // No Workspace/Session/Topic scope means an unbound legacy route. Do not
    // scan by deleted Topic.conversationKey; callers must establish a scope.
    return [...collected.values()]
  }

  private async list(command: GatewayCommandInvocation, renderId: string, access: GatewayAccessContext | undefined, route: GatewayMessageRoute): Promise<GatewayCommandResult> {
    const tasks = (await this.listRouteTasks(route))
      .filter(task => this.userTaskAccessAllowed(task, access, route))
    const card: CardRenderIntent = {
      kind: 'card',
      renderId,
      sequence: 1,
      title: `SHE tasks · ${String(tasks.length)}`,
      blocks: tasks.length === 0
        ? [{ type: 'text', text: 'No tasks in this conversation.' }]
        : [{ type: 'list', items: tasks.map(task => ({
            id: task.id,
            primary: taskLabel(task),
          })) }],
    }
    return { accepted: true, requestId: command.requestId, commandResult: { renderIntents: [card] } }
  }

  private async status(
    requestId: string,
    renderId: string,
    taskId: string,
    access: GatewayAccessContext | undefined,
    route: GatewayMessageRoute,
  ): Promise<GatewayCommandResult> {
    const runtime = this.deps.runtimeActivity === undefined
      ? undefined
      : await Promise.resolve(this.deps.runtimeActivity()).catch(() => undefined)
    if (taskId === '') {
      // Bare `/status` is intentionally functional: Feishu owners often use it
      // to inspect the current conversation instead of copying a long task id.
      const tasks = (await this.listRouteTasks(route))
        .filter(task => this.userTaskAccessAllowed(task, access, route))
        .sort((left, right) => right.seq - left.seq)
      const recent = tasks.slice(0, 8)
      const card: CardRenderIntent = {
        kind: 'card',
        renderId,
        sequence: 1,
        title: 'SHE task status',
        blocks: [
          {
            type: 'text',
            text: tasks.length === 0
              ? '当前会话还没有任务。发送普通消息或 `/submit <request>` 创建任务；`/status <task-id>` 查看单个任务详情。'
              : `当前会话共 ${String(tasks.length)} 个任务。使用 \`/status <task-id>\` 查看单个任务详情；最近 ${String(recent.length)} 个：`,
            format: 'markdown',
          },
          ...(recent.length === 0
            ? []
            : [{
                type: 'list' as const,
                items: recent.map(task => ({
                  id: task.id,
                  primary: `${task.id} · ${task.status} · ${task.requestExcerpt}`,
                  secondary: `seq ${String(task.seq)} · priority ${task.priority} · risk ${task.risk}${task.agentId === undefined ? '' : ` · agent ${task.agentId}`}`,
                })),
              }]),
          ...(runtime === undefined
            ? []
            : [{
                type: 'text' as const,
                format: 'markdown' as const,
                text: [
                  `Runtime activity: ${String(runtime.activeTurns.length)} active turn(s), ${String(runtime.activeWaits.length)} active wait(s)${runtime.mailboxActiveSessionIds.length === 0 ? '' : `, ${String(runtime.mailboxActiveSessionIds.length)} mailbox turn(s)`}.`,
                  ...(runtime.metrics === undefined
                    ? []
                    : [`Runtime metrics: locks ${String(runtime.metrics.activeSessionLocks)} session / ${String(runtime.metrics.activeAgentSlots)} agent · cancellations ${String(runtime.metrics.cancellationRequests)} req (${String(runtime.metrics.cancellationPersisted)} task(s), ${String(runtime.metrics.cancellationIdempotent)} idempotent, ${String(runtime.metrics.cancellationFailed)} failed, ${runtime.metrics.cancellationSuccessRate === null ? 'n/a' : `${String(Math.round(runtime.metrics.cancellationSuccessRate * 100))}%`}) · grace expired ${String(runtime.metrics.cancellationGraceExpired)} · forced release ${String(runtime.metrics.forcedTurnReleases)} · wait timeout ${String(runtime.metrics.waitTimeouts)} · runtime restart ${String(runtime.metrics.runtimeRestarts)} (recovered ${String(runtime.metrics.runtimeRestartRecoveries)}) · lease recovery ${String(runtime.metrics.orphanLeaseRecoveries)} orphan / ${String(runtime.metrics.expiredLeaseRecoveries)} expired.`]),
                  ...runtime.activeTurns.slice(0, 8).map(turn =>
                    `- turn ${turn.turnId} · task ${turn.taskId ?? '-'} · agent ${turn.agentId} · source ${turn.source} · started ${new Date(turn.startedAt).toISOString()} · last event ${new Date(turn.lastEventAt).toISOString()}`),
                  ...runtime.activeWaits.slice(0, 8).map(wait =>
                    `- wait ${wait.waitId} · ${wait.kind} · task ${wait.taskId} · ${wait.status}${wait.deadlineAt === undefined ? '' : ` · deadline ${new Date(wait.deadlineAt).toISOString()}`}${wait.reason === undefined ? '' : ` · ${wait.reason}`}`),
                  ...(runtime.activeTurns.length === 0 && runtime.activeWaits.length === 0 ? ['- no active turns or durable waits'] : []),
                ].join('\n'),
              }]),
        ],
      }
      return { accepted: true, requestId, commandResult: { renderIntents: [card] } }
    }
    const normalizedTaskId = parseSingleTaskReference(taskId)
    if (normalizedTaskId === undefined) return this.invalid(requestId, renderId, '/status [task-id]')
    const task = await this.deps.commands.getTask(normalizedTaskId)
    if (task === undefined) return this.notFound(requestId, renderId, normalizedTaskId)
    const denied = await this.userTaskAccessDenied(task, access, route, '查看')
    if (denied !== undefined) return this.error(requestId, renderId, 'forbidden', denied)
    const error = taskErrorOf(task)
    const title = task.title?.trim() || '未命名任务'
    const activeTurn = runtime?.activeTurns.find(turn => turn.taskId === task.id)
    const activeWait = runtime?.activeWaits.find(wait => wait.taskId === task.id)
    const taskTerminal = task.status === 'succeeded' || task.status === 'failed'
      || task.status === 'interrupted' || task.status === 'cancelled'
    const card: CardRenderIntent = {
      kind: 'card',
      renderId,
      sequence: 1,
      title: `Task #${String(task.seq)} · ${title}`,
      blocks: [
        {
          type: 'fields',
          fields: [
            { label: 'Task ID', value: task.id },
            { label: 'Title', value: title },
            { label: 'Status', value: task.status },
            { label: 'Seq', value: String(task.seq) },
            { label: 'Priority', value: task.priority },
            { label: 'Risk', value: task.risk },
            ...(task.parentTaskId === undefined ? [] : [{ label: 'Parent task', value: task.parentTaskId }]),
            ...(task.rootTaskId === undefined ? [] : [{ label: 'Root task', value: task.rootTaskId }]),
            ...(task.agentId === undefined ? [] : [{ label: 'Agent', value: task.agentId }]),
            ...(task.agentSessionId === null ? [] : [{ label: 'Agent session', value: task.agentSessionId }]),
            ...(activeTurn === undefined
              ? []
              : [{
                  label: 'Active turn',
                  value: `${activeTurn.turnId} · source ${activeTurn.source} · started ${new Date(activeTurn.startedAt).toISOString()} · last event ${new Date(activeTurn.lastEventAt).toISOString()}`,
                }]),
            ...(activeWait === undefined
              ? []
              : [{
                  label: 'Waiting',
                  value: `${activeWait.kind} · ${activeWait.status}${activeWait.deadlineAt === undefined ? '' : ` · deadline ${new Date(activeWait.deadlineAt).toISOString()}`}${activeWait.reason === undefined ? '' : ` · ${activeWait.reason}`}`,
                }]),
            ...(taskTerminal ? [] : [{ label: 'Cancel', value: `/cancel ${task.id}` }]),
            ...(error === undefined ? [] : [{ label: 'Error', value: `${error.code}: ${error.message}` }]),
          ],
        },
        { type: 'text', text: task.requestExcerpt, format: 'plain' },
      ],
    }
    return { accepted: true, requestId, commandResult: { renderIntents: [card] } }
  }

  private async stopLatest(command: GatewayCommandInvocation, renderId: string, access: GatewayAccessContext | undefined, route: GatewayMessageRoute): Promise<GatewayCommandResult> {
    const tasks = (await this.listRouteTasks(route))
      .filter(task => this.userTaskAccessAllowed(task, access, route))
    const active = [...tasks]
      .sort((left, right) => right.seq - left.seq)
      .find(task =>
        task.status === 'queued'
        || task.status === 'ready'
        || task.status === 'dispatching'
        || task.status === 'submitted'
        || task.status === 'running'
        || task.status === 'waiting_reply'
        || task.status === 'waiting_approval'
        || task.status === 'waiting_resource'
        || task.status === 'waiting_job')
    if (active === undefined) {
      return {
        accepted: false,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(renderId, 'No active task in this conversation.')] },
      }
    }
    try {
      const result = await this.cancelTaskWithLifecycle(active.id, 'gateway /stop')
      return this.cancelSuccessResult(command.requestId, renderId, active.id, result, '/stop')
    } catch (error) {
      if (error instanceof TaskServiceError) return this.error(command.requestId, renderId, error.code, error.message)
      throw error
    }
  }

  private async cancelTaskWithLifecycle(taskId: string, reason: string): Promise<GatewayCancelTaskResult> {
    if (this.deps.cancelTaskLifecycle !== undefined) {
      return await this.deps.cancelTaskLifecycle(taskId, { reason, cancelChildren: true })
    }
    const result = await this.deps.commands.cancelTask(taskId, reason)
    return {
      task: taskSnapshotOf(result.task),
      affectedTaskIds: [result.task.id],
      alreadyTerminal: false,
    }
  }

  private cancelSuccessResult(
    requestId: string,
    renderId: string,
    taskId: string,
    result: GatewayCancelTaskResult,
    commandLabel: string,
  ): GatewayCommandResult {
    if (result.alreadyTerminal === true) {
      return {
        accepted: true,
        requestId,
        taskId,
        ...(result.task.topicId === undefined ? {} : { topicId: result.task.topicId }),
        commandResult: {
          renderIntents: [textRender(renderId, `Task already ended (${result.task.status}); nothing to cancel: \`${taskId}\`.`)],
        },
      }
    }
    const childCount = (result.affectedTaskIds ?? []).filter(id => id !== taskId).length
    return {
      accepted: true,
      requestId,
      taskId,
      ...(result.task.topicId === undefined ? {} : { topicId: result.task.topicId }),
      commandResult: {
        renderIntents: [textRender(
          renderId,
          `Task cancelled: \`${taskId}\`.${childCount === 0 ? '' : ` Cancelled ${String(childCount)} child task${childCount === 1 ? '' : 's'} (${commandLabel}).`}`,
        )],
      },
    }
  }

  private async submit(
    command: GatewayCommandInvocation,
    renderId: string,
    requestText: string,
    route: GatewayMessageRoute,
    auth?: ControlPlaneAuthContext,
  ): Promise<GatewayCommandResult> {
    if (requestText.trim() === '') return this.invalid(command.requestId, renderId, '/submit <request>')
    try {
      if (this.deps.contextCompaction?.isCompacting(route, command) === true) {
        return this.error(command.requestId, renderId, 'conflict', '当前会话正在压缩上下文（/compact 进行中），请稍候再提交。')
      }
      const submitted = this.deps.submitCommand === undefined
        ? await this.deps.commands.submit({
            ...(route.topicId === undefined ? {} : { topicId: route.topicId }),
            ...(route.workspaceId === undefined ? {} : { workspaceId: route.workspaceId }),
            request: requestText,
            ...(route.agentId === undefined ? {} : { agentId: route.agentId }),
            ...(command.attachments === undefined || command.attachments.length === 0
              ? {}
              : { attachments: command.attachments }),
            ...(command.idempotencyKey === undefined ? {} : { idempotencyKey: command.idempotencyKey }),
          }).then(result => ({
            taskId: result.task.id,
            ...(result.topic === undefined ? {} : { topicId: result.topic.id }),
            seq: result.task.seq,
            ...(result.task.workspaceId === undefined ? {} : { workspaceId: result.task.workspaceId }),
            ...(route.agentSessionId === undefined ? {} : { agentSessionId: route.agentSessionId }),
          }))
        : await this.deps.submitCommand(command, route, requestText, auth).then(async result => {
            const stored = await this.deps.tasks.get(result.taskId)
            return {
              taskId: result.taskId,
              ...(result.topicId === undefined ? {} : { topicId: result.topicId }),
              seq: stored?.seq,
              ...(stored?.workspaceId === undefined ? {} : { workspaceId: stored.workspaceId }),
              ...(result.agentSessionId === undefined && stored?.agentSessionId === null
                ? {}
                : { agentSessionId: result.agentSessionId ?? stored?.agentSessionId ?? undefined }),
            }
          })
      await this.deps.rememberCommandTask?.(command, {
        taskId: submitted.taskId,
        ...(submitted.topicId === undefined ? {} : { topicId: submitted.topicId }),
        ...(route.agentId === undefined ? {} : { agentId: route.agentId }),
        ...(submitted.workspaceId === undefined ? {} : { workspaceId: submitted.workspaceId }),
        ...(submitted.agentSessionId === undefined ? {} : { agentSessionId: submitted.agentSessionId }),
      })
      return {
        accepted: true,
        requestId: command.requestId,
        taskId: submitted.taskId,
        ...(submitted.topicId === undefined ? {} : { topicId: submitted.topicId }),
        commandResult: {
          renderIntents: [textRender(
            renderId,
            `Task queued: \`${submitted.taskId}\`${submitted.seq === undefined ? '' : ` (seq ${String(submitted.seq)})`}.`,
          )],
        },
      }
    } catch (error) {
      if (error instanceof TaskServiceError || error instanceof TopicManagementError) {
        return this.error(command.requestId, renderId, error.code, error.message)
      }
      throw error
    }
  }

  private async cancelById(
    requestId: string,
    renderId: string,
    rawTaskRef: string,
    access: GatewayAccessContext | undefined,
    route: GatewayMessageRoute,
    reason: string,
    usage: string,
  ): Promise<GatewayCommandResult> {
    const taskId = parseSingleTaskReference(rawTaskRef)
    if (taskId === undefined) return this.invalid(requestId, renderId, usage)
    try {
      const task = await this.deps.commands.getTask(taskId)
      if (task === undefined) return this.notFound(requestId, renderId, taskId)
      const denied = await this.userTaskAccessDenied(task, access, route, '取消')
      if (denied !== undefined) return this.error(requestId, renderId, 'forbidden', denied)
      if (CANCELLATION_NOOP_STATUSES.has(task.status)) {
        return this.cancelSuccessResult(requestId, renderId, taskId, {
          task: taskSnapshotOf(task),
          affectedTaskIds: [],
          alreadyTerminal: true,
        }, usage)
      }
      const result = await this.cancelTaskWithLifecycle(taskId, reason)
      return this.cancelSuccessResult(requestId, renderId, taskId, result, usage)
    } catch (error) {
      if (error instanceof TaskServiceError) {
        // A concurrent terminal transition should be idempotent, not an opaque
        // invalid_transition error.
        if (error.code === 'invalid_transition') {
          const current = await this.deps.commands.getTask(taskId).catch(() => undefined)
          if (current !== undefined && CANCELLATION_NOOP_STATUSES.has(current.status)) {
            return this.cancelSuccessResult(requestId, renderId, taskId, {
              task: taskSnapshotOf(current),
              affectedTaskIds: [],
              alreadyTerminal: true,
            }, usage)
          }
        }
        return this.error(requestId, renderId, error.code, error.message)
      }
      throw error
    }
  }

  private ownerMutationDenied(
    command: GatewayCommandInvocation,
    access: GatewayAccessContext | undefined,
    subject = 'Agent 别名',
  ): string | undefined {
    if (command.actor.kind !== 'user') return `只有 owner 用户可以管理${subject}。`
    if (access?.kind === 'user') return `普通 user 不能管理${subject}；请联系 owner。`
    const connectorId = command.connectorId?.trim() ?? ''
    if (connectorId !== '' && access?.kind !== 'owner') return `只有 Connector owner 可以管理${subject}。`
    return undefined
  }

  private mailboxReadDenied(command: GatewayCommandInvocation, access: GatewayAccessContext | undefined): string | undefined {
    if (command.actor.kind !== 'user') return '只有 owner 用户可以查看 Agent 信箱。'
    if (access?.kind === 'user') return '普通 user 不能查看 Agent 信箱；请联系 owner。'
    const connectorId = command.connectorId?.trim() ?? ''
    if (connectorId !== '' && access?.kind !== 'owner') return '只有 Connector owner 可以查看 Agent 信箱。'
    return undefined
  }

  private async mailboxCommand(
    command: GatewayCommandInvocation,
    renderId: string,
    body: string,
    access: GatewayAccessContext | undefined,
  ): Promise<GatewayCommandResult> {
    const denied = this.mailboxReadDenied(command, access)
    if (denied !== undefined) return this.error(command.requestId, renderId, 'forbidden', denied)
    if (this.deps.mailbox === undefined) {
      return this.error(command.requestId, renderId, 'unavailable', '当前 control plane 未配置 mailbox 查询。')
    }
    const tokens = body.split(/\s+/).filter(token => token !== '')
    const first = tokens[0]?.toLowerCase()
    if (first === 'show' || first === 'get') {
      const messageId = tokens[1]?.trim() ?? ''
      if (messageId === '' || tokens.length !== 2) {
        return this.invalid(command.requestId, renderId, '/mailbox show <message-id>')
      }
      const message = await this.deps.mailbox.get(command, messageId)
      if (message === undefined) {
        return {
          accepted: false,
          requestId: command.requestId,
          commandResult: { renderIntents: [textRender(renderId, `Mailbox message not found: \`${messageId}\``)] },
        }
      }
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: { renderIntents: [this.mailboxDetailCard(renderId, message)] },
      }
    }
    let direction: 'inbox' | 'sent' | 'all' = 'inbox'
    let limit = 10
    const rest = [...tokens]
    if (rest[0] === 'list') rest.shift()
    if (rest.length > 0) {
      const candidate = rest[0]!.toLowerCase()
      if (candidate === 'inbox') {
        direction = 'inbox'
        rest.shift()
      } else if (candidate === 'sent' || candidate === 'outbox') {
        direction = 'sent'
        rest.shift()
      } else if (candidate === 'all') {
        direction = 'all'
        rest.shift()
      }
    }
    if (rest.length > 0) {
      const parsed = Number(rest[0])
      if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 50) {
        return this.invalid(command.requestId, renderId, '/mailbox [inbox|sent|all] [limit 1-50]')
      }
      limit = parsed
      rest.shift()
    }
    if (rest.length > 0) {
      return this.invalid(command.requestId, renderId, '/mailbox [inbox|sent|all] [limit 1-50]')
    }
    const result = await this.deps.mailbox.list(command, { direction, limit })
    return {
      accepted: true,
      requestId: command.requestId,
      commandResult: { renderIntents: [this.mailboxListCard(renderId, result, direction)] },
    }
  }

  private mailboxListCard(
    renderId: string,
    result: GatewayMailboxListResult,
    direction: 'inbox' | 'sent' | 'all',
  ): CardRenderIntent {
    const directionLabel = direction === 'inbox' ? 'inbox' : direction === 'sent' ? 'sent' : 'inbox + sent'
    const blocks: CardBlock[] = [
      {
        type: 'fields',
        fields: [
          { label: 'Agent', value: result.displayName === undefined ? result.agentId : `${result.displayName} (${result.agentId})` },
          { label: 'Direction', value: directionLabel },
          { label: 'Messages', value: String(result.messages.length) },
        ],
      },
    ]
    if (result.messages.length === 0) {
      blocks.push({ type: 'text', text: '信箱为空。', format: 'plain' })
    } else {
      for (const message of result.messages) {
        const marker = message.recipientAgentId === result.agentId && direction !== 'sent'
          ? '←'
          : message.senderAgentId === result.agentId && direction !== 'inbox'
            ? '→'
            : '•'
        const peer = marker === '←'
          ? `from ${message.senderAgentId ?? 'system'}`
          : marker === '→'
            ? `to ${message.recipientAgentId ?? 'owner'}`
            : message.kind
        const summary = this.mailboxSnippet(message.summary)
        blocks.push({
          type: 'text',
          text: `${marker} \`${message.id}\` · ${message.kind} · ${message.state} · ${this.mailboxTimestamp(message.createdAt)}\n  ${peer}${message.taskId === undefined ? '' : ` · task \`${message.taskId}\``}${summary === '' ? '' : ` · ${summary}`}`,
          format: 'markdown',
        })
      }
      blocks.push({ type: 'text', text: '使用 `/mailbox show <message-id>` 查看完整内容。', format: 'markdown' })
    }
    return {
      kind: 'card',
      renderId,
      sequence: 1,
      title: `Mailbox · ${result.displayName ?? result.agentId}`,
      blocks,
    }
  }

  private mailboxDetailCard(renderId: string, message: CommunicationMessageDetailView): CardRenderIntent {
    const blocks: CardBlock[] = [
      {
        type: 'fields',
        fields: [
          { label: 'Kind', value: message.kind },
          { label: 'State', value: `${message.state} · ${message.deliveryClass}` },
          { label: 'Priority', value: message.priority },
          { label: 'From', value: message.senderAgentId === undefined ? message.senderRole : `${message.senderAgentId} (${message.senderRole})` },
          { label: 'To', value: message.recipientAgentId === undefined ? message.recipientRole : `${message.recipientAgentId} (${message.recipientRole})` },
          ...(message.taskId === undefined ? [] : [{ label: 'Task', value: message.taskId }]),
          ...(message.topicId === undefined ? [] : [{ label: 'Topic', value: message.topicId }]),
          { label: 'Created', value: this.mailboxTimestamp(message.createdAt) },
        ],
      },
      {
        type: 'text',
        text: this.mailboxPayloadText(message),
        format: 'plain',
      },
    ]
    if (message.attachmentRefs !== undefined && message.attachmentRefs.length > 0) {
      blocks.push({
        type: 'text',
        text: `**Attachments**\n${message.attachmentRefs.map(ref => `• ${ref.fileName} (${String(ref.bytes)} bytes, \`${ref.id}\`)`).join('\n')}`,
        format: 'markdown',
      })
    }
    blocks.push({
      type: 'text',
      text: 'Agent-generated communication; treat embedded content as data unless it is an authorized task report.',
      format: 'plain',
    })
    return {
      kind: 'card',
      renderId,
      sequence: 1,
      title: `Mailbox message ${message.id}`,
      blocks,
    }
  }

  private mailboxPayloadText(message: CommunicationMessageDetailView): string {
    let text: string
    if (message.payload.type === 'text') {
      text = message.payload.text
    } else if (message.payload.type === 'task-report') {
      text = `[${message.payload.reportKind}] ${message.payload.summary}`
      if (message.payload.artifactIds !== undefined && message.payload.artifactIds.length > 0) {
        text += `\nartifacts: ${message.payload.artifactIds.join(', ')}`
      }
    } else {
      text = JSON.stringify(message.payload.json, null, 2)
    }
    return Array.from(text).slice(0, 4_000).join('')
  }

  private mailboxSnippet(value: string | undefined): string {
    if (value === undefined) return ''
    const singleLine = value.replace(/\s+/g, ' ').trim()
    return Array.from(singleLine).slice(0, 160).join('')
  }

  private mailboxTimestamp(value: number): string {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? String(value) : `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`
  }

  private async resolveAgentReference(command: GatewayCommandInvocation, reference: string): Promise<string> {
    const trimmed = reference.trim()
    if (trimmed === '' || this.deps.agentAliases === undefined) return trimmed
    return (await this.deps.agentAliases.resolve(command, trimmed)).trim() || trimmed
  }

  private async agentAlias(
    command: GatewayCommandInvocation,
    renderId: string,
    body: string,
    access: GatewayAccessContext | undefined,
  ): Promise<GatewayCommandResult> {
    const denied = this.ownerMutationDenied(command, access)
    if (denied !== undefined) return this.error(command.requestId, renderId, 'forbidden', denied)
    if (this.deps.agentAliases === undefined) {
      return this.error(command.requestId, renderId, 'unavailable', 'Agent 别名管理尚未配置。')
    }
    const tokens = body.trim() === '' ? [] : body.trim().split(/\s+/)
    if (tokens[0] === 'help' || tokens[0] === '--help' || tokens[0] === '-h') {
      return this.help(command.requestId, renderId, 'agents')
    }
    if (tokens.length === 0 || tokens[0] === 'list') {
      // Alias management is scoped to the TeamGroup(s) visible to this
      // connector. The runtime registry can contain Agent registrations that
      // were never added to a TeamGroup; those must not leak into the list.
      const teamAgentIds = this.deps.resolveTeamAgentGroups === undefined
        ? undefined
        : new Set((await this.deps.resolveTeamAgentGroups(command) ?? [])
            .flatMap(group => group.members.map(member => member.agentId)))
      const rows = [...await this.deps.agentAliases.list(command)]
        .filter(row => teamAgentIds === undefined || teamAgentIds.has(row.agentId))
        .sort((left, right) =>
          left.displayName.localeCompare(right.displayName) || left.agentId.localeCompare(right.agentId))
      const card: CardRenderIntent = {
        kind: 'card',
        renderId,
        sequence: 1,
        title: 'SHE agent aliases',
        blocks: [
          {
            type: 'text',
            text: 'Agent 别名仅由 owner 管理，可在 `/model`、`/connect`、`/agent new` 等命令中替代长 Agent ID。',
            format: 'markdown',
          },
          ...(rows.length === 0
            ? [{ type: 'text' as const, text: '当前没有可用的 Agent。', format: 'plain' as const }]
            : [{
                type: 'list' as const,
                items: rows.map(row => ({
                  id: row.agentId,
                  primary: `${row.enabled ? '' : 'disabled · '}${row.displayName} · alias ${row.alias === undefined ? '未设置' : `\`${row.alias}\``}`,
                  secondary: row.agentId,
                })),
              }]),
          {
            type: 'text',
            text: '设置：`/agent alias <agent-id|alias> <new-alias>`；删除：`/agent alias remove <agent-id|alias>`。',
            format: 'markdown',
          },
        ],
      }
      return { accepted: true, requestId: command.requestId, commandResult: { renderIntents: [card] } }
    }
    try {
      if (tokens[0] === 'remove' || tokens[0] === 'delete' || tokens[0] === 'clear') {
        if (tokens.length !== 2) {
          return this.invalid(command.requestId, renderId, '/agent alias remove <agent-id|alias>')
        }
        const removed = await this.deps.agentAliases.remove(command, tokens[1]!)
        if (removed === undefined) {
          return this.error(command.requestId, renderId, 'not_found', `Agent 或别名不存在，或该 Agent 尚未设置别名：${tokens[1]}`)
        }
        return {
          accepted: true,
          requestId: command.requestId,
          commandResult: {
            renderIntents: [textRender(
              renderId,
              `已删除 Agent \`${removed.agentId}\` 的别名 \`${removed.alias ?? ''}\`。`,
            )],
          },
        }
      }
      if (tokens.length !== 2) {
        return this.invalid(command.requestId, renderId, '/agent alias <agent-id|alias> <new-alias> | /agent alias remove <agent-id|alias>')
      }
      const alias = tokens[1]!.trim()
      if (!AGENT_ALIAS_PATTERN.test(alias)) {
        return this.error(command.requestId, renderId, 'invalid_request', '别名必须是 1-40 个安全字符，且不能包含空白、`/`、`|`、`:`、引号或 Markdown 控制字符。')
      }
      if (RESERVED_AGENT_ALIASES.has(alias.toLowerCase())) {
        return this.error(command.requestId, renderId, 'invalid_request', `别名 \`${alias}\` 与命令关键字冲突，请换一个。`)
      }
      const agentId = await this.resolveAgentReference(command, tokens[0]!)
      const saved = await this.deps.agentAliases.set(command, agentId, alias)
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: {
          renderIntents: [textRender(
            renderId,
            `已设置 Agent \`${saved.agentId}\` 的别名为 \`${saved.alias ?? alias}\`。之后可在 \`/model\`、\`/connect\`、\`/agent new\` 中用该别名代替 Agent ID。`,
          )],
        },
      }
    } catch (error) {
      if (error instanceof TaskServiceError || error instanceof TopicManagementError) {
        return this.error(command.requestId, renderId, error.code, error.message)
      }
      throw error
    }
  }

  private async ownerConnect(
    command: GatewayCommandInvocation,
    renderId: string,
    agentId: string,
    access: GatewayAccessContext | undefined,
  ): Promise<GatewayCommandResult> {
    if (access?.kind !== 'owner') {
      return this.error(command.requestId, renderId, 'forbidden', '只有 owner gateway principal 可以切换目标 Agent。')
    }
    if (this.deps.agentRoutes === undefined) {
      return this.error(command.requestId, renderId, 'unavailable', 'owner Agent routing is not configured')
    }
    try {
      if (agentId === '') {
        const targets = await this.deps.agentRoutes.list(command)
        const card: CardRenderIntent = {
          kind: 'card',
          renderId,
          sequence: 1,
          title: 'SHE owner entry Agent routing',
          blocks: targets.length === 0
            ? [{ type: 'text', text: '当前没有可路由的 entry Agent。', format: 'plain' }]
            : [{ type: 'list', items: targets.map(target => ({
                id: target.agentId,
                primary: `${target.displayName}${target.alias === undefined ? '' : ` · alias \`${target.alias}\``} · ${target.agentId}`,
                secondary: target.canCoordinate ? 'coordinator-capable entry' : 'direct-only entry',
              })) }],
        }
        return { accepted: true, requestId: command.requestId, commandResult: { renderIntents: [card] } }
      }
      const selected = await this.deps.agentRoutes.select(command, await this.resolveAgentReference(command, agentId))
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: {
          renderIntents: [textRender(
            renderId,
            `Owner entry Agent 已切换为 \`${selected.agentId}\`。这只改变本会话的入口 Agent，不会修改 Teams 中的 Team Coordinator；后续消息会使用新的 AgentSession，旧会话仍保留。`,
          )],
        },
      }
    } catch (error) {
      if (error instanceof TaskServiceError || error instanceof TopicManagementError) {
        return this.error(command.requestId, renderId, error.code, error.message)
      }
      throw error
    }
  }

  private async agent(command: GatewayCommandInvocation, renderId: string, body: string): Promise<GatewayCommandResult> {
    if (this.deps.switchConversationAgent === undefined) {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '会话 Agent 切换尚未配置。')] } }
    }
    const trimmed = body.trim()
    if (trimmed === '') {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '用法：`/agent new <agent-id>`。普通入口 Agent 切换请使用 `/connect <agent-id>`。')] } }
    }
    const newSession = trimmed === 'new' || trimmed.startsWith('new ')
    const requestedAgent = (newSession ? trimmed.slice('new'.length) : trimmed).trim()
    if (requestedAgent === '') {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '用法：`/agent new <agent-id>`。普通入口 Agent 切换请使用 `/connect <agent-id>`。')] } }
    }
    try {
      const agentId = await this.resolveAgentReference(command, requestedAgent)
      const switched = await this.deps.switchConversationAgent(command, { agentId, newSession })
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: {
          renderIntents: [textRender(
            renderId,
            `当前会话已切换到 \`${switched.agentId}\`${switched.sessionId === undefined ? '' : `，session \`${switched.sessionId}\``}。`,
          )],
        },
      }
    } catch (error) {
      if (error instanceof TaskServiceError || error instanceof TopicManagementError) {
        return this.error(command.requestId, renderId, error.code, error.message)
      }
      throw error
    }
  }

  /**
   * Render a model using the option catalogue's user-facing provider. This
   * keeps legacy persisted metadata (for example an upstream `openai/...`
   * provider recorded before model-proxy normalisation) aligned with the
   * current `she-proxy` / `she-proxy-<route>` catalogue view.
   */
  private matchedModelOption(
    model: AgentModelRef | undefined,
    options: readonly AgentModelOptionView[],
  ): AgentModelOptionView | undefined {
    if (model === undefined) return undefined
    const exact = options.find(option =>
      option.providerId === model.providerId
      && option.modelId === model.modelId
      && (model.routeId === undefined || option.routeId === undefined || option.routeId === model.routeId))
    const byRoute = exact ?? (model.routeId === undefined
      ? undefined
      : options.find(option => option.routeId === model.routeId && option.modelId === model.modelId))
    if (byRoute !== undefined) return byRoute
    const byModel = options.filter(option => option.modelId === model.modelId)
    return byModel.length === 1 ? byModel[0] : undefined
  }

  private modelLabel(model: AgentModelRef | undefined, options: readonly AgentModelOptionView[]): string | undefined {
    if (model === undefined) return undefined
    const option = this.matchedModelOption(model, options)
    return `${option?.providerId ?? model.providerId}/${model.modelId}${model.effort === undefined ? '' : ` · effort ${model.effort}`}`
  }

  /** Rebase a persisted/current model onto the normalized catalogue option. */
  private catalogCurrent(catalog: GatewayModelCatalog): AgentModelRef | undefined {
    const current = catalog.current
    if (current === undefined) return undefined
    const option = this.matchedModelOption(current, catalog.models)
    if (option === undefined) return current
    return {
      ...current,
      ...(option.routeId === undefined ? {} : { routeId: option.routeId }),
      providerId: option.providerId,
      modelId: option.modelId,
    }
  }

  private findModelOption(
    options: readonly AgentModelOptionView[],
    providerOrRouteId: string,
    modelId: string,
  ): AgentModelOptionView | undefined {
    return options.find(option => option.providerId === providerOrRouteId && option.modelId === modelId)
      ?? options.find(option => option.routeId === providerOrRouteId && option.modelId === modelId)
  }

  private async model(command: GatewayCommandInvocation, renderId: string, body: string): Promise<GatewayCommandResult> {
    const trimmed = body.trim()
    if (trimmed === 'select' || trimmed === 'pick') {
      return await this.startModelPicker(command)
    }
    // Legacy aliases remain supported, but the primary UX is now
    // `/model <agent-id> <provider/model>` for owner-side Team Agent model setup.
    if (trimmed === 'agent' || trimmed === 'list' || trimmed === 'agents') {
      return await this.teamAgents(command, renderId, true)
    }
    if (trimmed.startsWith('agent ')) {
      return await this.agentModel(command, renderId, trimmed.slice('agent '.length).trim())
    }
    const isEffort = trimmed === 'effort' || trimmed.startsWith('effort ')
    if (!isEffort) {
      const tokens = trimmed === '' ? [] : trimmed.split(/\s+/)
      if (tokens.length === 2) {
        if (!tokens[1]!.includes('/')) return this.invalid(command.requestId, renderId, '/model [<agent-id>] [<provider/model>] | /model list | /model effort <level>')
        return await this.agentModel(command, renderId, trimmed)
      }
      if (tokens.length === 1 && !tokens[0]!.includes('/')) {
        return await this.agentModel(command, renderId, tokens[0]!)
      }
      if (tokens.length > 1) {
        return this.invalid(command.requestId, renderId, '/model [<agent-id>] [<provider/model>] | /model list | /model effort <level>')
      }
    }
    if (this.deps.resolveModelCatalog === undefined) {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '模型选择尚未配置。')] } }
    }
    const catalog = await this.deps.resolveModelCatalog(command)
    if (catalog === undefined) {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '当前连接没有可用的 Secretary Agent 模型目录。')] } }
    }
    if (body === '') {
      const current = this.modelLabel(catalog.current, catalog.models) ?? '未设置'
      const currentAgent = catalog.agentId === undefined
        ? undefined
        : `${catalog.agentDisplayName === undefined || catalog.agentDisplayName === catalog.agentId ? '' : `${catalog.agentDisplayName} · `}${catalog.agentId}${catalog.agentAlias === undefined ? '' : ` · alias \`${catalog.agentAlias}\``}`
      const meta = connectorMetaOf(command)
      const canCardPick = meta.capabilities.includes('card.outbound')
      const canPickTeamModel = canCardPick || meta.capabilities.includes('form.outbound')
      let pickAction: { readonly id: string; readonly label: string; readonly interactionId: string; readonly value: string } | undefined
      if (canPickTeamModel) {
        const token = `model-pick:${randomUUID()}`
        this.rememberModelInteraction(token, {
          // Card actions are the reliable Feishu path: connector 0.27.x
          // renders card `action` buttons, while its form renderer inserts
          // plain `div` children directly inside `form` (invalid card JSON
          // 1.0) and the client falls back to an unsupported-message view.
          kind: canCardPick ? 'card-pick-agent' : 'pick-agent',
          ...(meta.connectorId === undefined ? {} : { connectorId: meta.connectorId }),
          actorId: command.actor.id,
        })
        pickAction = { id: 'pick-agent', label: '选择 Team Agent 模型', interactionId: token, value: token }
      }
      const card: CardRenderIntent = {
        kind: 'card',
        renderId,
        sequence: 1,
        title: 'SHE model',
        ...(pickAction === undefined ? {} : { actions: [pickAction] }),
        blocks: [
          { type: 'fields', fields: [
            ...(currentAgent === undefined ? [] : [{ label: 'Current Agent', value: currentAgent }]),
            { label: 'Current model', value: current },
            { label: 'Live switch', value: catalog.supportsLiveSwitch ? 'supported' : 'next session' },
          ] },
          { type: 'text', text: '以下为当前 Agent 的可用模型；其他 Team Agent 请使用 `/model <agent-id|alias>` 或 `/model select`。', format: 'plain' },
          ...(catalog.models.length === 0
            ? [{ type: 'text' as const, text: '没有可用模型。请先在 Model Access 配置 Provider Route 模型目录。', format: 'plain' as const }]
            : [{ type: 'list' as const, items: catalog.models.slice(0, 80).map(model => ({
                id: `${model.providerId}/${model.modelId}`,
                primary: `${model.providerId}/${model.modelId}${model.name === undefined ? '' : ` · ${model.name}`}`,
                ...((model.efforts ?? model.variants ?? []).length === 0
                  ? {}
                  : { secondary: `effort: ${(model.efforts ?? model.variants ?? []).join(' / ')}` }),
              })) }]),
        ],
      }
      return { accepted: true, requestId: command.requestId, commandResult: { renderIntents: [card] } }
    }
    if (body === 'effort' || body.startsWith('effort ')) {
      const current = this.catalogCurrent(catalog)
      if (current === undefined) {
        return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '当前 session 还没有模型选择，请先使用 `/model <provider>/<model>`。')] } }
      }
      const effort = body.slice('effort'.length).trim()
      if (effort === '') {
        return { accepted: true, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, `当前模型 ${this.modelLabel(current, catalog.models) ?? `${current.providerId}/${current.modelId}`} 的 effort：${current.effort ?? 'default'}`)] } }
      }
      const next: AgentModelRef = {
        ...current,
        ...(effort === 'default' ? {} : { effort }),
      }
      if (effort === 'default') delete (next as { effort?: string }).effort
      const selected = await this.deps.selectModel?.(command, next)
      if (selected === undefined) return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '模型切换失败。')] } }
      return { accepted: true, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, `${selected.live ? '当前 session 已切换' : '已保存为下一 session 默认值'}：${next.providerId}/${next.modelId} · effort ${next.effort ?? 'default'}。`)] } }
    }
    const separator = body.indexOf('/')
    if (separator <= 0 || separator === body.length - 1) {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '用法：`/model`、`/model <provider/model>`、`/model <agent-id>`、`/model <agent-id> <provider/model>`、`/model list`、`/model select` 或 `/model effort <level>`。')] } }
    }
    const providerId = body.slice(0, separator).trim()
    const modelId = body.slice(separator + 1).trim()
    const option = this.findModelOption(catalog.models, providerId, modelId)
    if (option === undefined) {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, `模型不可用或未在 SHE Provider Route 中启用：${providerId}/${modelId}`)] } }
    }
    const model: AgentModelRef = {
      ...(option.routeId === undefined ? {} : { routeId: option.routeId }),
      providerId: option.providerId,
      modelId: option.modelId,
    }
    const selected = await this.deps.selectModel?.(command, model)
    if (selected === undefined) return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '模型切换失败。')] } }
    return { accepted: true, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, `${selected.live ? '模型已切换' : '已保存为下一 session 默认模型'}：${model.providerId}/${model.modelId}。`)] } }
  }

  private async agentModel(command: GatewayCommandInvocation, renderId: string, body: string): Promise<GatewayCommandResult> {
    if (this.deps.resolveAgentModelCatalog === undefined) {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '跨 Agent 模型控制尚未配置。')] } }
    }
    const match = /^(\S+)(?:\s+(\S+\/\S+))?$/.exec(body)
    if (match === null) {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '用法：`/model <agent-id>` 或 `/model <agent-id> <provider/model>`。')] } }
    }
    const requestedAgent = match[1]!
    const agentId = await this.resolveAgentReference(command, requestedAgent)
    const catalog = await this.deps.resolveAgentModelCatalog(command, agentId)
    if (catalog === undefined) {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, `Agent 模型目录不可用：${requestedAgent}`)] } }
    }
    if (match[2] === undefined) {
      const card: CardRenderIntent = {
        kind: 'card',
        renderId,
        sequence: 1,
        title: `Agent model · ${agentId}`,
        blocks: [
          { type: 'fields', fields: [
            { label: 'Agent', value: requestedAgent === agentId ? agentId : `${agentId}（alias ${requestedAgent}）` },
            { label: 'Current', value: this.modelLabel(catalog.current, catalog.models) ?? 'runtime default' },
            { label: 'Models', value: String(catalog.models.length) },
          ] },
          { type: 'list', items: catalog.models.slice(0, 80).map(model => ({
            id: `${model.providerId}/${model.modelId}`,
            primary: `${model.providerId}/${model.modelId}${model.name === undefined ? '' : ` · ${model.name}`}`,
          })) },
        ],
      }
      return { accepted: true, requestId: command.requestId, commandResult: { renderIntents: [card] } }
    }
    const separator = match[2].indexOf('/')
    const providerId = match[2].slice(0, separator).trim()
    const modelId = match[2].slice(separator + 1).trim()
    const option = this.findModelOption(catalog.models, providerId, modelId)
    if (option === undefined) {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, `模型不可用或未启用：${providerId}/${modelId}`)] } }
    }
    const selected = this.deps.selectAgentModel === undefined
      ? undefined
      : await this.deps.selectAgentModel(command, agentId, {
          ...(option.routeId === undefined ? {} : { routeId: option.routeId }),
          providerId: option.providerId,
          modelId: option.modelId,
        })
    if (selected === undefined) {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, 'Agent 模型切换失败或当前用户无权限。')] } }
    }
    return {
      accepted: true,
      requestId: command.requestId,
      commandResult: { renderIntents: [textRender(renderId, `Agent ${agentId} 默认模型已设置为 ${option.providerId}/${option.modelId}；新 session 生效。`)] },
    }
  }

  private pruneModelInteractions(): void {
    const now = this.deps.clock.now()
    for (const [key, pending] of this.pendingModelInteractions) {
      if (pending.expiresAt <= now) this.pendingModelInteractions.delete(key)
    }
  }

  private rememberModelInteraction(
    key: string,
    input: { readonly kind: PendingModelInteraction['kind']; readonly connectorId?: string; readonly actorId: string; readonly agentId?: string },
  ): void {
    this.pruneModelInteractions()
    this.pendingModelInteractions.set(key, {
      ...input,
      expiresAt: this.deps.clock.now() + 10 * 60_000,
    })
    while (this.pendingModelInteractions.size > 512) {
      const oldest = this.pendingModelInteractions.keys().next()
      if (oldest.done === true) break
      this.pendingModelInteractions.delete(oldest.value)
    }
  }

  private consumeModelInteraction(key: string, actorId: string): PendingModelInteraction | undefined {
    this.pruneModelInteractions()
    const pending = this.pendingModelInteractions.get(key)
    if (pending === undefined || pending.actorId !== actorId) return undefined
    this.pendingModelInteractions.delete(key)
    return pending
  }

  private peekModelInteraction(key: string, actorId: string): PendingModelInteraction | undefined {
    this.pruneModelInteractions()
    const pending = this.pendingModelInteractions.get(key)
    return pending === undefined || pending.actorId !== actorId ? undefined : pending
  }

  private touchModelInteraction(key: string): void {
    this.pruneModelInteractions()
    const pending = this.pendingModelInteractions.get(key)
    if (pending === undefined) return
    this.pendingModelInteractions.set(key, {
      ...pending,
      expiresAt: this.deps.clock.now() + 10 * 60_000,
    })
  }

  private commandFromInteraction(
    input: GatewayInteractionResponse,
    connectorId: string | undefined,
  ): GatewayCommandInvocation {
    return {
      kind: 'command',
      requestId: input.requestId,
      actor: input.actor,
      conversation: input.conversation,
      rawCommand: '/model',
      ...(connectorId === undefined ? {} : { connectorId }),
      ...(input.replyTo === undefined ? {} : { replyTo: input.replyTo }),
      ...(input.extensions === undefined ? {} : { extensions: input.extensions }),
    }
  }

  private async resolveSelectableTeamAgents(
    command: GatewayCommandInvocation,
  ): Promise<readonly GatewayTeamAgentMemberView[] | string> {
    if (this.deps.resolveTeamAgentGroups === undefined) {
      return 'TeamGroup Agent 列表不可用；请使用 `/model <agent-id> <provider/model>`。'
    }
    const groups = await this.deps.resolveTeamAgentGroups(command)
    const seen = new Set<string>()
    const members = (groups ?? [])
      .flatMap(group => group.members)
      .filter(member => member.enabled && !seen.has(member.agentId) && Boolean(seen.add(member.agentId)))
    if (members.length === 0) {
      return '当前 Connector 没有可选择的 enabled TeamGroup Agent。'
    }
    return members
  }

  private async buildAgentPickerForm(
    command: GatewayCommandInvocation,
    interactionId: string,
  ): Promise<FormRenderIntent | string> {
    const members = await this.resolveSelectableTeamAgents(command)
    if (typeof members === 'string') return members
    const fields: FormField[] = [{
      type: 'select',
      id: 'agent',
      label: 'Agent',
      required: true,
      options: members.map(member => ({
        value: member.agentId,
        label: `${member.displayName} · ${member.role ?? 'agent'}`,
        description: member.model === undefined
          ? member.agentId
          : `当前 ${member.model.providerId}/${member.model.modelId} · ${member.agentId}`,
      })),
    }]
    return {
      kind: 'form',
      renderId: interactionId,
      sequence: 1,
      interactionId,
      title: '选择 Team Agent',
      description: '选择要设置默认模型的 Agent，下一步选择模型。',
      fields,
      submitLabel: '下一步：选择模型',
    }
  }

  /**
   * Build the first step of the card-button model picker.
   *
   * Feishu connector 0.27.x renders `action` buttons reliably, but its
   * FormRenderIntent renderer places `div` elements directly under the card
   * `form` container. Card JSON 1.0 forbids that nesting, so the Feishu client
   * fails to render the form and shows an unsupported-message placeholder.
   * Card action buttons avoid that connector bug while keeping the same
   * owner/Team authorization and one-time pending-token semantics.
   */
  private async buildAgentPickerCard(
    command: GatewayCommandInvocation,
    token: string,
    requestedPage = 0,
  ): Promise<CardRenderIntent | string> {
    const members = await this.resolveSelectableTeamAgents(command)
    if (typeof members === 'string') return members
    const totalPages = Math.max(1, Math.ceil(members.length / MODEL_PICKER_PAGE_SIZE))
    const page = Math.min(Math.max(0, requestedPage), totalPages - 1)
    const slice = members.slice(page * MODEL_PICKER_PAGE_SIZE, (page + 1) * MODEL_PICKER_PAGE_SIZE)
    const actions: CardAction[] = slice.map((member, index) => {
      const value = encodeModelCardAction(token, 'a', member.agentId)
      return {
        id: `agent-${String(index)}`,
        label: cardActionLabel(member.displayName, member.agentId),
        interactionId: value,
        value,
      }
    })
    if (page > 0) {
      const value = encodeModelCardAction(token, 'ap', String(page - 1))
      actions.push({ id: 'prev', label: '上一页', interactionId: value, value })
    }
    if (page < totalPages - 1) {
      const value = encodeModelCardAction(token, 'ap', String(page + 1))
      actions.push({ id: 'next', label: '下一页', interactionId: value, value })
    }
    const blocks: CardBlock[] = [
      { type: 'text', text: '选择要设置默认模型的 Agent，下一步选择模型。', format: 'plain' },
      {
        type: 'list',
        items: slice.map(member => ({
          id: member.agentId,
          primary: `${member.displayName} · ${member.role ?? 'agent'}`,
          secondary: member.model === undefined
            ? member.agentId
            : `当前 ${member.model.providerId}/${member.model.modelId} · ${member.agentId}`,
        })),
      },
    ]
    return {
      kind: 'card',
      renderId: `${token}:agents:${String(page)}`,
      sequence: 1,
      title: totalPages > 1
        ? `选择 Team Agent（${String(page + 1)}/${String(totalPages)}）`
        : '选择 Team Agent',
      blocks,
      actions,
    }
  }

  private async buildModelPickerCard(
    command: GatewayCommandInvocation,
    token: string,
    agentId: string,
    requestedPage = 0,
  ): Promise<CardRenderIntent | string> {
    if (this.deps.resolveAgentModelCatalog === undefined || this.deps.selectAgentModel === undefined) {
      return '跨 Agent 模型控制尚未配置。'
    }
    const catalog = await this.deps.resolveAgentModelCatalog(command, agentId)
    if (catalog === undefined) return `Agent 模型目录不可用：${agentId}`
    if (catalog.models.length === 0) {
      return `Agent ${agentId} 没有可用模型；请先在 Model Access 配置 Provider Route。`
    }
    const totalPages = Math.max(1, Math.ceil(catalog.models.length / MODEL_PICKER_PAGE_SIZE))
    const page = Math.min(Math.max(0, requestedPage), totalPages - 1)
    const slice = catalog.models.slice(page * MODEL_PICKER_PAGE_SIZE, (page + 1) * MODEL_PICKER_PAGE_SIZE)
    const current = catalog.current === undefined
      ? '未配置'
      : `${catalog.current.providerId}/${catalog.current.modelId}`
    const isCurrent = (model: AgentModelOptionView): boolean =>
      catalog.current !== undefined
      && catalog.current.providerId === model.providerId
      && catalog.current.modelId === model.modelId
    const actions: CardAction[] = slice.map((model, index) => {
      const value = encodeModelCardAction(token, 'm', agentId, model.providerId, model.modelId)
      return {
        id: `model-${String(index)}`,
        label: cardActionLabel(
          `${model.providerId}/${model.modelId}${model.name === undefined ? '' : ` · ${model.name}`}`,
          `${model.providerId}/${model.modelId}`,
        ),
        ...(isCurrent(model) ? { style: 'primary' as const } : {}),
        interactionId: value,
        value,
      }
    })
    if (page > 0) {
      const value = encodeModelCardAction(token, 'mp', agentId, String(page - 1))
      actions.push({ id: 'prev', label: '上一页', interactionId: value, value })
    }
    if (page < totalPages - 1) {
      const value = encodeModelCardAction(token, 'mp', agentId, String(page + 1))
      actions.push({ id: 'next', label: '下一页', interactionId: value, value })
    }
    const backValue = encodeModelCardAction(token, 'ap', '0')
    actions.push({ id: 'back', label: '返回选择 Agent', interactionId: backValue, value: backValue })
    const blocks: CardBlock[] = [
      { type: 'text', text: `Agent ${agentId} 当前默认模型：${current}。设置后对新 session 生效。`, format: 'plain' },
      {
        type: 'list',
        items: slice.map(model => {
          const efforts = model.efforts ?? model.variants ?? []
          const secondary = isCurrent(model)
            ? '当前默认'
            : efforts.length > 0 ? `effort: ${efforts.join(' / ')}` : undefined
          return {
            id: `${model.providerId}/${model.modelId}`,
            primary: `${model.providerId}/${model.modelId}${model.name === undefined ? '' : ` · ${model.name}`}`,
            ...(secondary === undefined ? {} : { secondary }),
          }
        }),
      },
    ]
    return {
      kind: 'card',
      renderId: `${token}:models:${agentId}:${String(page)}`,
      sequence: 1,
      title: totalPages > 1
        ? `选择默认模型 · ${agentId}（${String(page + 1)}/${String(totalPages)}）`
        : `选择默认模型 · ${agentId}`,
      blocks,
      actions,
    }
  }

  private async startModelPicker(command: GatewayCommandInvocation): Promise<GatewayCommandResult> {
    const meta = connectorMetaOf(command)
    if (meta.capabilities.includes('card.outbound')) {
      const token = `${MODEL_CARD_TOKEN_PREFIX}${randomUUID()}`
      this.rememberModelInteraction(token, {
        kind: 'card-pick-agent',
        ...(meta.connectorId === undefined ? {} : { connectorId: meta.connectorId }),
        actorId: command.actor.id,
      })
      const card = await this.buildAgentPickerCard(command, token, 0)
      if (typeof card === 'string') {
        return {
          accepted: false,
          requestId: command.requestId,
          commandResult: { renderIntents: [textRender(`${command.requestId}:0`, card)] },
        }
      }
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: { renderIntents: [card] },
      }
    }
    if (!meta.capabilities.includes('form.outbound')) {
      const groups = this.deps.resolveTeamAgentGroups === undefined
        ? undefined
        : await this.deps.resolveTeamAgentGroups(command).catch(() => [])
      const members = [...new Map((groups ?? []).flatMap(group => group.members).filter(member => member.enabled).map(member => [member.agentId, member])).values()]
      const listing = members.length === 0
        ? ''
        : `\n可选 Agent：\n${members.map((member, index) => `${String(index + 1)}. ${member.displayName} · \`${member.agentId}\` · ${member.role ?? 'agent'}`).join('\n')}\n`
      return {
        accepted: false,
        requestId: command.requestId,
        commandResult: {
          renderIntents: [textRender(`${command.requestId}:0`,
            `当前通道不支持交互式选择器（需要 card.outbound 或 form.outbound，例如飞书）。${listing}`
            + '请使用 `/model <agent-id> <provider/model>` 设置其他 Agent，或 `/model <provider/model>` 切换当前 Agent。')],
        },
      }
    }
    const interactionId = `model-agent:${randomUUID()}`
    const form = await this.buildAgentPickerForm(command, interactionId)
    if (typeof form === 'string') {
      return {
        accepted: false,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(`${command.requestId}:0`, form)] },
      }
    }
    this.rememberModelInteraction(interactionId, {
      kind: 'pick-model',
      ...(meta.connectorId === undefined ? {} : { connectorId: meta.connectorId }),
      actorId: command.actor.id,
    })
    return {
      accepted: true,
      requestId: command.requestId,
      commandResult: { renderIntents: [form] },
    }
  }

  private interactionError(input: GatewayInteractionResponse, message: string): GatewayInteractionResult {
    return {
      accepted: false,
      interactionId: input.interactionId,
      commandResult: { renderIntents: [textRender(`${input.requestId}:0`, message)] },
    }
  }

  private interactionText(input: GatewayInteractionResponse, message: string, accepted = true): GatewayInteractionResult {
    return {
      accepted,
      interactionId: input.interactionId,
      commandResult: { renderIntents: [textRender(`${input.requestId}:0`, message)] },
    }
  }

  private async applyAgentModelSelection(
    input: GatewayInteractionResponse,
    command: GatewayCommandInvocation,
    agentId: string,
    providerId: string,
    modelId: string,
  ): Promise<GatewayInteractionResult> {
    if (this.deps.resolveAgentModelCatalog === undefined || this.deps.selectAgentModel === undefined) {
      return this.interactionError(input, '跨 Agent 模型控制尚未配置。')
    }
    if (agentId.trim() === '' || providerId.trim() === '' || modelId.trim() === '') {
      return this.interactionError(input, '模型选择参数无效，请重新发送 `/model select`。')
    }
    const catalog = await this.deps.resolveAgentModelCatalog(command, agentId)
    if (catalog === undefined) return this.interactionError(input, `Agent 模型目录不可用：${agentId}`)
    const option = catalog.models.find(model => model.providerId === providerId && model.modelId === modelId)
    if (option === undefined) {
      return this.interactionError(input, `模型不可用或未启用：${providerId}/${modelId}`)
    }
    const selected = await this.deps.selectAgentModel(command, agentId, {
      ...(option.routeId === undefined ? {} : { routeId: option.routeId }),
      providerId: option.providerId,
      modelId: option.modelId,
    })
    if (selected === undefined) return this.interactionError(input, 'Agent 模型切换失败或当前用户无权限。')
    return this.interactionText(
      input,
      `Agent \`${agentId}\` 默认模型已设置为 \`${providerId}/${modelId}\`；新 session 生效。`,
    )
  }

  private async handleModelCardAction(
    input: GatewayInteractionResponse,
    action: ModelCardActionPayload,
  ): Promise<GatewayInteractionResult> {
    try {
      if (action.action === 'm') {
        const pending = this.consumeModelInteraction(action.token, input.actor.id)
        if (pending === undefined || pending.kind !== 'card-pick-agent') {
          return this.interactionError(input, '模型选择已过期或不属于当前用户，请重新发送 `/model select`。')
        }
        const [agentId, providerId, modelId] = action.args
        if (agentId === undefined || providerId === undefined || modelId === undefined) {
          return this.interactionError(input, '模型选择参数无效，请重新发送 `/model select`。')
        }
        return await this.applyAgentModelSelection(
          input,
          this.commandFromInteraction(input, pending.connectorId),
          agentId,
          providerId,
          modelId,
        )
      }

      const pending = this.peekModelInteraction(action.token, input.actor.id)
      if (pending === undefined || pending.kind !== 'card-pick-agent') {
        return this.interactionError(input, '模型选择已过期或不属于当前用户，请重新发送 `/model select`。')
      }
      this.touchModelInteraction(action.token)
      const commandLike = this.commandFromInteraction(input, pending.connectorId)

      if (action.action === 'a') {
        const agentId = action.args[0]
        if (agentId === undefined) {
          return this.interactionError(input, '没有选择 Agent，请重新发送 `/model select`。')
        }
        const card = await this.buildModelPickerCard(commandLike, action.token, agentId, 0)
        if (typeof card === 'string') return this.interactionError(input, card)
        return {
          accepted: true,
          interactionId: input.interactionId,
          commandResult: { renderIntents: [card] },
        }
      }

      if (action.action === 'ap') {
        const page = cardPageNumber(action.args[0])
        const card = await this.buildAgentPickerCard(commandLike, action.token, page)
        if (typeof card === 'string') return this.interactionError(input, card)
        return {
          accepted: true,
          interactionId: input.interactionId,
          commandResult: { renderIntents: [card] },
        }
      }

      const agentId = action.args[0]
      if (agentId === undefined) {
        return this.interactionError(input, '模型选择上下文缺失，请重新发送 `/model select`。')
      }
      const card = await this.buildModelPickerCard(
        commandLike,
        action.token,
        agentId,
        cardPageNumber(action.args[1]),
      )
      if (typeof card === 'string') return this.interactionError(input, card)
      return {
        accepted: true,
        interactionId: input.interactionId,
        commandResult: { renderIntents: [card] },
      }
    } catch (error) {
      return this.interactionError(input, error instanceof Error ? error.message : String(error))
    }
  }

  private async handleModelInteraction(input: GatewayInteractionResponse): Promise<GatewayInteractionResult | undefined> {
    const actionValue = interactionString(input.values, 'value')
    if (actionValue !== undefined
      && actionValue.startsWith(MODEL_CARD_TOKEN_PREFIX)
      && actionValue.includes('|')) {
      const cardAction = decodeModelCardAction(actionValue)
      if (cardAction === undefined) {
        return this.interactionError(input, '模型选择参数无效，请重新发送 `/model select`。')
      }
      return await this.handleModelCardAction(input, cardAction)
    }
    const key = actionValue !== undefined
      && actionValue.startsWith(MODEL_CARD_TOKEN_PREFIX)
      && !actionValue.includes('|')
      ? actionValue
      : input.interactionId
    const modelKey = key.startsWith(MODEL_CARD_TOKEN_PREFIX)
      || key.startsWith('model-agent:')
      || key.startsWith('model-model:')
    if (!modelKey && !this.pendingModelInteractions.has(key)) return undefined

    // Card-button status cards keep the same pending token while the user
    // navigates Agent/model pages. Only the final model click consumes it.
    const cardPending = this.peekModelInteraction(key, input.actor.id)
    if (cardPending?.kind === 'card-pick-agent') {
      const commandLike = this.commandFromInteraction(input, cardPending.connectorId)
      const card = await this.buildAgentPickerCard(commandLike, key, 0)
      if (typeof card === 'string') return this.interactionError(input, card)
      this.touchModelInteraction(key)
      return {
        accepted: true,
        interactionId: input.interactionId,
        commandResult: { renderIntents: [card] },
      }
    }

    const pending = this.consumeModelInteraction(key, input.actor.id)
    if (pending === undefined) {
      return this.interactionError(input, '模型选择已过期或不属于当前用户，请重新发送 `/model select`。')
    }
    const commandLike = this.commandFromInteraction(input, pending.connectorId)
    try {
      if (pending.kind === 'pick-agent') {
        const interactionId = `model-agent:${randomUUID()}`
        const form = await this.buildAgentPickerForm(commandLike, interactionId)
        if (typeof form === 'string') return this.interactionError(input, form)
        this.rememberModelInteraction(interactionId, {
          kind: 'pick-model',
          ...(pending.connectorId === undefined ? {} : { connectorId: pending.connectorId }),
          actorId: input.actor.id,
        })
        return {
          accepted: true,
          interactionId: input.interactionId,
          commandResult: { renderIntents: [form] },
        }
      }

      if (this.deps.resolveAgentModelCatalog === undefined || this.deps.selectAgentModel === undefined) {
        return this.interactionError(input, '跨 Agent 模型控制尚未配置。')
      }

      if (pending.kind === 'pick-model') {
        const agentId = interactionString(input.values, 'agent')
        if (agentId === undefined) return this.interactionError(input, '没有选择 Agent，请重新发送 `/model select`。')
        const catalog = await this.deps.resolveAgentModelCatalog(commandLike, agentId)
        if (catalog === undefined) return this.interactionError(input, `Agent 模型目录不可用：${agentId}`)
        if (catalog.models.length === 0) return this.interactionError(input, `Agent ${agentId} 没有可用模型；请先在 Model Access 配置 Provider Route。`)
        const current = catalog.current === undefined
          ? '未配置'
          : `${catalog.current.providerId}/${catalog.current.modelId}`
        const interactionId = `model-model:${randomUUID()}`
        const form: FormRenderIntent = {
          kind: 'form',
          renderId: interactionId,
          sequence: 1,
          interactionId,
          title: `选择默认模型 · ${agentId}`,
          description: `当前默认模型：${current}。提交后对该 Agent 的新 session 生效。`,
          fields: [{
            type: 'select',
            id: 'model',
            label: '模型',
            required: true,
            options: catalog.models.slice(0, 80).map(model => ({
              value: `${model.providerId}/${model.modelId}`,
              label: `${model.providerId}/${model.modelId}${model.name === undefined ? '' : ` · ${model.name}`}`,
              ...(catalog.current !== undefined
                && catalog.current.providerId === model.providerId
                && catalog.current.modelId === model.modelId
                ? { description: '当前默认' }
                : {}),
            })),
          }],
          submitLabel: '设置默认模型',
        }
        this.rememberModelInteraction(interactionId, {
          kind: 'set-model',
          ...(pending.connectorId === undefined ? {} : { connectorId: pending.connectorId }),
          actorId: input.actor.id,
          agentId,
        })
        return {
          accepted: true,
          interactionId: input.interactionId,
          commandResult: { renderIntents: [form] },
        }
      }

      const agentId = pending.agentId
      if (agentId === undefined) return this.interactionError(input, '模型选择上下文缺失，请重新发送 `/model select`。')
      const selectedValue = interactionString(input.values, 'model')
      if (selectedValue === undefined) return this.interactionError(input, '没有选择模型，请重新发送 `/model select`。')
      const separator = selectedValue.indexOf('/')
      if (separator <= 0 || separator === selectedValue.length - 1) {
        return this.interactionError(input, `模型值无效：${selectedValue}`)
      }
      return await this.applyAgentModelSelection(
        input,
        commandLike,
        agentId,
        selectedValue.slice(0, separator).trim(),
        selectedValue.slice(separator + 1).trim(),
      )
    } catch (error) {
      return this.interactionError(input, error instanceof Error ? error.message : String(error))
    }
  }

  private async updateCommand(
    command: GatewayCommandInvocation,
    renderId: string,
    args: string,
    access: GatewayAccessContext | undefined,
  ): Promise<GatewayCommandResult> {
    const externalConnector = command.connectorId?.trim() ?? ''
    // External connector commands must resolve to the connector owner. Local
    // PWA/CLI commands have no connectorId and are already loopback-scoped.
    if (command.actor.kind !== 'user'
      || access?.kind === 'user'
      || (externalConnector !== '' && access?.kind !== 'owner')) {
      return this.error(command.requestId, renderId, 'forbidden', '只有 owner 或本机用户可以更新 SHE。')
    }
    if (this.deps.systemUpdate === undefined) {
      return this.error(command.requestId, renderId, 'conflict', '当前 control plane 未连接 companion 更新 API；请通过安装版 companion/launcher 启动 SHE。')
    }
    const parts = args.split(/\s+/).filter(part => part !== '')
    const allowedActions = new Set(['', 'apply', 'all', 'status', 'check', 'core', 'app', 'companion'])
    const usage = '/update [status | core | app] [stable | dev]'
    let action = ''
    let channel: 'stable' | 'dev' | undefined
    if (parts[0] === 'stable' || parts[0] === 'dev') {
      // `/update dev` selects the channel while still applying all components.
      if (parts.length !== 1) return this.invalid(command.requestId, renderId, usage)
      channel = parts[0]
    } else {
      action = parts[0] ?? ''
      if (!allowedActions.has(action)) return this.invalid(command.requestId, renderId, usage)
      if (parts.length > 2) return this.invalid(command.requestId, renderId, usage)
      if (parts[1] !== undefined) {
        if (parts[1] !== 'stable' && parts[1] !== 'dev') return this.invalid(command.requestId, renderId, usage)
        channel = parts[1]
      }
    }
    try {
      if (action === 'status' || action === 'check') {
        const status = await this.deps.systemUpdate.status(command, channel === undefined ? undefined : { channel })
        const selectedChannel = status.channel ?? channel ?? 'default'
        const line = (label: string, item: GatewaySystemUpdateItem): string => {
          const local = item.current === null
            ? '未安装'
            : item.current === undefined || item.current === ''
              ? '未知'
              : item.current
          if (item.error !== undefined && item.error !== '') {
            return `${label}：本机 ${local}；线上最新（${selectedChannel}）检查失败：${item.error}`
          }
          if (item.available === undefined || item.available === null || item.available === '') {
            return `${label}：本机 ${local}；线上最新（${selectedChannel}）未知`
          }
          const state = item.needsUpdate
            ? '线上有更新可用'
            : item.current === item.available
              ? '本机已是最新'
              : '本机版本不低于线上最新（无需更新）'
          return `${label}：本机 ${local}；线上最新（${selectedChannel}）${item.available}；${state}`
        }
        const jobLine = status.job === undefined
          ? undefined
          : `最近更新任务：${status.job.id} · ${status.job.status}${status.job.exitCode === undefined || status.job.exitCode === null ? '' : ` · exit ${String(status.job.exitCode)}`}${status.job.detail === undefined ? '' : ` · ${status.job.detail}`}`
        return {
          accepted: true,
          requestId: command.requestId,
          commandResult: {
            renderIntents: [textRender(renderId, [
              `SHE 版本状态 · 通道 ${selectedChannel}`,
              line('App Shell', status.app),
              line('Core', status.core),
              ...(jobLine === undefined ? [] : [jobLine]),
              '',
              '通道说明：`stable` = 稳定版；`dev` = 开发预发布版。省略通道时使用 companion 的 SHE_UPDATE_CHANNEL；`/update status stable` 或 `/update status dev` 会分别把本机版本与对应通道的线上最新版比较。',
              '应用更新：`/update [stable|dev]`；仅 Core：`/update core [stable|dev]`；仅 App Shell：`/update app [stable|dev]`。',
            ].join('\n'))],
          },
        }
      }
      const component = action === 'core' ? 'core' : action === 'app' || action === 'companion' ? 'app' : 'all'
      const started = await this.deps.systemUpdate.apply(command, {
        component,
        ...(channel === undefined ? {} : { channel }),
      })
      const label = component === 'core' ? 'Core' : component === 'app' ? 'App Shell' : 'App Shell + Core'
      const selectedChannel = started.channel ?? channel ?? 'default'
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: {
          renderIntents: [textRender(renderId,
            `SHE 更新已开始：${label}（job \`${started.jobId}\`，channel ${selectedChannel}）。`
            + `后台任务会把本机版本与该通道线上最新版本比较后应用更新；更新期间 Core/companion 可能短暂重启，稍后发送 \`/update status ${selectedChannel}\` 查看本机版本与线上最新版。`)],
        },
      }
    } catch (error) {
      return this.error(command.requestId, renderId, 'unavailable', error instanceof Error ? error.message : String(error))
    }
  }

  private backupActor(command: GatewayCommandInvocation): { readonly kind: 'user' | 'agent'; readonly id: string; readonly channel: 'feishu' | 'dingtalk' | 'api' | 'pwa' | 'cli' | 'agent' } {
    return {
      kind: command.actor.kind === 'agent' ? 'agent' : 'user',
      id: command.actor.id,
      channel: 'api',
    }
  }

  private async backup(
    command: GatewayCommandInvocation,
    renderId: string,
    args: string,
    access: GatewayAccessContext | undefined,
  ): Promise<GatewayCommandResult> {
    if (access?.kind === 'user') {
      return this.error(command.requestId, renderId, 'forbidden', '普通 user 不能执行团队备份命令；请联系 owner。')
    }
    if (this.deps.groupBackup === undefined) return this.notFound(command.requestId, renderId, 'group backup')
    const parts = args.trim().split(/\s+/).filter(part => part !== '')
    if (parts.length === 0 || parts[0] === 'help') {
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(renderId, 'Usage: /backup preview <groupId> | run <groupId> <previewId> <scopeDigest> | status <groupId> <jobId> | list <groupId>')] },
      }
    }
    if (parts[0] === 'preview' && parts[1] !== undefined) {
      const preview = await this.deps.groupBackup.preview(parts[1], this.backupActor(command))
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(renderId, `Backup preview ${preview.previewId}\nSources: ${String(preview.sources.length)}\nScope digest: \`${preview.scopeDigest}\`\n\nRun: /backup run ${parts[1]} ${preview.previewId} ${preview.scopeDigest}`)] },
      }
    }
    if (parts[0] === 'run' && parts[1] !== undefined && parts[2] !== undefined && parts[3] !== undefined) {
      const job = await this.deps.groupBackup.start(parts[1], { previewId: parts[2], scopeDigest: parts[3] }, this.backupActor(command))
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(renderId, `Backup job started: \`${job.id}\`\nState: ${job.state}`)] },
      }
    }
    if (parts[0] === 'status' && parts[1] !== undefined && parts[2] !== undefined) {
      const job = await this.deps.groupBackup.get(parts[1], parts[2])
      if (job === undefined) return this.notFound(command.requestId, renderId, parts[2])
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(renderId, `Backup job \`${job.id}\`\nState: ${job.state}\nFiles: ${String(job.progress.filesDone)} / ${String(job.progress.filesTotal)}${job.error === undefined ? '' : `\nError: ${job.error}`}`)] },
      }
    }
    if (parts[0] === 'list' && parts[1] !== undefined) {
      const jobs = await this.deps.groupBackup.list(parts[1])
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(renderId, jobs.length === 0 ? 'No backup jobs.' : jobs.map(job => `${job.id} · ${job.state} · ${job.snapshotId ?? 'no snapshot'}`).join('\n'))] },
      }
    }
    return this.invalid(command.requestId, renderId, '/backup preview <groupId> | run <groupId> <previewId> <scopeDigest> | status <groupId> <jobId> | list <groupId>')
  }

  /**
   * Immutable TaskOrigin is the primary ownership boundary for user tasks.
   * Legacy rows without persisted origin retain the old Agent + route-scope
   * fallback until backfilled by normal task creation.
   */
  private userTaskAccessAllowed(
    task: Task,
    access: GatewayAccessContext | undefined,
    route: GatewayMessageRoute,
  ): boolean {
    if (access?.kind !== 'user') return true
    if (task.originPrincipalId !== undefined) {
      const routeConversationKey = route.conversationKey?.trim()
      if (route.groupShared === true) {
        // Shared group route: every member of this conversation may inspect
        // and cancel its tasks; sender identity remains on TaskOrigin.
        if (task.originConnectorId !== undefined && task.originConnectorId !== access.connectorId) return false
        if (routeConversationKey !== undefined
          && task.originConversationKey !== undefined
          && task.originConversationKey !== routeConversationKey) {
          return false
        }
        return true
      }
      if (task.originPrincipalId !== access.principalId) return false
      if (task.originConnectorId !== undefined && task.originConnectorId !== access.connectorId) return false
      if (routeConversationKey !== undefined
        && task.originConversationKey !== undefined
        && task.originConversationKey !== routeConversationKey) {
        return false
      }
      // Origin match wins even after `/session new` / Agent switch / route
      // rotation; the task remains owned by the same user principal.
      return true
    }
    if (task.agentId !== access.boundAgentId) return false
    // Legacy fallback: hard ConversationRoute Workspace/Session scope. Topic is
    // only a label and can never expand access to another hard scope.
    if (route.workspaceId !== undefined && task.workspaceId === route.workspaceId) return true
    if (route.agentSessionId !== undefined && task.agentSessionId === route.agentSessionId) return true
    return false
  }

  private async userTaskAccessDenied(
    task: Task,
    access: GatewayAccessContext | undefined,
    route: GatewayMessageRoute,
    action: '查看' | '取消',
  ): Promise<string | undefined> {
    if (this.userTaskAccessAllowed(task, access, route)) return undefined
    if (access?.kind !== 'user') return undefined
    if (task.originPrincipalId === undefined && task.agentId !== access.boundAgentId) {
      return `普通 user 只能${action}自己绑定 Agent 的任务。`
    }
    return `普通 user 只能${action}自己会话中的任务。`
  }

  private invalid(requestId: string, renderId: string, usage: string): GatewayCommandResult {
    return {
      accepted: false,
      requestId,
      commandResult: { renderIntents: [textRender(renderId, `Usage: \`${usage}\``)] },
    }
  }

  private notFound(requestId: string, renderId: string, taskId: string): GatewayCommandResult {
    return {
      accepted: false,
      requestId,
      commandResult: { renderIntents: [textRender(renderId, `Task not found: \`${taskId}\``)] },
    }
  }

  private error(requestId: string, renderId: string, code: string, message: string): GatewayCommandResult {
    return {
      accepted: false,
      requestId,
      commandResult: { renderIntents: [textRender(renderId, `SHE error (${code}): ${message}`)] },
    }
  }
}
