/** Canonical tool declarations for host-mediated Flat Team/A2A MCP endpoints. */

import { SHE_COORDINATOR_TEAM_TOOL_NAMES, SHE_TEAM_TOOL_NAMES, type TeamToolName } from '@she/protocol'

export { SHE_TEAM_TOOL_NAMES }
export type SheTeamToolName = TeamToolName

/** Host-computed Team tool surface for one runtime session. */
export type TeamToolSurfaceKind = 'coordinator' | 'worker' | 'unassigned'

/** Worker-visible Team MCP tool subset. */
export const SHE_WORKER_TEAM_TOOL_NAMES = [
  'team_context',
  'team_send_message',
  'task_publish_artifact',
  'team_list_messages',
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
    description: 'List members of one accessible TeamGroup with online, hasActiveSession, hasTeamSession and busy state. Use hasTeamSession (not online) to know whether a direct message can be delivered.',
    inputSchema: { type: 'object', properties: { teamId: { type: 'string' } }, additionalProperties: false },
  },
  {
    name: 'team_send_message',
    description: 'Send a short coordination pointer to an EXISTING active Team session. Use it for taskId, title, status and /shared/... paths (workspace-scoped tasks use /shared/<agentSharedId>/projects/<workspaceId>/tasks/<taskId>/...); put details in brief.md/result.md rather than pasting content. Do not message the Coordinator for completion acknowledgements; final results are reported automatically as task.report. Use this tool mainly when required files are missing, a decision is needed, or a short pointer is actionable. To activate a Worker for new work, call team_delegate_task first; unsendable recipients are returned as skipped. notice defaults wake=false (passive).',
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
        taskId: { type: 'string', description: 'Optional task id for the pointer header.' },
        title: { type: 'string', description: 'Optional short task title for the pointer header.' },
        paths: {
          type: 'array',
          maxItems: 32,
          items: { type: 'string' },
          description: 'Shared-folder pointer paths (/shared/...), never file contents.',
        },
        text: { type: 'string', description: 'Optional short note; required only when no taskId/title/paths are provided.' },
        sharedWorkspaces: {
          type: 'array',
          maxItems: 16,
          items: { type: 'string' },
          description: 'Mounted shared workspace/folder ids; paths are appended as /shared/<id>. Prefer the personal/team shared folder paths already mounted; do not pass file contents.',
        },
        replyToMessageId: { type: 'string' },
        wake: { type: 'boolean', description: 'Default: request/response true, notice false.' },
        replyExpected: { type: 'boolean', description: 'Default: request true.' },
      },
      required: ['teamId', 'recipient', 'kind'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_shared_workspace',
    description: 'List broker-managed shared folders/workspaces available to this Team, or let the Coordinator grant/revoke read-only access for one Team member. Each Agent already has an automatic personal folder at /shared/<agentSharedId> (owner rw, Team members ro); list to discover paths. Shared content is read directly without copying. grant/revoke is for extra resources or explicit fixes and may stop/recreate an idle target sandbox; a busy target is rejected.',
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
    name: 'team_delegate_task',
    description: 'Delegate a child task to a Worker in the current TeamGroup. This is the standard first-activation path: it creates a new child task id and Team session. Write the requirements brief and input files under your own shared folder first, then pass title plus briefPath/inputPaths under /shared/...; omit resultPath so SHE generates and validates the child Worker path. Never reuse your own task id as the Worker folder, and never paste session history, file contents, logs or base64 into the request. The Worker writes result.md into its own writable shared folder; completion is reported automatically as a compact task.report pointer (task id + title + result path). Do not ask the Worker to write execution_log.md or tool_call_details.md for observability; SHE records tool activity by toolCallId from host events.',
    inputSchema: {
      type: 'object',
      properties: {
        teamId: { type: 'string' },
        workerAgentId: { type: 'string' },
        title: { type: 'string', description: 'Short human-readable task title shown in notifications and reports.' },
        briefPath: { type: 'string', description: 'Shared-folder path (/shared/...) of the requirements brief.md. Preferred over inline request text.' },
        inputPaths: {
          type: 'array',
          maxItems: 32,
          items: { type: 'string' },
          description: 'Shared-folder paths (/shared/...) of required input files/directories.',
        },
        resultPath: { type: 'string', description: 'Optional override only when the path is inside the target Worker own writable /shared mount. Omit to let SHE generate and persist the default child-task path.' },
        request: { type: 'string', description: 'Optional short note (backward-compatible). Do not use for long requirements or session history.' },
        sharedWorkspaces: {
          type: 'array',
          maxItems: 16,
          items: { type: 'string' },
          description: 'Mounted shared workspace ids; paths are appended as /shared/<id>.',
        },
        workspaceWriteIntent: {
          type: 'string',
          enum: ['workspace-root', 'personal-shared-folder'],
          description: 'Optional controlled Workspace write scope for the Worker task. Defaults to personal-shared-folder (does not hold the Workspace root write lock); set workspace-root only when the Worker must write the shared Workspace root.',
        },
      },
      required: ['teamId', 'workerAgentId'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_read_result',
    description: 'Read the bounded status, reports, artifacts and host-aggregated tool activity summary of a TeamGroup delegated task. Tool activity is derived by SHE from durable tool-call events, deduped by toolCallId; Workers do not need to self-write execution_log.md or tool_call_details.md. Result files are read directly from shared folder paths (for example <workerSharedId>/projects/<workspaceId>/tasks/<taskId>/result.md when workspace-scoped, otherwise <workerSharedId>/tasks/<taskId>/result.md) named in the task/report; this tool does not copy files. Pass includeActivity=true only when bounded per-call rows (no raw args/results) are needed.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        includeActivity: { type: 'boolean' },
        activityLimit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      required: ['taskId'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_wait_for_task',
    description: 'Wait (host-side durable wait, bounded) for a delegated child task to finish and return its final task snapshot, status, resultPath and compact task.report pointer. Use this instead of exec_command sleep plus repeated team_read_result polling. The tool returns immediately when the task is already terminal; timeout is explicit and cancellable.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        timeoutMs: { type: 'integer', minimum: 100, maximum: 600000, description: 'Optional wait timeout in milliseconds. Defaults to 120000.' },
      },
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
    description: 'Read one TeamGroup backup job, or list backup jobs when jobId is omitted.',
    inputSchema: {
      type: 'object',
      properties: { teamId: { type: 'string' }, jobId: { type: 'string' } },
      additionalProperties: false,
    },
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
  if (surface === 'coordinator') return SHE_COORDINATOR_TEAM_TOOL_NAMES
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
