import { describe, expect, it } from 'vitest'
import {
  InMemoryArtifactRepository,
  InMemoryEventStore,
  InMemoryTaskRepository,
  InMemoryTaskRequestStore,
  InMemoryTopicRepository,
  SequentialIdGenerator,
  SystemClock,
  TaskService,
} from '@she/control'
import type { AttachmentRef, GatewayCommandInvocation, GatewayInteractionResponse, GatewayMessageEvent } from '@she/protocol'
import { TopicManagementError } from '@she/control'
import { SheCommandService, resolveControlPlaneConfig, type SheCommandServiceDeps } from '@she/control-plane'

function createCommand(text: string, requestId = 'req-1'): GatewayCommandInvocation {
  return {
    kind: 'command',
    requestId,
    actor: { id: 'user-1', kind: 'user' },
    conversation: { id: 'chat-1', kind: 'dm' },
    rawCommand: text,
  }
}

function createMessage(text: string, requestId = 'req-message', conversationId = 'chat-1'): GatewayMessageEvent {
  return {
    kind: 'message',
    requestId,
    actor: { id: 'user-1', kind: 'user' },
    conversation: { id: conversationId, kind: 'dm' },
    text,
  }
}

function createService(
  groupBackup?: import('../src/command-service.js').GroupBackupCommandHandlers,
  overrides: Partial<SheCommandServiceDeps> = {},
) {
  const clock = new SystemClock()
  const events = new InMemoryEventStore()
  const tasks = new InMemoryTaskRepository()
  const topics = new InMemoryTopicRepository()
  const commands = new TaskService({
    clock,
    ids: new SequentialIdGenerator(),
    topics,
    tasks,
    artifacts: new InMemoryArtifactRepository(),
    requests: new InMemoryTaskRequestStore(),
    events,
  })
  return {
    service: new SheCommandService({
      commands,
      tasks,
      events,
      clock,
      // Stage 4: conversationKey-only fallback is gone; commands use the
      // route's hard Workspace scope (overridden by tests that need another).
      resolveCommandRoute: async () => ({ workspaceId: 'workspace-1' }),
      resolveMessageRoute: async () => ({ workspaceId: 'workspace-1' }),
      ...(groupBackup === undefined ? {} : { groupBackup }),
      ...overrides,
    }),
    tasks,
    commands,
    topics,
  }
}

describe('SheCommandService', () => {
  it('renders a compact help overview and expands one category on demand', async () => {
    const { service } = createService()
    const help = await service.command(createCommand('/help'))
    expect(help.accepted).toBe(true)
    const helpIntent = help.commandResult?.renderIntents[0]
    if (helpIntent?.kind !== 'card') throw new Error('help card expected')
    expect(helpIntent.title).toBe('SHE help')
    const texts = helpIntent.blocks.filter(block => block.type === 'text').map(block => block.text)
    expect(texts[0]).toContain('/help <分类>')
    expect(texts).toEqual(expect.arrayContaining([
      '**Tasks** · `tasks` — `/submit` `/list` `/status` `/cancel` `/stop`',
      '**Agents** · `agents` — `/agent`',
      '**Mailbox** · `mailbox` — `/mailbox`',
      '**Models** · `models` — `/model`',
      '**Sessions** · `sessions` — `/session` `/compact`',
      '**Topic tags** · `tags` — `/tag`',
      '**Owner routing** · `routing` — `/connect`',
      '**System updates** · `updates` — `/update`',
      '**Team backup** · `backup` — `/backup`',
      '**General** · `general` — `/help`',
    ]))
    expect(texts.join('\n')).not.toContain('`/submit <request>`')
    expect(texts.join('\n')).not.toContain('`/update [stable|dev]`')
    expect(helpIntent.blocks.every(block => block.type === 'text')).toBe(true)

    const models = await service.command(createCommand('/help models'))
    expect(models.accepted).toBe(true)
    const modelIntent = models.commandResult?.renderIntents[0]
    if (modelIntent?.kind !== 'card') throw new Error('model help card expected')
    expect(modelIntent.title).toBe('SHE help · Models')
    const modelTexts = modelIntent.blocks.filter(block => block.type === 'text').map(block => block.text)
    expect(modelTexts).toEqual(expect.arrayContaining([
      '`/model <provider/model>` — 切换当前 Agent/session 的模型',
      '`/model <agent-id|alias> <provider/model>` — 设置指定 Team Agent 的默认模型（owner；新 session 生效）',
      '`/model list` — 列出 TeamGroup Agent 及其当前模型',
      '`/model select` — 交互式选择 Team Agent 和默认模型（支持交互卡片/表单的通道，如飞书）',
    ]))

    const alias = await service.command(createCommand('/help /model'))
    expect(alias.accepted).toBe(true)
    const all = await service.command(createCommand('/help all'))
    expect(all.accepted).toBe(true)
    expect(JSON.stringify(all.commandResult)).toContain('/submit <request>')
    const unknownCategory = await service.command(createCommand('/help unknown-category'))
    expect(unknownCategory.accepted).toBe(false)
    expect(unknownCategory.commandResult?.renderIntents[0]).toMatchObject({ kind: 'text' })

    const legacy = await service.command(createCommand('/she help'))
    expect(legacy.accepted).toBe(true)
    const unknown = await service.command(createCommand('/nope'))
    expect(unknown.accepted).toBe(false)
    expect(unknown.commandResult?.renderIntents[0]).toMatchObject({ kind: 'text' })
  })

  it('offers /approvals, /approve and /reject text fallback with routing guidance and owner guard', async () => {
    const view = {
      request: {
        approvalId: 'approval-text-1',
        kind: 'permission',
        subject: { kind: 'permission', id: 'perm-1', version: 'v1' },
        context: { taskId: 'task-1' },
        summary: 'Run shell command',
        risk: 'medium',
        requestedBy: { kind: 'system', id: 'qwen-code-0' },
        requestedAt: 1_000,
        options: [
          { optionId: 'allow', effect: 'approve', scope: 'once', label: 'Allow' },
          { optionId: 'deny', effect: 'reject', scope: 'once', label: 'Deny' },
        ],
        payload: {
          permissionId: 'perm-1', requestHash: 'hash', agentId: 'worker-1', agentSessionId: 'session-1',
          runtimeId: 'qwen-code-0', toolName: 'Bash', action: { kind: 'shell', toolName: 'Bash', command: 'ls' },
          actionPreview: 'ls',
        },
        routing: {
          target: 'owner',
          reason: 'no_approval_grant',
          detail: 'Coordinator has no covering ApprovalGrant; create one or approve this request directly.',
        },
      },
      status: 'pending',
      updatedAt: 1_000,
    } as unknown as import('@she/protocol').AnyApprovalView
    const calls: string[] = []
    const { service } = createService(undefined, {
      approvals: {
        list: async () => [view],
        resolve: async (_command, approvalId, decision) => {
          calls.push(`${approvalId}:${decision}`)
          return {
            ...view,
            status: decision === 'approve' ? 'approved' : 'denied',
            resolution: {
              approvalId, decision, optionId: decision === 'approve' ? 'allow' : 'deny',
              resolvedBy: { kind: 'user', id: 'owner-1' }, resolvedAt: 1_001,
            },
          } as unknown as import('@she/protocol').AnyApprovalView
        },
      },
    })
    const list = await service.command(createCommand('/approvals', 'req-approvals'))
    expect(list.accepted).toBe(true)
    const text = list.commandResult?.renderIntents[0]
    if (text?.kind !== 'text') throw new Error('text render expected')
    expect(text.text).toContain('approval-text-1')
    expect(text.text).toContain('no_approval_grant')
    expect(text.text).toContain('ApprovalGrant')
    expect(text.text).toContain('/approve approval-text-1')
    expect(text.text).toContain('/reject approval-text-1')

    const approved = await service.command(createCommand('/approve approval-text-1', 'req-approve'))
    expect(approved.accepted).toBe(true)
    expect(calls).toEqual(['approval-text-1:approve'])

    const userRestricted = createService(undefined, {
      resolveCommandRoute: async () => ({
        access: { kind: 'user', principalId: 'user-1', connectorId: 'connector-user' },
      }),
      approvals: {
        list: async () => [view],
        resolve: async () => view,
      },
    })
    const denied = await userRestricted.service.command(createCommand('/approvals', 'req-approvals-user'))
    expect(denied.accepted).toBe(false)
    expect(JSON.stringify(denied.commandResult)).toContain('Owner')

    const unresolvedConnector = await service.command({
      ...createCommand('/approvals', 'req-approvals-unresolved'),
      connectorId: 'connector-unresolved',
    })
    expect(unresolvedConnector.accepted).toBe(false)
    expect(JSON.stringify(unresolvedConnector.commandResult)).toContain('principal')
  })

  it('keeps /help xx and /xx help identical and gives bare /status a visible result', async () => {
    const { service } = createService()
    for (const [command, category] of [
      ['model', 'models'],
      ['agent', 'agents'],
      ['mailbox', 'mailbox'],
      ['status', 'tasks'],
      ['update', 'updates'],
      ['session', 'sessions'],
      ['mode', 'modes'],
      ['backup', 'backup'],
    ] as const) {
      const fromHelp = await service.command(createCommand(`/help ${command}`))
      const fromCommand = await service.command(createCommand(`/${command} help`))
      expect(fromHelp.accepted).toBe(true)
      expect(fromCommand.accepted).toBe(true)
      const left = fromHelp.commandResult?.renderIntents[0]
      const right = fromCommand.commandResult?.renderIntents[0]
      if (left?.kind !== 'card' || right?.kind !== 'card') throw new Error(`help card expected for ${category}`)
      expect(left.title).toBe(right.title)
      expect(left.blocks).toEqual(right.blocks)
    }

    const bareStatus = await service.command(createCommand('/status', 'req-status-bare'))
    expect(bareStatus.accepted).toBe(true)
    expect(bareStatus.commandResult?.renderIntents[0]).toMatchObject({ kind: 'card', title: 'SHE task status' })
    expect(JSON.stringify(bareStatus.commandResult)).toContain('/status <task-id>')

    // `/submit <request>` is free-form: a request whose text happens to be
    // "help" must still queue a task instead of being hijacked as help.
    const submittedHelp = await service.command(createCommand('/submit help', 'req-submit-help'))
    expect(submittedHelp.accepted).toBe(true)
    expect(submittedHelp.taskId).toBeTypeOf('string')
  })

  it('shows the selected Agent mailbox, sent messages and message details for owners', async () => {
    const inbox: import('@she/protocol').CommunicationMessageView = {
      id: 'comm-in-1',
      kind: 'task.report',
      deliveryClass: 'inbox',
      state: 'queued',
      priority: 'normal',
      createdAt: 1_700_000_000_000,
      senderAgentId: 'worker-a',
      recipientAgentId: 'agent-a',
      taskId: 'task-1',
      summary: 'worker finished the task',
      attempt: 0,
    }
    const sent: import('@she/protocol').CommunicationMessageView = {
      id: 'comm-out-1',
      kind: 'coordination.request',
      deliveryClass: 'inbox',
      state: 'acked',
      priority: 'normal',
      createdAt: 1_700_000_005_000,
      senderAgentId: 'agent-a',
      recipientAgentId: 'worker-a',
      summary: 'please prepare the build plan',
      attempt: 1,
    }
    const detail: import('@she/protocol').CommunicationMessageDetailView = {
      ...inbox,
      schema: 1,
      idempotencyKey: 'report-1',
      senderRole: 'worker',
      recipientRole: 'secretary',
      correlation: { taskId: 'task-1', topicId: 'topic-1', threadId: 'task:task-1' },
      payload: { type: 'task-report', reportKind: 'completed', summary: 'worker finished the task' },
      attachmentRefs: [{
        id: 'att-00000000-0000-0000-0000-000000000001',
        fileName: 'details.pdf',
        mediaType: 'application/pdf',
        bytes: 42,
        sha256: 'e'.repeat(64),
        source: 'upload',
      }],
    }
    const calls: Array<{ readonly direction: string; readonly limit: number }> = []
    const { service } = createService(undefined, {
      mailbox: {
        list: async (_command, input) => {
          calls.push(input)
          return {
            agentId: 'agent-a',
            displayName: 'Agent A',
            messages: input.direction === 'sent' ? [sent] : input.direction === 'all' ? [sent, inbox] : [inbox],
          }
        },
        get: async (_command, messageId) => messageId === 'comm-in-1' ? detail : undefined,
      },
    })
    const inboxResult = await service.command(createCommand('/mailbox'))
    expect(inboxResult.accepted).toBe(true)
    expect(calls.at(-1)).toEqual({ direction: 'inbox', limit: 10 })
    expect(inboxResult.commandResult?.renderIntents[0]).toMatchObject({ kind: 'card', title: 'Mailbox · Agent A' })
    expect(JSON.stringify(inboxResult.commandResult)).toContain('comm-in-1')
    expect(JSON.stringify(inboxResult.commandResult)).toContain('worker finished the task')

    const sentResult = await service.command(createCommand('/mailbox sent 5'))
    expect(calls.at(-1)).toEqual({ direction: 'sent', limit: 5 })
    expect(JSON.stringify(sentResult.commandResult)).toContain('comm-out-1')

    const allResult = await service.command(createCommand('/mailbox all 20'))
    expect(calls.at(-1)).toEqual({ direction: 'all', limit: 20 })
    expect(JSON.stringify(allResult.commandResult)).toContain('comm-in-1')
    expect(JSON.stringify(allResult.commandResult)).toContain('comm-out-1')

    const detailResult = await service.command(createCommand('/mailbox show comm-in-1'))
    expect(detailResult.accepted).toBe(true)
    expect(detailResult.commandResult?.renderIntents[0]).toMatchObject({ kind: 'card', title: 'Mailbox message comm-in-1' })
    expect(JSON.stringify(detailResult.commandResult)).toContain('details.pdf')

    const missing = await service.command(createCommand('/mailbox show comm-missing'))
    expect(missing.accepted).toBe(false)
    const bad = await service.command(createCommand('/mailbox sent 999'))
    expect(bad.accepted).toBe(false)

    const { service: userScoped } = createService(undefined, {
      mailbox: {
        list: async () => ({ agentId: 'agent-a', messages: [] }),
        get: async () => undefined,
      },
      resolveCommandRoute: async () => ({
        access: { kind: 'user', principalId: 'ou_user', connectorId: 'user-connector', boundAgentId: 'agent-a' },
      }),
    })
    const denied = await userScoped.command(createCommand('/mailbox'))
    expect(denied.accepted).toBe(false)
    expect(JSON.stringify(denied.commandResult)).toContain('forbidden')
  })

  it('submits, lists, reports status and cancels a task', async () => {
    const { service, tasks } = createService()
    const submitted = await service.command(createCommand('/she submit implement feature', 'req-submit'))
    expect(submitted.accepted).toBe(true)
    expect(submitted.taskId).toBeTypeOf('string')
    const taskId = submitted.taskId
    if (taskId === undefined) throw new Error('task id expected')

    const list = await service.command(createCommand('/she list', 'req-list'))
    expect(list.commandResult?.renderIntents[0]).toMatchObject({ kind: 'card', title: 'SHE tasks · 1' })

    const status = await service.command(createCommand(`/she status ${taskId}`, 'req-status'))
    expect(status.accepted).toBe(true)
    expect(status.commandResult?.renderIntents[0]).toMatchObject({ kind: 'card', title: 'Task #1 · implement feature' })

    const snapshot = await service.snapshot()
    expect(snapshot.tasks).toHaveLength(1)
    expect(snapshot.cursor).toBe('evt:1')
    expect(snapshot.taskSummary).toEqual({ total: 1, running: 0, failed: 0, needsAttention: 0 })

    const cancelled = await service.command(createCommand(`/she cancel ${taskId}`, 'req-cancel'))
    expect(cancelled.accepted).toBe(true)
    expect((await tasks.get(taskId))?.status).toBe('cancelled')
  })

  it('bounds /snapshot to the newest 50 tasks while keeping full status counts', async () => {
    const { service, commands } = createService()
    for (let index = 0; index < 55; index += 1) {
      await commands.submit({ workspaceId: 'workspace-1', request: `snapshot task ${String(index)}` })
    }
    const snapshot = await service.snapshot()
    expect(snapshot.tasks).toHaveLength(50)
    expect(snapshot.taskSummary).toEqual({ total: 55, running: 0, failed: 0, needsAttention: 0 })
  })

  it('routes owner /update commands through the companion update bridge and denies users/agents', async () => {
    const applied: Array<{ readonly component: 'all' | 'core' | 'app'; readonly channel?: 'stable' | 'dev' }> = []
    const statusChannels: Array<'stable' | 'dev' | undefined> = []
    const systemUpdate = {
      status: async (_command: GatewayCommandInvocation, input?: { readonly channel?: 'stable' | 'dev' }) => {
        statusChannels.push(input?.channel)
        return {
          channel: input?.channel ?? 'stable',
          app: { current: '0.8.40-dev.1', available: '0.8.41-dev.1', needsUpdate: true },
          core: { current: '0.4.37-dev.1', available: '0.4.38-dev.1', needsUpdate: true },
        } as const
      },
      apply: async (
        _command: GatewayCommandInvocation,
        input: { readonly component: 'all' | 'core' | 'app'; readonly channel?: 'stable' | 'dev' },
      ) => {
        applied.push({ component: input.component, ...(input.channel === undefined ? {} : { channel: input.channel }) })
        return { jobId: 'job-she-update', channel: input.channel ?? 'stable', component: input.component }
      },
    }
    const { service } = createService(undefined, { systemUpdate })
    const status = await service.command(createCommand('/she update status'))
    expect(status.accepted).toBe(true)
    expect(status.commandResult?.renderIntents[0]).toMatchObject({ kind: 'text' })
    const statusText = JSON.stringify(status.commandResult?.renderIntents[0])
    expect(statusText).toContain('0.8.40-dev.1')
    expect(statusText).toContain('本机 0.8.40-dev.1')
    expect(statusText).toContain('线上最新（stable）0.8.41-dev.1')
    expect(statusText).toContain('stable')
    expect(statusText).toContain('dev')
    const statusDev = await service.command(createCommand('/update status dev', 'req-update-status-dev'))
    expect(statusDev.accepted).toBe(true)
    expect(statusChannels.at(-1)).toBe('dev')
    expect(JSON.stringify(statusDev.commandResult)).toContain('线上最新（dev）')
    const core = await service.command(createCommand('/update core'))
    expect(core.accepted).toBe(true)
    expect(applied).toEqual([{ component: 'core' }])
    const dev = await service.command(createCommand('/update dev'))
    expect(dev.accepted).toBe(true)
    expect(applied.at(-1)).toEqual({ component: 'all', channel: 'dev' })
    const bad = await service.command(createCommand('/update preview'))
    expect(bad.accepted).toBe(false)

    const { service: userScoped } = createService(undefined, {
      systemUpdate,
      resolveCommandRoute: async () => ({ access: { kind: 'user', principalId: 'ou_user', connectorId: 'user-connector', boundAgentId: 'sandbox:sbx-user:opencode' } }),
    })
    const forbidden = await userScoped.command(createCommand('/she update'))
    expect(forbidden.accepted).toBe(false)
    expect(JSON.stringify(forbidden.commandResult?.renderIntents[0])).toContain('forbidden')

    const agentCommand: GatewayCommandInvocation = {
      ...createCommand('/update'),
      actor: { id: 'sandbox:sbx-agent:dsh', kind: 'agent' },
    }
    const agentDenied = await service.command(agentCommand)
    expect(agentDenied.accepted).toBe(false)

    // External connector commands must have an explicitly resolved owner
    // principal. A missing access context must never fall through to the
    // local-owner path.
    const unresolved = await service.command({
      ...createCommand('/update', 'req-update-unresolved'),
      connectorId: 'feishu-owner',
    })
    expect(unresolved.accepted).toBe(false)
    expect(JSON.stringify(unresolved.commandResult?.renderIntents[0])).toContain('forbidden')

    const { service: ownerScoped } = createService(undefined, {
      systemUpdate,
      resolveCommandRoute: async () => ({
        access: { kind: 'owner', principalId: 'ou_owner', connectorId: 'feishu-owner' },
      }),
    })
    const ownerAllowed = await ownerScoped.command({
      ...createCommand('/update core dev', 'req-update-owner'),
      connectorId: 'feishu-owner',
    })
    expect(ownerAllowed.accepted).toBe(true)
    expect(applied.at(-1)).toEqual({ component: 'core', channel: 'dev' })
  })

  it('rejects legacy connector file placeholders without uploaded attachment bytes', async () => {
    const { service } = createService()
    await expect(service.message(createMessage('<file key="file_v3_abc" name="report.pdf"/>')))
      .rejects.toThrow(/connector 没有上传附件内容/)
    await expect(service.message(createMessage('![image](img_v3_abc)')))
      .rejects.toThrow(/connector 没有上传附件内容/)
  })
  it('accepts platform file placeholders when the connector uploaded attachment refs', async () => {
    const attachments: readonly AttachmentRef[] = [{
      id: 'att-zip-1',
      fileName: 'project.zip',
      mediaType: 'application/zip',
      bytes: 8,
      sha256: 'a'.repeat(64),
      source: 'upload',
    }]
    const received: GatewayMessageEvent[] = []
    const { service } = createService(undefined, {
      submitMessage: async message => {
        received.push(message)
        return { taskId: 'task-attachment', topicId: 'topic-attachment' }
      },
    })
    const result = await service.message({
      ...createMessage('<file key="file_v3_zip" name="project.zip"/>', 'req-message-attachment'),
      attachments,
    })
    expect(result).toMatchObject({
      accepted: true,
      requestId: 'req-message-attachment',
      taskId: 'task-attachment',
      topicId: 'topic-attachment',
    })
    expect(received[0]?.attachments).toEqual(attachments)
  })

  it('forwards the authenticated principal to message and /submit attachment resolvers', async () => {
    const seen: Array<{ readonly kind: 'message' | 'command'; readonly auth: unknown }> = []
    const { service } = createService(undefined, {
      submitMessage: async (_message, _route, auth) => {
        seen.push({ kind: 'message', auth })
        return { taskId: 'task-message-auth', topicId: 'topic-message-auth' }
      },
      submitCommand: async (_command, _route, _request, auth) => {
        seen.push({ kind: 'command', auth })
        return { taskId: 'task-command-auth', topicId: 'topic-command-auth' }
      },
    })
    await service.message(createMessage('hello'), { kind: 'owner' })
    await service.command(createCommand('/submit inspect'), { kind: 'connector', connectorId: 'feishu-owner' })
    expect(seen).toEqual([
      { kind: 'message', auth: { kind: 'owner' } },
      { kind: 'command', auth: { kind: 'connector', connectorId: 'feishu-owner' } },
    ])
  })

  it('keeps /submit command attachments in the fallback TaskService path', async () => {
    const attachments: readonly AttachmentRef[] = [{
      id: 'att-command-1',
      fileName: 'project.zip',
      mediaType: 'application/zip',
      bytes: 8,
      sha256: 'b'.repeat(64),
      source: 'upload',
    }]
    const { service, tasks } = createService()
    const submitted = await service.command({
      ...createCommand('/submit inspect project.zip', 'req-submit-attachment'),
      attachments,
    })
    expect(submitted.accepted).toBe(true)
    expect(submitted.taskId).toBeDefined()
    expect((await tasks.get(submitted.taskId!))?.attachments).toEqual(attachments)
  })

  it('routes gateway messages through the explicit secretary resolver and preferred submitter', async () => {
    const clock = new SystemClock()
    const events = new InMemoryEventStore()
    const tasks = new InMemoryTaskRepository()
    const commands = new TaskService({
      clock,
      ids: new SequentialIdGenerator(),
      topics: new InMemoryTopicRepository(),
      tasks,
      artifacts: new InMemoryArtifactRepository(),
      requests: new InMemoryTaskRequestStore(),
      events,
    })
    const seen: Array<{ agentId?: string; workspaceKey?: string; text: string }> = []
    const service = new SheCommandService({
      commands,
      tasks,
      events,
      clock,
      resolveMessageRoute: () => ({
        agentId: 'sandbox:secretary-a:opencode',
        workspaceKey: 'tenant-a',
        routeId: 'route-a',
      }),
      submitMessage: async (message, route) => {
        seen.push({
          ...(route.agentId === undefined ? {} : { agentId: route.agentId }),
          ...(route.workspaceKey === undefined ? {} : { workspaceKey: route.workspaceKey }),
          text: message.text,
        })
        return { taskId: 'task-routed', topicId: 'topic-routed' }
      },
    })
    const result = await service.message(createMessage('hello secretary'))
    expect(result).toEqual({
      accepted: true,
      requestId: 'req-message',
      taskId: 'task-routed',
      topicId: 'topic-routed',
    })
    expect(seen).toEqual([{
      agentId: 'sandbox:secretary-a:opencode',
      workspaceKey: 'tenant-a',
      text: 'hello secretary',
    }])
  })

  it('passes through the principal-scoped conversationKey from message submission', async () => {
    const conversationKey = 'connector:feishu-owner:user:owner:conversation:chat-1'
    const { service } = createService(undefined, {
      resolveMessageRoute: () => ({ agentId: 'agent-a', conversationKey }),
      submitMessage: async (_message, route) => ({
        taskId: 'task-with-origin',
        topicId: 'topic-shared',
        ...(route.conversationKey === undefined ? {} : { conversationKey: route.conversationKey }),
      }),
    })
    const result = await service.message(createMessage('hello with origin'))
    expect(result).toMatchObject({
      accepted: true,
      taskId: 'task-with-origin',
      topicId: 'topic-shared',
      conversationKey,
    })
  })

  it('applies the connector-bound agent to /submit write commands', async () => {
    const clock = new SystemClock()
    const events = new InMemoryEventStore()
    const tasks = new InMemoryTaskRepository()
    const commands = new TaskService({
      clock,
      ids: new SequentialIdGenerator(),
      topics: new InMemoryTopicRepository(),
      tasks,
      artifacts: new InMemoryArtifactRepository(),
      requests: new InMemoryTaskRequestStore(),
      events,
    })
    const remembered: Array<{ topicId?: string; agentId?: string }> = []
    const service = new SheCommandService({
      commands,
      tasks,
      events,
      clock,
      resolveCommandRoute: () => ({
        agentId: 'sandbox:sbx-secretary:dsh',
        workspaceId: 'workspace-1',
        routeId: 'connector:feishu-owner',
      }),
      rememberCommandTask: async (_command, result) => {
        remembered.push({
          ...(result.topicId === undefined ? {} : { topicId: result.topicId }),
          ...(result.agentId === undefined ? {} : { agentId: result.agentId }),
        })
      },
    })
    const submitted = await service.command(createCommand('/submit connector-bound task', 'req-connector-submit'))
    expect(submitted.accepted).toBe(true)
    expect(await tasks.get(submitted.taskId!)).toMatchObject({
      agentId: 'sandbox:sbx-secretary:dsh',
    })
    expect(remembered).toEqual([{
      agentId: 'sandbox:sbx-secretary:dsh',
    }])
  })

  it('switches the entry Agent through /connect and /agent compatibility alias', async () => {
    const clock = new SystemClock()
    const events = new InMemoryEventStore()
    const tasks = new InMemoryTaskRepository()
    const commands = new TaskService({
      clock,
      ids: new SequentialIdGenerator(),
      topics: new InMemoryTopicRepository(),
      tasks,
      artifacts: new InMemoryArtifactRepository(),
      requests: new InMemoryTaskRequestStore(),
      events,
    })
    const selected: string[] = []
    const service = new SheCommandService({
      commands,
      tasks,
      events,
      clock,
      resolveCommandRoute: () => ({
        // The previously `/connect`-selected Agent may already be deleted; the
        // command layer must still reach `/connect` so the owner can recover.
        agentId: 'sandbox:sbx-deleted:claude-code',
        access: { kind: 'owner', principalId: 'owner-1', connectorId: 'connector-a' },
      }),
      agentRoutes: {
        list: async () => [
          { agentId: 'entry-a', displayName: 'Entry A', canCoordinate: true },
          { agentId: 'entry-b', displayName: 'Entry B', canCoordinate: false },
        ],
        select: async (_command, agentId) => {
          selected.push(agentId)
          return { agentId, routeId: 'route-entry' }
        },
      },
    })
    const listed = await service.command(createCommand('/connect', 'req-connect-list'))
    expect(listed.accepted).toBe(true)
    expect(listed.commandResult?.renderIntents[0]).toMatchObject({ kind: 'card', title: 'SHE owner entry Agent routing' })
    const connected = await service.command(createCommand('/connect entry-b', 'req-connect-select'))
    expect(connected.accepted).toBe(true)
    expect(connected.commandResult?.renderIntents[0]).toMatchObject({
      kind: 'text',
      text: expect.stringContaining('不会修改 Teams 中的 Team Coordinator'),
    })
    const alias = await service.command(createCommand('/agent entry-a', 'req-agent-alias'))
    expect(alias.accepted).toBe(true)
    expect(selected).toEqual(['entry-b', 'entry-a'])
  })

  it('switches the active Agent and optionally creates a new session through /agent new', async () => {
    const clock = new SystemClock()
    const events = new InMemoryEventStore()
    const tasks = new InMemoryTaskRepository()
    const commands = new TaskService({
      clock,
      ids: new SequentialIdGenerator(),
      topics: new InMemoryTopicRepository(),
      tasks,
      artifacts: new InMemoryArtifactRepository(),
      requests: new InMemoryTaskRequestStore(),
      events,
    })
    const calls: Array<{ agentId: string; newSession: boolean }> = []
    const service = new SheCommandService({
      commands,
      tasks,
      events,
      clock,
      switchConversationAgent: async (_command, input) => {
        calls.push(input)
        return {
          agentId: input.agentId,
          topicId: 'topic-1',
          ...(input.newSession ? { sessionId: 'session-new' } : {}),
        }
      },
    })
    const switched = await service.command(createCommand('/agent new sandbox:b:opencode', 'req-agent'))
    expect(switched.accepted).toBe(true)
    expect(calls.at(-1)).toEqual({ agentId: 'sandbox:b:opencode', newSession: true })
    const fresh = await service.command(createCommand('/agent new sandbox:c:opencode', 'req-agent-new'))
    expect(fresh.accepted).toBe(true)
    expect(calls.at(-1)).toEqual({ agentId: 'sandbox:c:opencode', newSession: true })
    expect(fresh.commandResult?.renderIntents[0]).toMatchObject({
      kind: 'text',
      text: expect.stringContaining('session-new'),
    })
    const rejecting = new SheCommandService({
      commands,
      tasks,
      events,
      clock,
      switchConversationAgent: async () => { throw new TopicManagementError('conflict', 'agent unavailable') },
    })
    const failed = await rejecting.command(createCommand('/agent new missing', 'req-agent-fail'))
    expect(failed.accepted).toBe(false)
    expect(failed.commandResult?.renderIntents[0]).toMatchObject({
      kind: 'text',
      text: expect.stringContaining('agent unavailable'),
    })
  })

  it('manages owner-only Agent aliases and resolves them in connect/model/agent commands', async () => {
    const aliases = new Map<string, string>()
    const canonical = 'sandbox:sbx-worker:codex'
    const selectedAgentModels: Array<{ agentId: string; providerId: string; modelId: string }> = []
    const connected: string[] = []
    const switched: string[] = []
    const aliasViews = [{ agentId: canonical, displayName: 'Worker Codex', enabled: true }]
    const agentAliases = {
      list: async () => aliasViews.map(view => ({
        ...view,
        ...(aliases.get(view.agentId) === undefined ? {} : { alias: aliases.get(view.agentId)! }),
      })),
      resolve: async (_command: GatewayCommandInvocation, reference: string) => {
        for (const [agentId, alias] of aliases) if (alias === reference) return agentId
        return reference
      },
      set: async (_command: GatewayCommandInvocation, agentId: string, alias: string) => {
        if (agentId !== canonical) throw new TopicManagementError('not_found', `agent not found: ${agentId}`)
        aliases.set(agentId, alias)
        return { ...aliasViews[0]!, alias }
      },
      remove: async (_command: GatewayCommandInvocation, reference: string) => {
        let agentId = reference
        for (const [id, alias] of aliases) if (alias === reference) { agentId = id; break }
        const existing = aliases.get(agentId)
        if (existing === undefined) return undefined
        aliases.delete(agentId)
        return { ...aliasViews[0]!, agentId, alias: existing }
      },
    }
    const catalog = {
      agentId: canonical,
      current: { providerId: 'she-proxy', modelId: 'gpt-5.1' },
      models: [{ providerId: 'she-proxy', modelId: 'gpt-5.1', variants: [] }],
      supportsLiveSwitch: false,
      checkedAt: 1,
    }
    const { service } = createService(undefined, {
      resolveCommandRoute: async () => ({
        access: { kind: 'owner', principalId: 'ou_owner', connectorId: 'feishu-owner' },
      }),
      agentAliases,
      resolveAgentModelCatalog: async (_command, agentId) => agentId === canonical ? catalog : undefined,
      resolveModelCatalog: async () => ({
        agentId: canonical,
        agentDisplayName: 'Worker Codex',
        agentAlias: 'coder',
        current: { providerId: 'she-proxy', modelId: 'gpt-5.1' },
        models: [{ providerId: 'she-proxy', modelId: 'gpt-5.1', variants: [] }],
        supportsLiveSwitch: false,
      }),
      selectAgentModel: async (_command, agentId, model) => {
        selectedAgentModels.push({ agentId, ...model })
        return catalog
      },
      agentRoutes: {
        list: async () => [],
        select: async (_command, agentId) => {
          connected.push(agentId)
          return { agentId, routeId: 'route-entry' }
        },
      },
      switchConversationAgent: async (_command, input) => {
        switched.push(input.agentId)
        return { agentId: input.agentId, topicId: 'topic-1', sessionId: 'session-1' }
      },
    })

    const saved = await service.command(createCommand('/agent alias sandbox:sbx-worker:codex coder', 'req-alias-set'))
    expect(saved.accepted).toBe(true)
    expect(aliases.get(canonical)).toBe('coder')
    expect(JSON.stringify(saved.commandResult)).toContain('别名为 `coder`')

    const listed = await service.command(createCommand('/agent alias', 'req-alias-list'))
    expect(listed.accepted).toBe(true)
    expect(listed.commandResult?.renderIntents[0]).toMatchObject({ kind: 'card', title: 'SHE agent aliases' })
    expect(JSON.stringify(listed.commandResult)).toContain('alias `coder`')

    const aliasHelp = await service.command(createCommand('/agent alias help', 'req-alias-help'))
    const agentsHelp = await service.command(createCommand('/help agents', 'req-help-agents'))
    const aliasHelpIntent = aliasHelp.commandResult?.renderIntents[0]
    const agentsHelpIntent = agentsHelp.commandResult?.renderIntents[0]
    if (aliasHelpIntent?.kind !== 'card' || agentsHelpIntent?.kind !== 'card') throw new Error('agent help card expected')
    expect(aliasHelpIntent.title).toBe(agentsHelpIntent.title)
    expect(aliasHelpIntent.blocks).toEqual(agentsHelpIntent.blocks)

    const unsafeAlias = await service.command(createCommand('/agent alias sandbox:sbx-worker:codex bad`alias', 'req-alias-unsafe'))
    expect(unsafeAlias.accepted).toBe(false)
    expect(JSON.stringify(unsafeAlias.commandResult)).toContain('安全字符')

    const current = await service.command(createCommand('/model', 'req-model-current-agent'))
    expect(current.accepted).toBe(true)
    expect(JSON.stringify(current.commandResult)).toContain('Current Agent')
    expect(JSON.stringify(current.commandResult)).toContain('alias `coder`')

    const agentCatalog = await service.command(createCommand('/model coder', 'req-model-alias-list'))
    expect(agentCatalog.accepted).toBe(true)
    expect(agentCatalog.commandResult?.renderIntents[0]).toMatchObject({ kind: 'card', title: `Agent model · ${canonical}` })

    const agentModelSet = await service.command(createCommand('/model coder she-proxy/gpt-5.1', 'req-model-alias-set'))
    expect(agentModelSet.accepted).toBe(true)
    expect(selectedAgentModels).toEqual([{ agentId: canonical, providerId: 'she-proxy', modelId: 'gpt-5.1' }])

    const connectedResult = await service.command(createCommand('/connect coder', 'req-connect-alias'))
    expect(connectedResult.accepted).toBe(true)
    expect(connected).toEqual([canonical])

    const switchedResult = await service.command(createCommand('/agent new coder', 'req-agent-new-alias'))
    expect(switchedResult.accepted).toBe(true)
    expect(switched).toEqual([canonical])

    const reserved = await service.command(createCommand('/agent alias sandbox:sbx-worker:codex list', 'req-alias-reserved'))
    expect(reserved.accepted).toBe(false)
    expect(JSON.stringify(reserved.commandResult)).toContain('命令关键字冲突')

    const removed = await service.command(createCommand('/agent alias remove coder', 'req-alias-remove'))
    expect(removed.accepted).toBe(true)
    expect(aliases.has(canonical)).toBe(false)

    const { service: userScoped } = createService(undefined, {
      resolveCommandRoute: async () => ({
        access: { kind: 'user', principalId: 'ou_user', connectorId: 'user-connector', boundAgentId: canonical },
      }),
      agentAliases,
    })
    const forbidden = await userScoped.command(createCommand('/agent alias sandbox:sbx-worker:codex coder', 'req-alias-user'))
    expect(forbidden.accepted).toBe(false)
    expect(JSON.stringify(forbidden.commandResult)).toContain('forbidden')
  })

  it('does not list aliases for Agents outside the visible TeamGroup scope', async () => {
    const rows = [
      { agentId: 'team-worker', displayName: 'Team Worker', enabled: true, alias: 'team' },
      { agentId: 'stray-worker', displayName: 'Stray Worker', enabled: true, alias: 'stray' },
    ]
    const { service } = createService(undefined, {
      resolveTeamAgentGroups: async () => ([{
        groupId: 'team-alpha',
        name: 'Team Alpha',
        members: [
          { agentId: 'team-worker', displayName: 'Team Worker', role: 'worker', enabled: true },
        ],
      }]),
      agentAliases: {
        list: async () => rows,
        resolve: async (_command, reference) => reference,
        set: async () => rows[0]!,
        remove: async () => undefined,
      },
    })

    const listed = await service.command(createCommand('/agent alias', 'req-alias-team-scope'))
    expect(listed.accepted).toBe(true)
    const serialized = JSON.stringify(listed.commandResult)
    expect(serialized).toContain('team-worker')
    expect(serialized).toContain('alias `team`')
    expect(serialized).not.toContain('stray-worker')
    expect(serialized).not.toContain('alias `stray`')
  })

  it('lists and switches models through /model', async () => {
    const clock = new SystemClock()
    const events = new InMemoryEventStore()
    const tasks = new InMemoryTaskRepository()
    const commands = new TaskService({
      clock,
      ids: new SequentialIdGenerator(),
      topics: new InMemoryTopicRepository(),
      tasks,
      artifacts: new InMemoryArtifactRepository(),
      requests: new InMemoryTaskRequestStore(),
      events,
    })
    const selected: Array<{ providerId: string; modelId: string; routeId?: string; effort?: string }> = []
    const service = new SheCommandService({
      commands,
      tasks,
      events,
      clock,
      resolveModelCatalog: async () => ({
        current: { routeId: 'openai-main', providerId: 'she-proxy-openai-main', modelId: 'gpt-5.1' },
        models: [{
          routeId: 'openai-main',
          providerId: 'she-proxy-openai-main',
          modelId: 'gpt-5.1',
          name: 'GPT 5.1',
          variants: [],
          efforts: ['low', 'high'],
        }],
        supportsLiveSwitch: true,
      }),
      selectModel: async (_command, model) => {
        selected.push({
          providerId: model.providerId,
          modelId: model.modelId,
          ...(model.routeId === undefined ? {} : { routeId: model.routeId }),
          ...(model.effort === undefined ? {} : { effort: model.effort }),
        })
        return { live: true, model, sessionId: 'session-1' }
      },
    })
    const listed = await service.command(createCommand('/model', 'req-model-list'))
    expect(listed.accepted).toBe(true)
    expect(listed.commandResult?.renderIntents[0]).toMatchObject({ kind: 'card', title: 'SHE model' })
    const switched = await service.command(createCommand('/model she-proxy-openai-main/gpt-5.1', 'req-model-switch'))
    expect(switched.accepted).toBe(true)
    expect(selected.at(-1)).toEqual({ routeId: 'openai-main', providerId: 'she-proxy-openai-main', modelId: 'gpt-5.1' })
    const effort = await service.command(createCommand('/model effort high', 'req-model-effort'))
    expect(effort.accepted).toBe(true)
    expect(selected.at(-1)).toEqual({ routeId: 'openai-main', providerId: 'she-proxy-openai-main', modelId: 'gpt-5.1', effort: 'high' })
  })


  it('normalizes legacy persisted providers when displaying and adjusting effort', async () => {
    const selected: Array<{ providerId: string; modelId: string; routeId?: string; effort?: string }> = []
    const { service } = createService(undefined, {
      resolveModelCatalog: async () => ({
        agentId: 'sandbox:sbx-codex:codex',
        agentDisplayName: 'Codex Worker',
        current: { providerId: 'openai', modelId: 'gpt-5.1' },
        models: [{
          routeId: 'openai-main',
          providerId: 'she-proxy',
          modelId: 'gpt-5.1',
          name: 'GPT 5.1',
          variants: [],
        }],
        supportsLiveSwitch: false,
      }),
      selectModel: async (_command, model) => {
        selected.push({
          providerId: model.providerId,
          modelId: model.modelId,
          ...(model.routeId === undefined ? {} : { routeId: model.routeId }),
          ...(model.effort === undefined ? {} : { effort: model.effort }),
        })
        return { live: false, model, sessionId: 'session-1' }
      },
    })
    const card = await service.command(createCommand('/model', 'req-model-legacy-provider'))
    expect(card.accepted).toBe(true)
    const cardText = JSON.stringify(card.commandResult)
    expect(cardText).toContain('she-proxy/gpt-5.1')
    expect(cardText).not.toContain('openai/gpt-5.1')
    const effort = await service.command(createCommand('/model effort high', 'req-model-legacy-effort'))
    expect(effort.accepted).toBe(true)
    expect(selected.at(-1)).toEqual({
      routeId: 'openai-main', providerId: 'she-proxy', modelId: 'gpt-5.1', effort: 'high',
    })
  })

  it('lists and sets another Agent model through /model agent', async () => {
    const { service, tasks } = createService()
    const selected: Array<{ agentId: string; providerId: string; modelId: string }> = []
    const withModels = new SheCommandService({
      commands: (service as unknown as { deps: { commands: TaskService } }).deps.commands,
      tasks,
      events: new InMemoryEventStore(),
      clock: new SystemClock(),
      resolveAgentModelCatalog: async (_command, agentId) => agentId === 'agent-b'
        ? {
            agentId,
            current: { providerId: 'openai', modelId: 'gpt-a' },
            models: [{ providerId: 'openai', modelId: 'gpt-a' }, { providerId: 'openai', modelId: 'gpt-b' }],
            supportsLiveSwitch: false,
            checkedAt: 1,
          }
        : undefined,
      selectAgentModel: async (_command, agentId, model) => {
        selected.push({ agentId, providerId: model.providerId, modelId: model.modelId })
        return {
          agentId,
          current: model,
          models: [{ providerId: 'openai', modelId: 'gpt-a' }, { providerId: 'openai', modelId: 'gpt-b' }],
          supportsLiveSwitch: false,
          checkedAt: 2,
        }
      },
    })
    const listed = await withModels.command(createCommand('/model agent-b', 'req-agent-model-list'))
    expect(listed.accepted).toBe(true)
    expect(listed.commandResult?.renderIntents[0]).toMatchObject({ kind: 'card', title: 'Agent model · agent-b' })
    const changed = await withModels.command(createCommand('/model agent-b openai/gpt-b', 'req-agent-model-set'))
    expect(changed.accepted).toBe(true)
    expect(selected).toEqual([{ agentId: 'agent-b', providerId: 'openai', modelId: 'gpt-b' }])

    // Legacy `/model agent ...` remains supported.
    const legacyListed = await withModels.command(createCommand('/model agent agent-b', 'req-agent-model-list-legacy'))
    expect(legacyListed.accepted).toBe(true)
    const legacyChanged = await withModels.command(createCommand('/model agent agent-b openai/gpt-a', 'req-agent-model-set-legacy'))
    expect(legacyChanged.accepted).toBe(true)
    expect(selected.at(-1)).toEqual({ agentId: 'agent-b', providerId: 'openai', modelId: 'gpt-a' })
  })

  it('opens a two-step Feishu card picker for Team Agent model selection and keeps form fallback', async () => {
    const clock = new SystemClock()
    const tasks = new InMemoryTaskRepository()
    const commands = new TaskService({
      clock,
      ids: new SequentialIdGenerator(),
      topics: new InMemoryTopicRepository(),
      tasks,
      artifacts: new InMemoryArtifactRepository(),
      requests: new InMemoryTaskRequestStore(),
      events: new InMemoryEventStore(),
    })
    const selected: Array<{ agentId: string; providerId: string; modelId: string; routeId?: string }> = []
    const service = new SheCommandService({
      commands,
      tasks,
      events: new InMemoryEventStore(),
      clock,
      resolveModelCatalog: async () => ({
        current: { providerId: 'openai', modelId: 'gpt-a' },
        models: [{ providerId: 'openai', modelId: 'gpt-a' }, { providerId: 'openai', modelId: 'gpt-b' }],
        supportsLiveSwitch: false,
      }),
      resolveTeamAgentGroups: async () => ([{
        groupId: 'team-alpha',
        name: 'Team Alpha',
        members: [
          { agentId: 'agent-a', displayName: 'Agent A', role: 'coordinator', enabled: true },
          { agentId: 'agent-b', displayName: 'Agent B', role: 'worker', enabled: true },
          { agentId: 'agent-c', displayName: 'Disabled', role: 'worker', enabled: false },
        ],
      }]),
      resolveAgentModelCatalog: async (_command, agentId) => agentId === 'agent-b'
        ? {
            agentId,
            current: { providerId: 'openai', modelId: 'gpt-a' },
            models: [
              { providerId: 'openai', modelId: 'gpt-a' },
              { providerId: 'openai', modelId: 'gpt-b', name: 'GPT B', routeId: 'route-b' },
            ],
            supportsLiveSwitch: false,
            checkedAt: 1,
          }
        : undefined,
      selectAgentModel: async (_command, agentId, model) => {
        selected.push({
          agentId,
          providerId: model.providerId,
          modelId: model.modelId,
          ...(model.routeId === undefined ? {} : { routeId: model.routeId }),
        })
        return {
          agentId,
          current: model,
          models: [{ providerId: model.providerId, modelId: model.modelId }],
          supportsLiveSwitch: false,
          checkedAt: 2,
        }
      },
    })
    const feishuCommand: GatewayCommandInvocation = {
      ...createCommand('/model select', 'req-model-pick'),
      connectorId: 'feishu-owner',
      extensions: {
        connector: {
          connectorId: 'feishu-owner',
          channel: 'feishu',
          capabilities: ['text.inbound', 'card.outbound', 'form.outbound'],
        },
      },
    }
    const started = await service.command(feishuCommand)
    expect(started.accepted).toBe(true)
    const agentCard = started.commandResult?.renderIntents[0]
    if (agentCard?.kind !== 'card') throw new Error('agent card expected')
    expect(agentCard.title).toBe('选择 Team Agent')
    const agentAction = agentCard.actions?.find(action => action.label === 'Agent B')
    expect(String(agentAction?.value)).toContain('|a|agent-b')

    const pickAgent: GatewayInteractionResponse = {
      kind: 'interaction',
      requestId: 'req-model-pick-agent',
      actor: feishuCommand.actor,
      conversation: feishuCommand.conversation,
      interactionId: 'card:req-model-pick:agent-1',
      values: { value: String(agentAction?.value) },
    }
    const modelStep = await service.interaction(pickAgent)
    expect(modelStep.accepted).toBe(true)
    const modelCard = modelStep.commandResult?.renderIntents[0]
    if (modelCard?.kind !== 'card') throw new Error('model card expected')
    expect(modelCard.title).toContain('agent-b')
    const modelAction = modelCard.actions?.find(action => action.label?.includes('gpt-b') === true)
    expect(String(modelAction?.value)).toContain('|m|agent-b|openai|gpt-b')

    // A different actor cannot consume the owner's pending card wizard.
    const wrongActor = await service.interaction({
      ...pickAgent,
      requestId: 'req-model-pick-wrong-actor',
      actor: { id: 'other-user', kind: 'user' },
      interactionId: 'card:req-model-pick:model-1',
      values: { value: String(modelAction?.value) },
    })
    expect(wrongActor.accepted).toBe(false)
    expect(selected).toEqual([])

    const applied = await service.interaction({
      ...pickAgent,
      requestId: 'req-model-pick-model',
      interactionId: 'card:req-model-pick:model-1',
      values: { value: String(modelAction?.value) },
    })
    expect(applied.accepted).toBe(true)
    expect(selected).toEqual([{ agentId: 'agent-b', providerId: 'openai', modelId: 'gpt-b', routeId: 'route-b' }])
    expect(JSON.stringify(applied.commandResult)).toContain('默认模型已设置')

    // The /model status card exposes a button that opens the same card picker.
    const statusCardResult = await service.command({
      ...feishuCommand,
      rawCommand: '/model',
      requestId: 'req-model-card',
    })
    const statusCard = statusCardResult.commandResult?.renderIntents[0]
    if (statusCard?.kind !== 'card') throw new Error('model status card expected')
    const pickAction = statusCard.actions?.find(action => action.id === 'pick-agent')
    expect(pickAction).toMatchObject({ id: 'pick-agent', label: '选择 Team Agent 模型' })
    expect(String(pickAction?.value)).toMatch(/^model-pick:/)
    expect(pickAction?.interactionId).toBe(pickAction?.value)
    const fromButton = await service.interaction({
      kind: 'interaction',
      requestId: 'req-model-card-click',
      actor: feishuCommand.actor,
      conversation: feishuCommand.conversation,
      interactionId: 'card:req-model-card:pick-agent',
      values: { value: String(pickAction?.value) },
    })
    expect(fromButton.accepted).toBe(true)
    expect(fromButton.commandResult?.renderIntents[0]).toMatchObject({ kind: 'card', title: '选择 Team Agent' })

    // Connectors that forward the card action interactionId instead of the
    // button value still resolve the same picker token.
    const secondStatusCardResult = await service.command({
      ...feishuCommand,
      rawCommand: '/model',
      requestId: 'req-model-card-2',
    })
    const secondStatusCard = secondStatusCardResult.commandResult?.renderIntents[0]
    if (secondStatusCard?.kind !== 'card') throw new Error('second model status card expected')
    const secondPickAction = secondStatusCard.actions?.find(action => action.id === 'pick-agent')
    const fromInteractionId = await service.interaction({
      kind: 'interaction',
      requestId: 'req-model-card-click-interaction-id',
      actor: feishuCommand.actor,
      conversation: feishuCommand.conversation,
      interactionId: String(secondPickAction?.interactionId),
      values: {},
    })
    expect(fromInteractionId.accepted).toBe(true)
    expect(fromInteractionId.commandResult?.renderIntents[0]).toMatchObject({ kind: 'card', title: '选择 Team Agent' })

    // Form-only connectors keep the legacy two-stage form path.
    const formOnlyCommand: GatewayCommandInvocation = {
      ...createCommand('/model select', 'req-model-form-only'),
      connectorId: 'form-only',
      extensions: {
        connector: {
          connectorId: 'form-only',
          channel: 'custom',
          capabilities: ['text.inbound', 'form.outbound'],
        },
      },
    }
    const formStarted = await service.command(formOnlyCommand)
    const agentForm = formStarted.commandResult?.renderIntents[0]
    if (agentForm?.kind !== 'form') throw new Error('form-only agent form expected')
    const formModelStep = await service.interaction({
      kind: 'interaction',
      requestId: 'req-model-form-agent',
      actor: formOnlyCommand.actor,
      conversation: formOnlyCommand.conversation,
      interactionId: agentForm.interactionId,
      values: { agent: 'agent-b' },
    })
    const modelForm = formModelStep.commandResult?.renderIntents[0]
    if (modelForm?.kind !== 'form') throw new Error('form-only model form expected')
    const formApplied = await service.interaction({
      kind: 'interaction',
      requestId: 'req-model-form-model',
      actor: formOnlyCommand.actor,
      conversation: formOnlyCommand.conversation,
      interactionId: modelForm.interactionId,
      values: { model: 'openai/gpt-b' },
    })
    expect(formApplied.accepted).toBe(true)
    expect(selected.at(-1)).toEqual({ agentId: 'agent-b', providerId: 'openai', modelId: 'gpt-b', routeId: 'route-b' })

    // Text-only channels get an actionable fallback instead of an unrenderable card.
    const dingtalk = await service.command({
      ...createCommand('/model select', 'req-model-select-text'),
      connectorId: 'dingtalk-owner',
      extensions: {
        connector: {
          connectorId: 'dingtalk-owner',
          channel: 'dingtalk',
          capabilities: ['text.inbound', 'text.outbound'],
        },
      },
    })
    expect(dingtalk.accepted).toBe(false)
    expect(JSON.stringify(dingtalk.commandResult)).toContain('不支持交互式选择器')
  })

  it('lists TeamGroup agents and their models through /agent and /model agent', async () => {
    const { service } = createService(undefined, {
      resolveTeamAgentGroups: async () => ([{
        groupId: 'team-alpha',
        name: 'Team Alpha',
        topicId: 'topic-alpha',
        members: [
          {
            agentId: 'secretary-a',
            displayName: 'Secretary A',
            role: 'secretary',
            enabled: true,
            model: { providerId: 'proxy-openai', modelId: 'gpt-5.1', effort: 'high' },
          },
          { agentId: 'worker-a', displayName: 'Worker A', role: 'worker', enabled: true },
        ],
      }]),
    })
    const agents = await service.command(createCommand('/agent'))
    const agentIntent = agents.commandResult?.renderIntents[0]
    if (agentIntent?.kind !== 'card') throw new Error('agent card expected')
    expect(agentIntent.title).toBe('SHE agents')
    expect(agentIntent.blocks.filter(block => block.type === 'text').map(block => block.text)).toEqual([
      '**Team Alpha** · `team-alpha` · topic `topic-alpha`',
      '`secretary-a` · Secretary A · secretary',
      '`worker-a` · Worker A · worker',
    ])

    const models = await service.command(createCommand('/model list'))
    const modelIntent = models.commandResult?.renderIntents[0]
    if (modelIntent?.kind !== 'card') throw new Error('agent model card expected')
    expect(modelIntent.title).toBe('SHE agent models')
    expect(modelIntent.blocks.filter(block => block.type === 'text').map(block => block.text)).toEqual([
      '**Team Alpha** · `team-alpha` · topic `topic-alpha`',
      '`secretary-a` · Secretary A · secretary · model `proxy-openai/gpt-5.1 · high`',
      '`worker-a` · Worker A · worker · model not configured',
    ])
  })

  it('shows and updates the dsh Agent mode through /mode', async () => {
    const calls: Array<'standard' | 'minimal' | null> = []
    const { service } = createService(undefined, {
      agentModes: {
        show: async () => ({
          connectorId: 'feishu-owner',
          agentId: 'sandbox:sbx:dsh',
          sessionId: 'session-1',
          sessionPreset: 'minimal',
          connectorPreset: 'standard',
          agentPreset: 'minimal',
        }),
        setConnectorPreset: async (_command, preset) => {
          calls.push(preset)
          return {
            connectorId: 'feishu-owner',
            agentId: 'sandbox:sbx:dsh',
            ...(preset === null ? {} : { connectorPreset: preset }),
          }
        },
      },
    })
    const command = (text: string, requestId: string) => ({
      ...createCommand(text, requestId),
      connectorId: 'feishu-owner',
    })
    const shown = await service.command(command('/mode', 'req-mode-show'))
    const shownIntent = shown.commandResult?.renderIntents[0]
    if (shownIntent?.kind !== 'card') throw new Error('mode card expected')
    expect(shownIntent.title).toBe('SHE dsh Agent mode')
    expect(shownIntent.blocks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'fields',
        fields: expect.arrayContaining([
          { label: 'Current session', value: 'session-1 · minimal' },
          { label: 'Next new session', value: 'standard' },
        ]),
      }),
    ]))

    const changed = await service.command(command('/mode minimal', 'req-mode-minimal'))
    expect(changed.accepted).toBe(true)
    expect(calls).toEqual(['minimal'])
    const cleared = await service.command(command('/mode default', 'req-mode-default'))
    expect(cleared.accepted).toBe(true)
    expect(calls).toEqual(['minimal', null])
    const invalid = await service.command(command('/mode turbo', 'req-mode-invalid'))
    expect(invalid.accepted).toBe(false)
  })

  it('lists, creates, selects and resumes gateway sessions', async () => {
    const calls: string[] = []
    const session = (sessionId: string, state: string, preferred = false) => ({
      sessionId,
      topicId: 'topic-alpha',
      agentId: 'secretary-a',
      state,
      updatedAt: 1_700_000_000_000,
      preferred,
    })
    const { service } = createService(undefined, {
      agentSessions: {
        list: async () => {
          calls.push('list')
          return {
            topicId: 'topic-alpha',
            agentId: 'secretary-a',
            preferredSessionId: 'session-1',
            sessions: [session('session-1', 'idle', true), session('session-2', 'closed')],
          }
        },
        create: async () => {
          calls.push('create')
          return session('session-3', 'starting', true)
        },
        use: async (_command, sessionId) => {
          calls.push(`use:${sessionId}`)
          return session(sessionId, 'idle', true)
        },
        resume: async (_command, sessionId) => {
          calls.push(`resume:${sessionId}`)
          return session(sessionId, 'idle', true)
        },
      },
    })
    const listed = await service.command(createCommand('/session'))
    const listedIntent = listed.commandResult?.renderIntents[0]
    if (listedIntent?.kind !== 'card') throw new Error('session card expected')
    expect(listedIntent.title).toBe('SHE sessions')
    expect(listedIntent.blocks.filter(block => block.type === 'text').map(block => block.text)).toEqual([
      '**Sessions**',
      '✓ `session-1` · idle · 2023-11-14T22:13:20.000Z',
      '• `session-2` · closed · 2023-11-14T22:13:20.000Z',
    ])
    const created = await service.command(createCommand('/session new'))
    const used = await service.command(createCommand('/session use session-1'))
    const resumed = await service.command(createCommand('/session resume session-2'))
    expect(created.accepted).toBe(true)
    expect(used.accepted).toBe(true)
    expect(resumed.accepted).toBe(true)
    expect(calls).toEqual(['list', 'create', 'use:session-1', 'resume:session-2'])
  })

  it('manages optional Topic labels with /tag without granting execution scope', async () => {
    const calls: string[] = []
    const label = { topicId: 'topic-label-1', title: 'Label One', status: 'active' }
    const { service } = createService(undefined, {
      topicTags: {
        show: async () => {
          calls.push('show')
          return label
        },
        set: async (_command, topicId) => {
          calls.push(`set:${topicId}`)
          return label
        },
        clear: async () => {
          calls.push('clear')
          return {}
        },
        list: async () => {
          calls.push('list')
          return [label, { topicId: 'topic-label-2', title: 'Label Two', status: 'paused' }]
        },
      },
    })

    const shown = await service.command(createCommand('/tag'))
    expect(shown.accepted).toBe(true)
    expect(shown.commandResult?.renderIntents[0]).toMatchObject({ kind: 'text' })
    expect(JSON.stringify(shown.commandResult)).toContain('topic-label-1')
    expect(JSON.stringify(shown.commandResult)).toContain('不限制 Workspace/Session/队列/权限')

    const set = await service.command(createCommand('/tag topic-label-1'))
    expect(set.accepted).toBe(true)
    expect(JSON.stringify(set.commandResult)).toContain('仅影响后续任务归类')

    const clear = await service.command(createCommand('/tag clear'))
    expect(clear.accepted).toBe(true)
    expect(JSON.stringify(clear.commandResult)).toContain('Workspace/Session/权限不变')

    const listed = await service.command(createCommand('/tag list'))
    expect(listed.accepted).toBe(true)
    const card = listed.commandResult?.renderIntents[0]
    if (card?.kind !== 'card') throw new Error('tag list card expected')
    expect(card.title).toBe('SHE Topic tags')
    expect(JSON.stringify(card)).toContain('topic-label-2')

    const help = await service.command(createCommand('/help tags'))
    expect(help.accepted).toBe(true)
    expect(JSON.stringify(help.commandResult)).toContain('/tag clear')

    expect(calls).toEqual(['show', 'set:topic-label-1', 'clear', 'list'])
  })

  it('supports filtered /tag list and owner-gated create/rename/archive/use flows', async () => {
    const calls: string[] = []
    const label = { topicId: 'topic-label-1', title: 'Label One', status: 'active', tags: ['research', 'writing'] }
    const { service } = createService(undefined, {
      topicTags: {
        show: async () => label,
        set: async (_command, topicId) => {
          calls.push(`set:${topicId}`)
          return label
        },
        clear: async () => {
          calls.push('clear')
          return {}
        },
        list: async (_command, query) => {
          calls.push(`list:${query ?? ''}`)
          return [label, { topicId: 'topic-label-2', title: 'Label Two', status: 'paused' }]
        },
        resolve: async (_command, ref) => {
          calls.push(`resolve:${ref}`)
          return ref.toLowerCase() === 'label one' ? label : {}
        },
        create: async (_command, input) => {
          calls.push(`create:${input.title}:${(input.tags ?? []).join(',')}`)
          return { topicId: 'topic-created', title: input.title, status: 'active' }
        },
        rename: async (_command, ref, title) => {
          calls.push(`rename:${ref}:${title}`)
          return { ...label, title }
        },
        archive: async (_command, ref) => {
          calls.push(`archive:${ref}`)
          return { ...label, status: 'archived' }
        },
        restore: async (_command, ref) => {
          calls.push(`restore:${ref}`)
          return { ...label, status: 'active' }
        },
      },
    })

    const listed = await service.command(createCommand('/tag list research'))
    expect(listed.accepted).toBe(true)
    const card = listed.commandResult?.renderIntents[0]
    if (card?.kind !== 'card') throw new Error('tag list card expected')
    expect(JSON.stringify(card)).toContain('topic.tags: research, writing')
    expect(calls).toContain('list:research')

    const used = await service.command(createCommand('/tag use Label One'))
    expect(used.accepted).toBe(true)
    expect(calls).toContain('resolve:Label One')
    expect(calls).toContain('set:topic-label-1')

    const created = await service.command(createCommand('/tag new Paper Project --tags research,writing'))
    expect(created.accepted).toBe(true)
    expect(JSON.stringify(created.commandResult)).toContain('topic-created')

    const renamed = await service.command(createCommand('/tag rename current Renamed Topic'))
    expect(renamed.accepted).toBe(true)
    expect(calls).toContain('rename:current:Renamed Topic')

    const archived = await service.command(createCommand('/tag archive current'))
    expect(archived.accepted).toBe(true)
    const restored = await service.command(createCommand('/tag restore current'))
    expect(restored.accepted).toBe(true)
    expect(calls).toContain('archive:current')
    expect(calls).toContain('restore:current')
    expect(calls).toContain('create:Paper Project:research,writing')
  })

  it('rejects owner-only /tag mutations for an external user principal', async () => {
    const { service } = createService(undefined, {
      resolveCommandRoute: async () => ({
        workspaceId: 'workspace-1',
        access: { kind: 'user', principalId: 'user-1', connectorId: 'connector-user' },
      }),
      topicTags: {
        show: async () => ({}),
        set: async () => ({}),
        clear: async () => ({}),
        create: async () => ({ topicId: 'topic-created', title: 'Created' }),
      },
    })
    const denied = await service.command(createCommand('/tag new Created'))
    expect(denied.accepted).toBe(false)
    expect(denied.commandResult?.renderIntents[0]).toMatchObject({ kind: 'text' })
    expect(JSON.stringify(denied.commandResult)).toContain('forbidden')
  })

  it('routes /submit through the shared task submitter so it can reuse a session', async () => {
    const seen: Array<{ agentId?: string; request: string; sessionMode?: string }> = []
    const { service } = createService(undefined, {
      submitCommand: async (_command, route, request) => {
        seen.push({
          ...(route.agentId === undefined ? {} : { agentId: route.agentId }),
          request,
          sessionMode: 'reuse',
        })
        return { taskId: 'task-routed', topicId: 'topic-routed' }
      },
    })
    const submitted = await service.command(createCommand('/submit implement feature'))
    expect(submitted).toMatchObject({ accepted: true, taskId: 'task-routed', topicId: 'topic-routed' })
    expect(seen).toEqual([{ request: 'implement feature', sessionMode: 'reuse' }])
  })

  it('accepts ordinary messages into the route Workspace, deduplicates keys and never auto-creates Topics', async () => {
    const { service, tasks } = createService()
    const first = await service.message({ ...createMessage('implement feature'), idempotencyKey: 'feishu:message:m1' })
    expect(first).toMatchObject({ accepted: true, requestId: 'req-message' })
    expect(first.taskId).toBeTypeOf('string')
    expect(first.topicId).toBeUndefined()
    const duplicate = await service.message({ ...createMessage('implement feature'), idempotencyKey: 'feishu:message:m1' })
    expect(duplicate.taskId).toBe(first.taskId)
    expect(duplicate.topicId).toBeUndefined()
    expect(await tasks.get(first.taskId!)).toMatchObject({
      status: 'queued',
      workspaceId: 'workspace-1',
    })

    const otherConversation = await service.message(createMessage('second conversation', 'req-other', 'chat-2'))
    expect(otherConversation.topicId).toBeUndefined()
    expect(otherConversation.taskId).not.toBe(first.taskId)

    const list = await service.command(createCommand('/list', 'req-list'))
    expect(list.commandResult?.renderIntents[0]).toMatchObject({ kind: 'card', title: 'SHE tasks · 2' })
  })

  it('cancels the latest active task through /stop', async () => {
    const { service, tasks } = createService()
    const accepted = await service.message(createMessage('long running task'))
    const stopped = await service.command(createCommand('/stop', 'req-stop'))
    expect(stopped.accepted).toBe(true)
    expect(await tasks.get(accepted.taskId!)).toMatchObject({ status: 'cancelled' })
  })

  it('returns not-found and usage errors as render intents', async () => {
    const { service } = createService()
    const notFound = await service.command(createCommand('/she status missing', 'req-nf'))
    expect(notFound.accepted).toBe(false)
    const usage = await service.command(createCommand('/she submit', 'req-usage'))
    expect(usage.accepted).toBe(false)
  })
  it('routes bare /cancel and /stop through the unified cancellation lifecycle', async () => {
    const calls: Array<{ readonly taskId: string; readonly reason?: string; readonly cancelChildren?: boolean }> = []
    let built: ReturnType<typeof createService> | undefined
    built = createService(undefined, {
      cancelTaskLifecycle: async (taskId, input) => {
        calls.push({ taskId, ...(input.reason === undefined ? {} : { reason: input.reason }), ...(input.cancelChildren === undefined ? {} : { cancelChildren: input.cancelChildren }) })
        const current = await built!.tasks.get(taskId)
        if (current !== undefined && current.status !== 'cancelled') {
          await built!.tasks.save({ ...current, status: 'cancelled', finishedAt: current.updatedAt + 1, updatedAt: current.updatedAt + 1 })
        }
        return {
          task: {
            taskId,
            seq: current?.seq ?? 1,
            status: 'cancelled',
            priority: current?.priority ?? 'interactive',
            risk: current?.risk ?? 'workspace-write',
            excerpt: current?.requestExcerpt ?? '',
            ...(current?.topicId === undefined ? {} : { topicId: current.topicId }),
            createdAt: current?.createdAt ?? 1,
            updatedAt: (current?.updatedAt ?? 1) + 1,
          },
          affectedTaskIds: [taskId],
          alreadyTerminal: false,
        }
      },
    })
    const { service, tasks } = built
    const first = await service.message(createMessage('first active task', 'req-first'))
    const second = await service.message(createMessage('second active task', 'req-second'))

    const bare = await service.command(createCommand('/cancel', 'req-bare-cancel'))
    expect(bare.accepted).toBe(true)
    expect(bare.taskId).toBe(second.taskId)
    expect(calls.at(-1)).toMatchObject({ taskId: second.taskId, cancelChildren: true })

    const stop = await service.command(createCommand('/stop', 'req-stop-lifecycle'))
    expect(stop.accepted).toBe(true)
    expect(stop.taskId).toBe(first.taskId)
    expect(calls).toHaveLength(2)
    expect(await tasks.get(second.taskId!)).toMatchObject({ status: 'cancelled' })
  })

  it('returns an idempotent result when cancelling an already terminal task', async () => {
    const calls: string[] = []
    const { service, tasks, commands } = createService(undefined, {
      cancelTaskLifecycle: async taskId => {
        calls.push(taskId)
        throw new Error('lifecycle should not be called for a terminal task')
      },
    })
    const accepted = await service.message(createMessage('terminal task', 'req-terminal'))
    await commands.cancelTask(accepted.taskId!, 'test pre-cancel')
    const result = await service.command(createCommand(`/cancel \`${accepted.taskId}\``, 'req-terminal-cancel'))
    expect(result.accepted).toBe(true)
    expect(calls).toEqual([])
    const intent = result.commandResult?.renderIntents[0]
    if (intent?.kind !== 'text') throw new Error('text render expected')
    expect(intent.text).toContain('already ended')
    expect(intent.text).toContain('cancelled')
    expect(await tasks.get(accepted.taskId!)).toMatchObject({ status: 'cancelled' })
  })

  it('supports /stop <task-id> and normalizes task references', async () => {
    const { service, tasks } = createService()
    const accepted = await service.message(createMessage('normalize me', 'req-normalize'))
    const taskId = accepted.taskId!
    const status = await service.command(createCommand(`/status \`${taskId}\``, 'req-normalized-status'))
    expect(status.accepted).toBe(true)
    expect(status.commandResult?.renderIntents[0]).toMatchObject({ kind: 'card', title: 'Task #1 · normalize me' })
    const bad = await service.command(createCommand(`/status ${taskId} extra`, 'req-bad-ref'))
    expect(bad.accepted).toBe(false)
    expect(JSON.stringify(bad.commandResult)).toContain('Usage:')
    const stopped = await service.command(createCommand(`/stop <${taskId}>`, 'req-stop-exact'))
    expect(stopped.accepted).toBe(true)
    expect(await tasks.get(taskId)).toMatchObject({ status: 'cancelled' })
  })

  it('returns Usage for bare known commands instead of Unknown', async () => {
    const { service } = createService()
    for (const [command, id] of [
      ['/submit', 'req-bare-submit'],
      ['/approve', 'req-bare-approve'],
      ['/reject', 'req-bare-reject'],
      ['/agent new', 'req-bare-agent-new'],
    ] as const) {
      const result = await service.command(createCommand(command, id))
      expect(result.accepted).toBe(false)
      const text = JSON.stringify(result.commandResult)
      expect(text).toContain('Usage:')
      expect(text).not.toContain('Unknown SHE command')
    }
  })

  it('keeps /help available when route resolution fails and renders a route error for ordinary commands', async () => {
    const { service } = createService(undefined, {
      resolveCommandRoute: async () => { throw new Error('connector route missing') },
    })
    const help = await service.command(createCommand('/help', 'req-help-route-fail'))
    expect(help.accepted).toBe(true)
    const listed = await service.command(createCommand('/list', 'req-list-route-fail'))
    expect(listed.accepted).toBe(false)
    const text = JSON.stringify(listed.commandResult)
    expect(text).toContain('SHE error (conflict)')
    expect(text).toContain('connector route missing')
  })
})

describe('resolveControlPlaneConfig', () => {
  it('uses SHE_HOME defaults and explicit environment overrides', () => {
    const defaults = resolveControlPlaneConfig({ SHE_HOME: '/srv/she' })
    expect(defaults.socketPath).toBe('/srv/she/run/control.sock')
    expect(defaults.databasePath).toBe('/srv/she/state/she.db')
    expect(defaults.approvalDatabasePath).toBe('/srv/she/state/approvals.db')
    expect(defaults.attachmentsRoot).toBe('/srv/she/state/attachments')
    expect(defaults.attachmentMaxBytes).toBe(10 * 1024 * 1024)
    expect(defaults.attachmentMaxTotalBytes).toBe(1024 * 1024 * 1024)
    expect(defaults.attachmentMaxFiles).toBe(10_000)
    expect(defaults.attachmentMaxConnectorBytes).toBe(512 * 1024 * 1024)
    expect(defaults.attachmentMaxConnectorFiles).toBe(5_000)
    expect(defaults.attachmentTtlMs).toBe(7 * 24 * 60 * 60_000)
    expect(defaults.attachmentCleanupIntervalMs).toBe(60 * 60_000)
    expect(defaults.proposalStorePath).toBe('/srv/she/state/proposals.json')
    expect(defaults.workTaskStorePath).toBe('/srv/she/state/work-tasks.json')
    expect(defaults.materializationReconcileMs).toBe(30_000)
    expect(defaults.materializationMaxAttempts).toBe(5)
    expect(defaults.materializationRetryDelayMs).toBe(5_000)
    expect(defaults.materializationPendingStaleMs).toBe(60_000)
    expect(defaults.taskCancelGraceMs).toBe(10_000)
    expect(defaults.taskAutoContinuationMax).toBe(1)
    expect(defaults.approvalActorMaxSkewMs).toBe(300_000)
    expect(defaults.approvalExpiryPollMs).toBe(5_000)
    expect(defaults.approvalGrantsPath).toBe('/srv/she/state/approval-grants.json')
    expect(defaults.taskExecutionGrantsPath).toBe('/srv/she/state/task-execution-grants.json')
    expect(defaults.modelProxyEnabled).toBe(true)
    expect(defaults.modelProxySocketPath).toBe('/srv/she/run/model-proxy.sock')
    expect(defaults.modelProxyCapabilitiesPath).toBe('/srv/she/state/model-proxy/capabilities.json')
    expect(defaults.modelProxyPriceTablePath).toBe('/srv/she/state/model-proxy/prices.json')
    expect(defaults.modelProxyFirstByteTimeoutMs).toBe(600_000)
    expect(defaults.modelProxyStreamIdleTimeoutMs).toBe(600_000)
    expect(defaults.secretaryRoutesPath).toBe('/srv/she/config/secretary-routes.json')

    const longHome = resolveControlPlaneConfig({ SHE_HOME: `/srv/${'x'.repeat(180)}` })
    expect(Buffer.byteLength(longHome.socketPath, 'utf8')).toBeLessThanOrEqual(100)
    expect(Buffer.byteLength(longHome.modelProxySocketPath, 'utf8')).toBeLessThanOrEqual(100)
    expect(Buffer.byteLength(longHome.brokerSocketPath, 'utf8')).toBeLessThanOrEqual(100)
    expect(longHome.socketPath).not.toContain('x'.repeat(20))

    const overridden = resolveControlPlaneConfig({
      SHE_HOME: '/srv/she',
      SHE_RUNTIME_DIR: '/run/user/1000/she',
      SHE_STATE_HOME: '/state',
      SHE_CONFIG_HOME: '/config',
      SHE_CONTROL_SOCKET: '/tmp/custom.sock',
      SHE_DB_PATH: '/tmp/custom.db',
      SHE_ATTACHMENTS_ROOT: '/tmp/attachments',
      SHE_ATTACHMENT_MAX_BYTES: '12345',
      SHE_ATTACHMENT_MAX_TOTAL_BYTES: '2000000',
      SHE_ATTACHMENT_MAX_FILES: '25',
      SHE_ATTACHMENT_MAX_CONNECTOR_BYTES: '1000000',
      SHE_ATTACHMENT_MAX_CONNECTOR_FILES: '10',
      SHE_ATTACHMENT_TTL_MS: '3600000',
      SHE_ATTACHMENT_CLEANUP_INTERVAL_MS: '60000',
      SHE_TASK_AUTO_CONTINUATION_MAX: '2',
      SHE_APPROVAL_DB_PATH: '/tmp/approvals.db',
      SHE_PROPOSAL_STORE_FILE: '/tmp/proposals.json',
      SHE_WORK_TASK_STORE_FILE: '/tmp/work-tasks.json',
      SHE_APPROVAL_PRINCIPAL_ID: 'pwa:owner',
      SHE_APPROVAL_ACTOR_SECRET_FILE: '/run/secrets/approval-actor',
      SHE_APPROVAL_ACTOR_MAX_SKEW_MS: '60000',
      SHE_APPROVAL_EXPIRY_POLL_MS: '0',
      SHE_APPROVAL_GRANTS_FILE: '/tmp/approval-grants.json',
      SHE_TASK_EXECUTION_GRANTS_FILE: '/tmp/task-execution-grants.json',
      SHE_MATERIALIZATION_RECONCILE_MS: '0',
      SHE_MATERIALIZATION_MAX_ATTEMPTS: '7',
      SHE_MATERIALIZATION_RETRY_DELAY_MS: '1000',
      SHE_MATERIALIZATION_PENDING_STALE_MS: '120000',
      SHE_TASK_CANCEL_GRACE_MS: '2500',
      SHE_MODEL_PROXY_FIRST_BYTE_TIMEOUT_MS: '300000',
      SHE_MODEL_PROXY_STREAM_IDLE_TIMEOUT_MS: '450000',
    })
    expect(overridden).toMatchObject({
      socketPath: '/tmp/custom.sock',
      databasePath: '/tmp/custom.db',
      attachmentsRoot: '/tmp/attachments',
      attachmentMaxBytes: 12345,
      attachmentMaxTotalBytes: 2_000_000,
      attachmentMaxFiles: 25,
      attachmentMaxConnectorBytes: 1_000_000,
      attachmentMaxConnectorFiles: 10,
      attachmentTtlMs: 3_600_000,
      attachmentCleanupIntervalMs: 60_000,
      approvalDatabasePath: '/tmp/approvals.db',
      proposalStorePath: '/tmp/proposals.json',
      workTaskStorePath: '/tmp/work-tasks.json',
      approvalPrincipalId: 'pwa:owner',
      taskCancelGraceMs: 2500,
      taskAutoContinuationMax: 2,
      approvalActorSecretFile: '/run/secrets/approval-actor',
      approvalActorMaxSkewMs: 60_000,
      approvalExpiryPollMs: 0,
      approvalGrantsPath: '/tmp/approval-grants.json',
      taskExecutionGrantsPath: '/tmp/task-execution-grants.json',
      materializationReconcileMs: 0,
      materializationMaxAttempts: 7,
      materializationRetryDelayMs: 1_000,
      materializationPendingStaleMs: 120_000,
      modelProxyFirstByteTimeoutMs: 300_000,
      modelProxyStreamIdleTimeoutMs: 450_000,
      tokenFile: '/config/token',
    })
  })
  it('routes /backup commands through the shared group backup handlers', async () => {
    const calls: string[] = []
    const { service } = createService({
      async preview(groupId, actor) {
        calls.push(`preview:${groupId}:${actor.kind}:${actor.id}`)
        return {
          previewId: 'preview-1', schema: 1, groupId, generatedAt: 1_000,
          sources: [], fileCount: 0, totalBytes: 0, warnings: [], scopeDigest: 'a'.repeat(64),
        }
      },
      async start(groupId, input, actor) {
        calls.push(`start:${groupId}:${input.previewId}:${actor.channel}`)
        return {
          id: 'job-1', schema: 1, groupId, requestedBy: actor, mode: 'full', state: 'queued',
          progress: { filesTotal: 0, filesDone: 0, bytesTotal: 0, bytesUploaded: 0 }, createdAt: 1_000,
        }
      },
      async list(groupId) { calls.push(`list:${groupId}`); return [] },
      async get(groupId, jobId) { calls.push(`get:${groupId}:${jobId}`); return undefined },
    })
    const preview = await service.command(createCommand('/backup preview team-a', 'req-backup-preview'))
    expect(preview.accepted).toBe(true)
    const run = await service.command(createCommand('/backup run team-a preview-1 ' + 'a'.repeat(64), 'req-backup-run'))
    expect(run.accepted).toBe(true)
    await service.command(createCommand('/backup list team-a', 'req-backup-list'))
    await service.command(createCommand('/backup status team-a job-1', 'req-backup-status'))
    expect(calls).toEqual([
      'preview:team-a:user:user-1',
      'start:team-a:preview-1:api',
      'list:team-a',
      'get:team-a:job-1',
    ])
  })


  it('prevents an external user from reading or cancelling another principal-scoped task', async () => {
    const bobKey = 'connector:feishu-1:user:bob:conversation:chat-1'
    const { commands, tasks, service } = createService(undefined, {
      resolveCommandRoute: () => ({
        workspaceId: 'workspace-bob',
        conversationKey: bobKey,
        access: { kind: 'user', principalId: 'bob', connectorId: 'feishu-1', boundAgentId: 'worker-1' },
      }),
    })
    const submitted = await commands.submit({
      workspaceId: 'workspace-alice',
      request: 'alice private task',
      agentId: 'worker-1',
    })
    const status = await service.command(createCommand(`/status ${submitted.task.id}`, 'req-status-forbidden'))
    expect(status.accepted).toBe(false)
    expect(JSON.stringify(status.commandResult)).toContain('forbidden')
    const cancel = await service.command(createCommand(`/cancel ${submitted.task.id}`, 'req-cancel-forbidden'))
    expect(cancel.accepted).toBe(false)
    expect(JSON.stringify(cancel.commandResult)).toContain('forbidden')
    expect((await tasks.get(submitted.task.id))?.status).toBe('queued')
  })

  it('authorizes label-free user tasks by ConversationRoute Workspace/Session hard scope', async () => {
    let routeWorkspaceId = 'workspace-user-a'
    const { commands, service } = createService(undefined, {
      resolveCommandRoute: () => ({
        agentId: 'worker-1',
        workspaceId: routeWorkspaceId,
        conversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
        access: { kind: 'user', principalId: 'alice', connectorId: 'feishu-1', boundAgentId: 'worker-1' },
      }),
    })
    const first = await commands.submit({
      workspaceId: 'workspace-user-a',
      request: 'label-free work',
      agentId: 'worker-1',
    })
    expect(first.task.topicId).toBeUndefined()
    const visible = await service.command(createCommand(`/status ${first.task.id}`, 'req-label-free-status'))
    expect(visible.accepted).toBe(true)
    expect(JSON.stringify(visible.commandResult)).toContain(first.task.id)
    const cancelled = await service.command(createCommand(`/cancel ${first.task.id}`, 'req-label-free-cancel'))
    expect(cancelled.accepted).toBe(true)
    expect(cancelled.topicId).toBeUndefined()
    expect((await commands.getTask(first.task.id))?.status).toBe('cancelled')

    const second = await commands.submit({
      workspaceId: 'workspace-user-a',
      request: 'still private',
      agentId: 'worker-1',
    })
    routeWorkspaceId = 'workspace-user-b'
    const denied = await service.command(createCommand(`/status ${second.task.id}`, 'req-wrong-workspace'))
    expect(denied.accepted).toBe(false)
    expect(JSON.stringify(denied.commandResult)).toContain('forbidden')
  })

  it('keeps user tasks manageable by immutable TaskOrigin after route/session rotation', async () => {
    const conversationKey = 'connector:feishu-1:user:alice:conversation:chat-1'
    let routeWorkspaceId = 'workspace-old'
    let routeSessionId = 'session-old'
    let routePrincipal = 'alice'
    const { commands, service } = createService(undefined, {
      resolveCommandRoute: () => ({
        agentId: 'worker-1',
        workspaceId: routeWorkspaceId,
        agentSessionId: routeSessionId,
        conversationKey,
        access: {
          kind: 'user',
          principalId: routePrincipal,
          connectorId: 'feishu-1',
          boundAgentId: 'worker-1',
        },
      }),
    })
    const first = await commands.submit({
      workspaceId: 'workspace-old',
      request: 'alice origin task',
      agentId: 'worker-1',
      agentSessionId: 'session-old',
      originConnectorId: 'feishu-1',
      originPrincipalId: 'alice',
      originConversationKey: conversationKey,
      originWorkspaceId: 'workspace-old',
      originAgentSessionId: 'session-old',
    })
    // Simulate `/session new` / route rebuild: Workspace and AgentSession move,
    // but the original principal/conversation identity remains authoritative.
    routeWorkspaceId = 'workspace-new'
    routeSessionId = 'session-new'
    const status = await service.command(createCommand(`/status ${first.task.id}`, 'req-origin-status'))
    expect(status.accepted).toBe(true)
    expect(JSON.stringify(status.commandResult)).toContain(first.task.id)
    const listed = await service.command(createCommand('/list', 'req-origin-list'))
    expect(listed.accepted).toBe(true)
    expect(JSON.stringify(listed.commandResult)).toContain(first.task.id)
    const cancelled = await service.command(createCommand(`/cancel ${first.task.id}`, 'req-origin-cancel'))
    expect(cancelled.accepted).toBe(true)
    expect((await commands.getTask(first.task.id))?.status).toBe('cancelled')

    // A different principal cannot inherit access even if a route is misconfigured
    // with the same conversation key.
    const second = await commands.submit({
      workspaceId: 'workspace-new',
      request: 'alice second task',
      agentId: 'worker-1',
      originConnectorId: 'feishu-1',
      originPrincipalId: 'alice',
      originConversationKey: conversationKey,
      originWorkspaceId: 'workspace-new',
    })
    routePrincipal = 'bob'
    const denied = await service.command(createCommand(`/status ${second.task.id}`, 'req-origin-other-user'))
    expect(denied.accepted).toBe(false)
    expect(JSON.stringify(denied.commandResult)).toContain('forbidden')
  })

  it('lists, reports and stops label-free Workspace tasks through route scope', async () => {
    const { commands, service, tasks } = createService(undefined, {
      resolveCommandRoute: () => ({
        agentId: 'worker-1',
        workspaceId: 'workspace-label-free',
        conversationKey: 'chat-1',
      }),
    })
    const first = await commands.submit({
      workspaceId: 'workspace-label-free',
      request: 'first label-free task',
      agentId: 'worker-1',
    })
    const second = await commands.submit({
      workspaceId: 'workspace-label-free',
      request: 'second label-free task',
      agentId: 'worker-1',
    })
    expect(first.task.topicId).toBeUndefined()
    expect(second.task.topicId).toBeUndefined()

    const listed = await service.command(createCommand('/list', 'req-list-workspace'))
    expect(listed.accepted).toBe(true)
    expect(listed.commandResult?.renderIntents[0]).toMatchObject({ kind: 'card', title: 'SHE tasks · 2' })

    const status = await service.command(createCommand('/status', 'req-status-workspace'))
    expect(status.accepted).toBe(true)
    expect(JSON.stringify(status.commandResult)).toContain(first.task.id)
    expect(JSON.stringify(status.commandResult)).toContain(second.task.id)

    const stopped = await service.command(createCommand('/stop', 'req-stop-workspace'))
    expect(stopped.accepted).toBe(true)
    expect(stopped.topicId).toBeUndefined()
    const remaining = (await tasks.listByWorkspace('workspace-label-free'))
      .filter(task => task.status !== 'cancelled')
    expect(remaining.map(task => task.id)).toEqual([first.task.id])
  })

  it('does not expand an external user route by a shared Topic label', async () => {
    const { commands, service, tasks, topics } = createService(undefined, {
      resolveCommandRoute: () => ({
        agentId: 'worker-1',
        workspaceId: 'workspace-a',
        topicId: 'shared-topic',
        conversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
        access: { kind: 'user', principalId: 'alice', connectorId: 'feishu-1', boundAgentId: 'worker-1' },
      }),
    })
    await topics.save({
      id: 'shared-topic', title: 'Shared label', status: 'active',
      createdAt: 1, updatedAt: 1, lastActiveAt: 1,
    })
    const visible = await commands.submit({
      workspaceId: 'workspace-a', topicId: 'shared-topic',
      request: 'alice work', agentId: 'worker-1',
    })
    const hidden = await commands.submit({
      workspaceId: 'workspace-b', topicId: 'shared-topic',
      request: 'bob work', agentId: 'worker-1',
    })
    const listed = await service.command(createCommand('/list', 'req-shared-topic-list'))
    expect(listed.accepted).toBe(true)
    expect(JSON.stringify(listed.commandResult)).toContain(visible.task.id)
    expect(JSON.stringify(listed.commandResult)).not.toContain(hidden.task.id)

    const stopped = await service.command(createCommand('/stop', 'req-shared-topic-stop'))
    expect(stopped.accepted).toBe(true)
    expect(await tasks.get(visible.task.id)).toMatchObject({ status: 'cancelled' })
    expect(await tasks.get(hidden.task.id)).toMatchObject({ status: 'queued' })
  })

  it('exposes active turns, durable waits and the cancel entry through /status', async () => {
    let runtimeTaskId = ''
    const { service, commands } = createService(undefined, {
      runtimeActivity: async () => ({
        schema: 1,
        generatedAt: 1_700_000_000_000,
        activeTurns: [{
          turnId: 'turn-1',
          agentId: 'worker-1',
          sessionId: 'session-1',
          taskId: runtimeTaskId,
          source: 'task',
          startedAt: 1_700_000_000_000,
          lastEventAt: 1_700_000_000_500,
          holdingAgentSlot: true,
          forcedRelease: false,
        }],
        activeWaits: [{
          waitId: 'wait-1',
          taskId: runtimeTaskId,
          agentId: 'worker-1',
          agentSessionId: 'session-1',
          kind: 'reply',
          status: 'active',
          deadlineAt: 1_700_000_300_000,
          sessionOccupied: true,
        }],
        mailboxActiveSessionIds: ['session-mailbox'],
        metrics: {
          schema: 1,
          generatedAt: 1_700_000_000_000,
          activeSessionLocks: 1,
          activeAgentSlots: 1,
          cancellationRequests: 4,
          cancellationPersisted: 3,
          cancellationIdempotent: 1,
          cancellationFailed: 0,
          cancellationSuccessRate: 1,
          cancellationGraceExpired: 1,
          forcedTurnReleases: 1,
          waitTimeouts: 2,
          orphanLeaseRecoveries: 1,
          expiredLeaseRecoveries: 0,
          runtimeRestarts: 1,
          runtimeRestartRecoveries: 1,
          recoveringSessions: 0,
        },
      }),
    })
    const submitted = await commands.submit({
      workspaceId: 'workspace-1',
      request: 'active runtime task',
      agentId: 'worker-1',
    })
    runtimeTaskId = submitted.task.id
    const bare = await service.command(createCommand('/status', 'req-runtime-status'))
    const bareText = JSON.stringify(bare.commandResult)
    expect(bare.accepted).toBe(true)
    expect(bareText).toContain('Runtime activity')
    expect(bareText).toContain('Runtime metrics')
    expect(bareText).toContain('100%')
    expect(bareText).toContain('forced release 1')
    expect(bareText).toContain('turn-1')
    expect(bareText).toContain('wait-1')
    expect(bareText).toContain('mailbox turn')
    expect(bareText).toContain('deadline')

    // Specific task status renders active turn, wait and cancel command using
    // the same runtime facts; task id here is the real queued task.
    const detail = await service.command(createCommand(`/status ${submitted.task.id}`, 'req-runtime-detail'))
    const detailText = JSON.stringify(detail.commandResult)
    expect(detail.accepted).toBe(true)
    expect(detailText).toContain('Active turn')
    expect(detailText).toContain('source task')
    expect(detailText).toContain('Waiting')
    expect(detailText).toContain('reply')
    expect(detailText).toContain('deadline')
    expect(detailText).toContain('Cancel')
    expect(detailText).toContain(`/cancel ${submitted.task.id}`)
  })

  it('renders /session list for a Workspace-only route without requiring a Topic label', async () => {
    const { service } = createService(undefined, {
      resolveCommandRoute: () => ({
        agentId: 'worker-1',
        workspaceId: 'workspace-only',
        conversationKey: 'chat-1',
      }),
      agentSessions: {
        list: async () => ({
          workspaceId: 'workspace-only',
          agentId: 'worker-1',
          preferredSessionId: 'session-1',
          sessions: [{
            sessionId: 'session-1',
            workspaceId: 'workspace-only',
            agentId: 'worker-1',
            state: 'idle',
            updatedAt: 1_000,
            preferred: true,
          }],
        }),
        create: async () => { throw new Error('not used') },
        use: async () => { throw new Error('not used') },
        resume: async () => { throw new Error('not used') },
      },
    })
    const listed = await service.command(createCommand('/session list', 'req-session-list-workspace'))
    expect(listed.accepted).toBe(true)
    const card = listed.commandResult?.renderIntents[0]
    if (card?.kind !== 'card') throw new Error('session list card expected')
    expect(JSON.stringify(card)).toContain('workspace-only')
    expect(JSON.stringify(card)).toContain('session-1')
    expect(JSON.stringify(card)).not.toContain('No active Workspace or Topic')
  })

  it('dispatches /compact with parsed keep-turns/question and returns the handover taskId', async () => {
    const captured: Array<{ readonly options: { readonly keepTurns: number; readonly question: string }; readonly conversationKey?: string }> = []
    const { service } = createService(undefined, {
      resolveCommandRoute: async () => ({
        conversationKey: 'chat-1',
        access: { kind: 'user', principalId: 'user-1', connectorId: 'conn-1', boundAgentId: 'worker-1' },
      }),
      contextCompaction: {
        compact: async (_command, route, options) => {
          captured.push({ options, ...(route.conversationKey === undefined ? {} : { conversationKey: route.conversationKey }) })
          return {
            status: 'compacted' as const,
            archivePath: '/workspace/.she/compact/20261231-000000-session-1.md',
            newSessionId: 'session-2',
            sourceSessionId: 'session-1',
            handoverPath: '/workspace/.she/compact/20261231-000000-session-1.handover.json',
            taskId: 'task-opener-1',
            tailTurns: 2,
          }
        },
        isCompacting: () => false,
        cancel: () => false,
      },
    })
    const result = await service.command(createCommand('/compact 2 下一步做什么', 'req-compact-q'))
    expect(captured).toEqual([{ options: { keepTurns: 2, question: '下一步做什么' }, conversationKey: 'chat-1' }])
    expect(result.accepted).toBe(true)
    expect(result.taskId).toBe('task-opener-1')
    const intent = result.commandResult?.renderIntents[0]
    if (intent?.kind !== 'text') throw new Error('text intent expected')
    expect(intent.text).toContain('/workspace/.she/compact/20261231-000000-session-1.md')
    expect(intent.text).toContain('session-2')
  })

  it('maps /compact busy/failure outcomes to readable command replies', async () => {
    const { service } = createService(undefined, {
      contextCompaction: {
        compact: async () => ({ status: 'busy' as const, message: '当前会话正忙（压缩进行中），稍候再试 /compact。' }),
        isCompacting: () => false,
        cancel: () => false,
      },
    })
    const result = await service.command(createCommand('/compact'))
    expect(result.accepted).toBe(false)
    const intent = result.commandResult?.renderIntents[0]
    if (intent?.kind !== 'text') throw new Error('text intent expected')
    expect(intent.text).toContain('当前会话正忙')
  })

  it('holds ordinary messages and /submit while a compaction is in flight', async () => {
    const { service } = createService(undefined, {
      resolveMessageRoute: async () => ({
        workspaceId: 'workspace-1',
        conversationKey: 'chat-1',
      }),
      contextCompaction: {
        compact: async () => ({ status: 'busy' as const, message: 'busy' }),
        isCompacting: () => true,
        cancel: () => false,
      },
    })
    await expect(service.message(createMessage('在压缩期间到达的消息'))).rejects.toThrow(/压缩/)
    const submitted = await service.command(createCommand('/submit 压缩期间提交', 'req-submit-hold'))
    expect(submitted.accepted).toBe(false)
    const intent = submitted.commandResult?.renderIntents[0]
    if (intent?.kind !== 'text') throw new Error('text intent expected')
    expect(intent.text).toContain('压缩')
  })

  it('cancels an in-flight compaction on /stop and /session new', async () => {
    const reasons: string[] = []
    const { service } = createService(undefined, {
      resolveCommandRoute: async () => ({ workspaceId: 'workspace-1', conversationKey: 'chat-1' }),
      contextCompaction: {
        compact: async () => ({ status: 'busy' as const, message: 'busy' }),
        isCompacting: () => false,
        cancel: (_route, reason) => {
          reasons.push(reason ?? '')
          return true
        },
      },
    })
    await service.command(createCommand('/stop', 'req-stop-cancel'))
    await service.command(createCommand('/session new', 'req-session-cancel'))
    expect(reasons).toEqual(['stop', 'session'])
  })

  it('shows shared group tasks to every member while private user routes stay isolated', async () => {
    const { service, commands } = createService(undefined, {
      resolveCommandRoute: async () => ({
        workspaceId: 'workspace-group',
        conversationKey: 'chat-group',
        groupShared: true,
        access: { kind: 'user', principalId: 'user-1', connectorId: 'conn-1', boundAgentId: 'worker-1' },
      }),
    })
    const sharedTask = await commands.submit({
      workspaceId: 'workspace-group',
      request: 'from bob in the group',
      agentId: 'worker-1',
      originConnectorId: 'conn-1',
      originPrincipalId: 'user-2',
      originConversationKey: 'chat-group',
    })
    const listed = await service.command(createCommand('/list', 'req-group-list'))
    expect(listed.accepted).toBe(true)
    expect(JSON.stringify(listed)).toContain(sharedTask.task.id)

    const { service: privateService, commands: privateCommands } = createService(undefined, {
      resolveCommandRoute: async () => ({
        workspaceId: 'workspace-private',
        conversationKey: 'connector:conn-1:user:user-1:conversation:chat-dm',
        access: { kind: 'user', principalId: 'user-1', connectorId: 'conn-1', boundAgentId: 'worker-1' },
      }),
    })
    const otherUserTask = await privateCommands.submit({
      workspaceId: 'workspace-private',
      request: 'bob private task',
      agentId: 'worker-1',
      originConnectorId: 'conn-1',
      originPrincipalId: 'user-2',
      originConversationKey: 'connector:conn-1:user:user-2:conversation:chat-dm',
    })
    const privateList = await privateService.command(createCommand('/list', 'req-private-list'))
    expect(JSON.stringify(privateList)).not.toContain(otherUserTask.task.id)
  })

  it('denies team backup commands to external users', async () => {
    const calls: string[] = []
    const { service } = createService({
      async preview(groupId) { calls.push(groupId); throw new Error('must not run') },
      async start() { calls.push('start'); throw new Error('must not run') },
      async list() { calls.push('list'); return [] },
      async get() { calls.push('get'); return undefined },
    }, {
      resolveCommandRoute: () => ({
        conversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
        access: { kind: 'user', principalId: 'alice', connectorId: 'feishu-1', boundAgentId: 'worker-1' },
      }),
    })
    const result = await service.command(createCommand('/backup preview team-a', 'req-backup-user'))
    expect(result.accepted).toBe(false)
    expect(calls).toEqual([])
  })

})
