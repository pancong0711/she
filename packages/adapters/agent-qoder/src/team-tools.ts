/** In-process Qoder SDK MCP server for host-mediated SHE Flat Team tools. */

import type { QoderSdkModule } from './sdk.js'

export const QODER_TEAM_TOOL_NAMES = [
  'team_context',
  'team_list_members',
  'team_send_message',
  'team_list_messages',
  'team_ack_messages',
  'team_delegate_task',
  'team_get_task',
  'team_read_result',
  'team_cancel_child_task',
] as const

export type QoderTeamToolName = typeof QODER_TEAM_TOOL_NAMES[number]

export interface QoderTeamToolServerContext {
  readonly requestTool: (toolName: QoderTeamToolName, input: Readonly<Record<string, unknown>>) => Promise<unknown>
}

export interface QoderTeamToolServerHandle {
  readonly server: unknown
  readonly toolNames: readonly string[]
}

function errorResult(error: unknown): Record<string, unknown> {
  const record = typeof error === 'object' && error !== null ? error as Record<string, unknown> : {}
  return {
    content: [{
      type: 'text',
      text: JSON.stringify({
        error: {
          code: typeof record.code === 'string' ? record.code : 'unavailable',
          message: error instanceof Error ? error.message : String(error),
        },
      }),
    }],
    isError: true,
  }
}

function successResult(value: unknown): Record<string, unknown> {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] }
}

/**
 * Build the in-process MCP server. Tool execution is deliberately delegated
 * back to the SHE host over the active prompt NDJSON stream; the sandbox never
 * receives a control-plane or broker credential.
 */
export async function createQoderTeamToolServer(
  sdk: QoderSdkModule,
  context: QoderTeamToolServerContext,
): Promise<QoderTeamToolServerHandle> {
  if (typeof sdk.createSdkMcpServer !== 'function' || typeof sdk.tool !== 'function') {
    throw new Error('Qoder SDK does not expose createSdkMcpServer/tool')
  }
  const { z } = await import('zod')
  const tool = sdk.tool
  const createServer = sdk.createSdkMcpServer
  const invoke = async (name: QoderTeamToolName, input: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>> => {
    try {
      return successResult(await context.requestTool(name, input))
    } catch (error) {
      return errorResult(error)
    }
  }
  const tools = [
    tool('team_context', 'Return the current agent Flat Team memberships, active topic lead state and allowed team actions.', {}, async () =>
      await invoke('team_context', {})),
    tool('team_list_members', 'List Flat Team members and their execute/delegate capabilities.', {
      teamId: z.string().optional(),
    }, async input => await invoke('team_list_members', input)),
    tool('team_send_message', 'Send a durable coordination message to another member of the current Flat Team.', {
      teamId: z.string().optional(),
      recipientAgentId: z.string(),
      text: z.string(),
      idempotencyKey: z.string().max(200).optional(),
    }, async input => await invoke('team_send_message', input)),
    tool('team_list_messages', 'List Flat Team messages visible to this agent.', {
      teamId: z.string().optional(),
      direction: z.enum(['inbox', 'outbox', 'all']).optional(),
      unreadOnly: z.boolean().optional(),
      limit: z.number().int().min(1).max(50).optional(),
      cursor: z.string().optional(),
    }, async input => await invoke('team_list_messages', input)),
    tool('team_ack_messages', 'Mark processed inbox messages as read for this agent.', {
      teamId: z.string().optional(),
      messageIds: z.array(z.string()).min(1).max(50),
    }, async input => await invoke('team_ack_messages', input)),
    tool('team_delegate_task', 'Delegate a child task to another executable member of the current Flat Team.', {
      teamId: z.string().optional(),
      workerAgentId: z.string(),
      request: z.string(),
      title: z.string().optional(),
    }, async input => await invoke('team_delegate_task', input)),
    tool('team_get_task', 'Read a Flat Team task visible to this agent.', {
      taskId: z.string(),
    }, async input => await invoke('team_get_task', input)),
    tool('team_read_result', 'Read a delegated task status, artifacts and timeline.', {
      taskId: z.string(),
    }, async input => await invoke('team_read_result', input)),
    tool('team_cancel_child_task', 'Cancel a child task delegated by the current topic lead.', {
      taskId: z.string(),
      reason: z.string().optional(),
    }, async input => await invoke('team_cancel_child_task', input)),
  ]
  const server = createServer({
    name: 'she_team',
    version: '1.0.0',
    tools,
  })
  return {
    server,
    toolNames: QODER_TEAM_TOOL_NAMES.map(name => `mcp__she_team__${name}`),
  }
}
