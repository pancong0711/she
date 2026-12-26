/** Qoder SDK backed implementation of the shared SHE Agent Runtime backend contract. */

import { randomUUID } from 'node:crypto'
import type { RuntimeBackend, RuntimeBackendPromptContext } from '@she/agent-runtime/sidecar'
import type {
  RuntimeCapabilities,
  RuntimeHealth,
  RuntimePromptRequest,
  RuntimeSessionCreateRequest,
  RuntimeSessionView,
} from '@she/agent-runtime/protocol'
import { SHE_AGENT_RUNTIME_PROTOCOL_VERSION } from '@she/agent-runtime/protocol'
import {
  sheError,
  type AgentEvent,
  type AgentInteractionAnswer,
  type AgentModelOptionView,
  type AgentModelRef,
  type SheError,
} from '@she/protocol'
import { createQoderMappingState, mapQoderSdkMessage } from './adapter.js'
import {
  loadQoderSdk,
  resolveQoderAuth,
  type QoderSdkModule,
  type QoderSdkQuery,
  type QoderSdkQueryFn,
} from './sdk.js'
import type { QoderTeamToolServerHandle } from './team-tools.js'
import { createQoderTeamToolServer } from './team-tools.js'

const DEFAULT_ALLOWED_TOOLS = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash'] as const
const DEFAULT_PERMISSION_TIMEOUT_MS = 120_000

interface PendingInteraction {
  readonly resolve: (result: QoderPermissionResult) => void
  readonly timer: ReturnType<typeof setTimeout>
}

type QoderPermissionResult =
  | { readonly behavior: 'allow'; readonly updatedInput?: Readonly<Record<string, unknown>> }
  | { readonly behavior: 'deny'; readonly message: string }

interface BackendSession {
  readonly view: RuntimeSessionView
  qoderSessionId?: string
  activeQuery?: QoderSdkQuery | undefined
  cancelRequested: boolean
  pendingInteractions: Map<string, PendingInteraction>
}

interface ResolvedRuntime {
  readonly queryFn: QoderSdkQueryFn
  readonly auth: unknown
  readonly sdk?: QoderSdkModule
  readonly deleteSessionFn?: (sessionId: string) => Promise<void>
  readonly listModels?: () => Promise<readonly AgentModelOptionView[]>
}

export interface QoderSdkBackendOptions {
  readonly queryFn?: QoderSdkQueryFn
  readonly sdk?: QoderSdkModule
  readonly resolveAuth?: () => Promise<unknown>
  readonly deleteSessionFn?: (sessionId: string) => Promise<void>
  readonly listModels?: () => Promise<readonly AgentModelOptionView[]>
  readonly createTeamToolServer?: (context: {
    readonly requestTool: (toolName: string, input: Readonly<Record<string, unknown>>) => Promise<unknown>
  }) => Promise<QoderTeamToolServerHandle>
  readonly enableInteractivePermissions?: boolean
  readonly enableTeamTools?: boolean
  readonly adapterVersion?: string
  readonly runtimeVersion?: string
  readonly now?: () => number
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function arrayValue(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const values = [...new Set(value.flatMap(item => typeof item === 'string' && item.trim() !== '' ? [item.trim()] : []))]
  return values.length === 0 ? undefined : values
}

function configuredAllowedTools(): readonly string[] {
  return arrayValue((process.env.QODER_BRIDGE_ALLOWED_TOOLS ?? '').split(',')) ?? DEFAULT_ALLOWED_TOOLS
}

function configuredModels(): readonly AgentModelOptionView[] {
  const raw = process.env.QODER_BRIDGE_MODELS?.trim()
  if (raw === undefined || raw === '') return []
  return raw.split(',').flatMap(item => {
    const value = item.trim()
    if (value === '') return []
    const [id, name] = value.split('=', 2)
    if (id === undefined || id.trim() === '') return []
    return [{
      providerId: 'qoder',
      modelId: id.trim(),
      ...(name === undefined || name.trim() === '' ? {} : { name: name.trim() }),
      variants: [],
    }]
  })
}

function interactionDecision(answer: AgentInteractionAnswer): { readonly decision: 'allow' | 'deny'; readonly message?: string } {
  const rawDecision = answer.decision
  const decision = Array.isArray(rawDecision) ? rawDecision[0] : rawDecision
  if (decision !== 'allow' && decision !== 'deny') throw new Error('interaction decision must be allow or deny')
  const rawMessage = answer.message
  const message = Array.isArray(rawMessage) ? rawMessage[0] : rawMessage
  return { decision, ...(message === undefined || message === '' ? {} : { message }) }
}

/** Qoder SDK runtime backend. Transport and tool request/reply are owned by RuntimeSidecarServer. */
export class QoderSdkBackend implements RuntimeBackend {
  private readonly options: QoderSdkBackendOptions
  private readonly sessions = new Map<string, BackendSession>()
  private readonly now: () => number
  private sdkPromise: Promise<QoderSdkModule> | undefined
  private runtimePromise: Promise<ResolvedRuntime> | undefined

  constructor(options: QoderSdkBackendOptions = {}) {
    this.options = options
    this.now = options.now ?? Date.now
  }

  private async runtime(): Promise<ResolvedRuntime> {
    if (this.runtimePromise === undefined) {
      this.runtimePromise = (async () => {
        if (this.options.queryFn !== undefined) {
          return {
            queryFn: this.options.queryFn,
            auth: this.options.resolveAuth === undefined ? undefined : await this.options.resolveAuth(),
            ...(this.options.sdk === undefined ? {} : { sdk: this.options.sdk }),
            ...(this.options.deleteSessionFn === undefined ? {} : { deleteSessionFn: this.options.deleteSessionFn }),
            ...(this.options.listModels === undefined ? {} : { listModels: this.options.listModels }),
          }
        }
        this.sdkPromise ??= loadQoderSdk()
        const sdk = await this.sdkPromise
        return {
          queryFn: sdk.query,
          auth: this.options.resolveAuth === undefined ? await resolveQoderAuth(sdk) : await this.options.resolveAuth(),
          sdk,
          ...(this.options.deleteSessionFn === undefined
            ? (typeof sdk.deleteSession === 'function'
                ? { deleteSessionFn: async (sessionId: string) => { await sdk.deleteSession!(sessionId) } }
                : {})
            : { deleteSessionFn: this.options.deleteSessionFn }),
          ...(this.options.listModels === undefined ? {} : { listModels: this.options.listModels }),
        }
      })().catch(error => {
        this.runtimePromise = undefined
        throw error
      })
    }
    return await this.runtimePromise
  }

  capabilities(): RuntimeCapabilities {
    const capabilities: RuntimeCapabilities['capabilities'] = [
      'session.create',
      'session.resume',
      'session.dispose',
      'prompt.stream',
      'prompt.cancel',
      'models.list',
      'models.prompt-override',
      ...(this.options.enableInteractivePermissions === true ? ['interaction.permission'] as const : []),
      ...(this.options.enableTeamTools === true ? ['tools.host-mediated'] as const : []),
    ]
    return {
      protocolVersion: SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
      adapterId: 'qoder',
      displayName: 'Qoder CN',
      ...(this.options.runtimeVersion === undefined ? {} : { runtimeVersion: this.options.runtimeVersion }),
      capabilities,
    }
  }

  async health(): Promise<RuntimeHealth> {
    try {
      await this.runtime()
      return {
        ok: true,
        adapterId: 'qoder',
        protocolVersion: SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
        ...(this.options.adapterVersion === undefined ? {} : { version: this.options.adapterVersion }),
        checkedAt: this.now(),
      }
    } catch (error) {
      return {
        ok: false,
        adapterId: 'qoder',
        protocolVersion: SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
        detail: error instanceof Error ? error.message : String(error),
        checkedAt: this.now(),
      }
    }
  }

  async listModels(): Promise<readonly AgentModelOptionView[]> {
    const runtime = await this.runtime()
    if (runtime.listModels !== undefined) return await runtime.listModels()
    return configuredModels()
  }

  async createSession(input: RuntimeSessionCreateRequest): Promise<RuntimeSessionView> {
    const sessionId = randomUUID()
    const view: RuntimeSessionView = {
      sessionId,
      sessionKey: input.sessionKey,
      workspace: input.workspace,
      state: 'ready',
      createdAt: this.now(),
      ...(input.model === undefined ? {} : { model: input.model }),
    }
    this.sessions.set(sessionId, { view, cancelRequested: false, pendingInteractions: new Map() })
    return view
  }

  async getSession(sessionId: string): Promise<RuntimeSessionView | undefined> {
    return this.sessions.get(sessionId)?.view
  }

  async resumeSession(sessionId: string): Promise<RuntimeSessionView> {
    const session = this.sessions.get(sessionId)
    if (session === undefined) throw this.error('not_found', `session not found: ${sessionId}`)
    // Do not synthesize a Qoder transcript id here. Before the first prompt
    // there is no transcript yet; the first query must start a new session with
    // sessionId, not ask qoderclicn to --resume a file that does not exist.
    return { ...session.view, state: 'idle', lastActivityAt: this.now() }
  }

  async disposeSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId)
    if (session === undefined) return
    await session.activeQuery?.interrupt?.().catch(() => undefined)
    for (const pending of session.pendingInteractions.values()) {
      clearTimeout(pending.timer)
      pending.resolve({ behavior: 'deny', message: 'Session was disposed.' })
    }
    session.pendingInteractions.clear()
    if (session.qoderSessionId !== undefined) {
      const runtime = await this.runtime().catch(() => undefined)
      await runtime?.deleteSessionFn?.(session.qoderSessionId).catch(() => undefined)
    }
    this.sessions.delete(sessionId)
  }

  async *prompt(sessionId: string, input: RuntimePromptRequest, context: RuntimeBackendPromptContext): AsyncIterable<AgentEvent> {
    const session = this.sessions.get(sessionId)
    if (session === undefined) throw this.error('not_found', `session not found: ${sessionId}`)
    if (session.activeQuery !== undefined) throw this.error('conflict', 'session already has an active prompt')
    session.cancelRequested = false
    const runtime = await this.runtime()
    const queue: AgentEvent[] = []
    let wake: (() => void) | undefined
    const enqueue = (event: AgentEvent): void => {
      queue.push(event)
      wake?.()
      wake = undefined
    }
    let finished = false
    let failure: SheError | undefined
    const mapping = createQoderMappingState()

    let teamToolServer: QoderTeamToolServerHandle | undefined
    if (this.options.enableTeamTools === true) {
      const factory = this.options.createTeamToolServer
        ?? (runtime.sdk === undefined
          ? undefined
          : async (toolContext: { readonly requestTool: (toolName: string, input: Readonly<Record<string, unknown>>) => Promise<unknown> }) =>
              await createQoderTeamToolServer(runtime.sdk!, toolContext))
      if (factory !== undefined) {
        teamToolServer = await factory({
          requestTool: async (toolName, toolInput) => await context.requestTool(toolName, toolInput),
        })
      }
    }
    const canUseTool = this.options.enableInteractivePermissions === true
      ? async (toolName: string, toolInput: Record<string, unknown>, toolOptions: Record<string, unknown>) =>
          await this.requestPermission(session, enqueue, toolName, toolInput, toolOptions)
      : undefined
    const model = input.model ?? session.view.model
    const options: Record<string, unknown> = {
      auth: runtime.auth,
      cwd: session.view.workspace.path ?? '/workspace',
      permissionMode: 'acceptEdits',
      allowedTools: [...configuredAllowedTools(), ...(teamToolServer?.toolNames ?? [])],
      ...(teamToolServer === undefined ? {} : { mcpServers: { she_team: teamToolServer.server } }),
      ...(canUseTool === undefined ? {} : { canUseTool }),
      ...(model === undefined ? {} : { model: model.modelId }),
      ...(session.qoderSessionId === undefined ? { sessionId: session.view.sessionId } : { resume: session.qoderSessionId }),
    }
    const abortListener = (): void => { void this.cancel(sessionId, 'prompt stream aborted') }
    context.signal.addEventListener('abort', abortListener, { once: true })
    const run = (async (): Promise<void> => {
      try {
        const query = runtime.queryFn({ prompt: input.text, options })
        session.activeQuery = query
        session.view.workspace
        for await (const message of query) {
          for (const event of mapQoderSdkMessage(message, mapping)) {
            enqueue(session.cancelRequested && event.kind === 'turn-end' ? { ...event, reason: 'cancelled' } : event)
          }
          if (mapping.sessionId !== undefined) session.qoderSessionId = mapping.sessionId
        }
        if (!mapping.sawTerminal) {
          enqueue({ kind: 'turn-end', reason: session.cancelRequested ? 'cancelled' : 'completed' })
        }
      } catch (error) {
        if (!session.cancelRequested) {
          failure = sheError('unavailable', error instanceof Error ? error.message : String(error), { retryable: true })
        }
      } finally {
        finished = true
        wake?.()
        wake = undefined
      }
    })()
    session.view
    ;(session.view as RuntimeSessionView & { state: RuntimeSessionView['state']; lastActivityAt?: number }).state = 'busy'
    ;(session.view as RuntimeSessionView & { lastActivityAt?: number }).lastActivityAt = this.now()
    try {
      while (!finished || queue.length > 0) {
        if (queue.length === 0) {
          await new Promise<void>(resolve => { wake = resolve })
          continue
        }
        while (queue.length > 0) yield queue.shift()!
      }
      await run
      if (failure !== undefined) {
        yield { kind: 'error', error: failure }
        yield { kind: 'turn-end', reason: 'error', detail: failure.message }
      }
    } finally {
      context.signal.removeEventListener('abort', abortListener)
      session.activeQuery = undefined
      for (const pending of session.pendingInteractions.values()) {
        clearTimeout(pending.timer)
        pending.resolve({ behavior: 'deny', message: 'Prompt ended before interaction reply.' })
      }
      session.pendingInteractions.clear()
      ;(session.view as RuntimeSessionView & { state: RuntimeSessionView['state']; lastActivityAt?: number }).state = 'idle'
      ;(session.view as RuntimeSessionView & { lastActivityAt?: number }).lastActivityAt = this.now()
      void context.signal
    }
  }

  async cancel(sessionId: string, _reason?: string): Promise<void> {
    const session = this.sessions.get(sessionId)
    if (session === undefined) return
    session.cancelRequested = true
    for (const pending of session.pendingInteractions.values()) {
      clearTimeout(pending.timer)
      pending.resolve({ behavior: 'deny', message: 'Prompt was cancelled.' })
    }
    session.pendingInteractions.clear()
    await session.activeQuery?.interrupt?.().catch(() => undefined)
  }

  async replyInteraction(sessionId: string, interactionId: string, answer: AgentInteractionAnswer): Promise<void> {
    const session = this.sessions.get(sessionId)
    if (session === undefined) throw this.error('not_found', `session not found: ${sessionId}`)
    const pending = session.pendingInteractions.get(interactionId)
    if (pending === undefined) throw this.error('not_found', `interaction not found: ${interactionId}`)
    const decision = interactionDecision(answer)
    session.pendingInteractions.delete(interactionId)
    clearTimeout(pending.timer)
    pending.resolve(decision.decision === 'deny'
      ? { behavior: 'deny', message: decision.message ?? 'Denied by SHE host.' }
      : { behavior: 'allow' })
  }

  private requestPermission(
    session: BackendSession,
    enqueue: (event: AgentEvent) => void,
    toolName: string,
    toolInput: Record<string, unknown>,
    toolOptions: Record<string, unknown>,
  ): Promise<QoderPermissionResult> {
    const interactionId = randomUUID()
    enqueue({
      kind: 'interaction-request',
      interactionId,
      title: `Qoder permission: ${toolName}`,
      body: JSON.stringify({
        input: toolInput,
        ...(stringValue(toolOptions.decisionReason) === undefined ? {} : { reason: stringValue(toolOptions.decisionReason) }),
      }, null, 2),
      fields: [
        {
          key: 'decision',
          title: 'Decision',
          type: 'select',
          required: true,
          options: [
            { value: 'allow', label: 'Allow' },
            { value: 'deny', label: 'Deny' },
          ],
        },
        { key: 'message', title: 'Reason / denial message', type: 'text' },
      ],
    })
    const timeoutMs = Number(process.env.QODER_BRIDGE_PERMISSION_TIMEOUT_MS ?? DEFAULT_PERMISSION_TIMEOUT_MS)
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        session.pendingInteractions.delete(interactionId)
        resolve({ behavior: 'deny', message: 'Permission request timed out waiting for the SHE host.' })
      }, Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_PERMISSION_TIMEOUT_MS)
      session.pendingInteractions.set(interactionId, { resolve, timer })
    })
  }

  private error(code: SheError['code'], message: string, retryable = false): Error & { code: SheError['code'] } {
    return Object.assign(new Error(message), { code, retryable })
  }
}
