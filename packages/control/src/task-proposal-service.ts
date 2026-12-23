/** TaskProposal creation and revision service owned by the message/task line. */

import {
  computeProposalPlanDigest,
  type Clock,
  type IdGenerator,
  type TaskProposal,
  type TaskProposalRepository,
} from '@she/core'
import type { CreateTaskProposalRequest } from '@she/protocol'

export interface TaskProposalServiceOptions {
  readonly proposals: TaskProposalRepository
  readonly clock: Clock
  readonly ids: IdGenerator
  /** Optional dual-write resolver for additive TaskProposal.workspaceId. */
  readonly resolveWorkspaceId?: (topicId: string) => Promise<string | undefined> | string | undefined
  /** Resolve the reserved unfiled Topic while topic_id remains NOT NULL. */
  readonly ensureUnfiledTopicId?: () => Promise<string | undefined> | string | undefined
}

export interface TaskProposalScopeQuery {
  readonly topicId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
}

export class TaskProposalServiceError extends Error {
  readonly code: 'invalid_request' | 'not_found'

  constructor(code: 'invalid_request' | 'not_found', message: string) {
    super(message)
    this.name = 'TaskProposalServiceError'
    this.code = code
  }
}

function requiredText(value: string, field: string): string {
  const text = value.trim()
  if (text === '') throw new TaskProposalServiceError('invalid_request', `${field} must not be empty`)
  return text
}

function optionalText(value: string | undefined): string | undefined {
  const text = value?.trim()
  return text === undefined || text === '' ? undefined : text
}

export class TaskProposalService {
  constructor(private readonly options: TaskProposalServiceOptions) {}

  async create(input: CreateTaskProposalRequest): Promise<TaskProposal> {
    const now = this.options.clock.now()
    const sourceTurnIds = [...new Set((input.sourceTurnIds ?? []).map(item => item.trim()).filter(item => item !== ''))]
    const createdByAgentId = optionalText(input.createdByAgentId)
    const createdByAgentSessionId = optionalText(input.createdByAgentSessionId)
    const sourceSessionId = optionalText(input.sourceSessionId)
    const explicitTopicId = optionalText(input.topicId)
    const explicitWorkspaceId = optionalText(input.workspaceId)
    const teamGroupId = optionalText(input.teamGroupId)
    const parentTaskId = optionalText(input.parentTaskId)
    const rootTaskId = optionalText(input.rootTaskId)
    if (explicitTopicId === undefined && explicitWorkspaceId === undefined
      && teamGroupId === undefined && parentTaskId === undefined && rootTaskId === undefined) {
      throw new TaskProposalServiceError('invalid_request', 'topicId, workspaceId, teamGroupId or rootTaskId is required')
    }
    // During the Expand phase topic_id remains NOT NULL. A Workspace/Team/Tree
    // scoped proposal without a Topic label uses the hidden unfiled placeholder;
    // Topic is never consulted for authorization or execution.
    const topicId = explicitTopicId ?? await this.options.ensureUnfiledTopicId?.()
    if (topicId === undefined || topicId === '') {
      throw new TaskProposalServiceError('invalid_request', 'topicId is required until the unfiled Topic is available')
    }
    const workspaceId = explicitWorkspaceId ?? await this.options.resolveWorkspaceId?.(topicId)
    const base: TaskProposal = {
      proposalId: this.options.ids.next('proposal'),
      topicId,
      ...(workspaceId === undefined ? {} : { workspaceId }),
      ...(teamGroupId === undefined ? {} : { teamGroupId }),
      ...(parentTaskId === undefined ? {} : { parentTaskId }),
      ...(rootTaskId === undefined ? {} : { rootTaskId }),
      title: requiredText(input.title, 'title'),
      motivation: requiredText(input.motivation, 'motivation'),
      goal: requiredText(input.goal, 'goal'),
      scope: requiredText(input.scope, 'scope'),
      acceptanceCriteria: input.acceptanceCriteria.map(criterion => ({
        criterionId: requiredText(criterion.criterionId, 'acceptanceCriteria.criterionId'),
        description: requiredText(criterion.description, 'acceptanceCriteria.description'),
        ...(criterion.status === undefined ? {} : { status: criterion.status }),
      })),
      expectedOutputs: input.expectedOutputs.map(output => ({
        kind: output.kind,
        description: requiredText(output.description, 'expectedOutputs.description'),
      })),
      plan: input.plan.map(step => {
        const assigneeAgentId = optionalText(step.assigneeAgentId)
        return {
          step: requiredText(step.step, 'plan.step'),
          ...(assigneeAgentId === undefined ? {} : { assigneeAgentId }),
          ...(step.dependsOn === undefined ? {} : { dependsOn: step.dependsOn }),
        }
      }),
      ...(input.taskTreeDraft === undefined ? {} : { taskTreeDraft: input.taskTreeDraft }),
      ...(input.constraints === undefined ? {} : { constraints: input.constraints }),
      ...(input.sideEffects === undefined ? {} : { sideEffects: input.sideEffects }),
      risk: input.risk,
      ...(input.budget === undefined ? {} : { budget: input.budget }),
      origin: createdByAgentId === undefined ? 'user' : 'agent',
      ...(createdByAgentId === undefined ? {} : { createdByAgentId }),
      ...(createdByAgentSessionId === undefined ? {} : { createdByAgentSessionId }),
      ...(sourceSessionId === undefined ? {} : { sourceSessionId }),
      sourceTurnIds,
      planVersion: 1,
      planDigest: 'placeholder',
      status: 'draft',
      createdAt: now,
      updatedAt: now,
    }
    const proposal = { ...base, planDigest: computeProposalPlanDigest(base) }
    await this.options.proposals.save(proposal)
    return proposal
  }

  async get(proposalId: string): Promise<TaskProposal | undefined> {
    return await this.options.proposals.get(requiredText(proposalId, 'proposalId'))
  }

  /**
   * Scope-filtered proposal list. Topic is an optional legacy label; Workspace
   * and TeamGroup are the hard scopes. No filter returns all proposals for
   * trusted internal/read-model callers.
   */
  async list(query: TaskProposalScopeQuery = {}): Promise<readonly TaskProposal[]> {
    const topicId = optionalText(query.topicId)
    const workspaceId = optionalText(query.workspaceId)
    const teamGroupId = optionalText(query.teamGroupId)
    if (topicId === undefined && workspaceId === undefined && teamGroupId === undefined) {
      return await this.options.proposals.listAll()
    }
    return (await this.options.proposals.listAll())
      .filter(proposal => topicId === undefined || proposal.topicId === topicId)
      .filter(proposal => workspaceId === undefined || proposal.workspaceId === workspaceId)
      .filter(proposal => teamGroupId === undefined || proposal.teamGroupId === teamGroupId)
  }

  /** @deprecated Legacy Topic-filtered alias; prefer list({ topicId }). */
  async listByTopic(topicId: string): Promise<readonly TaskProposal[]> {
    return await this.list({ topicId: requiredText(topicId, 'topicId') })
  }
}
