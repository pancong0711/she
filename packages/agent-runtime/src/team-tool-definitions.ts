/** Canonical tool declarations for host-mediated Flat Team/A2A MCP endpoints. */

export const SHE_TEAM_TOOL_NAMES = [
  'team_context',
  'team_list_members',
  'team_send_message',
  'team_send_file',
  'task_publish_artifact',
  'team_reply_message',
  'team_list_messages',
  'team_get_message',
  'team_delegate_task',
  'team_get_task',
  'team_read_result',
  'team_cancel_child_task',
  'team_send_federated_message',
  'team_backup_preview',
  'team_backup_run',
  'team_backup_status',
  'team_backup_list',
  'team_restore_request',
  'team_list_pending_approvals',
  'team_decide_permission',
  'team_escalate_to_coordinator',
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
              properties: { kind: { const: 'coordinator' } },
              required: ['kind'],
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
    name: 'team_send_file',
    description: 'Transfer files from this sandbox /outbox to a TeamGroup recipient. The broker copies bytes directly into the recipient read-only /inbox; do not base64 or chunk file content into messages.',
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
              properties: { kind: { const: 'coordinator' } },
              required: ['kind'],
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
        files: {
          type: 'array',
          minItems: 1,
          maxItems: 32,
          items: {
            type: 'object',
            properties: {
              fromOutbox: { type: 'string', description: 'Path relative to the sender /outbox, e.g. dist/report.pdf' },
              as: { type: 'string', description: 'Optional relative path under the recipient inbox transfer directory' },
            },
            required: ['fromOutbox'],
            additionalProperties: false,
          },
        },
        kind: coordinationKind,
        note: { type: 'string' },
      },
      required: ['teamId', 'recipient', 'files'],
      additionalProperties: false,
    },
  },
  {
    name: 'task_publish_artifact',
    description: 'Publish files from this sandbox /outbox as user-facing task artifacts. The recipient is inferred from the current task conversation; never pass user, chat, or connector identifiers.',
    inputSchema: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          minItems: 1,
          maxItems: 32,
          items: {
            type: 'object',
            properties: {
              fromOutbox: { type: 'string', description: 'Path relative to the sender /outbox, e.g. dist/report.pdf' },
              as: { type: 'string', description: 'Optional user-facing file name; paths are reduced to a safe basename' },
            },
            required: ['fromOutbox'],
            additionalProperties: false,
          },
        },
        caption: { type: 'string' },
        delivery: { type: 'string', enum: ['auto', 'inline', 'on-demand'] },
      },
      required: ['files'],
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
    name: 'team_backup_preview',
    description: 'Preview the backup scope for one TeamGroup; only the current secretary/leader may call this.',
    inputSchema: { type: 'object', properties: { teamId: { type: 'string' } }, additionalProperties: false },
  },
  {
    name: 'team_backup_run',
    description: 'Start a previously previewed TeamGroup workspace backup; only the current secretary/leader may call this.',
    inputSchema: {
      type: 'object',
      properties: { teamId: { type: 'string' }, previewId: { type: 'string' }, scopeDigest: { type: 'string' } },
      required: ['previewId', 'scopeDigest'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_backup_status',
    description: 'Read one TeamGroup backup job.',
    inputSchema: {
      type: 'object',
      properties: { teamId: { type: 'string' }, jobId: { type: 'string' } },
      required: ['jobId'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_backup_list',
    description: 'List backup jobs for one TeamGroup.',
    inputSchema: { type: 'object', properties: { teamId: { type: 'string' } }, additionalProperties: false },
  },
  {
    name: 'team_restore_request',
    description: 'Create a user-approved restore request from a TeamGroup backup snapshot; never restores or overwrites live files directly.',
    inputSchema: {
      type: 'object',
      properties: {
        teamId: { type: 'string' },
        snapshotId: { type: 'string' },
        mode: { type: 'string', enum: ['download-only', 'restore-to-new-path'] },
      },
      required: ['snapshotId'],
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
  {
    name: 'team_escalate_to_coordinator',
    description: 'Escalate a user-origin request to the current Coordinator. Workers can use this only for Coordinator communication; owner notification is represented by needsOwner.',
    inputSchema: {
      type: 'object',
      properties: {
        teamId: { type: 'string' },
        summary: { type: 'string' },
        text: { type: 'string' },
        needsOwner: { type: 'boolean' },
      },
      required: ['teamId', 'summary', 'text'],
      additionalProperties: false,
    },
  },
]
