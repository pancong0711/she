/** Multi-mode dsh ACP backend: routes each Session to a full or minimal dsh process. */

import type { RuntimeBackend, RuntimeBackendPromptContext } from '@she/agent-runtime/sidecar'
import type {
  RuntimeCapabilities,
  RuntimeHealth,
  RuntimePromptRequest,
  RuntimeSessionCreateRequest,
  RuntimeSessionResumeRequest,
  RuntimeSessionView,
} from '@she/agent-runtime/protocol'
import {
  sheError,
  type AgentEvent,
  type AgentInteractionAnswer,
  type AgentModelOptionView,
} from '@she/protocol'
import type { DshAcpBackend } from './backend.js'

export type DshAcpMode = 'standard' | 'minimal'

/** dsh-sidecar backend surface, including host-mediated Team MCP token routing. */
export interface DshTeamToolBackend extends RuntimeBackend {
  close(): Promise<void>
  hasTeamToolToken(sessionToken: string): boolean
  callTeamTool(sessionToken: string, toolName: string, input: Readonly<Record<string, unknown>>): Promise<unknown>
  setTeamMcpServerUrl(mcpServerUrl: string | undefined): void
}

export function normalizeDshAcpMode(value: string | undefined): DshAcpMode | undefined {
  const normalized = value?.trim().toLowerCase() ?? ''
  if (normalized === 'standard') return 'standard'
  if (normalized === 'minimal') return 'minimal'
  return undefined
}

/** Derive the minimal-mode sidecar session-state file next to the standard one. */
export function dshMinimalSessionStatePath(path: string | undefined): string | undefined {
  const value = path?.trim() ?? ''
  if (value === '') return undefined
  const slash = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'))
  const dot = value.lastIndexOf('.')
  if (dot > slash) return `${value.slice(0, dot)}.minimal${value.slice(dot)}`
  return `${value}.minimal`
}

export interface DshAcpModeBackendOptions {
  readonly standard: DshAcpBackend
  readonly minimal: DshAcpBackend
  readonly defaultMode?: DshAcpMode
}

/**
 * Routes each dsh ACP Session to one of two long-lived dsh processes:
 * `standard` (shipped acp profile) or `minimal` (acp profile + SHE overlay).
 * The selected mode is fixed at session creation and recovered from the
 * per-mode session stores after a sidecar restart.
 */
export class DshAcpModeBackend implements DshTeamToolBackend {
  private readonly standard: DshAcpBackend
  private readonly minimal: DshAcpBackend
  private readonly defaultMode: DshAcpMode
  private readonly modes = new Map<string, DshAcpMode>()

  constructor(options: DshAcpModeBackendOptions) {
    this.standard = options.standard
    this.minimal = options.minimal
    this.defaultMode = options.defaultMode ?? 'standard'
  }

  private backendFor(mode: DshAcpMode): DshAcpBackend {
    return mode === 'minimal' ? this.minimal : this.standard
  }

  /** Resolve a persisted session's mode, consulting the minimal store first. */
  private async detectMode(sessionId: string): Promise<DshAcpMode | undefined> {
    const known = this.modes.get(sessionId)
    if (known !== undefined) return known
    // A store miss returns immediately without starting the backend process.
    if (await this.minimal.getSession(sessionId) !== undefined) {
      this.modes.set(sessionId, 'minimal')
      return 'minimal'
    }
    if (await this.standard.getSession(sessionId) !== undefined) {
      this.modes.set(sessionId, 'standard')
      return 'standard'
    }
    return undefined
  }

  private withMode(view: RuntimeSessionView, mode: DshAcpMode): RuntimeSessionView {
    return { ...view, agentPreset: view.agentPreset ?? mode }
  }

  async capabilities(): Promise<RuntimeCapabilities> {
    const base = await this.backendFor(this.defaultMode).capabilities()
    const capabilities = base.capabilities.includes('session.agent-preset')
      ? base.capabilities
      : [...base.capabilities, 'session.agent-preset' as const]
    return { ...base, capabilities }
  }

  async health(): Promise<RuntimeHealth> {
    return await this.backendFor(this.defaultMode).health()
  }

  async listModels(): Promise<readonly AgentModelOptionView[]> {
    return await this.backendFor(this.defaultMode).listModels?.() ?? []
  }

  async createSession(input: RuntimeSessionCreateRequest): Promise<RuntimeSessionView> {
    const requestedRaw = input.agentPreset?.trim()
      || input.metadata?.agentPreset?.trim()
      || input.metadata?.sheDshMode?.trim()
      || ''
    const requested = requestedRaw === '' ? this.defaultMode : normalizeDshAcpMode(requestedRaw)
    if (requested === undefined) {
      throw sheError('invalid_request', `unsupported dsh agent preset: ${requestedRaw} (expected standard or minimal)`)
    }
    const session = await this.backendFor(requested).createSession({ ...input, agentPreset: requested })
    this.modes.set(session.sessionId, requested)
    return this.withMode(session, requested)
  }

  async getSession(sessionId: string): Promise<RuntimeSessionView | undefined> {
    const mode = await this.detectMode(sessionId)
    if (mode === undefined) return undefined
    const session = await this.backendFor(mode).getSession(sessionId)
    return session === undefined ? undefined : this.withMode(session, mode)
  }

  async resumeSession(sessionId: string, input?: RuntimeSessionResumeRequest): Promise<RuntimeSessionView> {
    const detected = await this.detectMode(sessionId)
    if (detected === undefined) {
      // Preserve pre-routing behavior for legacy sessions: try the standard
      // composition, whose session store historically owned every session.
      const session = await this.standard.resumeSession(sessionId, input)
      this.modes.set(session.sessionId, 'standard')
      return this.withMode(session, 'standard')
    }
    const session = await this.backendFor(detected).resumeSession(sessionId, input)
    return this.withMode(session, detected)
  }

  async disposeSession(sessionId: string): Promise<void> {
    const mode = await this.detectMode(sessionId)
    if (mode === undefined) {
      await this.standard.disposeSession(sessionId).catch(() => undefined)
      this.modes.delete(sessionId)
      return
    }
    try {
      await this.backendFor(mode).disposeSession(sessionId)
    } finally {
      this.modes.delete(sessionId)
    }
  }

  async *prompt(
    sessionId: string,
    input: RuntimePromptRequest,
    context: RuntimeBackendPromptContext,
  ): AsyncIterable<AgentEvent> {
    const mode = await this.detectMode(sessionId)
    if (mode === undefined) throw sheError('not_found', `session not found: ${sessionId}`)
    yield* this.backendFor(mode).prompt(sessionId, input, context)
  }

  async cancel(sessionId: string, reason?: string): Promise<void> {
    const mode = this.modes.get(sessionId) ?? await this.detectMode(sessionId)
    if (mode === undefined) {
      await this.standard.cancel(sessionId, reason)
      return
    }
    await this.backendFor(mode).cancel(sessionId, reason)
  }

  async replyInteraction(sessionId: string, interactionId: string, answer: AgentInteractionAnswer): Promise<void> {
    const mode = this.modes.get(sessionId) ?? await this.detectMode(sessionId)
    if (mode === undefined) {
      await this.standard.replyInteraction?.(sessionId, interactionId, answer)
      return
    }
    await this.backendFor(mode).replyInteraction?.(sessionId, interactionId, answer)
  }

  async close(): Promise<void> {
    await Promise.all([this.standard.close(), this.minimal.close()])
  }

  hasTeamToolToken(sessionToken: string): boolean {
    return this.standard.hasTeamToolToken(sessionToken) || this.minimal.hasTeamToolToken(sessionToken)
  }

  async callTeamTool(sessionToken: string, toolName: string, input: Readonly<Record<string, unknown>>): Promise<unknown> {
    if (this.minimal.hasTeamToolToken(sessionToken)) return await this.minimal.callTeamTool(sessionToken, toolName, input)
    return await this.standard.callTeamTool(sessionToken, toolName, input)
  }

  setTeamMcpServerUrl(mcpServerUrl: string | undefined): void {
    this.standard.setTeamMcpServerUrl(mcpServerUrl)
    this.minimal.setTeamMcpServerUrl(mcpServerUrl)
  }
}
