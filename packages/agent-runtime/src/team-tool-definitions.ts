/** Canonical tool declarations for host-mediated Flat Team/A2A MCP endpoints. */

export const SHE_TEAM_TOOL_NAMES = [
  'team_context',
  'team_list_members',
  'team_send_message',
  'team_reply_message',
  'team_list_messages',
  'team_get_message',
  'team_delegate_task',
  'team_get_task',
  'team_read_result',
  'team_cancel_child_task',
  'team_send_federated_message',
  'team_list_pending_approvals',
  'team_decide_permission',
] as const

export type SheTeamToolName = typeof SHE_TEAM_TOOL_NAMES[number]

export interface SheTeamToolDefinition {
  readonly name: SheTeamToolName
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
}

const coordinationKind = { type: 'string', enum: ['coordination.request', 'coordination.response', 'coordination.notice'] }

export const SHE_TEAM_TOOL_DEFINITIONS: readonly SheTeamToolDefinition[] = [
  {
    name: 'team_context',
    description: 'Return the current agent TeamGroup memberships and allowed team actions.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'team_list_members',
    description: 'List members of one accessible TeamGroup.',
    inputSchema: { type: 'object', properties: { teamId: { type: 'string' } }, additionalProperties: false },
  },
  {
    name: 'team_send_message',
    description: 'Send a coordination message inside the current TeamGroup.',
    inputSchema: {
      type: 'object',
      properties: {
        teamId: { type: 'string' },
        recipient: {
          oneOf: [
            {
              type: 'object',
              properties: { kind: { const: 'agent' }, agentId: { type: 'string' } },
              required: ['kind', 'agentId'],
              additionalProperties: false,
            },
            {
              type: 'object',
              properties: { kind: { const: 'workers' } },
              required: ['kind'],
              additionalProperties: false,
            },
          ],
        },
        kind: coordinationKind,
        text: { type: 'string' },
        replyToMessageId: { type: 'string' },
      },
      required: ['teamId', 'recipient', 'kind', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_reply_message',
    description: 'Reply to a TeamGroup coordination message addressed to this agent.',
    inputSchema: {
      type: 'object',
      properties: {
        messageId: { type: 'string' },
        text: { type: 'string' },
        kind: coordinationKind,
      },
      required: ['messageId', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_list_messages',
    description: 'List TeamGroup messages visible to this agent.',
    inputSchema: {
      type: 'object',
      properties: {
        teamId: { type: 'string' },
        direction: { type: 'string', enum: ['inbox', 'outbox', 'all'] },
        state: { type: 'string' },
        threadId: { type: 'string' },
        limit: { type: 'number', minimum: 1, maximum: 50 },
      },
      required: ['teamId'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_get_message',
    description: 'Read one TeamGroup message visible to this agent.',
    inputSchema: {
      type: 'object',
      properties: { messageId: { type: 'string' } },
      required: ['messageId'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_delegate_task',
    description: 'Delegate a child task to a Worker in the current TeamGroup.',
    inputSchema: {
      type: 'object',
      properties: {
        teamId: { type: 'string' },
        workerAgentId: { type: 'string' },
        request: { type: 'string' },
        title: { type: 'string' },
      },
      required: ['teamId', 'workerAgentId', 'request'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_get_task',
    description: 'Read a TeamGroup delegated task visible to this agent.',
    inputSchema: {
      type: 'object',
      properties: { taskId: { type: 'string' } },
      required: ['taskId'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_read_result',
    description: 'Read the status, reports and artifacts of a TeamGroup delegated task.',
    inputSchema: {
      type: 'object',
      properties: { taskId: { type: 'string' } },
      required: ['taskId'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_cancel_child_task',
    description: 'Cancel a child task delegated by the current secretary.',
    inputSchema: {
      type: 'object',
      properties: { taskId: { type: 'string' }, reason: { type: 'string' } },
      required: ['taskId'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_list_pending_approvals',
    description: 'List pending permission approvals delegated to this Secretary for the TeamGroup.',
    inputSchema: {
      type: 'object',
      properties: { teamId: { type: 'string' }, limit: { type: 'number', minimum: 1, maximum: 100 } },
      required: ['teamId'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_decide_permission',
    description: 'Approve or reject one delegated permission approval under an active ApprovalGrant.',
    inputSchema: {
      type: 'object',
      properties: {
        teamId: { type: 'string' },
        approvalId: { type: 'string' },
        decision: { type: 'string', enum: ['approve', 'reject'] },
        optionId: { type: 'string' },
        reason: { type: 'string' },
        grantId: { type: 'string' },
      },
      required: ['teamId', 'approvalId', 'decision'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_send_federated_message',
    description: 'Send a restricted Secretary-to-Secretary message to a federated TeamGroup.',
    inputSchema: {
      type: 'object',
      properties: {
        sourceTeamId: { type: 'string' },
        targetTeamId: { type: 'string' },
        kind: coordinationKind,
        text: { type: 'string' },
        replyToMessageId: { type: 'string' },
      },
      required: ['sourceTeamId', 'targetTeamId', 'kind', 'text'],
      additionalProperties: false,
    },
  },
]
