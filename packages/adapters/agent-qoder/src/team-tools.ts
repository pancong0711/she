/** In-process Qoder SDK MCP server for host-mediated SHE Team tools. */

import type { QoderSdkModule } from './sdk.js'

import { SHE_TEAM_TOOL_NAMES, type TeamToolName } from '@she/protocol'

export const QODER_TEAM_TOOL_NAMES = SHE_TEAM_TOOL_NAMES
export type QoderTeamToolName = TeamToolName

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
    tool('team_context', 'Return the current agent TeamGroup memberships and allowed team actions.', {}, async () =>
      await invoke('team_context', {})),
    tool('team_list_members', 'List members of one accessible TeamGroup.', {
      teamId: z.string().optional(),
    }, async input => await invoke('team_list_members', input)),
    tool('team_send_message', 'Send a short coordination pointer (taskId, status, /shared/... paths; workspace tasks use projects/<workspaceId>/tasks/<taskId>/) inside the current TeamGroup.', {
      teamId: z.string(),
      recipient: z.union([
        z.object({ kind: z.literal('agent'), agentId: z.string() }),
        z.object({ kind: z.literal('coordinator') }),
        z.object({ kind: z.literal('workers') }),
      ]),
      kind: z.enum(['coordination.request', 'coordination.response', 'coordination.notice']),
      text: z.string().optional(),
      taskId: z.string().optional(),
      title: z.string().optional(),
      paths: z.array(z.string()).max(32).optional(),
      sharedWorkspaces: z.array(z.string()).max(16).optional(),
      replyToMessageId: z.string().optional(),
      wake: z.boolean().optional(),
      replyExpected: z.boolean().optional(),
    }, async input => await invoke('team_send_message', input)),
    tool('team_shared_workspace', 'List or grant/revoke broker-managed shared folders/workspaces for the Team; every Agent already has an automatic personal folder.', {
      teamId: z.string(),
      action: z.enum(['list', 'grant', 'revoke']),
      resourceId: z.string().optional(),
      targetAgentId: z.string().optional(),
      mode: z.enum(['ro', 'rw']).optional(),
      rebind: z.boolean().optional(),
    }, async input => await invoke('team_shared_workspace', input)),
    tool('task_publish_artifact', 'Publish files from this sandbox /outbox as user-facing task artifacts. The recipient is inferred from the current task conversation.', {
      files: z.array(z.object({
        fromOutbox: z.string(),
        as: z.string().optional(),
      })).min(1).max(32),
      caption: z.string().optional(),
      delivery: z.enum(['auto', 'inline', 'on-demand']).optional(),
    }, async input => await invoke('task_publish_artifact', input)),
    tool('team_list_messages', 'List TeamGroup messages visible to this agent.', {
      teamId: z.string(),
      direction: z.enum(['inbox', 'outbox', 'all']).optional(),
      state: z.string().optional(),
      threadId: z.string().optional(),
      limit: z.number().int().min(1).max(50).optional(),
    }, async input => await invoke('team_list_messages', input)),
    tool('team_delegate_task', 'Delegate a child task to a Worker in the current TeamGroup. Write the brief and input files under your shared folder, then pass only title plus /shared/... path pointers; never paste Coordinator session history or file content. SHE records host tool activity automatically; do not ask Workers to write execution_log.md or tool_call_details.md.', {
      teamId: z.string(),
      workerAgentId: z.string(),
      title: z.string().optional(),
      briefPath: z.string().optional(),
      inputPaths: z.array(z.string()).max(32).optional(),
      resultPath: z.string().optional(),
      request: z.string().optional(),
      sharedWorkspaces: z.array(z.string()).max(16).optional(),
      workspaceWriteIntent: z.enum(['workspace-root', 'personal-shared-folder']).optional(),
    }, async input => await invoke('team_delegate_task', input)),
    tool('team_escalate_to_coordinator', 'Escalate a user-origin request to the current Coordinator.', {
      teamId: z.string(),
      summary: z.string(),
      text: z.string(),
      needsOwner: z.boolean().optional(),
    }, async input => await invoke('team_escalate_to_coordinator', input)),
    tool('team_read_result', 'Read the status, reports, artifacts and host-aggregated tool activity summary of a TeamGroup delegated task. Activity is derived by SHE from durable tool-call events by toolCallId; Workers do not need to self-write logs. Result files are read directly from the shared folder paths named in the task/report.', {
      taskId: z.string(),
      includeActivity: z.boolean().optional(),
      activityLimit: z.number().int().min(1).max(100).optional(),
    }, async input => await invoke('team_read_result', input)),
    tool('team_wait_for_task', 'Wait for a delegated child task to finish and return its final task snapshot and result pointer.', {
      taskId: z.string(),
      timeoutMs: z.number().int().min(100).max(600000).optional(),
    }, async input => await invoke('team_wait_for_task', input)),
    tool('team_cancel_child_task', 'Cancel a child task delegated by the current secretary.', {
      taskId: z.string(),
      reason: z.string().optional(),
    }, async input => await invoke('team_cancel_child_task', input)),
    tool('team_backup_preview', 'Preview the backup scope for one TeamGroup.', {
      teamId: z.string().optional(),
    }, async input => await invoke('team_backup_preview', input)),
    tool('team_backup_run', 'Start a previously previewed TeamGroup workspace backup.', {
      teamId: z.string().optional(),
      previewId: z.string(),
      scopeDigest: z.string(),
    }, async input => await invoke('team_backup_run', input)),
    tool('team_backup_status', 'Read one TeamGroup backup job, or list backup jobs when jobId is omitted.', {
      teamId: z.string().optional(),
      jobId: z.string().optional(),
    }, async input => await invoke('team_backup_status', input)),
    tool('team_restore_request', 'Create a user-approved restore request from a TeamGroup backup snapshot.', {
      teamId: z.string().optional(),
      snapshotId: z.string(),
      mode: z.enum(['download-only', 'restore-to-new-path']).optional(),
    }, async input => await invoke('team_restore_request', input)),
    tool('team_send_federated_message', 'Send a restricted Secretary-to-Secretary message to a federated TeamGroup.', {
      sourceTeamId: z.string(),
      targetTeamId: z.string(),
      kind: z.enum(['coordination.request', 'coordination.response', 'coordination.notice']),
      text: z.string(),
      replyToMessageId: z.string().optional(),
    }, async input => await invoke('team_send_federated_message', input)),
    tool('team_list_pending_approvals', 'List pending permission approvals delegated to this Secretary for the TeamGroup.', {
      teamId: z.string(),
      limit: z.number().int().min(1).max(100).optional(),
    }, async input => await invoke('team_list_pending_approvals', input)),
    tool('team_decide_permission', 'Approve or reject one delegated permission approval under an active ApprovalGrant.', {
      teamId: z.string(),
      approvalId: z.string(),
      decision: z.enum(['approve', 'reject']),
      optionId: z.string().optional(),
      reason: z.string().optional(),
      grantId: z.string().optional(),
    }, async input => await invoke('team_decide_permission', input)),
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
