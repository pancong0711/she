/** Canonical TaskProposal / WorkTask / AgentRun wire fixtures. */

import type {
  AgentRunView,
  ProposalProgressView,
  ProposalTaskLinkView,
  TaskProposalView,
  WorkTaskView,
} from './work.js'

const NOW = 1_700_000_000_000

function baseProposal(overrides: Partial<TaskProposalView> & Pick<TaskProposalView, 'proposalId' | 'title'>): TaskProposalView {
  return {
    topicId: 'topic-fixture-1',
    motivation: 'Fixture motivation',
    goal: 'Fixture goal',
    scope: 'Fixture scope',
    acceptanceCriteria: [
      { criterionId: 'ac-1', description: 'Fixture acceptance criterion', status: 'pending' },
    ],
    expectedOutputs: [{ kind: 'answer', description: 'Fixture answer' }],
    plan: [{ step: 'Fixture step', assigneeAgentId: 'worker-fixture-1' }],
    risk: 'medium',
    origin: 'agent',
    sourceTurnIds: ['turn-fixture-1'],
    planVersion: 1,
    planDigest: `sha256:${'3'.repeat(64)}`,
    status: 'draft',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  }
}

export const TASK_PROPOSAL_DRAFT_FIXTURE: TaskProposalView = baseProposal({
  proposalId: 'proposal-draft-fixture',
  title: 'Investigate slow login',
})

export const TASK_PROPOSAL_SPLIT_PARENT_FIXTURE: TaskProposalView = baseProposal({
  proposalId: 'proposal-split-parent-fixture',
  title: 'Fix login reliability',
  status: 'executing',
  risk: 'medium',
})

export const TASK_PROPOSAL_SPLIT_CHILD_FIXTURE: TaskProposalView = baseProposal({
  proposalId: 'proposal-split-child-fixture',
  title: 'Investigate auth errors',
  parentProposalId: 'proposal-split-parent-fixture',
  rootProposalId: 'proposal-split-parent-fixture',
  splitFromProposalId: 'proposal-split-parent-fixture',
  status: 'completed',
  risk: 'low',
})

export const TASK_PROPOSAL_MERGED_FIXTURE: TaskProposalView = baseProposal({
  proposalId: 'proposal-merged-fixture',
  title: 'Consolidated auth fix',
  mergedFromProposalIds: ['proposal-a-fixture', 'proposal-b-fixture'],
  status: 'proposed',
})

export const TASK_PROPOSAL_DEFERRED_FIXTURE: TaskProposalView = baseProposal({
  proposalId: 'proposal-deferred-fixture',
  title: 'Refactor auth module',
  status: 'deferred',
  risk: 'high',
})

export const TASK_PROPOSAL_PLAN_REVISION_FIXTURE: TaskProposalView = baseProposal({
  proposalId: 'proposal-revised-fixture',
  title: 'Fix login regression',
  status: 'proposed',
  planVersion: 2,
  planDigest: `sha256:${'4'.repeat(64)}`,
  budget: { maxChildTasks: 3, maxTokens: 20_000 },
})

export const PROPOSAL_TASK_LINK_FIXTURES: readonly ProposalTaskLinkView[] = [
  {
    proposalId: 'proposal-merged-fixture',
    taskId: 'worktask-fixture-1',
    role: 'implements',
    createdAt: NOW,
  },
  {
    proposalId: 'proposal-split-parent-fixture',
    taskId: 'worktask-fixture-2',
    role: 'contributes',
    createdAt: NOW,
  },
]

export const WORK_TASK_MULTI_PROPOSAL_FIXTURE: WorkTaskView = {
  taskId: 'worktask-fixture-1',
  topicId: 'topic-fixture-1',
  title: 'Implement shared auth fix',
  status: 'running',
  createdFromTurnIds: ['turn-fixture-1'],
  approvedPlanVersion: 1,
  proposalLinks: PROPOSAL_TASK_LINK_FIXTURES.filter(link => link.taskId === 'worktask-fixture-1'),
  artifactCount: 1,
  createdAt: NOW,
  updatedAt: NOW,
}

export const AGENT_RUN_WITHOUT_WORK_TASK_FIXTURE: AgentRunView = {
  runId: 'run-conversation-fixture-1',
  sessionId: 'session-fixture-1',
  turnId: 'turn-fixture-1',
  agentId: 'leader-fixture-1',
  status: 'succeeded',
  inputMessageId: 'message-fixture-1',
  outputMessageIds: ['message-fixture-2'],
  startedAt: NOW,
  endedAt: NOW + 1_000,
}

export const PROPOSAL_PROGRESS_FIXTURE: ProposalProgressView = {
  proposalId: 'proposal-split-parent-fixture',
  status: 'executing',
  linkedTasks: {
    total: 1,
    running: 0,
    succeeded: 1,
    failed: 0,
    needsAttention: 0,
  },
  childProposals: {
    total: 1,
    active: 0,
    completed: 1,
    deferred: 0,
  },
  acceptance: {
    met: 0,
    total: 1,
  },
}

export const WORK_WIRE_FIXTURES = {
  taskProposalDraft: TASK_PROPOSAL_DRAFT_FIXTURE,
  taskProposalSplitParent: TASK_PROPOSAL_SPLIT_PARENT_FIXTURE,
  taskProposalSplitChild: TASK_PROPOSAL_SPLIT_CHILD_FIXTURE,
  taskProposalMerged: TASK_PROPOSAL_MERGED_FIXTURE,
  taskProposalDeferred: TASK_PROPOSAL_DEFERRED_FIXTURE,
  taskProposalPlanRevision: TASK_PROPOSAL_PLAN_REVISION_FIXTURE,
  workTaskMultiProposal: WORK_TASK_MULTI_PROPOSAL_FIXTURE,
  agentRunWithoutWorkTask: AGENT_RUN_WITHOUT_WORK_TASK_FIXTURE,
  proposalProgress: PROPOSAL_PROGRESS_FIXTURE,
  proposalTaskLinks: PROPOSAL_TASK_LINK_FIXTURES,
} as const
