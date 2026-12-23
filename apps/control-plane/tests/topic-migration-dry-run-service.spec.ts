import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentGroupRepository,
  InMemoryAgentSessionRepository,
  InMemoryConversationBindingRepository,
  InMemoryConversationRouteRepository,
  InMemoryScheduleRepository,
  InMemoryTaskProposalRepository,
  InMemoryTaskRepository,
  InMemoryTopicRepository,
  InMemoryWorkTaskRepository,
  SystemClock,
} from '@she/control'
import { InMemoryTaskExecutionGrantStore } from '@she/control'
import type { TaskProposal } from '@she/core'
import { UNFILED_TOPIC_ID } from '../src/unfiled-topic.js'
import { TopicMigrationDryRunService } from '../src/topic-migration-dry-run-service.js'

describe('TopicMigrationDryRunService', () => {
  it('reports derived Workspaces, affected rows and runtime diagnostics without writing', async () => {
    const topics = new InMemoryTopicRepository()
    const bindings = new InMemoryConversationBindingRepository()
    const routes = new InMemoryConversationRouteRepository()
    const sessions = new InMemoryAgentSessionRepository()
    const tasks = new InMemoryTaskRepository()
    const schedules = new InMemoryScheduleRepository()
    const proposals = new InMemoryTaskProposalRepository()
    const workTasks = new InMemoryWorkTaskRepository()
    const grants = new InMemoryTaskExecutionGrantStore()
    const groups = new InMemoryAgentGroupRepository()

    await topics.save({
      id: 'topic-1', conversationKey: 'feishu:chat-1', displayNo: '1', title: 'Project One',
      workspaceKey: 'project-dir', status: 'active', activeTaskId: 'task-1',
      createdAt: 10, updatedAt: 10, lastActiveAt: 10,
    })
    await topics.save({
      id: UNFILED_TOPIC_ID, conversationKey: '__unfiled__', displayNo: null, title: '未归类',
      workspaceKey: 'default', status: 'active', activeTaskId: null,
      createdAt: 20, updatedAt: 20, lastActiveAt: 20,
    })
    await bindings.save({
      id: 'binding-1', topicId: 'topic-1', conversationKey: 'feishu:chat-1', channel: 'feishu',
      active: true, createdAt: 10, lastSeenAt: 10,
    })
    await routes.save({
      connectorId: 'connector-1', conversationKey: 'feishu:chat-1', topicId: 'topic-1',
      activeAgentId: 'agent-1', selectedBy: { kind: 'user', id: 'owner' }, updatedAt: 10,
    })
    await sessions.save({
      id: 'session-1', topicId: 'topic-1', agentId: 'agent-1', adapterId: 'fake',
      workspaceKey: 'project-dir', state: 'idle', createdAt: 10, updatedAt: 10,
    })
    await tasks.save({
      id: 'task-1', topicId: 'topic-1', seq: 1, status: 'queued', priority: 'interactive', risk: 'workspace-write',
      requestHash: 'hash', requestExcerpt: 'task', idempotencyKey: null, attachments: [], originMessageId: null,
      lastReportMessageId: null, agentSessionId: 'session-1', sandboxName: null, reportArtifactId: null,
      error: null, createdAt: 10, updatedAt: 10, startedAt: null, finishedAt: null,
    })
    await schedules.save({
      id: 'schedule-1', topicId: 'topic-1', title: 'Daily', request: 'run', status: 'active',
      trigger: { type: 'interval', everyMs: 60_000 }, missedRunPolicy: 'run_once', sessionMode: 'new',
      priority: 'background', risk: 'workspace-write', nextRunAt: 100, lastRunAt: null,
      lastTaskId: null, lastError: null, createdAt: 10, updatedAt: 10, completedAt: null,
    })
    await proposals.save({
      proposalId: 'proposal-1', topicId: 'topic-1', title: 'Plan',
    } as unknown as TaskProposal)
    await workTasks.save({
      taskId: 'worktask-1', topicId: 'topic-1', title: 'Work', status: 'approved',
      createdFromTurnIds: [], approvedPlanVersion: 1, createdAt: 10, updatedAt: 10,
    })
    await grants.save({
      grantId: 'grant-1', granteeAgentId: 'agent-1', topicId: 'topic-1', allowedRisk: 'low',
      expiresAt: 100, createdBy: 'owner', createdAt: 10,
    })
    await groups.save({
      id: 'team-1', schema: 1, name: 'Team One', kind: 'team', scope: { kind: 'owner' },
      visibility: 'private', capabilities: [], enabled: true, topicId: 'topic-1',
      createdBy: 'owner', createdAt: 10, updatedAt: 10,
    })
    await groups.save({
      id: 'team-2', schema: 1, name: 'Team Two', kind: 'team', scope: { kind: 'owner' },
      visibility: 'private', capabilities: [], enabled: true,
      createdBy: 'owner', createdAt: 10, updatedAt: 10,
    })

    const service = new TopicMigrationDryRunService({
      clock: new SystemClock(),
      topics,
      bindings,
      routes,
      sessions,
      tasks,
      schedules,
      proposals,
      workTasks,
      executionGrants: grants,
      groups,
      runtimeDiagnostics: () => ({ legacy_topic_reads: 7, legacy_queue_claims: 3 }),
    })
    const report = await service.run()
    expect(report).toMatchObject({
      schema: 1,
      phase: 'expand-preflight',
      summary: {
        topics: 2,
        userVisibleTopics: 1,
        systemUnfiledTopics: 1,
        derivedWorkspaces: 2,
        conversationBindings: 1,
        conversationRoutes: 1,
        sessions: 1,
        tasks: 1,
        schedules: 1,
        proposals: 1,
        workTasks: 1,
        executionGrants: 1,
        teamGroups: 2,
        teamGroupsWithTopic: 1,
        teamGroupsWithoutTopic: 1,
        missingWorkspaceId: 6,
      },
    })
    expect(report.topics.find(topic => topic.topicId === 'topic-1')).toMatchObject({
      system: false,
      derivedWorkspaceId: 'workspace-legacy-topic-1',
      derivedWorkspaceRootKind: 'virtual',
      counts: {
        bindings: 1, routes: 1, sessions: 1, tasks: 1, schedules: 1,
        proposals: 1, workTasks: 1, executionGrants: 1, teamGroups: 1,
      },
      warnings: expect.arrayContaining([
        expect.stringContaining('workspaceKey "project-dir"'),
        expect.stringContaining('activeTaskId'),
      ]),
    })
    expect(report.topics.find(topic => topic.topicId === UNFILED_TOPIC_ID)?.system).toBe(true)
    expect(report.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'legacy_topic_reads', count: 7 }),
      expect.objectContaining({ name: 'missing_workspace_id', count: 6 }),
      expect.objectContaining({ name: 'legacy_queue_claims', count: 3 }),
      expect.objectContaining({ name: 'team_groups_without_topic', count: 1 }),
    ]))
  })
})
