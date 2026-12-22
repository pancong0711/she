/** Canonical tool declarations for host-mediated Flat Team/A2A MCP endpoints. */

import { SHE_TEAM_TOOL_NAMES, type TeamToolName } from '@she/protocol'

export { SHE_TEAM_TOOL_NAMES }
export type SheTeamToolName = TeamToolName

/** Host-computed Team tool surface for one runtime session. */
export type TeamToolSurfaceKind = 'coordinator' | 'worker' | 'unassigned'

/** Worker-visible Team MCP tool subset. */
export const SHE_WORKER_TEAM_TOOL_NAMES = [
  'team_context',
  'team_send_message',
  'team_send_file',
  'task_publish_artifact',
  'team_reply_message',
  'team_list_messages',
  'team_get_message',
  'team_get_task',
  'team_read_result',
  'team_escalate_to_coordinator',
] as const satisfies readonly SheTeamToolName[]

/** Agents outside every enabled Team keep only user-facing artifact publishing. */
export const SHE_UNASSIGNED_TEAM_TOOL_NAMES = [
  'task_publish_artifact',
] as const satisfies readonly SheTeamToolName[]

export interface SheTeamToolDefinition {
  readonly name: SheTeamToolName
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
}

const coordinationKind = { type: 'string', enum: ['coordination.request', 'coordination.response', 'coordination.notice'] }

export const SHE_TEAM_TOOL_DEFINITIONS: readonly SheTeamToolDefinition[] = [
  {
    name: 'team_context',
    description: 'Return the current agent TeamGroup memberships and allowed team actions. Full member lists are not injected into every mailbox turn.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'team_list_members',
    description: 'List members of one accessible TeamGroup with online, hasActiveSession, hasTeamTopicSession and busy state. Use hasTeamTopicSession (not online) to know whether a direct message can be delivered.',
    inputSchema: { type: 'object', properties: { teamId: { type: 'string' } }, additionalProperties: false },
  },
  {
    name: 'team_send_message',
    description: 'Send TeamGroup coordination to an EXISTING active Team session. To activate a Worker for new work, call team_delegate_task first; team_send_message does not create a Worker Session and unsendable recipients are returned as skipped. Final results use automatic task.report; do not duplicate them. notice defaults wake=false (passive).',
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
        sharedWorkspaces: {
          type: 'array',
          maxItems: 16,
          items: { type: 'string' },
          description: 'Mounted shared workspace ids; paths are appended as /shared/<id>.',
        },
        replyToMessageId: { type: 'string' },
        wake: { type: 'boolean', description: 'Default: request/response true, notice false.' },
        replyExpected: { type: 'boolean', description: 'Default: request true.' },
      },
      required: ['teamId', 'recipient', 'kind', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_send_file',
    description: 'Transfer files from /outbox to a recipient with an active Team session. Prefer sharedWorkspaceId for mounted shared workspaces: publish once and read at /shared/<id>. Otherwise the broker copies to read-only /inbox. Never base64 or chunk file content.',
    inputSchema: {
      type: 'object',
      properties: {
        teamId: { type: 'string' },
        sharedWorkspaceId: { type: 'string', description: 'Optional shared workspace id for publish-once handoff.' },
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
        wake: { type: 'boolean' },
        replyExpected: { type: 'boolean' },
      },
      required: ['teamId', 'recipient', 'files'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_shared_workspace',
    description: 'List broker-managed shared workspaces available to this Team, or let the Coordinator grant/revoke read-only access for one Team member. Shared content lives at /shared/<resourceId> and is read directly without copying. grant/revoke may stop and recreate an idle target sandbox; a busy target is rejected. Only the Coordinator may grant or revoke.',
    inputSchema: {
      type: 'object',
      properties: {
        teamId: { type: 'string' },
        action: { type: 'string', enum: ['list', 'grant', 'revoke'] },
        resourceId: { type: 'string', description: 'Required for grant/revoke.' },
        targetAgentId: { type: 'string', description: 'Required for grant/revoke; Team member id or alias.' },
        mode: { type: 'string', enum: ['ro', 'rw'], description: 'Defaults to ro. rw is only valid for the resource owner.' },
        rebind: { type: 'boolean', description: 'Defaults to true; allows draining and recreating an idle target sandbox.' },
      },
      required: ['teamId', 'action'],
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
        wake: { type: 'boolean' },
        replyExpected: { type: 'boolean' },
      },
      required: ['messageId', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_list_messages',
    description: 'List visible TeamGroup messages. Pass nextCursor as after to fetch only newer messages; unreadOnly filters unacknowledged.',
    inputSchema: {
      type: 'object',
      properties: {
        teamId: { type: 'string' },
        direction: { type: 'string', enum: ['inbox', 'outbox', 'all'] },
        state: { type: 'string' },
        threadId: { type: 'string' },
        after: { type: 'string', description: 'Message id cursor; newer first.' },
        unreadOnly: { type: 'boolean' },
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
    description: 'Delegate a child task to a Worker in the current TeamGroup. This is the standard first-activation path: it creates the Worker task and Team Topic session, then the Worker reports through the automatic task.report.',
    inputSchema: {
      type: 'object',
      properties: {
        teamId: { type: 'string' },
        workerAgentId: { type: 'string' },
        request: { type: 'string' },
        title: { type: 'string' },
        sharedWorkspaces: {
          type: 'array',
          maxItems: 16,
          items: { type: 'string' },
          description: 'Mounted shared workspace ids; paths are appended as /shared/<id>.',
        },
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


const SHE_TEAM_TOOL_NAME_SET = new Set<string>(SHE_TEAM_TOOL_NAMES)

/** Return the canonical tool-name surface for a host-computed role. */
export function sheTeamToolNamesForSurface(surface: TeamToolSurfaceKind): readonly SheTeamToolName[] {
  if (surface === 'coordinator') return SHE_TEAM_TOOL_NAMES
  if (surface === 'worker') return SHE_WORKER_TEAM_TOOL_NAMES
  return SHE_UNASSIGNED_TEAM_TOOL_NAMES
}

/**
 * Normalize an untrusted allowlist into canonical tool names.
 * `undefined` preserves legacy full-surface behavior; an explicit empty list
 * stays empty. Unknown/future names are ignored by older sidecars.
 */
export function normalizeSheTeamToolNames(input: readonly string[] | undefined): readonly SheTeamToolName[] | undefined {
  if (input === undefined) return undefined
  const seen = new Set<SheTeamToolName>()
  for (const value of input) {
    if (!SHE_TEAM_TOOL_NAME_SET.has(value)) continue
    seen.add(value as SheTeamToolName)
  }
  return [...seen]
}

/** Filter canonical definitions to an already-normalized tool-name allowlist. */
export function sheTeamToolDefinitionsForNames(
  names: readonly string[] | undefined,
): readonly SheTeamToolDefinition[] {
  if (names === undefined) return SHE_TEAM_TOOL_DEFINITIONS
  const allowed = new Set(names)
  return SHE_TEAM_TOOL_DEFINITIONS.filter(tool => allowed.has(tool.name))
}
