/** OpenCode client-MCP tool descriptors for host-mediated SHE Flat Team tools. */

import type { OpenCodeClientMcpTool, OpenCodeClientMcpToolResult } from './client-mcp.js'
import { textToolResult } from './client-mcp.js'

export function createOpenCodeTeamTools(context: {
  readonly requestTool: (toolName: string, input: Readonly<Record<string, unknown>>, sessionID?: string) => Promise<unknown>
}): readonly OpenCodeClientMcpTool[] {
  const invoke = async (name: string, args: Readonly<Record<string, unknown>>, sessionID?: string): Promise<OpenCodeClientMcpToolResult> => {
    try {
      return textToolResult(await context.requestTool(name, args, sessionID))
    } catch (error) {
      return textToolResult(error instanceof Error ? error.message : String(error), true)
    }
  }
  return [
    {
      name: 'team_context',
      description: 'Return the current agent Flat Team memberships and active topic lead state.',
      inputSchema: { properties: {}, additionalProperties: false },
      handler: async (args, toolContext) => await invoke('team_context', args, toolContext.sessionID),
    },
    {
      name: 'team_list_members',
      description: 'List Flat Team members and their execute/delegate capabilities.',
      inputSchema: { properties: { teamId: { type: 'string' } }, additionalProperties: false },
      handler: async (args, toolContext) => await invoke('team_list_members', args, toolContext.sessionID),
    },
    {
      name: 'team_send_message',
      description: 'Send a durable coordination message to another member of the current Flat Team.',
      inputSchema: {
        properties: {
          teamId: { type: 'string' },
          recipientAgentId: { type: 'string' },
          text: { type: 'string' },
          idempotencyKey: { type: 'string', maxLength: 200 },
        },
        required: ['recipientAgentId', 'text'],
        additionalProperties: false,
      },
      handler: async (args, toolContext) => await invoke('team_send_message', args, toolContext.sessionID),
    },
    {
      name: 'team_list_messages',
      description: 'List Flat Team messages visible to this agent.',
      inputSchema: {
        properties: {
          teamId: { type: 'string' },
          direction: { type: 'string', enum: ['inbox', 'outbox', 'all'] },
          unreadOnly: { type: 'boolean' },
          limit: { type: 'number', minimum: 1, maximum: 50 },
          cursor: { type: 'string' },
        },
        additionalProperties: false,
      },
      handler: async (args, toolContext) => await invoke('team_list_messages', args, toolContext.sessionID),
    },
    {
      name: 'team_ack_messages',
      description: 'Mark processed inbox messages as read for this agent.',
      inputSchema: {
        properties: {
          teamId: { type: 'string' },
          messageIds: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 50 },
        },
        required: ['messageIds'],
        additionalProperties: false,
      },
      handler: async (args, toolContext) => await invoke('team_ack_messages', args, toolContext.sessionID),
    },
    {
      name: 'team_delegate_task',
      description: 'Delegate a child task to another executable member of the current Flat Team.',
      inputSchema: {
        properties: {
          teamId: { type: 'string' },
          workerAgentId: { type: 'string' },
          request: { type: 'string' },
          title: { type: 'string' },
        },
        required: ['workerAgentId', 'request'],
        additionalProperties: false,
      },
      handler: async (args, toolContext) => await invoke('team_delegate_task', args, toolContext.sessionID),
    },
    {
      name: 'team_get_task',
      description: 'Read a Flat Team task visible to this agent.',
      inputSchema: { properties: { taskId: { type: 'string' } }, required: ['taskId'], additionalProperties: false },
      handler: async (args, toolContext) => await invoke('team_get_task', args, toolContext.sessionID),
    },
    {
      name: 'team_read_result',
      description: 'Read a delegated task status, artifacts and timeline.',
      inputSchema: { properties: { taskId: { type: 'string' } }, required: ['taskId'], additionalProperties: false },
      handler: async (args, toolContext) => await invoke('team_read_result', args, toolContext.sessionID),
    },
    {
      name: 'team_cancel_child_task',
      description: 'Cancel a child task delegated by the current topic lead.',
      inputSchema: {
        properties: { taskId: { type: 'string' }, reason: { type: 'string' } },
        required: ['taskId'],
        additionalProperties: false,
      },
      handler: async (args, toolContext) => await invoke('team_cancel_child_task', args, toolContext.sessionID),
    },
  ]
}
