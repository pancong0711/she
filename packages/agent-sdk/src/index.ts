/** Public agent-adapter SDK. Implemented by OpenCode, dsh and future harness adapters. */

import type {
  AgentAdapterDescriptor,
  AgentEventEnvelope,
  AgentHealth,
  AgentInteractionAnswer,
  AgentPromptRequest,
  AgentSessionRef,
  AgentSessionSpec,
  AgentSessionStatus,
} from '@she/protocol'

export interface AgentAdapter {
  readonly descriptor: AgentAdapterDescriptor
  health(): Promise<AgentHealth>
  createSession(spec: AgentSessionSpec): Promise<AgentSessionRef>
  resumeSession(sessionId: string): Promise<AgentSessionRef>
  prompt(input: AgentPromptRequest): AsyncIterable<AgentEventEnvelope>
  cancel(sessionId: string, reason?: string): Promise<void>
  status(sessionId: string): Promise<AgentSessionStatus>
  dispose(sessionId: string): Promise<void>
  /** Optional live model switch for runtimes that support it. */
  selectModel?(sessionId: string, model: import('@she/protocol').AgentModelRef): Promise<void>
  /** Optional interactive turn support (permission/question/form). */
  replyInteraction?(
    sessionId: string,
    interactionId: string,
    answer: AgentInteractionAnswer,
  ): Promise<void>
}
