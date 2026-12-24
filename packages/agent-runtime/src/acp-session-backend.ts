/** Shared ACP session state machine used by dsh, Qwen, Kimi and MCode harnesses. */

import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { AcpProcessTransport, type AcpSpawn } from './acp-transport.js'
import {
  acpPermissionOptionForAnswer,
  acpPermissionOptions,
  mapAcpSessionUpdate,
  mapAcpStopReason,
  objectValue,
  sameModel,
  stringValue,
  type AcpPermissionOption,
} from './acp-protocol.js'
import { redactSensitiveText } from './redaction.js'
import {
  acpModelCatalogFromResponse,
  acpModelChoicesFromConfigOptions,
  acpModelViews,
  parseAcpModelValue,
  selectAcpModelChoice,
  type AcpModelChoice,
  type AcpModelValueParser,
} from './acp-model-catalog.js'
import { buildGenericAcpPermissionEvent, type AcpHarnessProfile } from './acp-harness-profile.js'
import { AgentEventQueue, PromptConcurrencyLimiter } from './event-queue.js'
import { RuntimeSessionStore } from './session-store.js'
import { normalizeSheTeamToolNames, type SheTeamToolName } from './team-tool-definitions.js'
import type { RuntimeBackend, RuntimeBackendPromptContext } from './sidecar.js'
import {
  SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
  type RuntimeCapabilities,
  type RuntimeCapability,
  type RuntimeHealth,
  type RuntimePromptRequest,
  type RuntimeSessionCreateRequest,
  type RuntimeSessionResumeRequest,
  type RuntimeSessionView,
} from './protocol.js'
import {
  sheError,
  type AgentEvent,
  type AgentInteractionAnswer,
  type AgentModelOptionView,
  type AgentModelRef,
  type SheError,
} from '@she/protocol'

const DEFAULT_CONTROL_TIMEOUT_MS = 30_000
const DEFAULT_PROMPT_TIMEOUT_MS = 30 * 60_000
const DEFAULT_CLOSE_TIMEOUT_MS = 5_000
const DEFAULT_SENSITIVE_ENV_KEYS = ['SHE_MODEL_PROXY_API_KEY'] as const
const MAX_TRACKED_TOOL_CALLS = 256
const SHE_WORKSPACE_ADDITIONAL_DIRECTORIES = ['/shared', '/outbox', '/inbox'] as const

function existingDirectories(candidates: readonly string[]): readonly string[] {
  const result: string[] = []
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isDirectory()) result.push(candidate)
    } catch {
      // Missing mount roots are expected in standalone non-Team sandboxes.
    }
  }
  return result
}

/**
 * Merge an ACP `ToolCallUpdate` into the last known `ToolCall` for the same
 * id. ACP permission requests carry a partial update: harnesses such as DSH,
 * Kimi and Codex MCP approvals omit fields that were already reported via
 * `session/update`, so classifying the permission request in isolation loses
 * the tool kind, raw input and command.
 */
function mergeToolCallUpdate(
  prior: Readonly<Record<string, unknown>>,
  update: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...prior }
  for (const [key, value] of Object.entries(update)) {
    if (key === 'sessionUpdate' || value === undefined || value === null) continue
    // Permission requests sometimes carry an empty `rawInput` as a placeholder.
    // Do not erase a non-empty raw input previously reported for the same call.
    if ((key === 'rawInput' || key === 'input')
      && objectValue(value) !== undefined
      && Object.keys(objectValue(value)!).length === 0
      && objectValue(merged[key]) !== undefined
      && Object.keys(objectValue(merged[key])!).length > 0) {
      continue
    }
    if (key === '_meta' && objectValue(value) !== undefined && objectValue(merged[key]) !== undefined) {
      const nextMeta: Record<string, unknown> = { ...objectValue(merged[key])! }
      for (const [metaKey, metaValue] of Object.entries(objectValue(value)!)) {
        if (metaValue !== undefined && metaValue !== null) nextMeta[metaKey] = metaValue
      }
      merged[key] = nextMeta
      continue
    }
    merged[key] = value
  }
  return merged
}

function toolCallFields(update: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const { sessionUpdate: _sessionUpdate, ...fields } = update
  return fields
}

interface PendingInteraction {
  readonly sessionId: string
  readonly requestId: string | number | null
  readonly options: readonly AcpPermissionOption[]
}

interface ActivePrompt {
  readonly input: RuntimePromptRequest
  readonly context: RuntimeBackendPromptContext
  readonly queue: AgentEventQueue<AgentEvent>
  cancelSent: boolean
}

interface SessionRecord {
  view: RuntimeSessionView
  activePrompt?: ActivePrompt | undefined
  lastActivityAt?: number
  readonly toolNames: Map<string, string>
  /** Last known ACP tool-call fields by toolCallId, used to complete partial permission requests. */
  readonly toolCalls: Map<string, Record<string, unknown>>
  /** Start timestamps for in-flight tool calls, bounded by MAX_TRACKED_TOOL_CALLS. */
  readonly toolStartedAt: Map<string, number>
  readonly configOptions: readonly unknown[]
  readonly generation: number
  toolToken?: string
}

interface PersistedAcpSession {
  readonly view: RuntimeSessionView
  readonly configOptions: readonly unknown[]
}

/** Public entry points that may start or use the ACP child process. */
export type AcpBackendOperation = 'health' | 'models' | 'session' | 'prompt'

export interface AcpRuntimeBackendOptions {
  readonly binaryPath?: string
  readonly args?: readonly string[]
  readonly cwd?: string
  readonly env?: NodeJS.ProcessEnv
  readonly defaultWorkspacePath?: string
  readonly promptTimeoutMs?: number
  readonly controlTimeoutMs?: number
  readonly closeTimeoutMs?: number
  readonly now?: () => number
  readonly adapterVersion?: string
  readonly runtimeVersion?: string
  readonly spawnImpl?: AcpSpawn
  /** Local MCP endpoint exposing SHE Flat Team tools. */
  readonly mcpServerUrl?: string
  readonly enableTeamTools?: boolean
  /** Maximum concurrently running prompts across distinct sessions. */
  readonly maxConcurrentPrompts?: number
  /** Non-secret sidecar session metadata used to recover after a restart. */
  readonly sessionStatePath?: string
  /** Optional ACP session `_meta` forwarded to session/new and session/resume. */
  readonly acpSessionMeta?: Readonly<Record<string, unknown>>
  /**
   * Explicit ACP `additionalDirectories` override. When omitted, harnesses
   * that opt in via `session.workspaceAdditionalDirectories` receive existing
   * `/shared`, `/outbox` and `/inbox` mounts automatically.
   */
  readonly additionalDirectories?: readonly string[]
}

export interface AcpSessionBackendConfig {
  readonly profile: AcpHarnessProfile
  readonly options?: AcpRuntimeBackendOptions
}

/** Session Team MCP surface implemented by the shared ACP backend. */
export interface SessionTeamToolBackend extends RuntimeBackend {
  close(): Promise<void>
  setTeamMcpServerUrl(url: string | undefined): void
  hasTeamToolToken(token: string): boolean
  /** Optional per-token Team MCP allowlist; undefined preserves all tools. */
  teamToolsForToken?(token: string): readonly SheTeamToolName[] | undefined
  callTeamTool(token: string, toolName: string, input: Readonly<Record<string, unknown>>): Promise<unknown>
}

function uniqueCapabilities(items: readonly RuntimeCapability[]): readonly RuntimeCapability[] {
  return [...new Set(items)]
}

export class AcpSessionBackend implements SessionTeamToolBackend {
  readonly profile: AcpHarnessProfile
  private readonly options: AcpRuntimeBackendOptions
  private readonly sessions = new Map<string, SessionRecord>()
  private readonly activePrompts = new Map<string, ActivePrompt>()
  private readonly pendingInteractions = new Map<string, PendingInteraction>()
  private readonly now: () => number
  private readonly promptTimeoutMs: number
  private readonly controlTimeoutMs: number
  private readonly maxConcurrentPrompts: number
  private readonly sessionStore: RuntimeSessionStore<PersistedAcpSession>
  private readonly toolTokens = new Map<string, string | undefined>()
  private readonly toolSurfaceByToken = new Map<string, readonly SheTeamToolName[]>()
  private readonly sessionToolSurfaces = new Map<string, readonly SheTeamToolName[]>()
  private readonly promptLimiter: PromptConcurrencyLimiter
  private readonly transport: AcpProcessTransport
  private readonly modelParser: AcpModelValueParser
  private readonly additionalDirectories: readonly string[]
  private mcpServerUrl: string | undefined
  private exitDetail: string | undefined
  private modelCatalog: readonly AcpModelChoice[] | undefined
  private modelCatalogLoading: Promise<void> | undefined
  private transportReloading: Promise<boolean> | undefined

  constructor(config: AcpSessionBackendConfig) {
    this.profile = config.profile
    this.options = config.options ?? {}
    this.now = this.options.now ?? Date.now
    this.promptTimeoutMs = this.options.promptTimeoutMs ?? this.profile.defaults?.promptTimeoutMs ?? DEFAULT_PROMPT_TIMEOUT_MS
    this.controlTimeoutMs = this.options.controlTimeoutMs ?? this.profile.defaults?.controlTimeoutMs ?? DEFAULT_CONTROL_TIMEOUT_MS
    this.maxConcurrentPrompts = this.options.maxConcurrentPrompts === undefined
      ? (this.profile.defaults?.maxConcurrentPrompts ?? 1)
      : Math.max(1, Math.min(32, Math.trunc(this.options.maxConcurrentPrompts)))
    this.mcpServerUrl = this.options.mcpServerUrl
    this.modelParser = this.profile.models?.parseValue ?? parseAcpModelValue
    this.additionalDirectories = this.options.additionalDirectories !== undefined
      ? [...new Set(this.options.additionalDirectories.map(path => path.trim()).filter(path => path !== ''))]
      : this.profile.session.workspaceAdditionalDirectories === true
        ? existingDirectories(SHE_WORKSPACE_ADDITIONAL_DIRECTORIES)
        : []
    for (const directory of this.additionalDirectories) {
      if (!directory.startsWith('/') || directory.includes('\0')) {
        throw new Error('ACP additionalDirectories must be absolute paths without NUL bytes')
      }
    }
    this.sessionStore = new RuntimeSessionStore(this.options.sessionStatePath)
    this.promptLimiter = new PromptConcurrencyLimiter(this.maxConcurrentPrompts)
    this.transport = new AcpProcessTransport({
      label: `${this.profile.displayName} ACP`,
      binaryPath: this.options.binaryPath ?? this.profile.defaultBinary,
      args: this.options.args ?? this.profile.defaultArgs,
      cwd: this.options.cwd ?? this.options.defaultWorkspacePath ?? '/workspace',
      ...(this.options.env === undefined ? {} : { env: this.options.env }),
      controlTimeoutMs: this.controlTimeoutMs,
      closeTimeoutMs: this.options.closeTimeoutMs ?? this.profile.defaults?.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS,
      ...(this.options.spawnImpl === undefined ? {} : { spawnImpl: this.options.spawnImpl }),
      getSensitiveTokens: () => this.sensitiveTokens(),
      onNotification: (method, params) => { this.handleNotification(method, params) },
      onRequest: (id, method, params) => { void this.handleIncomingRequest(id, method, params) },
      onExit: detail => { this.onProcessExit(detail) },
    })
  }

  private get label(): string {
    return this.profile.displayName
  }

  /**
   * Harness hook invoked before any operation that may spawn or query the ACP
   * child. Codex uses it to detect config.toml / model_catalog_json changes and
   * restart the app-server so its in-memory model catalog stays current.
   */
  protected async beforeOperation(_operation: AcpBackendOperation): Promise<void> {}

  /**
   * Restart the ACP child when idle so it re-reads harness configuration.
   * Existing sessions remain recoverable through the persisted session store
   * and their session/resume entry points.
   */
  protected async restartTransportForReload(): Promise<boolean> {
    if (this.activePrompts.size > 0) return false
    if (this.transportReloading !== undefined) return await this.transportReloading
    this.transportReloading = (async () => {
      this.toolTokens.clear()
      this.toolSurfaceByToken.clear()
      this.pendingInteractions.clear()
      this.sessions.clear()
      this.modelCatalog = undefined
      this.modelCatalogLoading = undefined
      this.exitDetail = undefined
      await this.transport.close()
      return true
    })().finally(() => { this.transportReloading = undefined })
    return await this.transportReloading
  }

  private sensitiveTokens(): readonly string[] {
    const values = new Set<string>(this.toolTokens.keys())
    for (const key of [...DEFAULT_SENSITIVE_ENV_KEYS, ...(this.profile.sensitiveEnvKeys ?? [])]) {
      const raw = (this.options.env ?? process.env)[key]?.trim()
      if (raw !== undefined && raw.length >= 4) values.add(raw)
    }
    return [...values]
  }

  /** True when this opaque token belongs to a live ACP session. */
  hasTeamToolToken(sessionToken: string): boolean {
    return this.toolTokens.has(sessionToken)
  }

  private createPendingToolToken(allowedTeamTools?: readonly SheTeamToolName[]): string | undefined {
    if (this.options.enableTeamTools === false || this.mcpServerUrl === undefined) return undefined
    const token = randomUUID()
    this.toolTokens.set(token, undefined)
    if (allowedTeamTools !== undefined) this.toolSurfaceByToken.set(token, allowedTeamTools)
    return token
  }

  /** Per-token Team MCP allowlist used by the loopback MCP server. */
  teamToolsForToken(sessionToken: string): readonly SheTeamToolName[] | undefined {
    if (!this.toolTokens.has(sessionToken)) return undefined
    return this.toolSurfaceByToken.get(sessionToken)
  }

  private deletePendingToolToken(token: string | undefined): void {
    if (token === undefined) return
    this.toolTokens.delete(token)
    this.toolSurfaceByToken.delete(token)
  }

  private revokeToolToken(sessionId: string): void {
    for (const [token, owner] of this.toolTokens) {
      if (owner !== sessionId) continue
      this.toolTokens.delete(token)
      this.toolSurfaceByToken.delete(token)
    }
  }

  capabilities(): RuntimeCapabilities {
    const capabilities: RuntimeCapability[] = [
      'session.create',
      'session.resume',
      'session.dispose',
      'prompt.stream',
      'prompt.cancel',
      ...(this.maxConcurrentPrompts > 1 ? ['prompt.concurrent' as const] : []),
      'interaction.permission',
      'models.list',
      'models.prompt-override',
      ...(this.options.enableTeamTools === false || this.mcpServerUrl === undefined ? [] : ['tools.host-mediated' as const]),
      ...(this.profile.capabilities?.extra ?? []),
    ]
    return {
      protocolVersion: SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
      adapterId: this.profile.adapterId,
      displayName: this.profile.displayName,
      ...(this.options.runtimeVersion === undefined ? {} : { runtimeVersion: this.options.runtimeVersion }),
      capabilities: uniqueCapabilities(capabilities),
    }
  }

  async health(): Promise<RuntimeHealth> {
    const version = this.options.runtimeVersion ?? this.options.adapterVersion
    try {
      await this.beforeOperation('health')
      await this.ensureStarted()
      return {
        ok: true,
        adapterId: this.profile.adapterId,
        protocolVersion: SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
        ...(version === undefined ? {} : { version }),
        checkedAt: this.now(),
        transportGeneration: this.transport.generation,
      }
    } catch (error) {
      return {
        ok: false,
        adapterId: this.profile.adapterId,
        protocolVersion: SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
        ...(version === undefined ? {} : { version }),
        detail: this.exitDetail ?? (error instanceof Error ? error.message : String(error)),
        checkedAt: this.now(),
        transportGeneration: this.transport.generation,
      }
    }
  }

  async listModels(): Promise<readonly AgentModelOptionView[]> {
    await this.beforeOperation('models')
    await this.ensureStarted()
    if (this.modelCatalog === undefined || this.modelCatalog.length === 0) {
      this.modelCatalogLoading ??= this.loadModelCatalog().finally(() => { this.modelCatalogLoading = undefined })
      await this.modelCatalogLoading
    }
    return acpModelViews(this.modelCatalog ?? [])
  }

  private catalogFor(record: Record<string, unknown> | undefined, configOptions: readonly unknown[]) {
    return acpModelCatalogFromResponse(record, configOptions, this.modelParser)
  }

  private async loadModelCatalog(): Promise<void> {
    const existing = [...this.sessions.values()][0]
    if (existing !== undefined) {
      const catalog = this.catalogFor(undefined, existing.configOptions)
      if (catalog.choices.length > 0) {
        this.modelCatalog = catalog.choices
        return
      }
    }
    const result = await this.request('session/new', {
      cwd: this.options.defaultWorkspacePath ?? '/workspace',
      mcpServers: [],
      ...(this.additionalDirectories.length === 0 ? {} : { additionalDirectories: [...this.additionalDirectories] }),
      ...(this.options.acpSessionMeta === undefined ? {} : { _meta: this.options.acpSessionMeta }),
    })
    const record = objectValue(result)
    const sessionId = stringValue(record?.sessionId)
    if (sessionId === undefined) throw sheError('unavailable', `${this.label} ACP session/new did not return a sessionId`)
    const configOptions = Array.isArray(record?.configOptions) ? record.configOptions : []
    const catalog = this.catalogFor(record, configOptions)
    this.modelCatalog = catalog.choices
    if (this.profile.session.closeCatalogSession) {
      await this.request('session/close', { sessionId }).catch(() => undefined)
    }
  }

  private resolveRequestedPreset(requested: string | undefined): string | undefined {
    const value = requested?.trim()
    if (value === undefined || value === '') return undefined
    const supported = this.profile.session.officialPresets ?? []
    if (!supported.includes(value)) {
      throw sheError('invalid_request', `${this.label} does not support agentPreset: ${value}`)
    }
    return value
  }

  async createSession(input: RuntimeSessionCreateRequest): Promise<RuntimeSessionView> {
    const cwd = input.workspace.path
    if (cwd === undefined || cwd.trim() === '') throw sheError('invalid_request', `${this.label} ACP requires workspace.path`)
    const agentPreset = this.resolveRequestedPreset(input.agentPreset)
    await this.beforeOperation('session')
    await this.ensureStarted()
    const allowedTeamTools = normalizeSheTeamToolNames(input.allowedTeamTools)
    const pendingToolToken = this.createPendingToolToken(allowedTeamTools)
    let result: unknown
    try {
      result = await this.request('session/new', {
        cwd,
        mcpServers: this.mcpServers(pendingToolToken),
        ...(this.additionalDirectories.length === 0 ? {} : { additionalDirectories: [...this.additionalDirectories] }),
        ...(this.options.acpSessionMeta === undefined ? {} : { _meta: this.options.acpSessionMeta }),
      })
    } catch (error) {
      this.deletePendingToolToken(pendingToolToken)
      throw error
    }
    const record = objectValue(result)
    const sessionId = stringValue(record?.sessionId)
    if (sessionId === undefined) {
      this.deletePendingToolToken(pendingToolToken)
      throw sheError('unavailable', `${this.label} ACP session/new did not return a sessionId`)
    }
    if (pendingToolToken !== undefined) this.toolTokens.set(pendingToolToken, sessionId)
    if (allowedTeamTools === undefined) this.sessionToolSurfaces.delete(sessionId)
    else this.sessionToolSurfaces.set(sessionId, allowedTeamTools)
    const configOptions = Array.isArray(record?.configOptions) ? record.configOptions : []
    const catalog = this.catalogFor(record, configOptions)
    if (catalog.choices.length > 0) this.modelCatalog = catalog.choices
    if (input.model !== undefined) {
      try {
        await this.applyModelSelection(sessionId, configOptions, input.model)
      } catch (error) {
        this.revokeToolToken(sessionId)
        this.sessionToolSurfaces.delete(sessionId)
        if (this.profile.session.closeOnDispose) {
          await this.request('session/close', { sessionId }).catch(() => undefined)
        }
        throw error
      }
    }
    // The shared runtime stores an explicitly selected model; harness defaults
    // remain owned by the official harness and are only exposed via listModels.
    const selectedModel = input.model
    const view: RuntimeSessionView = {
      sessionId,
      sessionKey: input.sessionKey,
      workspace: { ...input.workspace, path: cwd },
      state: 'ready',
      createdAt: this.now(),
      ...(selectedModel === undefined ? {} : { model: selectedModel }),
      ...(agentPreset === undefined ? {} : { agentPreset }),
    }
    this.sessions.set(sessionId, {
      view,
      toolNames: new Map(),
      toolCalls: new Map(),
      toolStartedAt: new Map(),
      configOptions,
      generation: this.transport.generation,
      ...(pendingToolToken === undefined ? {} : { toolToken: pendingToolToken }),
    })
    await this.sessionStore.set(sessionId, { view, configOptions })
    return view
  }

  async getSession(sessionId: string): Promise<RuntimeSessionView | undefined> {
    const local = this.sessions.get(sessionId)
    if (local === undefined) {
      if (await this.sessionStore.get(sessionId) === undefined) return undefined
      return await this.resumeSession(sessionId).catch(() => undefined)
    }
    if (local.generation !== this.transport.generation || !this.transport.isRunning) {
      return await this.resumeSession(sessionId).catch(() => undefined)
    }
    return {
      ...local.view,
      state: local.activePrompt === undefined ? 'idle' : 'busy',
      ...(local.lastActivityAt === undefined ? {} : { lastActivityAt: local.lastActivityAt }),
    }
  }

  async resumeSession(sessionId: string, input?: RuntimeSessionResumeRequest): Promise<RuntimeSessionView> {
    const local = this.sessions.get(sessionId)
    const requestedSurface = input?.allowedTeamTools === undefined
      ? undefined
      : normalizeSheTeamToolNames(input.allowedTeamTools)
    if (local !== undefined && local.generation === this.transport.generation && this.transport.isRunning) {
      if (requestedSurface !== undefined) {
        this.sessionToolSurfaces.set(sessionId, requestedSurface)
        if (local.toolToken !== undefined) this.toolSurfaceByToken.set(local.toolToken, requestedSurface)
      }
      return { ...local.view, state: local.activePrompt === undefined ? 'idle' : 'busy' }
    }
    const persisted = await this.sessionStore.get(sessionId)
    const priorView = local?.view ?? persisted?.view
    const priorConfigOptions = local?.configOptions ?? persisted?.configOptions ?? []
    const cwd = priorView?.workspace.path ?? this.options.defaultWorkspacePath ?? '/workspace'
    await this.beforeOperation('session')
    await this.ensureStarted()
    const allowedTeamTools = requestedSurface ?? this.sessionToolSurfaces.get(sessionId)
    this.revokeToolToken(sessionId)
    const pendingToolToken = this.createPendingToolToken(allowedTeamTools)
    let result: unknown
    try {
      result = await this.request(this.profile.session.resumeMethod, {
        sessionId,
        cwd,
        mcpServers: this.mcpServers(pendingToolToken),
        ...(this.additionalDirectories.length === 0 ? {} : { additionalDirectories: [...this.additionalDirectories] }),
        ...(this.options.acpSessionMeta === undefined ? {} : { _meta: this.options.acpSessionMeta }),
      })
    } catch (error) {
      this.deletePendingToolToken(pendingToolToken)
      if ((error as { code?: string }).code === 'not_found') {
        this.sessionToolSurfaces.delete(sessionId)
        await this.sessionStore.delete(sessionId)
      }
      throw error
    }
    const record = objectValue(result)
    const now = this.now()
    const configOptions = Array.isArray(record?.configOptions) ? record.configOptions : priorConfigOptions
    const catalog = this.catalogFor(record, configOptions)
    const resumedModel = priorView?.model
    const view: RuntimeSessionView = {
      sessionId: stringValue(record?.sessionId) ?? sessionId,
      sessionKey: priorView?.sessionKey ?? sessionId,
      workspace: priorView?.workspace ?? { key: sessionId, path: cwd },
      state: 'idle',
      createdAt: priorView?.createdAt ?? now,
      lastActivityAt: now,
      ...(resumedModel === undefined ? {} : { model: resumedModel }),
      ...(priorView?.agentPreset === undefined ? {} : { agentPreset: priorView.agentPreset }),
    }
    if (pendingToolToken !== undefined) this.toolTokens.set(pendingToolToken, view.sessionId)
    if (allowedTeamTools === undefined) this.sessionToolSurfaces.delete(view.sessionId)
    else this.sessionToolSurfaces.set(view.sessionId, allowedTeamTools)
    if (catalog.choices.length > 0) this.modelCatalog = catalog.choices
    this.sessions.set(view.sessionId, {
      view,
      lastActivityAt: now,
      toolNames: new Map(),
      toolCalls: new Map(),
      toolStartedAt: new Map(),
      configOptions,
      generation: this.transport.generation,
      ...(pendingToolToken === undefined ? {} : { toolToken: pendingToolToken }),
    })
    await this.sessionStore.set(view.sessionId, { view, configOptions })
    return view
  }

  async disposeSession(sessionId: string): Promise<void> {
    const local = this.sessions.get(sessionId)
    if (local?.activePrompt !== undefined) await this.cancel(sessionId, 'session disposed')
    this.cancelPendingInteractions(sessionId)
    this.revokeToolToken(sessionId)
    this.sessionToolSurfaces.delete(sessionId)
    this.sessions.delete(sessionId)
    await this.sessionStore.delete(sessionId)
    if (this.profile.session.closeOnDispose) {
      await this.request('session/close', { sessionId }).catch(() => undefined)
    }
  }

  async *prompt(sessionId: string, input: RuntimePromptRequest, context: RuntimeBackendPromptContext): AsyncIterable<AgentEvent> {
    await this.beforeOperation('prompt')
    let session = this.sessions.get(sessionId)
    if (session === undefined || session.generation !== this.transport.generation || !this.transport.isRunning) {
      await this.resumeSession(sessionId)
      session = this.sessions.get(sessionId)
    }
    if (session === undefined) throw sheError('not_found', `session not found: ${sessionId}`)
    if (session.activePrompt !== undefined) throw sheError('conflict', 'session already has an active prompt')
    await this.ensureStarted()
    const release = await this.promptLimiter.acquire()
    try {
      session = this.sessions.get(sessionId)
      if (session === undefined) throw sheError('not_found', `session not found: ${sessionId}`)
      if (session.activePrompt !== undefined) throw sheError('conflict', 'session already has an active prompt')
      if (session.generation !== this.transport.generation || !this.transport.isRunning) {
        await this.resumeSession(sessionId)
        session = this.sessions.get(sessionId)
        if (session === undefined) throw sheError('not_found', `session not found: ${sessionId}`)
      }
      if (input.model !== undefined && !sameModel(session.view.model, input.model)) {
        await this.applyModelSelection(sessionId, session.configOptions, input.model)
        session.view = { ...session.view, model: input.model }
        await this.sessionStore.set(sessionId, { view: session.view, configOptions: session.configOptions })
      }
      const queue = new AgentEventQueue<AgentEvent>()
      const active: ActivePrompt = { input, context, queue, cancelSent: false }
      session.activePrompt = active
      session.lastActivityAt = this.now()
      this.activePrompts.set(sessionId, active)
      const onAbort = (): void => { void this.cancel(sessionId, 'prompt was cancelled by the caller') }
      context.signal.addEventListener('abort', onAbort, { once: true })
      if (context.signal.aborted) onAbort()
      const prompt = this.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: input.text }],
      }, this.promptTimeoutMs)
      void prompt.then(result => {
        const record = objectValue(result)
        const ending = mapAcpStopReason(record?.stopReason, this.profile.stopReasonLabel)
        if (ending.reason === 'error') {
          queue.push({ kind: 'error', error: sheError('unavailable', ending.detail ?? `${this.label} prompt failed`, { retryable: false }) })
        }
        queue.push({
          kind: 'turn-end',
          reason: ending.reason,
          ...(ending.detail === undefined
            ? (ending.reason === 'cancelled' && active.cancelSent ? { detail: 'prompt was cancelled by the caller' } : {})
            : { detail: ending.detail }),
        })
      }).catch(error => {
        if (active.cancelSent) {
          queue.push({ kind: 'turn-end', reason: 'cancelled', detail: 'prompt was cancelled by the caller' })
          return
        }
        const mapped = this.toError(error)
        queue.push({ kind: 'error', error: mapped })
        queue.push({ kind: 'turn-end', reason: 'error', detail: mapped.message })
      }).finally(() => queue.close())
      try {
        for await (const event of queue) {
          session.lastActivityAt = this.now()
          yield event
        }
      } finally {
        context.signal.removeEventListener('abort', onAbort)
        session.activePrompt = undefined
        this.activePrompts.delete(sessionId)
        this.cancelPendingInteractions(sessionId)
      }
    } finally {
      release()
    }
  }

  async cancel(sessionId: string, _reason?: string): Promise<void> {
    const session = this.sessions.get(sessionId)
    const active = session?.activePrompt
    this.cancelPendingInteractions(sessionId)
    if (active === undefined || active.cancelSent) return
    active.cancelSent = true
    if (!this.transport.isRunning) return
    await this.notify('session/cancel', { sessionId }).catch(() => undefined)
  }

  async replyInteraction(sessionId: string, interactionId: string, answer: AgentInteractionAnswer): Promise<void> {
    const pending = this.pendingInteractions.get(interactionId)
    if (pending === undefined || pending.sessionId !== sessionId) {
      throw sheError('not_found', `permission request not found: ${interactionId}`)
    }
    const option = acpPermissionOptionForAnswer(answer, pending.options)
    if (option === undefined) throw sheError('invalid_request', 'no matching permission option')
    this.pendingInteractions.delete(interactionId)
    const sent = this.tryWriteMessage({
      jsonrpc: '2.0',
      id: pending.requestId,
      result: { outcome: { outcome: 'selected', optionId: option.optionId } },
    })
    if (!sent) throw sheError('unavailable', `${this.label} ACP process is not running`)
  }

  async close(): Promise<void> {
    this.toolTokens.clear()
    this.pendingInteractions.clear()
    for (const active of this.activePrompts.values()) active.queue.close()
    this.activePrompts.clear()
    this.sessions.clear()
    await this.transport.close()
  }

  setTeamMcpServerUrl(mcpServerUrl: string | undefined): void {
    this.mcpServerUrl = mcpServerUrl
  }

  async callTeamTool(
    sessionToken: string,
    toolName: string,
    input: Readonly<Record<string, unknown>>,
  ): Promise<unknown> {
    if (!this.toolTokens.has(sessionToken)) throw sheError('forbidden', `${this.label} team tool session token is invalid`)
    const surface = this.toolSurfaceByToken.get(sessionToken)
    if (surface !== undefined && !(surface as readonly string[]).includes(toolName)) {
      throw sheError('forbidden', `${this.label} team tool is not available for this session role: ${toolName}`)
    }
    const sessionId = this.toolTokens.get(sessionToken)
    if (sessionId === undefined) {
      throw sheError('conflict', `${this.label} team tool session token is not bound to a session yet`)
    }
    const active = this.activePrompts.get(sessionId)
    if (active === undefined) {
      throw sheError('conflict', `${this.label} team tool request has no active prompt for session ${sessionId}`)
    }
    return await active.context.requestTool(toolName, input)
  }

  private mcpServers(sessionToken: string | undefined): readonly Record<string, unknown>[] {
    if (this.options.enableTeamTools === false || this.mcpServerUrl === undefined || sessionToken === undefined) return []
    return [{
      name: 'she_team',
      type: 'http',
      url: this.mcpServerUrl,
      headers: [{ name: 'Authorization', value: `Bearer ${sessionToken}` }],
    }]
  }

  private async applyModelSelection(
    sessionId: string,
    configOptions: readonly unknown[],
    model: AgentModelRef,
  ): Promise<void> {
    const fromOptions = acpModelChoicesFromConfigOptions(configOptions, this.modelParser)
    const choices = fromOptions.length > 0 ? fromOptions : (this.modelCatalog ?? [])
    const match = selectAcpModelChoice(choices, model)
    if (match === undefined) {
      throw sheError('invalid_request', `${this.label} model is not available: ${model.providerId}/${model.modelId}`)
    }
    const selection = this.profile.models?.selectionRequest?.(sessionId, match) ?? {
      method: 'session/set_config_option',
      params: { sessionId, configId: 'model', value: match.value },
    }
    await this.request(selection.method, selection.params)
  }

  private ensureStarted(): Promise<void> {
    return this.transport.ensureStarted()
  }

  private request(method: string, params: unknown, timeoutMs = this.controlTimeoutMs): Promise<unknown> {
    return this.transport.request(method, params, timeoutMs)
  }

  private notify(method: string, params: unknown): Promise<void> {
    return this.transport.notify(method, params)
  }

  private tryWriteMessage(message: unknown): boolean {
    if (!this.transport.isRunning) return false
    try {
      this.transport.writeMessage(message)
      return true
    } catch {
      return false
    }
  }

  private handleNotification(method: string, params: unknown): void {
    if (method !== 'session/update') return
    const record = objectValue(params)
    const sessionId = stringValue(record?.sessionId)
    const update = objectValue(record?.update)
    if (sessionId === undefined || update === undefined) return
    const session = this.sessions.get(sessionId)
    if (session === undefined) return
    session.lastActivityAt = this.now()
    const toolCallId = stringValue(update.toolCallId)
    const sessionUpdate = stringValue(update.sessionUpdate)
    const toolUpdate = (sessionUpdate === 'tool_call' || sessionUpdate === 'tool_call_update') && toolCallId !== undefined
    let toolStartedAt: number | undefined
    let toolEndedAt: number | undefined
    if (toolUpdate) {
      const fields = toolCallFields(update)
      const prior = session.toolCalls.get(toolCallId)
      const merged = prior === undefined ? fields : mergeToolCallUpdate(prior, fields)
      session.toolCalls.delete(toolCallId)
      session.toolCalls.set(toolCallId, merged)
      while (session.toolCalls.size > MAX_TRACKED_TOOL_CALLS) {
        const oldest = session.toolCalls.keys().next()
        if (oldest.done === true) break
        session.toolCalls.delete(oldest.value)
      }
      const toolName = stringValue(update.title) ?? stringValue(update.name) ?? stringValue(update.kind)
      if (toolName !== undefined) session.toolNames.set(toolCallId, toolName)
      const rawStatus = stringValue(update.status)
      const terminalTool = rawStatus === 'completed' || rawStatus === 'failed' || rawStatus === 'error'
      const seenStartedAt = session.toolStartedAt.get(toolCallId)
      toolStartedAt = seenStartedAt ?? session.lastActivityAt
      if (terminalTool) {
        toolEndedAt = session.lastActivityAt
        session.toolStartedAt.delete(toolCallId)
      } else if (seenStartedAt === undefined) {
        session.toolStartedAt.set(toolCallId, toolStartedAt)
        while (session.toolStartedAt.size > MAX_TRACKED_TOOL_CALLS) {
          const oldest = session.toolStartedAt.keys().next()
          if (oldest.done === true) break
          session.toolStartedAt.delete(oldest.value)
        }
      }
    }
    const toolNameHint = toolCallId === undefined ? undefined : session.toolNames.get(toolCallId)
    for (const event of mapAcpSessionUpdate(update, toolNameHint)) {
      if (event.kind !== 'tool-call' || !toolUpdate || toolCallId === undefined) {
        session.activePrompt?.queue.push(event)
        continue
      }
      session.activePrompt?.queue.push({
        ...event,
        toolCallId,
        ...(toolStartedAt === undefined ? {} : { startedAt: toolStartedAt }),
        ...(toolEndedAt === undefined ? {} : {
          endedAt: toolEndedAt,
          durationMs: Math.max(0, toolEndedAt - (toolStartedAt ?? toolEndedAt)),
        }),
      })
    }
  }

  private async handleIncomingRequest(id: unknown, method: string, params: unknown): Promise<void> {
    if (typeof id !== 'string' && typeof id !== 'number' && id !== null) return
    if (method !== 'session/request_permission') {
      this.tryWriteMessage({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } })
      return
    }
    const record = objectValue(params)
    const sessionId = stringValue(record?.sessionId)
    const session = sessionId === undefined ? undefined : this.sessions.get(sessionId)
    if (sessionId === undefined || session === undefined || session.activePrompt === undefined) {
      this.tryWriteMessage({ jsonrpc: '2.0', id, result: { outcome: { outcome: 'cancelled' } } })
      return
    }
    const options = acpPermissionOptions(record?.options)
    const partialToolCall = objectValue(record?.toolCall)
    const toolCallId = stringValue(partialToolCall?.toolCallId)
    const priorToolCall = toolCallId === undefined ? undefined : session.toolCalls.get(toolCallId)
    const toolCall = partialToolCall === undefined
      ? priorToolCall
      : priorToolCall === undefined
        ? partialToolCall
        : mergeToolCallUpdate(priorToolCall, partialToolCall)
    const interactionId = String(id)
    this.pendingInteractions.set(interactionId, { sessionId, requestId: id, options })
    const event = this.profile.permission?.buildEvent({
      sessionId,
      interactionId,
      options,
      toolCall,
      params: record ?? {},
    }) ?? buildGenericAcpPermissionEvent({
      sessionId,
      interactionId,
      options,
      toolCall,
      params: record ?? {},
    }, this.profile.stopReasonLabel)
    session.activePrompt.queue.push(event)
  }

  private cancelPendingInteractions(sessionId: string): void {
    for (const [interactionId, pending] of this.pendingInteractions) {
      if (pending.sessionId !== sessionId) continue
      this.pendingInteractions.delete(interactionId)
      if (this.transport.isRunning) {
        this.tryWriteMessage({ jsonrpc: '2.0', id: pending.requestId, result: { outcome: { outcome: 'cancelled' } } })
      }
    }
  }

  private onProcessExit(detail: string): void {
    this.toolTokens.clear()
    this.toolSurfaceByToken.clear()
    this.pendingInteractions.clear()
    this.modelCatalog = undefined
    this.modelCatalogLoading = undefined
    this.exitDetail = detail
    if (this.activePrompts.size === 0) return
    // The ACP child (transport generation) was replaced while at least one
    // prompt was in flight. Fence every active prompt with a distinct error,
    // clear the in-memory activePrompt cache and revoke the limiter slots so a
    // new prompt can proceed without waiting for the dead child.
    const message = `${this.label} ACP transport restarted: ${detail}`
    const activeSessionIds = new Set<string>()
    for (const [sessionId, active] of this.activePrompts) {
      activeSessionIds.add(sessionId)
      active.queue.push({
        kind: 'error',
        error: sheError('runtime_restarted', message, { retryable: true }),
      })
      active.queue.push({ kind: 'turn-end', reason: 'error', detail: message })
      active.queue.close()
    }
    this.activePrompts.clear()
    for (const sessionId of activeSessionIds) {
      const session = this.sessions.get(sessionId)
      if (session?.activePrompt !== undefined) session.activePrompt = undefined
    }
    this.promptLimiter.releaseAll()
  }

  private toError(error: unknown): SheError {
    const tokens = this.sensitiveTokens()
    if (typeof error === 'object' && error !== null) {
      const record = error as Record<string, unknown>
      if (typeof record.code === 'string' && typeof record.message === 'string') {
        return sheError(
          ['invalid_request', 'not_found', 'conflict', 'unauthorized', 'forbidden', 'unavailable', 'timeout', 'cancelled', 'protocol_mismatch', 'capability_missing', 'cursor_expired', 'runtime_restarted', 'internal'].includes(record.code)
            ? record.code as SheError['code']
            : 'unavailable',
          redactSensitiveText(record.message, tokens),
          { retryable: record.retryable === true },
        )
      }
    }
    return sheError(
      'unavailable',
      redactSensitiveText(error instanceof Error ? error.message : String(error), tokens),
      { retryable: true },
    )
  }
}
