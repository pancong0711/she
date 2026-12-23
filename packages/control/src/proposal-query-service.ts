/** Read-only TaskProposal / WorkTask list projections for gateway, CLI and PWA. */

import {
  computeProposalProgress,
  type AgentRun,
  type ProposalTaskLink,
  type TaskProposal,
  type WorkTask,
  type WorkTaskStatus,
} from '@she/core'
import type {
  AgentRunView,
  ProposalListItemView,
  ProposalLifecycleStatusView,
  ProposalProgressView,
  ProposalRiskView,
  ProposalTaskLinkView,
  TaskProposalView,
  WorkTaskResultItemView,
  WorkTaskStatusView,
  WorkTaskView,
} from '@she/protocol'

export interface ProposalQuerySource {
  listProposals(topicId: string): Promise<readonly TaskProposal[]>
  listProposalLinks(topicId: string): Promise<readonly ProposalTaskLink[]>
  listWorkTasks(topicId: string): Promise<readonly WorkTask[]>
  listAgentRuns(taskId: string): Promise<readonly AgentRun[]>
}

export interface ProposalListFilter {
  readonly query?: string
  readonly statuses?: readonly ProposalLifecycleStatusView[]
}

export interface WorkTaskResultListFilter {
  readonly query?: string
  readonly statuses?: readonly WorkTaskStatusView[]
  /** Child WorkTasks are hidden from the top-level result list by default. */
  readonly includeChildTasks?: boolean
}

const PROPOSAL_STATUSES = new Set<ProposalLifecycleStatusView>([
  'draft',
  'proposed',
  'approved',
  'executing',
  'deferred',
  'completed',
  'rejected',
  'withdrawn',
  'merged',
  'superseded',
])

const WORK_TASK_STATUSES = new Set<WorkTaskStatusView>([
  'approved',
  'queued',
  'running',
  'needs_attention',
  'succeeded',
  'failed',
  'cancelled',
])

function normalizeQuery(value: string | undefined): string | undefined {
  const normalized = value?.trim().toLowerCase()
  return normalized === undefined || normalized === '' ? undefined : normalized
}

function stringMatches(value: string, query: string | undefined): boolean {
  return query === undefined || value.toLowerCase().includes(query)
}

export function proposalTaskLinkView(link: ProposalTaskLink): ProposalTaskLinkView {
  return {
    proposalId: link.proposalId,
    taskId: link.taskId,
    role: link.role,
    ...(link.weight === undefined ? {} : { weight: link.weight }),
    createdAt: link.createdAt,
  }
}

export function taskProposalView(proposal: TaskProposal): TaskProposalView {
  return {
    proposalId: proposal.proposalId,
    topicId: proposal.topicId,
    ...(proposal.workspaceId === undefined ? {} : { workspaceId: proposal.workspaceId }),
    title: proposal.title,
    motivation: proposal.motivation,
    goal: proposal.goal,
    scope: proposal.scope,
    acceptanceCriteria: proposal.acceptanceCriteria.map(criterion => ({
      criterionId: criterion.criterionId,
      description: criterion.description,
      ...(criterion.status === undefined ? {} : { status: criterion.status }),
    })),
    expectedOutputs: proposal.expectedOutputs.map(output => ({
      kind: output.kind,
      description: output.description,
    })),
    plan: proposal.plan.map(step => ({
      step: step.step,
      ...(step.assigneeAgentId === undefined ? {} : { assigneeAgentId: step.assigneeAgentId }),
      ...(step.dependsOn === undefined ? {} : { dependsOn: step.dependsOn }),
    })),
    ...(proposal.taskTreeDraft === undefined ? {} : {
      taskTreeDraft: proposal.taskTreeDraft.map(node => ({
        nodeId: node.nodeId,
        title: node.title,
        goal: node.goal,
        ...(node.assigneeAgentId === undefined ? {} : { assigneeAgentId: node.assigneeAgentId }),
        ...(node.dependsOn === undefined ? {} : { dependsOn: node.dependsOn }),
      })),
    }),
    ...(proposal.constraints === undefined ? {} : { constraints: proposal.constraints }),
    ...(proposal.sideEffects === undefined ? {} : { sideEffects: proposal.sideEffects }),
    risk: proposal.risk,
    ...(proposal.budget === undefined ? {} : { budget: proposal.budget }),
    ...(proposal.parentProposalId === undefined ? {} : { parentProposalId: proposal.parentProposalId }),
    ...(proposal.rootProposalId === undefined ? {} : { rootProposalId: proposal.rootProposalId }),
    ...(proposal.mergedFromProposalIds === undefined ? {} : { mergedFromProposalIds: proposal.mergedFromProposalIds }),
    ...(proposal.splitFromProposalId === undefined ? {} : { splitFromProposalId: proposal.splitFromProposalId }),
    ...(proposal.supersedesProposalIds === undefined ? {} : { supersedesProposalIds: proposal.supersedesProposalIds }),
    ...(proposal.mergedIntoProposalId === undefined ? {} : { mergedIntoProposalId: proposal.mergedIntoProposalId }),
    origin: proposal.origin,
    ...(proposal.createdByAgentId === undefined ? {} : { createdByAgentId: proposal.createdByAgentId }),
    ...(proposal.createdByAgentSessionId === undefined ? {} : { createdByAgentSessionId: proposal.createdByAgentSessionId }),
    ...(proposal.sourceSessionId === undefined ? {} : { sourceSessionId: proposal.sourceSessionId }),
    sourceTurnIds: proposal.sourceTurnIds,
    planVersion: proposal.planVersion,
    planDigest: proposal.planDigest,
    status: proposal.status,
    ...(proposal.approvalId === undefined ? {} : { approvalId: proposal.approvalId }),
    ...(proposal.workTaskMaterialization === undefined ? {} : {
      workTaskMaterialization: {
        approvalId: proposal.workTaskMaterialization.approvalId,
        workTaskIds: proposal.workTaskMaterialization.workTaskIds,
        status: proposal.workTaskMaterialization.status,
        attempts: proposal.workTaskMaterialization.attempts,
        updatedAt: proposal.workTaskMaterialization.updatedAt,
        ...(proposal.workTaskMaterialization.lastError === undefined ? {} : { lastError: proposal.workTaskMaterialization.lastError }),
      },
    }),
    createdAt: proposal.createdAt,
    updatedAt: proposal.updatedAt,
  }
}

export function workTaskView(
  task: WorkTask,
  links: readonly ProposalTaskLink[],
): WorkTaskView {
  return {
    taskId: task.taskId,
    topicId: task.topicId,
    ...(task.workspaceId === undefined ? {} : { workspaceId: task.workspaceId }),
    title: task.title,
    status: task.status,
    ...(task.parentTaskId === undefined ? {} : { parentTaskId: task.parentTaskId }),
    ...(task.rootTaskId === undefined ? {} : { rootTaskId: task.rootTaskId }),
    ...(task.createdFromSessionId === undefined ? {} : { createdFromSessionId: task.createdFromSessionId }),
    createdFromTurnIds: task.createdFromTurnIds,
    approvedPlanVersion: task.approvedPlanVersion,
    ...(task.executionTaskId === undefined ? {} : { executionTaskId: task.executionTaskId }),
    proposalLinks: links.map(proposalTaskLinkView),
    ...(task.resultSummary === undefined ? {} : { resultSummary: task.resultSummary }),
    ...(task.artifactCount === undefined ? {} : { artifactCount: task.artifactCount }),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  }
}

export function proposalProgressView(
  proposal: TaskProposal,
  links: readonly ProposalTaskLink[],
  tasks: readonly WorkTask[],
  proposals: readonly TaskProposal[],
): ProposalProgressView {
  return computeProposalProgress({ proposal, links, tasks, childProposals: proposals })
}

export function proposalListItemView(proposal: TaskProposal): ProposalListItemView {
  return {
    proposalId: proposal.proposalId,
    topicId: proposal.topicId,
    ...(proposal.workspaceId === undefined ? {} : { workspaceId: proposal.workspaceId }),
    title: proposal.title,
    status: proposal.status,
    risk: proposal.risk as ProposalRiskView,
    planVersion: proposal.planVersion,
    updatedAt: proposal.updatedAt,
  }
}

function workTaskStatusView(status: WorkTaskStatus): WorkTaskStatusView {
  return status
}

export class ProposalQueryService {
  constructor(private readonly source: ProposalQuerySource) {}

  async listProposals(topicId: string, filter: ProposalListFilter = {}): Promise<readonly ProposalListItemView[]> {
    const query = normalizeQuery(filter.query)
    const allowedStatuses = filter.statuses === undefined ? undefined : new Set(filter.statuses)
    const proposals = await this.source.listProposals(topicId)
    return proposals
      .filter(proposal => allowedStatuses === undefined || allowedStatuses.has(proposal.status))
      .filter(proposal => PROPOSAL_STATUSES.has(proposal.status))
      .filter(proposal => stringMatches(proposal.title, query) || stringMatches(proposal.goal, query))
      .sort((left, right) => right.updatedAt - left.updatedAt || left.proposalId.localeCompare(right.proposalId))
      .map(proposalListItemView)
  }

  async listWorkTaskResults(topicId: string, filter: WorkTaskResultListFilter = {}): Promise<readonly WorkTaskResultItemView[]> {
    const query = normalizeQuery(filter.query)
    const allowedStatuses = filter.statuses === undefined ? undefined : new Set(filter.statuses)
    const [proposals, links, tasks] = await Promise.all([
      this.source.listProposals(topicId),
      this.source.listProposalLinks(topicId),
      this.source.listWorkTasks(topicId),
    ])
    const proposalsById = new Map(proposals.map(proposal => [proposal.proposalId, proposal]))
    const linksByTask = new Map<string, ProposalTaskLink[]>()
    for (const link of links) {
      const existing = linksByTask.get(link.taskId) ?? []
      existing.push(link)
      linksByTask.set(link.taskId, existing)
    }

    return tasks
      .filter(task => WORK_TASK_STATUSES.has(task.status))
      .filter(task => filter.includeChildTasks === true || task.parentTaskId === undefined)
      .filter(task => allowedStatuses === undefined || allowedStatuses.has(workTaskStatusView(task.status)))
      .filter(task => {
        if (query === undefined) return true
        const linkedProposalTitles = (linksByTask.get(task.taskId) ?? [])
          .map(link => proposalsById.get(link.proposalId)?.title ?? '')
        return stringMatches(task.title, query) || linkedProposalTitles.some(title => stringMatches(title, query))
      })
      .sort((left, right) => right.updatedAt - left.updatedAt || left.taskId.localeCompare(right.taskId))
      .map(task => {
        const taskLinks = linksByTask.get(task.taskId) ?? []
        const progress = taskLinks.flatMap(link => {
          const proposal = proposalsById.get(link.proposalId)
          if (proposal === undefined) return []
          return [proposalProgressView(proposal, links, tasks, proposals)]
        })
        const primaryLink = taskLinks.find(link => link.role === 'implements') ?? taskLinks[0]
        const primaryProposalTitle = primaryLink === undefined
          ? undefined
          : proposalsById.get(primaryLink.proposalId)?.title
        return {
          type: 'work_task' as const,
          task: workTaskView(task, taskLinks),
          proposalProgress: progress,
          ...(primaryProposalTitle === undefined ? {} : { primaryProposalTitle }),
        }
      })
  }

  async listAgentRuns(taskId: string): Promise<readonly AgentRunView[]> {
    return (await this.source.listAgentRuns(taskId)).map(run => ({
      runId: run.runId,
      sessionId: run.sessionId,
      ...(run.turnId === undefined ? {} : { turnId: run.turnId }),
      agentId: run.agentId,
      ...(run.agentSessionId === undefined ? {} : { agentSessionId: run.agentSessionId }),
      ...(run.taskId === undefined ? {} : { taskId: run.taskId }),
      status: run.status,
      inputMessageId: run.inputMessageId,
      outputMessageIds: run.outputMessageIds,
      startedAt: run.startedAt,
      ...(run.endedAt === undefined ? {} : { endedAt: run.endedAt }),
    }))
  }
}
