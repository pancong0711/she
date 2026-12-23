/** Public agent-adapter SDK. Implemented by OpenCode, dsh and future harness adapters. */

import type {
  AgentAdapterDescriptor,
  AgentEventEnvelope,
  AgentHealth,
  AgentInteractionAnswer,
  AgentPromptRequest,
  AgentSessionRef,
  AgentSessionResumeSpec,
  AgentSessionSpec,
  AgentSessionStatus,
} from '@she/protocol'

export interface AgentAdapter {
  readonly descriptor: AgentAdapterDescriptor
  health(): Promise<AgentHealth>
  createSession(spec: AgentSessionSpec): Promise<AgentSessionRef>
  resumeSession(sessionId: string, spec?: AgentSessionResumeSpec): Promise<AgentSessionRef>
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

/** Generic request emitted by an in-sandbox agent runtime for a host-mediated tool. */
export interface AgentHostToolRequest {
  readonly requestId: string
  readonly toolName: string
  readonly input: Readonly<Record<string, unknown>>
}

/** Host-known invocation context for an Agent runtime tool request. */
export interface AgentHostToolInvocationContext {
  readonly agentId: string
  readonly sessionId: string
  readonly promptId: string
  readonly requestId: string
  readonly taskId?: string
  readonly topicId?: string
  /** Additive hard project/file scope; Topic is only a tag. */
  readonly workspaceId?: string
}

/** Host-mediated tool handler passed to adapters that support in-process MCP tools. */
export interface AgentHostToolHandler {
  readonly enabled: boolean
  handleToolRequest(
    request: AgentHostToolRequest,
    context: AgentHostToolInvocationContext,
  ): Promise<unknown>
}
