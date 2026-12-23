import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ApprovalKernel, ApprovalService, InMemoryApprovalStore } from '@she/approval'
import { SheClient } from '@she/client'
import {
  InMemoryEventStore,
  InMemoryProposalTaskLinkRepository,
  InMemoryTaskProposalRepository,
  InMemoryWorkTaskRepository,
  SequentialIdGenerator,
  SystemClock,
  TaskProposalApprovalService,
  TaskProposalService,
  ProposalQueryService,
  WorkTaskService,
  approvalRecordToView,
  proposalListItemView,
  proposalTaskLinkView,
  taskProposalView,
  workTaskView,
} from '@she/control'
import type { GatewayMessageEvent } from '@she/protocol'
import { ControlPlaneServer } from '@she/control-plane'
import { resolveRequestApprovalPrincipal } from '../src/approval-principal.js'

const cleanup: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

async function harness() {
  const dir = await mkdtemp(join(tmpdir(), 'she-proposal-api-'))
  const socketPath = join(dir, 'control.sock')
  const clock = new SystemClock()
  const ids = new SequentialIdGenerator()
  const proposals = new InMemoryTaskProposalRepository()
  const proposalService = new TaskProposalService({
    proposals,
    clock,
    ids,
    ensureUnfiledTopicId: async () => 'topic-system-unfiled',
  })
  const kernel = new ApprovalKernel({ clock: () => clock.now(), store: new InMemoryApprovalStore() })
  const approvalService = new ApprovalService({ kernel })
  const workTaskStore = new InMemoryWorkTaskRepository()
  const linkStore = new InMemoryProposalTaskLinkRepository()
  const workTaskService = new WorkTaskService({
    workTasks: workTaskStore,
    links: linkStore,
    clock,
    ids,
  })
  const proposalApprovalService = new TaskProposalApprovalService({
    approvals: approvalService,
    proposals,
    clock,
    ids,
    onApproved: async ({ proposal, approval }) => {
      const payload = approval.request.payload as { readonly workTaskIds?: readonly string[] }
      if (payload.workTaskIds !== undefined && payload.workTaskIds.length > 0) {
        await workTaskService.materializeFromProposal(proposal, { workTaskIds: payload.workTaskIds })
      }
    },
  })
  const proposalQueryService = new ProposalQueryService({
    listProposals: async () => await proposals.listAll(),
    listProposalLinks: async () => {
      const tasks = await workTaskStore.listAll()
      return (await Promise.all(tasks.map(task => linkStore.listByTask(task.taskId)))).flat()
    },
    listWorkTasks: async () => await workTaskStore.listAll(),
    listAgentRuns: async () => [],
  })
  const actorSecret = 'actor-secret'
  const resolvePrincipal = (request: import('node:http').IncomingMessage) => resolveRequestApprovalPrincipal({
    headers: request.headers,
    method: request.method ?? 'GET',
    pathname: new URL(request.url ?? '/', 'http://localhost').pathname,
  }, {
    approvalPrincipalId: 'pwa:local-user',
    actorSecret,
    actorMaxSkewMs: 5 * 60_000,
  })
  const server = new ControlPlaneServer({
    socketPath,
    serverVersion: 'test',
    eventStore: new InMemoryEventStore(),
    handlers: {
      async command() { throw new Error('not used') },
      async message(input: GatewayMessageEvent) { return { accepted: true, requestId: input.requestId } },
      async interaction(input) { return { accepted: true, interactionId: input.interactionId } },
      async snapshot() { return { protocolVersion: 'gateway.v1', generatedAt: 1, cursor: null, tasks: [] } },
    },
    proposals: {
      resolvePrincipal,
      listProposals: async query => {
        const statuses = query.statuses === undefined ? undefined : new Set(query.statuses)
        const search = query.query?.trim().toLowerCase()
        return (await proposalService.list({
          ...(query.topicId?.trim() ? { topicId: query.topicId.trim() } : {}),
          ...(query.workspaceId?.trim() ? { workspaceId: query.workspaceId.trim() } : {}),
          ...(query.teamGroupId?.trim() ? { teamGroupId: query.teamGroupId.trim() } : {}),
        }))
          .filter(proposal => statuses === undefined || statuses.has(proposal.status))
          .filter(proposal => search === undefined || search === '' || proposal.title.toLowerCase().includes(search) || proposal.goal.toLowerCase().includes(search))
          .sort((left, right) => right.updatedAt - left.updatedAt || left.proposalId.localeCompare(right.proposalId))
          .map(proposalListItemView)
      },
      getProposal: async proposalId => {
        const proposal = await proposalService.get(proposalId)
        return proposal === undefined ? undefined : taskProposalView(proposal)
      },
      createProposal: async input => taskProposalView(await proposalService.create(input)),
      requestApproval: async (proposalId, input, actor) => {
        const result = await proposalApprovalService.requestExecution(proposalId, {
          requestedBy: actor,
          ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
          ...(input.summary === undefined ? {} : { summary: input.summary }),
          ...(input.workTaskIds === undefined ? {} : { workTaskIds: input.workTaskIds }),
          ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
          ...(input.teamGroupId === undefined ? {} : { teamGroupId: input.teamGroupId }),
        })
        return { proposal: taskProposalView(result.proposal), approval: approvalRecordToView(result.approval) }
      },
      retryMaterialization: async proposalId => {
        const result = await proposalApprovalService.retryMaterialization(proposalId)
        return taskProposalView(result.proposal)
      },
      createWorkTasks: async (proposalId, input) => {
        const proposal = await proposalService.get(proposalId)
        if (proposal === undefined) throw Object.assign(new Error(`proposal not found: ${proposalId}`), { code: 'not_found' })
        const materialized = await workTaskService.materializeFromProposal(proposal, {
          ...(input.workTaskIds === undefined ? {} : { workTaskIds: input.workTaskIds }),
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.role === undefined ? {} : { role: input.role }),
        })
        return {
          tasks: materialized.tasks.map(task => workTaskView(task, materialized.links.filter(link => link.taskId === task.taskId))),
          links: materialized.links.map(proposalTaskLinkView),
        }
      },
    },
    workTasks: {
      listWorkTaskResults: async query => await proposalQueryService.listWorkTaskResults({
        ...(query.topicId === undefined ? {} : { topicId: query.topicId }),
        ...(query.workspaceId === undefined ? {} : { workspaceId: query.workspaceId }),
        ...(query.teamGroupId === undefined ? {} : { teamGroupId: query.teamGroupId }),
        ...(query.query === undefined ? {} : { query: query.query }),
        ...(query.statuses === undefined ? {} : { statuses: query.statuses }),
        includeChildTasks: query.includeChildTasks === true,
      }),
      updateResult: async (taskId, input) => {
        const task = await workTaskService.recordResult(taskId, input)
        return workTaskView(task, await linkStore.listByTask(taskId))
      },
      execute: async () => { throw Object.assign(new Error('not used in this test'), { code: 'invalid_request' }) },
    },
    approvals: {
      resolvePrincipal,
      listApprovals: async query => (await approvalService.list(query)).map(approvalRecordToView),
      getApproval: async approvalId => {
        const record = await approvalService.get(approvalId)
        return record === undefined ? undefined : approvalRecordToView(record)
      },
      resolveApproval: async (approvalId, input, actor) => {
        const record = await approvalService.get(approvalId)
        if (record === undefined) throw Object.assign(new Error(`approval not found: ${approvalId}`), { code: 'not_found' })
        if (record.request.kind === 'task_execution') {
          const result = await proposalApprovalService.resolveExecution(approvalId, {
            decision: input.decision,
            resolvedBy: actor,
            ...(input.optionId === undefined ? {} : { optionId: input.optionId }),
            ...(input.reason === undefined ? {} : { reason: input.reason }),
          })
          return approvalRecordToView(result.approval)
        }
        return approvalRecordToView(await approvalService.resolve(approvalId, {
          decision: input.decision,
          resolvedBy: actor,
          ...(input.optionId === undefined ? {} : { optionId: input.optionId }),
          ...(input.reason === undefined ? {} : { reason: input.reason }),
          expectedSubjectVersion: record.request.subject.version,
          ...(record.request.subject.digest === undefined ? {} : { expectedSubjectDigest: record.request.subject.digest }),
        }))
      },
      cancelApproval: async (approvalId, input, actor) => {
        const record = await approvalService.get(approvalId)
        if (record === undefined) throw Object.assign(new Error(`approval not found: ${approvalId}`), { code: 'not_found' })
        if (record.request.kind === 'task_execution') {
          const result = await proposalApprovalService.cancelExecution(approvalId, actor, input.reason)
          return approvalRecordToView(result.approval)
        }
        return approvalRecordToView(await approvalService.cancel(approvalId, {
          by: actor,
          ...(input.reason === undefined ? {} : { reason: input.reason }),
        }))
      },
    },
  })
  await server.start()
  cleanup.push(async () => {
    await server.close()
    await rm(dir, { recursive: true, force: true })
  })
  return { client: new SheClient({ socketPath }), proposals, proposalService, approvalService, workTaskStore, linkStore, actorSecret }
}

const proposalInput = {
  topicId: 'topic-1',
  title: 'Fix login',
  motivation: 'Login is broken',
  goal: 'Restore login',
  scope: 'Workspace auth changes',
  acceptanceCriteria: [{ criterionId: 'ac-1', description: 'Login test passes' }],
  expectedOutputs: [{ kind: 'answer' as const, description: 'Fix summary' }],
  plan: [{ step: 'Patch auth guard', assigneeAgentId: 'worker-1' }],
  risk: 'medium' as const,
  sourceTurnIds: ['turn-1'],
}

describe('proposal and approval HTTP API', () => {
  it('creates, lists and reads a draft proposal', async () => {
    const { client } = await harness()
    const created = await client.createProposal(proposalInput)
    expect(created.status).toBe('draft')
    expect(created.planDigest).toMatch(/^sha256:[a-f0-9]{64}$/)
    await expect(client.proposals({ topicId: 'topic-1' })).resolves.toMatchObject([
      { proposalId: created.proposalId, title: 'Fix login', status: 'draft' },
    ])
    await expect(client.proposal(created.proposalId)).resolves.toMatchObject({ proposalId: created.proposalId })
  })

  it('requests and resolves a task_execution approval through HTTP', async () => {
    const { client } = await harness()
    const created = await client.createProposal(proposalInput)
    const requested = await client.requestProposalApproval(created.proposalId, { workTaskIds: ['worktask-1'] })
    expect(requested.proposal.status).toBe('proposed')
    expect(requested.approval.request.kind).toBe('task_execution')
    expect(requested.approval.status).toBe('pending')

    await expect(client.approvals({ kind: 'task_execution', status: 'pending', topicId: 'topic-1' }))
      .resolves.toHaveLength(1)
    await expect(client.approval(requested.approval.request.approvalId))
      .resolves.toMatchObject({ status: 'pending', request: { kind: 'task_execution' } })

    const resolved = await client.resolveApproval(requested.approval.request.approvalId, {
      decision: 'approve',
      reason: 'approved in test',
    })
    expect(resolved.status).toBe('approved')
    await expect(client.proposal(created.proposalId)).resolves.toMatchObject({
      status: 'approved',
      workTaskMaterialization: { status: 'succeeded', attempts: 1 },
    })
  })

  it('auto-materializes requested WorkTasks when task_execution approval is resolved', async () => {
    const { client, workTaskStore, linkStore } = await harness()
    const created = await client.createProposal(proposalInput)
    const requested = await client.requestProposalApproval(created.proposalId, { workTaskIds: ['worktask-auto'] })
    await client.resolveApproval(requested.approval.request.approvalId, { decision: 'approve' })
    await expect(workTaskStore.get('worktask-auto')).resolves.toMatchObject({
      taskId: 'worktask-auto',
      topicId: 'topic-1',
      status: 'approved',
    })
    await expect(linkStore.listByProposal(created.proposalId)).resolves.toMatchObject([
      { proposalId: created.proposalId, taskId: 'worktask-auto', role: 'implements' },
    ])
    const retried = await client.retryProposalMaterialization(created.proposalId)
    expect(retried.workTaskMaterialization).toMatchObject({ status: 'succeeded', attempts: 2 })
  })

  it('records signed connector actors for approval request and resolution', async () => {
    const { client, actorSecret } = await harness()
    const created = await client.createProposal(proposalInput)
    const requester = { kind: 'user' as const, id: 'feishu:ou_requester' }
    const approver = { kind: 'user' as const, id: 'feishu:ou_owner' }
    const requested = await client.requestProposalApproval(
      created.proposalId,
      { workTaskIds: ['worktask-signed'] },
      undefined,
      { actor: requester, secret: actorSecret },
    )
    expect(requested.approval.request.requestedBy).toEqual(requester)

    const resolved = await client.resolveApproval(
      requested.approval.request.approvalId,
      { decision: 'approve' },
      undefined,
      { actor: approver, secret: actorSecret },
    )
    expect(resolved.resolution?.resolvedBy).toEqual(approver)
  })

  it('projects approved WorkTasks into the result list', async () => {
    const { client, workTaskStore } = await harness()
    const created = await client.createProposal(proposalInput)
    const requested = await client.requestProposalApproval(created.proposalId, { workTaskIds: ['worktask-result-1'] })
    await client.resolveApproval(requested.approval.request.approvalId, { decision: 'approve' })
    const task = await workTaskStore.get('worktask-result-1')
    expect(task).toBeDefined()
    const updated = await client.updateWorkTaskResult('worktask-result-1', {
      status: 'succeeded',
      resultSummary: 'Login regression fixed',
      artifactCount: 2,
    })
    expect(updated).toMatchObject({ status: 'succeeded', resultSummary: 'Login regression fixed', artifactCount: 2 })

    await expect(client.workTaskResults({ topicId: 'topic-1' })).resolves.toMatchObject([{
      type: 'work_task',
      primaryProposalTitle: 'Fix login',
      task: {
        taskId: 'worktask-result-1',
        status: 'succeeded',
        resultSummary: 'Login regression fixed',
        artifactCount: 2,
      },
    }])
    await expect(client.workTaskResults({ topicId: 'topic-1', statuses: ['failed'] })).resolves.toEqual([])
  })

  it('scopes proposals and WorkTasks by Workspace/Team/TaskTree without requiring a Topic', async () => {
    const { client, workTaskStore } = await harness()
    const { topicId: _legacyTopic, ...unfiledInput } = proposalInput
    const created = await client.createProposal({
      ...unfiledInput,
      workspaceId: 'workspace-project-1',
      teamGroupId: 'team-group-1',
      parentTaskId: 'parent-task-1',
      rootTaskId: 'root-task-1',
    })
    expect(created).toMatchObject({
      topicId: 'topic-system-unfiled',
      workspaceId: 'workspace-project-1',
      teamGroupId: 'team-group-1',
      parentTaskId: 'parent-task-1',
      rootTaskId: 'root-task-1',
    })
    await expect(client.proposals({ workspaceId: 'workspace-project-1' })).resolves.toMatchObject([
      { proposalId: created.proposalId },
    ])
    await expect(client.proposals({ teamGroupId: 'team-group-1' })).resolves.toMatchObject([
      { proposalId: created.proposalId },
    ])
    await expect(client.proposals({ topicId: 'topic-1' })).resolves.toEqual([])

    const requested = await client.requestProposalApproval(created.proposalId, {
      workTaskIds: ['worktask-scoped-1'],
    })
    await client.resolveApproval(requested.approval.request.approvalId, { decision: 'approve' })
    await expect(workTaskStore.get('worktask-scoped-1')).resolves.toMatchObject({
      topicId: 'topic-system-unfiled',
      workspaceId: 'workspace-project-1',
      teamGroupId: 'team-group-1',
      parentTaskId: 'parent-task-1',
      rootTaskId: 'root-task-1',
    })
    await expect(client.workTaskResults({
      workspaceId: 'workspace-project-1',
      includeChildTasks: true,
    })).resolves.toMatchObject([{
      type: 'work_task',
      task: {
        taskId: 'worktask-scoped-1',
        workspaceId: 'workspace-project-1',
        teamGroupId: 'team-group-1',
      },
    }])
    await expect(client.workTaskResults({
      teamGroupId: 'team-group-1',
      includeChildTasks: true,
    })).resolves.toMatchObject([{ task: { taskId: 'worktask-scoped-1' } }])
    await expect(client.workTaskResults({ topicId: 'topic-1' })).resolves.toEqual([])
  })

  it('materializes approved proposals into WorkTasks through HTTP', async () => {
    const { client } = await harness()
    const created = await client.createProposal(proposalInput)
    const requested = await client.requestProposalApproval(created.proposalId, { workTaskIds: ['worktask-1', 'worktask-2'] })
    await client.resolveApproval(requested.approval.request.approvalId, { decision: 'approve' })
    const materialized = await client.createProposalWorkTasks(created.proposalId, {
      workTaskIds: ['worktask-1', 'worktask-2'],
    })
    expect(materialized.tasks).toHaveLength(2)
    expect(materialized.tasks.every(task => task.status === 'approved')).toBe(true)
    expect(materialized.links).toHaveLength(2)
    expect(materialized.links.every(link => link.proposalId === created.proposalId)).toBe(true)
  })

  it('rejects WorkTask materialization before proposal approval', async () => {
    const { client } = await harness()
    const created = await client.createProposal(proposalInput)
    await expect(client.createProposalWorkTasks(created.proposalId, { workTaskIds: ['worktask-1'] }))
      .rejects.toMatchObject({ code: 'conflict' })
  })

  it('cancels a pending task_execution approval and returns the proposal to draft', async () => {
    const { client } = await harness()
    const created = await client.createProposal(proposalInput)
    const requested = await client.requestProposalApproval(created.proposalId, {})
    const cancelled = await client.cancelApproval(requested.approval.request.approvalId, { reason: 'revise first' })
    expect(cancelled.status).toBe('cancelled')
    await expect(client.proposal(created.proposalId)).resolves.toMatchObject({ status: 'draft' })
  })

  it('returns 404 for unknown proposal and approval ids', async () => {
    const { client } = await harness()
    await expect(client.proposal('missing')).rejects.toMatchObject({ code: 'not_found' })
    await expect(client.approval('missing')).rejects.toMatchObject({ code: 'not_found' })
  })
})
