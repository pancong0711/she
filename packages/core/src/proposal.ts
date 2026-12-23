/** TaskProposal, WorkTask and AgentRun domain contracts. */

import { createHash } from 'node:crypto'

export type ProposalOrigin = 'user' | 'agent' | 'schedule' | 'system'
export type ProposalRisk = 'low' | 'medium' | 'high' | 'critical'

export type ProposalLifecycleStatus =
  | 'draft'
  | 'proposed'
  | 'approved'
  | 'executing'
  | 'deferred'
  | 'completed'
  | 'rejected'
  | 'withdrawn'
  | 'merged'
  | 'superseded'

export interface ProposalAcceptanceCriterion {
  readonly criterionId: string
  readonly description: string
  readonly status?: 'pending' | 'met' | 'waived'
}

export interface ProposalExpectedOutput {
  readonly kind: 'answer' | 'artifact'
  readonly description: string
}

export interface ProposalPlanStep {
  readonly step: string
  readonly assigneeAgentId?: string
  readonly dependsOn?: readonly string[]
}

export interface ProposalTaskNode {
  readonly nodeId: string
  readonly title: string
  readonly goal: string
  readonly assigneeAgentId?: string
  readonly dependsOn?: readonly string[]
}

export interface ProposalBudget {
  readonly maxChildTasks?: number
  readonly maxDelegationDepth?: number
  readonly maxTokens?: number
  readonly maxCost?: number
  readonly deadline?: number
}

/**
 * Durable materialization intent after a task_execution approval is approved.
 * The proposal stores this before creating WorkTasks, so a cross-store failure
 * leaves a visible, retryable state instead of an approved proposal with no
 * executable commitment.
 */
export type WorkTaskMaterializationStatus = 'pending' | 'succeeded' | 'failed'

export interface WorkTaskMaterialization {
  readonly approvalId: string
  readonly workTaskIds: readonly string[]
  readonly status: WorkTaskMaterializationStatus
  readonly attempts: number
  readonly updatedAt: number
  readonly lastError?: string
}

/** A structured task design that can be discussed, revised and approved. */
export interface TaskProposal {
  readonly proposalId: string
  /** Optional Topic label snapshot; filtering/display only. */
  readonly topicId?: string
  /** Hard project/file scope. Legacy rows are backfilled from topicId. */
  readonly workspaceId?: string
  /** Optional TeamGroup collaboration scope. */
  readonly teamGroupId?: string
  /** Optional TaskTree scope for proposals raised inside a delegated task tree. */
  readonly parentTaskId?: string
  readonly rootTaskId?: string
  readonly title: string

  readonly motivation: string
  readonly goal: string
  readonly scope: string
  readonly acceptanceCriteria: readonly ProposalAcceptanceCriterion[]
  readonly expectedOutputs: readonly ProposalExpectedOutput[]

  readonly plan: readonly ProposalPlanStep[]
  readonly taskTreeDraft?: readonly ProposalTaskNode[]
  readonly constraints?: readonly string[]
  /** Declared external side effects, such as deploy, publish or network upload. */
  readonly sideEffects?: readonly string[]

  readonly risk: ProposalRisk
  readonly budget?: ProposalBudget

  readonly parentProposalId?: string
  readonly rootProposalId?: string
  readonly mergedFromProposalIds?: readonly string[]
  readonly splitFromProposalId?: string
  readonly supersedesProposalIds?: readonly string[]
  readonly mergedIntoProposalId?: string

  readonly origin: ProposalOrigin
  readonly createdByAgentId?: string
  readonly createdByAgentSessionId?: string
  readonly sourceSessionId?: string
  readonly sourceTurnIds: readonly string[]

  readonly planVersion: number
  /** Digest of the immutable execution contract for this plan revision. */
  readonly planDigest: string
  readonly status: ProposalLifecycleStatus
  /** Current approval pointer only; approval history remains in the Approval Kernel/audit. */
  readonly approvalId?: string
  /** Durable WorkTask materialization intent/result for the current approval. */
  readonly workTaskMaterialization?: WorkTaskMaterialization
  readonly createdAt: number
  readonly updatedAt: number
}

export type ProposalTaskRole = 'implements' | 'contributes' | 'supports' | 'tracks'

/** Many-to-many relation between proposals and executable work tasks. */
/** User-created preauthorization for a leader to auto-approve a proposal revision. */
export interface TaskExecutionGrant {
  readonly grantId: string
  readonly granteeAgentId: string
  /** Optional Topic label; never used as the hard scope when workspace/team/tree is set. */
  readonly topicId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
  readonly rootTaskId?: string
  readonly allowedRisk: 'low' | 'medium'
  /** Mirrors ProposalBudget.maxCost. */
  readonly maxBudget?: number
  readonly maxChildTasks?: number
  readonly maxDelegationDepth?: number
  readonly maxUses?: number
  readonly usedCount?: number
  readonly usedProposalIds?: readonly string[]
  readonly expiresAt: number
  readonly createdBy: string
  readonly createdAt?: number
  readonly revokedAt?: number
  readonly revokedBy?: string
  readonly revokeReason?: string
}

export interface ProposalTaskLink {
  readonly proposalId: string
  readonly taskId: string
  readonly role: ProposalTaskRole
  readonly weight?: number
  readonly createdAt: number
}

export type WorkTaskStatus =
  | 'approved'
  | 'queued'
  | 'running'
  | 'needs_attention'
  | 'succeeded'
  | 'failed'
  | 'cancelled'

/** An approved execution commitment linked back to one or more proposals. */
export interface WorkTask {
  readonly taskId: string
  readonly topicId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
  readonly title: string
  readonly status: WorkTaskStatus
  readonly parentTaskId?: string
  readonly rootTaskId?: string
  readonly createdFromSessionId?: string
  readonly createdFromTurnIds: readonly string[]
  readonly approvedPlanVersion: number
  /** Agent Task currently executing this WorkTask commitment. */
  readonly executionTaskId?: string
  /** Optional execution result summary projected into the result list. */
  readonly resultSummary?: string
  /** Optional artifact count projected into the result list. */
  readonly artifactCount?: number
  readonly createdAt: number
  readonly updatedAt: number
}

export type AgentRunStatus = 'running' | 'succeeded' | 'failed' | 'interrupted' | 'cancelled'

/** One prompt-level agent execution. It is not a user-facing WorkTask. */
export interface AgentRun {
  readonly runId: string
  readonly sessionId: string
  readonly turnId?: string
  readonly agentId: string
  readonly agentSessionId?: string
  readonly taskId?: string
  readonly status: AgentRunStatus
  readonly inputMessageId: string
  readonly outputMessageIds: readonly string[]
  readonly startedAt: number
  readonly endedAt?: number
}

export interface ProposalProgressView {
  readonly proposalId: string
  readonly status: ProposalLifecycleStatus
  readonly linkedTasks: {
    readonly total: number
    readonly running: number
    readonly succeeded: number
    readonly failed: number
    readonly needsAttention: number
  }
  readonly childProposals: {
    readonly total: number
    readonly active: number
    readonly completed: number
    readonly deferred: number
  }
  readonly acceptance: {
    readonly met: number
    readonly total: number
  }
}

export interface ProposalProgressInput {
  readonly proposal: TaskProposal
  readonly links: readonly ProposalTaskLink[]
  readonly tasks: readonly WorkTask[]
  readonly childProposals?: readonly TaskProposal[]
}

/**
 * Builds a read-model progress projection. It intentionally does not calculate
 * a percentage: linked task counts and acceptance criteria have different
 * meanings and should not be collapsed into a misleading scalar.
 */
export function computeProposalProgress(input: ProposalProgressInput): ProposalProgressView {
  const linkedTaskIds = new Set(input.links
    .filter(link => link.proposalId === input.proposal.proposalId)
    .map(link => link.taskId))
  const linkedTasks = input.tasks.filter(task => linkedTaskIds.has(task.taskId))
  const children = (input.childProposals ?? [])
    .filter(child => child.parentProposalId === input.proposal.proposalId)

  return {
    proposalId: input.proposal.proposalId,
    status: input.proposal.status,
    linkedTasks: {
      total: linkedTasks.length,
      running: linkedTasks.filter(task => task.status === 'running').length,
      succeeded: linkedTasks.filter(task => task.status === 'succeeded').length,
      failed: linkedTasks.filter(task => task.status === 'failed' || task.status === 'cancelled').length,
      needsAttention: linkedTasks.filter(task => task.status === 'needs_attention').length,
    },
    childProposals: {
      total: children.length,
      active: children.filter(child => child.status === 'proposed' || child.status === 'approved' || child.status === 'executing').length,
      completed: children.filter(child => child.status === 'completed').length,
      deferred: children.filter(child => child.status === 'deferred').length,
    },
    acceptance: {
      met: input.proposal.acceptanceCriteria.filter(criterion => criterion.status === 'met').length,
      total: input.proposal.acceptanceCriteria.length,
    },
  }
}

export type MaterialPlanChangeCode =
  | 'goal_changed'
  | 'scope_changed'
  | 'acceptance_criteria_changed'
  | 'expected_outputs_changed'
  | 'plan_changed'
  | 'task_tree_changed'
  | 'assignee_set_changed'
  | 'constraints_changed'
  | 'risk_increased'
  | 'budget_increased'
  | 'side_effects_added'

export interface MaterialPlanChange {
  readonly code: MaterialPlanChangeCode
  readonly detail: string
}

const RISK_RANK: Readonly<Record<ProposalRisk, number>> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
}

const BUDGET_FIELDS = ['maxChildTasks', 'maxDelegationDepth', 'maxTokens', 'maxCost', 'deadline'] as const

function uniqueStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort()
}

function normalizedCriteria(proposal: TaskProposal): readonly string[] {
  return uniqueStrings(proposal.acceptanceCriteria.map(criterion => criterion.description.trim()))
}

function normalizedOutputs(proposal: TaskProposal): readonly string[] {
  return uniqueStrings(proposal.expectedOutputs.map(output => `${output.kind}:${output.description.trim()}`))
}

function assignedAgents(proposal: TaskProposal): readonly string[] {
  return uniqueStrings(proposal.plan.flatMap(step => step.assigneeAgentId === undefined ? [] : [step.assigneeAgentId]))
}

function arraysEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function normalizedPlanStructure(proposal: TaskProposal): readonly string[] {
  return proposal.plan.map(step => JSON.stringify({
    step: step.step.trim(),
    dependsOn: uniqueStrings(step.dependsOn ?? []),
  }))
}

function normalizedTaskTree(proposal: TaskProposal): readonly string[] {
  return (proposal.taskTreeDraft ?? [])
    .map(node => JSON.stringify({
      nodeId: node.nodeId,
      title: node.title.trim(),
      goal: node.goal.trim(),
      assigneeAgentId: node.assigneeAgentId ?? null,
      dependsOn: uniqueStrings(node.dependsOn ?? []),
    }))
    .sort()
}

function canonicalAcceptanceCriteria(proposal: TaskProposal): readonly object[] {
  return proposal.acceptanceCriteria
    .map(criterion => ({
      criterionId: criterion.criterionId,
      description: criterion.description.trim(),
    }))
    .sort((left, right) => left.criterionId.localeCompare(right.criterionId) || left.description.localeCompare(right.description))
}

function canonicalExpectedOutputs(proposal: TaskProposal): readonly object[] {
  return proposal.expectedOutputs
    .map(output => ({ kind: output.kind, description: output.description.trim() }))
    .sort((left, right) => left.kind.localeCompare(right.kind) || left.description.localeCompare(right.description))
}

function canonicalPlan(proposal: TaskProposal): readonly object[] {
  return proposal.plan.map(step => ({
    step: step.step.trim(),
    assigneeAgentId: step.assigneeAgentId ?? null,
    dependsOn: uniqueStrings(step.dependsOn ?? []),
  }))
}

function canonicalTaskTree(proposal: TaskProposal): readonly object[] {
  return (proposal.taskTreeDraft ?? [])
    .map(node => ({
      nodeId: node.nodeId,
      title: node.title.trim(),
      goal: node.goal.trim(),
      assigneeAgentId: node.assigneeAgentId ?? null,
      dependsOn: uniqueStrings(node.dependsOn ?? []),
    }))
    .sort((left, right) => left.nodeId.localeCompare(right.nodeId))
}

function canonicalBudget(budget: ProposalBudget | undefined): object | null {
  if (budget === undefined) return null
  return {
    maxChildTasks: budget.maxChildTasks ?? null,
    maxDelegationDepth: budget.maxDelegationDepth ?? null,
    maxTokens: budget.maxTokens ?? null,
    maxCost: budget.maxCost ?? null,
    deadline: budget.deadline ?? null,
  }
}

/**
 * Computes the immutable digest for a proposal revision. It covers every field
 * that can change the approved execution contract. Mutable progress fields
 * (acceptance status, timestamps, status, approvalId) and descriptive metadata
 * (title, motivation, source turns) are intentionally excluded.
 */
export function computeProposalPlanDigest(proposal: TaskProposal): string {
  const canonical = {
    proposalId: proposal.proposalId,
    topicId: proposal.topicId,
    goal: proposal.goal.trim(),
    scope: proposal.scope.trim(),
    acceptanceCriteria: canonicalAcceptanceCriteria(proposal),
    expectedOutputs: canonicalExpectedOutputs(proposal),
    plan: canonicalPlan(proposal),
    taskTreeDraft: canonicalTaskTree(proposal),
    constraints: uniqueStrings(proposal.constraints ?? []),
    sideEffects: uniqueStrings(proposal.sideEffects ?? []),
    risk: proposal.risk,
    budget: canonicalBudget(proposal.budget),
    parentProposalId: proposal.parentProposalId ?? null,
    rootProposalId: proposal.rootProposalId ?? null,
    mergedFromProposalIds: uniqueStrings(proposal.mergedFromProposalIds ?? []),
    splitFromProposalId: proposal.splitFromProposalId ?? null,
    supersedesProposalIds: uniqueStrings(proposal.supersedesProposalIds ?? []),
    mergedIntoProposalId: proposal.mergedIntoProposalId ?? null,
  }
  return `sha256:${createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex')}`
}

/**
 * Detects plan changes that cross the approved execution envelope and should
 * trigger a new approval. Purely internal implementation changes are not
 * included. Budget/deadline checks only flag increases.
 */
export function detectMaterialProposalChanges(
  previous: TaskProposal,
  next: TaskProposal,
): readonly MaterialPlanChange[] {
  const changes: MaterialPlanChange[] = []
  if (previous.goal.trim() !== next.goal.trim()) {
    changes.push({ code: 'goal_changed', detail: 'proposal goal changed' })
  }
  if (previous.scope.trim() !== next.scope.trim()) {
    changes.push({ code: 'scope_changed', detail: 'proposal scope changed' })
  }
  if (!arraysEqual(normalizedCriteria(previous), normalizedCriteria(next))) {
    changes.push({ code: 'acceptance_criteria_changed', detail: 'acceptance criteria changed' })
  }
  if (!arraysEqual(normalizedOutputs(previous), normalizedOutputs(next))) {
    changes.push({ code: 'expected_outputs_changed', detail: 'expected outputs changed' })
  }
  if (!arraysEqual(normalizedPlanStructure(previous), normalizedPlanStructure(next))) {
    changes.push({ code: 'plan_changed', detail: 'plan steps or dependencies changed' })
  }
  if (!arraysEqual(normalizedTaskTree(previous), normalizedTaskTree(next))) {
    changes.push({ code: 'task_tree_changed', detail: 'task tree structure changed' })
  }
  if (RISK_RANK[next.risk] > RISK_RANK[previous.risk]) {
    changes.push({ code: 'risk_increased', detail: `risk increased from ${previous.risk} to ${next.risk}` })
  }
  if (!arraysEqual(assignedAgents(previous), assignedAgents(next))) {
    changes.push({ code: 'assignee_set_changed', detail: 'assigned agent set changed' })
  }
  if (!arraysEqual(uniqueStrings(previous.constraints ?? []), uniqueStrings(next.constraints ?? []))) {
    changes.push({ code: 'constraints_changed', detail: 'execution constraints changed' })
  }
  const previousSideEffects = uniqueStrings(previous.sideEffects ?? [])
  const nextSideEffects = uniqueStrings(next.sideEffects ?? [])
  const addedSideEffects = nextSideEffects.filter(effect => !previousSideEffects.includes(effect))
  if (addedSideEffects.length > 0) {
    changes.push({ code: 'side_effects_added', detail: `side effects added: ${addedSideEffects.join(', ')}` })
  }
  for (const field of BUDGET_FIELDS) {
    const before = previous.budget?.[field]
    const after = next.budget?.[field]
    if (before !== undefined && after !== undefined && after > before) {
      changes.push({ code: 'budget_increased', detail: `${field} increased from ${String(before)} to ${String(after)}` })
    } else if (before === undefined && after !== undefined) {
      changes.push({ code: 'budget_increased', detail: `${field} was added` })
    }
  }
  return changes
}
