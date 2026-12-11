/**
 * Versioned protocol golden fixtures.
 *
 * Both SHE and gateway adapters (feishu4dsh first) should import these typed
 * samples in their contract tests instead of maintaining hand-copied shapes.
 */

import type {
  GatewayApprovalServerEvent,
  GatewayCommandRequest,
  GatewayCommandResult,
  GatewayMessageRequest,
  GatewayMessageResult,
  GatewayServerEvent,
  GatewaySnapshot,
  GatewayTaskEvent,
  RenderIntent,
} from './gateway.js'
import { GATEWAY_PROTOCOL_VERSION } from './common.js'
import { CHANNEL_CAPABILITIES_V1, GATEWAY_TASK_PROGRESS_STAGES_V1 } from './gateway.js'
import { PERMISSION_APPROVAL_FIXTURE, TASK_EXECUTION_APPROVAL_FIXTURE } from './approval-fixtures.js'

export const GATEWAY_V1_COMMAND_REQUEST: GatewayCommandRequest = {
  protocolVersion: GATEWAY_PROTOCOL_VERSION,
  command: {
    kind: 'command',
    requestId: 'req-fixture-1',
    idempotencyKey: 'idem-fixture-1',
    actor: { id: 'user-fixture', kind: 'user', displayName: 'Fixture User' },
    conversation: { id: 'chat-fixture', kind: 'dm' },
    rawCommand: '/she status',
  },
}

export const GATEWAY_V1_RENDER_INTENTS: readonly RenderIntent[] = [
  {
    kind: 'text',
    renderId: 'render-fixture-text',
    sequence: 1,
    format: 'markdown',
    text: 'SHE is healthy.',
  },
  {
    kind: 'card',
    renderId: 'render-fixture-card',
    sequence: 1,
    title: 'SHE status',
    blocks: [
      { type: 'fields', fields: [{ label: 'Tasks', value: '3 queued' }] },
      { type: 'text', text: 'Control plane is **healthy**.', format: 'markdown' },
    ],
    actions: [{ id: 'refresh', label: 'Refresh' }],
  },
]

export const GATEWAY_V1_COMMAND_RESULT: GatewayCommandResult = {
  accepted: true,
  requestId: 'req-fixture-1',
  commandResult: { renderIntents: GATEWAY_V1_RENDER_INTENTS },
}

export const GATEWAY_V1_MESSAGE_REQUEST: GatewayMessageRequest = {
  protocolVersion: GATEWAY_PROTOCOL_VERSION,
  message: {
    kind: 'message',
    requestId: 'req-message-fixture-1',
    idempotencyKey: 'feishu:message:fixture-1',
    actor: { id: 'user-fixture', kind: 'user', displayName: 'Fixture User' },
    conversation: { id: 'chat-fixture:thread-fixture', kind: 'thread', parentId: 'chat-fixture', threadId: 'thread-fixture' },
    replyTo: { messageId: 'message-fixture-1', threadId: 'thread-fixture' },
    text: 'Summarize the current task status.',
    extensions: { feishu: { chatId: 'chat-fixture', chatType: 'group', messageId: 'message-fixture-1', threadId: 'thread-fixture' } },
  },
}

export const GATEWAY_V1_MESSAGE_RESULT: GatewayMessageResult = {
  accepted: true,
  requestId: 'req-message-fixture-1',
  taskId: 'task-fixture-1',
  topicId: 'topic-fixture-1',
}

export const GATEWAY_V1_TASK_EVENT: GatewayTaskEvent = {
  type: 'task.accepted',
  eventId: 'event-fixture-1',
  sequence: 1,
  cursor: 'evt:1',
  emittedAt: 1_700_000_000_000,
  taskId: 'task-fixture-1',
  topicId: 'topic-fixture-1',
  taskRef: '1.1',
  queuePosition: 1,
}

export const GATEWAY_V1_SNAPSHOT: GatewaySnapshot = {
  protocolVersion: GATEWAY_PROTOCOL_VERSION,
  generatedAt: 1_700_000_000_000,
  cursor: 'evt:1',
  tasks: [
    {
      taskId: 'task-fixture-1',
      topicId: 'topic-fixture-1',
      seq: 1,
      status: 'queued',
      priority: 'interactive',
      risk: 'workspace-write',
      excerpt: 'fixture task',
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    },
  ],
}

export const GATEWAY_V1_TASK_PROGRESS_EVENT: GatewayTaskEvent = {
  type: 'task.progress',
  eventId: 'event-fixture-progress',
  sequence: 2,
  cursor: 'evt:2',
  emittedAt: 1_700_000_000_001,
  taskId: 'task-fixture-1',
  topicId: 'topic-fixture-1',
  stage: 'running',
  label: 'Executing',
  detail: 'Agent turn is running.',
}

export const GATEWAY_V1_TASK_AGENT_DELTA_EVENT: GatewayTaskEvent = {
  type: 'agent.delta',
  eventId: 'event-fixture-agent-delta',
  sequence: 3,
  cursor: 'evt:3',
  emittedAt: 1_700_000_000_002,
  taskId: 'task-fixture-1',
  topicId: 'topic-fixture-1',
  text: 'The final answer is streamed through agent.delta(text).',
  channel: 'text',
}

export const GATEWAY_V1_TASK_TOOL_CALL_EVENT: GatewayTaskEvent = {
  type: 'tool.call',
  eventId: 'event-fixture-tool-call',
  sequence: 4,
  cursor: 'evt:4',
  emittedAt: 1_700_000_000_003,
  taskId: 'task-fixture-1',
  topicId: 'topic-fixture-1',
  toolName: 'shell',
  status: 'completed',
  detail: 'exit code 0',
}

export const GATEWAY_V1_TASK_USER_MESSAGE_EVENT: GatewayTaskEvent = {
  type: 'user.message',
  eventId: 'event-fixture-user-message',
  sequence: 5,
  cursor: 'evt:5',
  emittedAt: 1_700_000_000_004,
  taskId: 'task-fixture-1',
  topicId: 'topic-fixture-1',
  text: 'Please summarize the result.',
}

export const GATEWAY_V1_TASK_INTERACTION_EVENT: GatewayTaskEvent = {
  type: 'interaction.requested',
  eventId: 'event-fixture-interaction',
  sequence: 6,
  cursor: 'evt:6',
  emittedAt: 1_700_000_000_005,
  taskId: 'task-fixture-1',
  topicId: 'topic-fixture-1',
  interactionId: 'interaction-fixture-1',
  title: 'Choose an output format',
  body: 'The agent needs one detail before continuing.',
  fields: [
    { key: 'format', title: 'Format', type: 'select', required: true, options: [
      { value: 'markdown', label: 'Markdown' },
      { value: 'plain', label: 'Plain text' },
    ] },
  ],
}

export const GATEWAY_V1_TASK_APPROVAL_EVENT: GatewayTaskEvent = {
  type: 'approval.requested',
  eventId: 'event-fixture-approval',
  sequence: 7,
  cursor: 'evt:7',
  emittedAt: 1_700_000_000_006,
  taskId: 'task-fixture-1',
  topicId: 'topic-fixture-1',
  interactionId: PERMISSION_APPROVAL_FIXTURE.request.approvalId,
  title: PERMISSION_APPROVAL_FIXTURE.request.summary,
  body: PERMISSION_APPROVAL_FIXTURE.request.payload.actionPreview,
  approvalKind: 'permission',
  approval: PERMISSION_APPROVAL_FIXTURE,
}

export const GATEWAY_V1_TASK_APPROVAL_RESOLVED_EVENT: GatewayTaskEvent = {
  type: 'approval.resolved',
  eventId: 'event-fixture-approval-resolved',
  sequence: 8,
  cursor: 'evt:8',
  emittedAt: 1_700_000_000_007,
  taskId: 'task-fixture-1',
  topicId: 'topic-fixture-1',
  approvalId: PERMISSION_APPROVAL_FIXTURE.request.approvalId,
  approvalKind: 'permission',
  decision: 'approve',
  resolvedBy: { kind: 'user', id: 'user-fixture' },
  resolvedAt: 1_700_000_000_008,
  reason: 'Approved once in fixture',
  approval: {
    ...PERMISSION_APPROVAL_FIXTURE,
    status: 'approved',
    updatedAt: 1_700_000_000_008,
    resolution: {
      approvalId: PERMISSION_APPROVAL_FIXTURE.request.approvalId,
      decision: 'approve',
      optionId: 'allow',
      resolvedBy: { kind: 'user', id: 'user-fixture' },
      resolvedAt: 1_700_000_000_008,
      reason: 'Approved once in fixture',
    },
  },
}

export const GATEWAY_APPROVAL_PERMISSION_REQUESTED_EVENT: GatewayApprovalServerEvent = {
  type: 'approval',
  event: {
    type: 'approval.requested',
    eventId: 'event-fixture-gateway-approval-requested',
    sequence: 21,
    cursor: 'evt:21',
    emittedAt: 1_700_000_000_011,
    approvalId: PERMISSION_APPROVAL_FIXTURE.request.approvalId,
    approvalKind: 'permission',
    taskId: 'task-fixture-1',
    topicId: 'topic-fixture-1',
    approval: PERMISSION_APPROVAL_FIXTURE,
  },
}

export const GATEWAY_APPROVAL_TASK_EXECUTION_REQUESTED_EVENT: GatewayApprovalServerEvent = {
  type: 'approval',
  event: {
    type: 'approval.requested',
    eventId: 'event-fixture-gateway-task-approval-requested',
    sequence: 22,
    cursor: 'evt:22',
    emittedAt: 1_700_000_000_012,
    approvalId: TASK_EXECUTION_APPROVAL_FIXTURE.request.approvalId,
    approvalKind: 'task_execution',
    topicId: 'topic-fixture-1',
    approval: TASK_EXECUTION_APPROVAL_FIXTURE,
  },
}

export const GATEWAY_APPROVAL_RESOLVED_EVENT: GatewayApprovalServerEvent = {
  type: 'approval',
  event: {
    type: 'approval.resolved',
    eventId: 'event-fixture-gateway-approval-resolved',
    sequence: 23,
    cursor: 'evt:23',
    emittedAt: 1_700_000_000_013,
    approvalId: PERMISSION_APPROVAL_FIXTURE.request.approvalId,
    approvalKind: 'permission',
    taskId: 'task-fixture-1',
    topicId: 'topic-fixture-1',
    decision: 'approve',
    approval: {
      ...PERMISSION_APPROVAL_FIXTURE,
      status: 'approved',
      updatedAt: 1_700_000_000_013,
      resolution: {
        approvalId: PERMISSION_APPROVAL_FIXTURE.request.approvalId,
        decision: 'approve',
        optionId: 'allow',
        resolvedBy: { kind: 'user', id: 'feishu:ou_fixture' },
        resolvedAt: 1_700_000_000_013,
      },
    },
  },
}

export const GATEWAY_APPROVAL_REPLY_FAILED_EVENT: GatewayApprovalServerEvent = {
  type: 'approval',
  event: {
    type: 'approval.reply_failed',
    eventId: 'event-fixture-gateway-approval-reply-failed',
    sequence: 24,
    cursor: 'evt:24',
    emittedAt: 1_700_000_000_014,
    approvalId: PERMISSION_APPROVAL_FIXTURE.request.approvalId,
    approvalKind: 'permission',
    taskId: 'task-fixture-1',
    topicId: 'topic-fixture-1',
    approval: {
      ...PERMISSION_APPROVAL_FIXTURE,
      status: 'reply_failed',
      updatedAt: 1_700_000_000_014,
      resolution: {
        approvalId: PERMISSION_APPROVAL_FIXTURE.request.approvalId,
        decision: 'approve',
        optionId: 'allow',
        resolvedBy: { kind: 'user', id: 'feishu:ou_fixture' },
        resolvedAt: 1_700_000_000_013,
      },
    },
  },
}

export const GATEWAY_V1_APPROVAL_SERVER_EVENTS: readonly GatewayApprovalServerEvent[] = [
  GATEWAY_APPROVAL_PERMISSION_REQUESTED_EVENT,
  GATEWAY_APPROVAL_TASK_EXECUTION_REQUESTED_EVENT,
  GATEWAY_APPROVAL_RESOLVED_EVENT,
  GATEWAY_APPROVAL_REPLY_FAILED_EVENT,
]

export const GATEWAY_V1_TASK_ARTIFACT_EVENT: GatewayTaskEvent = {
  type: 'artifact.created',
  eventId: 'event-fixture-artifact',
  sequence: 9,
  cursor: 'evt:9',
  emittedAt: 1_700_000_000_008,
  taskId: 'task-fixture-1',
  topicId: 'topic-fixture-1',
  artifact: {
    id: 'artifact-fixture-1',
    taskId: 'task-fixture-1',
    kind: 'report',
    fileName: 'report-fixture-1.md',
    mediaType: 'text/markdown',
    bytes: 128,
    sha256: 'a'.repeat(64),
    caption: 'Final task report',
    final: true,
  },
}

export const GATEWAY_V1_TASK_COMPLETED_EVENT: GatewayTaskEvent = {
  type: 'task.completed',
  eventId: 'event-fixture-completed',
  sequence: 10,
  cursor: 'evt:10',
  emittedAt: 1_700_000_000_009,
  taskId: 'task-fixture-1',
  topicId: 'topic-fixture-1',
  summary: 'Task completed successfully.',
}

export const GATEWAY_V1_TASK_FAILED_EVENT: GatewayTaskEvent = {
  type: 'task.failed',
  eventId: 'event-fixture-failed',
  sequence: 11,
  cursor: 'evt:11',
  emittedAt: 1_700_000_000_010,
  taskId: 'task-fixture-1',
  topicId: 'topic-fixture-1',
  outcome: 'cancelled',
  terminal: true,
  error: {
    code: 'cancelled',
    message: 'Task was cancelled by the user.',
    retryable: false,
  },
}

export const GATEWAY_V1_TASK_EVENTS: readonly GatewayTaskEvent[] = [
  GATEWAY_V1_TASK_EVENT,
  GATEWAY_V1_TASK_PROGRESS_EVENT,
  GATEWAY_V1_TASK_AGENT_DELTA_EVENT,
  GATEWAY_V1_TASK_TOOL_CALL_EVENT,
  GATEWAY_V1_TASK_USER_MESSAGE_EVENT,
  GATEWAY_V1_TASK_INTERACTION_EVENT,
  GATEWAY_V1_TASK_APPROVAL_EVENT,
  GATEWAY_V1_TASK_APPROVAL_RESOLVED_EVENT,
  GATEWAY_V1_TASK_ARTIFACT_EVENT,
  GATEWAY_V1_TASK_COMPLETED_EVENT,
  GATEWAY_V1_TASK_FAILED_EVENT,
]

export const GATEWAY_V1_SERVER_EVENT: GatewayServerEvent = {
  type: 'task',
  event: GATEWAY_V1_TASK_EVENT,
}

/**
 * Canonical fixture set. Keep this object additive and versioned; consumers
 * must not depend on implementation-private test files.
 */
export const GATEWAY_V1_FIXTURES = {
  protocolVersion: GATEWAY_PROTOCOL_VERSION,
  channelCapabilities: CHANNEL_CAPABILITIES_V1,
  commandRequest: GATEWAY_V1_COMMAND_REQUEST,
  commandResult: GATEWAY_V1_COMMAND_RESULT,
  messageRequest: GATEWAY_V1_MESSAGE_REQUEST,
  messageResult: GATEWAY_V1_MESSAGE_RESULT,
  renderIntents: GATEWAY_V1_RENDER_INTENTS,
  taskEvent: GATEWAY_V1_TASK_EVENT,
  taskProgressStages: GATEWAY_TASK_PROGRESS_STAGES_V1,
  taskEvents: GATEWAY_V1_TASK_EVENTS,
  progressEvent: GATEWAY_V1_TASK_PROGRESS_EVENT,
  agentDeltaEvent: GATEWAY_V1_TASK_AGENT_DELTA_EVENT,
  toolCallEvent: GATEWAY_V1_TASK_TOOL_CALL_EVENT,
  userMessageEvent: GATEWAY_V1_TASK_USER_MESSAGE_EVENT,
  interactionEvent: GATEWAY_V1_TASK_INTERACTION_EVENT,
  approvalEvent: GATEWAY_V1_TASK_APPROVAL_EVENT,
  approvalResolvedEvent: GATEWAY_V1_TASK_APPROVAL_RESOLVED_EVENT,
  gatewayApprovalPermissionRequestedEvent: GATEWAY_APPROVAL_PERMISSION_REQUESTED_EVENT,
  gatewayApprovalTaskExecutionRequestedEvent: GATEWAY_APPROVAL_TASK_EXECUTION_REQUESTED_EVENT,
  gatewayApprovalResolvedEvent: GATEWAY_APPROVAL_RESOLVED_EVENT,
  gatewayApprovalReplyFailedEvent: GATEWAY_APPROVAL_REPLY_FAILED_EVENT,
  gatewayApprovalServerEvents: GATEWAY_V1_APPROVAL_SERVER_EVENTS,
  artifactEvent: GATEWAY_V1_TASK_ARTIFACT_EVENT,
  completedEvent: GATEWAY_V1_TASK_COMPLETED_EVENT,
  failedEvent: GATEWAY_V1_TASK_FAILED_EVENT,
  serverEvent: GATEWAY_V1_SERVER_EVENT,
  snapshot: GATEWAY_V1_SNAPSHOT,
} as const
