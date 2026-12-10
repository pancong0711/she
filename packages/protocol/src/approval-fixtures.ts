/** Canonical approval wire fixtures shared by task and permission lines. */

import type {
  ApprovalPolicyEvaluationView,
  PermissionApprovalView,
  TaskExecutionApprovalView,
} from './approval.js'

const NOW = 1_700_000_000_000

export const TASK_EXECUTION_APPROVAL_FIXTURE: TaskExecutionApprovalView = {
  request: {
    approvalId: 'approval-task-execution-fixture-1',
    kind: 'task_execution',
    subject: {
      kind: 'task_proposal',
      id: 'proposal-fixture-1',
      version: 'plan-v1',
      digest: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
    },
    context: { topicId: 'topic-fixture-1' },
    summary: 'Approve TaskProposal plan v1',
    risk: 'medium',
    requestedBy: { kind: 'leader', id: 'leader-fixture-1', grantId: 'task-execution-grant-fixture-1' },
    requestedAt: NOW,
    expiresAt: NOW + 15 * 60_000,
    options: [
      { optionId: 'approve', effect: 'approve', scope: 'once', label: '批准执行' },
      { optionId: 'reject', effect: 'reject', scope: 'once', label: '拒绝' },
      { optionId: 'cancel', effect: 'cancel', scope: 'once', label: '取消' },
    ],
    payload: {
      proposalId: 'proposal-fixture-1',
      planVersion: 1,
      planDigest: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
      goalSummary: 'Fix the login regression.',
      scopeSummary: 'Auth implementation and regression tests only.',
      approvedBudget: { maxChildTasks: 3, maxDelegationDepth: 1, deadline: NOW + 60 * 60_000 },
      workTaskIds: ['worktask-fixture-1', 'worktask-fixture-2'],
    },
  },
  status: 'pending',
  updatedAt: NOW,
}

const PERMISSION_POLICY: ApprovalPolicyEvaluationView = {
  decision: 'ask',
  ruleId: 'unknown-network',
  reason: 'Network action requires user approval.',
  version: '2026-12-10.v1',
}

export const PERMISSION_APPROVAL_FIXTURE: PermissionApprovalView = {
  request: {
    approvalId: 'approval-permission-fixture-1',
    kind: 'permission',
    subject: {
      kind: 'permission',
      id: 'permission-fixture-1',
      version: 'request-hash-fixture-1',
      digest: 'sha256:2222222222222222222222222222222222222222222222222222222222222222',
    },
    context: { taskId: 'worktask-fixture-1', topicId: 'topic-fixture-1' },
    summary: 'Allow a network request from worker-1',
    risk: 'high',
    requestedBy: { kind: 'system', id: 'qwen-code-0' },
    requestedAt: NOW,
    expiresAt: NOW + 15 * 60_000,
    options: [
      { optionId: 'allow', effect: 'approve', scope: 'once', label: '允许本次' },
      { optionId: 'deny', effect: 'reject', scope: 'once', label: '拒绝' },
    ],
    payload: {
      permissionId: 'permission-fixture-1',
      requestHash: 'request-hash-fixture-1',
      agentId: 'worker-fixture-1',
      agentSessionId: 'agent-session-fixture-1',
      runtimeId: 'qwen-code-0',
      toolName: 'webfetch',
      action: {
        kind: 'network',
        toolName: 'webfetch',
        hosts: ['example.com'],
      },
      actionPreview: 'webfetch https://example.com',
    },
    policy: PERMISSION_POLICY,
  },
  status: 'pending',
  updatedAt: NOW,
}

export const APPROVAL_WIRE_FIXTURES = {
  taskExecution: TASK_EXECUTION_APPROVAL_FIXTURE,
  permissionHighRisk: PERMISSION_APPROVAL_FIXTURE,
} as const
