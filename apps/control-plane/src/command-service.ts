/** Default SHE command semantics exposed through gateway.v1. */

import type { Clock, EventStore, Task, TaskRepository } from '@she/core'
import type {
  CardRenderIntent,
  GatewayCommandInvocation,
  GatewayCommandResult,
  GatewayInteractionResponse,
  GatewayInteractionResult,
  GatewayMessageEvent,
  GatewayMessageResult,
  GatewaySnapshot,
  GatewayTaskSnapshot,
  RenderIntent,
  SheError,
  AgentModelOptionView,
  AgentModelRef,
  AgentModelCatalogView,
  GroupBackupJobView,
  GroupBackupPreviewView,
  StartGroupBackupRequest,
} from '@she/protocol'
import { GATEWAY_PROTOCOL_VERSION, sheError } from '@she/protocol'
import { TaskService, TaskServiceError, TopicManagementError } from '@she/control'
import type { ControlPlaneHandlers } from './server.js'

export interface GatewayMessageRoute {
  readonly agentId?: string
  readonly agentSessionId?: string
  readonly workspaceKey?: string
  readonly routeId?: string
}

export interface GatewayMessageSubmission {
  readonly taskId: string
  readonly topicId: string
  readonly agentSessionId?: string
}

export interface GatewayModelCatalog {
  readonly current?: AgentModelRef
  readonly models: readonly AgentModelOptionView[]
  readonly supportsLiveSwitch: boolean
}

export interface GatewayModelSelectionResult {
  readonly live: boolean
  readonly model: AgentModelRef
  readonly sessionId?: string
}

export interface SheCommandServiceDeps {
  readonly commands: TaskService
  readonly tasks: TaskRepository
  readonly events: EventStore
  readonly clock: Clock
  /** Resolve a secretary target from the connector message. */
  readonly resolveMessageRoute?: (message: GatewayMessageEvent) => Promise<GatewayMessageRoute> | GatewayMessageRoute
  /** Resolve the same connector binding for write commands such as `/submit`. */
  readonly resolveCommandRoute?: (command: GatewayCommandInvocation) => Promise<GatewayMessageRoute> | GatewayMessageRoute
  /**
   * Preferred message submitter. It can reuse the task submission service so a
   * conversation keeps the same secretary AgentSession across turns.
   */
  readonly submitMessage?: (
    message: GatewayMessageEvent,
    route: GatewayMessageRoute,
  ) => Promise<GatewayMessageSubmission>
  readonly resolveModelCatalog?: (command: GatewayCommandInvocation) => Promise<GatewayModelCatalog | undefined>
  readonly selectModel?: (command: GatewayCommandInvocation, model: AgentModelRef) => Promise<GatewayModelSelectionResult | undefined>
  /** Resolve a model catalog for another Group Agent. */
  readonly resolveAgentModelCatalog?: (
    command: GatewayCommandInvocation,
    agentId: string,
  ) => Promise<AgentModelCatalogView | undefined>
  /** Set the default model for another Group Agent with owner authorization. */
  readonly selectAgentModel?: (
    command: GatewayCommandInvocation,
    agentId: string,
    model: AgentModelRef,
  ) => Promise<AgentModelCatalogView | undefined>
  /** Switch the active Agent for this gateway conversation. */
  readonly switchConversationAgent?: (
    command: GatewayCommandInvocation,
    input: { readonly agentId: string; readonly newSession: boolean },
  ) => Promise<{ readonly agentId: string; readonly topicId: string; readonly sessionId?: string }>
  /** Persist the resolved Agent/Topic after a write command creates a task. */
  readonly rememberCommandTask?: (
    command: GatewayCommandInvocation,
    result: { readonly taskId: string; readonly topicId: string; readonly agentId?: string },
  ) => Promise<void>
  readonly groupBackup?: GroupBackupCommandHandlers
}

export interface GroupBackupCommandHandlers {
  preview(groupId: string, actor: { readonly kind: 'user' | 'agent'; readonly id: string; readonly channel: 'feishu' | 'dingtalk' | 'api' | 'pwa' | 'cli' | 'agent' }): Promise<GroupBackupPreviewView>
  start(groupId: string, input: StartGroupBackupRequest, actor: { readonly kind: 'user' | 'agent'; readonly id: string; readonly channel: 'feishu' | 'dingtalk' | 'api' | 'pwa' | 'cli' | 'agent' }): Promise<GroupBackupJobView>
  list(groupId: string): Promise<readonly GroupBackupJobView[]>
  get(groupId: string, jobId: string): Promise<GroupBackupJobView | undefined>
}

function textRender(renderId: string, text: string, format: 'plain' | 'markdown' = 'markdown'): RenderIntent {
  return { kind: 'text', renderId, sequence: 1, format, text }
}

/**
 * Parse the command body from either direct SHE syntax (`/list`) or the
 * legacy `/she list` alias. Returns undefined for non-command text.
 */
export function parseSheCommand(rawCommand: string): string | undefined {
  const raw = rawCommand.trim()
  if (!raw.startsWith('/')) return undefined
  const body = raw.slice(1).trim()
  if (body === 'she') return ''
  if (body.startsWith('she ')) return body.slice(4).trim()
  return body
}

function taskErrorOf(task: Task): SheError | undefined {
  if (task.error === null) return undefined
  return sheError('internal', task.error.message, {
    retryable: task.error.retryable,
    details: { domainCode: task.error.code },
  })
}

function taskSnapshotOf(task: Task): GatewayTaskSnapshot {
  const error = taskErrorOf(task)
  return {
    taskId: task.id,
    topicId: task.topicId,
    seq: task.seq,
    status: task.status,
    priority: task.priority,
    risk: task.risk,
    excerpt: task.requestExcerpt,
    ...(task.agentSessionId === null ? {} : { agentSessionId: task.agentSessionId }),
    ...(task.sandboxName === null ? {} : { sandboxName: task.sandboxName }),
    ...(task.rootTaskId === undefined ? {} : { rootTaskId: task.rootTaskId }),
    ...(task.coordinatorAgentId === undefined ? {} : { coordinatorAgentId: task.coordinatorAgentId }),
    ...(error === undefined ? {} : { error }),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    ...(task.startedAt === null ? {} : { startedAt: task.startedAt }),
    ...(task.finishedAt === null ? {} : { finishedAt: task.finishedAt }),
  }
}

function taskLabel(task: Task): string {
  return `#${String(task.seq)} ${task.id} · ${task.status} · ${task.requestExcerpt}`
}

/**
 * Minimal command layer for the first gateway contract.
 *
 * Supported:
 *   /she help
 *   /she list
 *   /she status <task-id>
 *   /she submit <request>
 *   /she cancel <task-id>
 *
 * Richer command semantics and card UX will be layered on this service without
 * changing the gateway transport.
 */
export class SheCommandService implements ControlPlaneHandlers {
  constructor(private readonly deps: SheCommandServiceDeps) {}

  async command(command: GatewayCommandInvocation): Promise<GatewayCommandResult> {
    const renderId = `${command.requestId}:0`
    const args = parseSheCommand(command.rawCommand)
    if (args === undefined) {
      return {
        accepted: false,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(renderId, 'Expected a SHE command such as `/help`.')] },
      }
    }
    if (args === '' || args === 'help' || args === '?') return this.help(command.requestId, renderId)
    if (args === 'list') return this.list(command, renderId)
    if (args === 'stop') return this.stopLatest(command, renderId)
    if (args.startsWith('status ')) return this.status(command.requestId, renderId, args.slice('status '.length).trim())
    if (args.startsWith('submit ')) return this.submit(command, renderId, args.slice('submit '.length))
    if (args.startsWith('cancel ')) return this.cancel(command.requestId, renderId, args.slice('cancel '.length).trim())
    if (args === 'model' || args.startsWith('model ')) return this.model(command, renderId, args.slice('model'.length).trim())
    if (args === 'agent' || args.startsWith('agent ')) return this.agent(command, renderId, args.slice('agent'.length).trim())
    if (args === 'backup' || args.startsWith('backup ')) return this.backup(command, renderId, args.slice('backup'.length).trim())
    return {
      accepted: false,
      requestId: command.requestId,
      commandResult: {
        renderIntents: [textRender(renderId, `Unknown SHE command: \`${args}\`. Try \`/help\`.`)],
      },
    }
  }

  /**
   * Accept one ordinary gateway message and enqueue it as a task in the
   * conversation's own topic. The task runner uses the topic id as its agent
   * session key, so each Feishu chat/thread gets an isolated persistent
   * session even while this first phase uses the configured default agent.
   */
  async message(message: GatewayMessageEvent): Promise<GatewayMessageResult> {
    if (message.text.trim() === '') {
      throw new TaskServiceError('invalid_request', 'message text must not be empty')
    }
    const route = this.deps.resolveMessageRoute === undefined
      ? {}
      : await this.deps.resolveMessageRoute(message)
    if (this.deps.submitMessage !== undefined) {
      const submitted = await this.deps.submitMessage(message, route)
      return {
        accepted: true,
        requestId: message.requestId,
        taskId: submitted.taskId,
        topicId: submitted.topicId,
      }
    }
    const result = await this.deps.commands.submit({
      conversationKey: message.conversation.id,
      workspaceKey: route.workspaceKey?.trim() || message.workspaceKey?.trim() || 'default',
      request: message.text,
      ...(route.agentId === undefined ? {} : { agentId: route.agentId }),
      ...(message.attachments === undefined || message.attachments.length === 0 ? {} : { attachments: message.attachments }),
      ...(message.idempotencyKey === undefined ? {} : { idempotencyKey: message.idempotencyKey }),
    })
    return {
      accepted: true,
      requestId: message.requestId,
      taskId: result.task.id,
      topicId: result.topic.id,
    }
  }

  async interaction(input: GatewayInteractionResponse): Promise<GatewayInteractionResult> {
    return {
      accepted: true,
      interactionId: input.interactionId,
      commandResult: {
        renderIntents: [textRender(`${input.requestId}:0`, 'Interaction received.')],
      },
    }
  }

  async snapshot(): Promise<GatewaySnapshot> {
    // Snapshots are recovery surfaces, not unbounded history exports.
    const tasks = await this.deps.tasks.listPage({ limit: 500, offset: 0 })
    const bounds = await this.deps.events.bounds()
    return {
      protocolVersion: GATEWAY_PROTOCOL_VERSION,
      generatedAt: this.deps.clock.now(),
      cursor: bounds.newestSequence === null ? null : `evt:${bounds.newestSequence}`,
      tasks: tasks.map(taskSnapshotOf),
    }
  }

  private help(requestId: string, renderId: string): GatewayCommandResult {
    const card: CardRenderIntent = {
      kind: 'card',
      renderId,
      sequence: 1,
      title: 'SHE help',
      blocks: [
        { type: 'text', text: 'Available commands', format: 'markdown' },
        {
          type: 'list',
          items: [
            { id: 'submit', primary: '/submit <request>', secondary: 'enqueue a task' },
            { id: 'list', primary: '/list', secondary: 'list tasks in this conversation' },
            { id: 'status', primary: '/status <task-id>', secondary: 'show task status' },
            { id: 'cancel', primary: '/cancel <task-id>', secondary: 'cancel a queued/running task' },
            { id: 'stop', primary: '/stop', secondary: 'cancel the latest active task in this conversation' },
            { id: 'agent', primary: '/agent <agent-id>', secondary: 'switch the active Agent for this conversation' },
            { id: 'agent-new', primary: '/agent new <agent-id>', secondary: 'switch and create a new AgentSession' },
            { id: 'model', primary: '/model', secondary: 'list or switch this agent model' },
            { id: 'model-effort', primary: '/model effort <level>', secondary: 'set reasoning effort for the current model' },
            { id: 'model-agent', primary: '/model agent <agent-id> [provider/model]', secondary: 'list or set another Group Agent default model (owner only)' },
            { id: 'backup-preview', primary: '/backup preview <groupId>', secondary: 'preview group workspace backup scope' },
            { id: 'backup-run', primary: '/backup run <groupId> <previewId> <scopeDigest>', secondary: 'start group workspace backup' },
            { id: 'backup-status', primary: '/backup status <groupId> <jobId>', secondary: 'show backup job status' },
            { id: 'backup-list', primary: '/backup list <groupId>', secondary: 'list group backup jobs' },
          ],
        },
      ],
    }
    return { accepted: true, requestId, commandResult: { renderIntents: [card] } }
  }

  private async list(command: GatewayCommandInvocation, renderId: string): Promise<GatewayCommandResult> {
    const tasks = await this.deps.commands.listTasks(command.conversation.id)
    const card: CardRenderIntent = {
      kind: 'card',
      renderId,
      sequence: 1,
      title: `SHE tasks · ${String(tasks.length)}`,
      blocks: tasks.length === 0
        ? [{ type: 'text', text: 'No tasks in this conversation.' }]
        : [{ type: 'list', items: tasks.map(task => ({
            id: task.id,
            primary: taskLabel(task),
          })) }],
    }
    return { accepted: true, requestId: command.requestId, commandResult: { renderIntents: [card] } }
  }

  private async status(requestId: string, renderId: string, taskId: string): Promise<GatewayCommandResult> {
    if (taskId === '') return this.invalid(requestId, renderId, '/status <task-id>')
    const task = await this.deps.commands.getTask(taskId)
    if (task === undefined) return this.notFound(requestId, renderId, taskId)
    const error = taskErrorOf(task)
    const card: CardRenderIntent = {
      kind: 'card',
      renderId,
      sequence: 1,
      title: `Task ${task.id}`,
      blocks: [
        {
          type: 'fields',
          fields: [
            { label: 'Status', value: task.status },
            { label: 'Seq', value: String(task.seq) },
            { label: 'Priority', value: task.priority },
            { label: 'Risk', value: task.risk },
            ...(task.agentSessionId === null ? [] : [{ label: 'Agent session', value: task.agentSessionId }]),
            ...(error === undefined ? [] : [{ label: 'Error', value: `${error.code}: ${error.message}` }]),
          ],
        },
        { type: 'text', text: task.requestExcerpt, format: 'plain' },
      ],
    }
    return { accepted: true, requestId, commandResult: { renderIntents: [card] } }
  }

  private async stopLatest(command: GatewayCommandInvocation, renderId: string): Promise<GatewayCommandResult> {
    const tasks = await this.deps.commands.listTasks(command.conversation.id)
    const active = [...tasks]
      .sort((left, right) => right.seq - left.seq)
      .find(task => task.status === 'queued' || task.status === 'submitted' || task.status === 'running')
    if (active === undefined) {
      return {
        accepted: false,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(renderId, 'No active task in this conversation.')] },
      }
    }
    const result = await this.deps.commands.cancelTask(active.id, 'gateway /stop')
    return {
      accepted: true,
      requestId: command.requestId,
      taskId: result.task.id,
      topicId: result.task.topicId,
      commandResult: { renderIntents: [textRender(renderId, `Task cancelled: \`${result.task.id}\`.`)] },
    }
  }

  private async submit(
    command: GatewayCommandInvocation,
    renderId: string,
    requestText: string,
  ): Promise<GatewayCommandResult> {
    if (requestText.trim() === '') return this.invalid(command.requestId, renderId, '/submit <request>')
    try {
      const route = this.deps.resolveCommandRoute === undefined
        ? {}
        : await this.deps.resolveCommandRoute(command)
      const result = await this.deps.commands.submit({
        conversationKey: command.conversation.id,
        workspaceKey: route.workspaceKey?.trim() || command.workspaceKey?.trim() || 'default',
        request: requestText,
        ...(route.agentId === undefined ? {} : { agentId: route.agentId }),
        ...(command.idempotencyKey === undefined ? {} : { idempotencyKey: command.idempotencyKey }),
      })
      await this.deps.rememberCommandTask?.(command, {
        taskId: result.task.id,
        topicId: result.topic.id,
        ...(route.agentId === undefined ? {} : { agentId: route.agentId }),
      })
      return {
        accepted: true,
        requestId: command.requestId,
        taskId: result.task.id,
        topicId: result.topic.id,
        commandResult: {
          renderIntents: [textRender(renderId, `Task queued: \`${result.task.id}\` (seq ${String(result.task.seq)}).`)],
        },
      }
    } catch (error) {
      if (error instanceof TaskServiceError) {
        return this.error(command.requestId, renderId, error.code, error.message)
      }
      throw error
    }
  }

  private async cancel(requestId: string, renderId: string, taskId: string): Promise<GatewayCommandResult> {
    if (taskId === '') return this.invalid(requestId, renderId, '/cancel <task-id>')
    try {
      const result = await this.deps.commands.cancelTask(taskId, 'gateway request')
      return {
        accepted: true,
        requestId,
        taskId,
        topicId: result.task.topicId,
        commandResult: { renderIntents: [textRender(renderId, `Task cancelled: \`${taskId}\`.`)] },
      }
    } catch (error) {
      if (error instanceof TaskServiceError) return this.error(requestId, renderId, error.code, error.message)
      throw error
    }
  }

  private async agent(command: GatewayCommandInvocation, renderId: string, body: string): Promise<GatewayCommandResult> {
    if (this.deps.switchConversationAgent === undefined) {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '会话 Agent 切换尚未配置。')] } }
    }
    const trimmed = body.trim()
    if (trimmed === '') {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '用法：`/agent <agent-id>` 或 `/agent new <agent-id>`。')] } }
    }
    const newSession = trimmed === 'new' || trimmed.startsWith('new ')
    const agentId = (newSession ? trimmed.slice('new'.length) : trimmed).trim()
    if (agentId === '') {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '用法：`/agent <agent-id>` 或 `/agent new <agent-id>`。')] } }
    }
    try {
      const switched = await this.deps.switchConversationAgent(command, { agentId, newSession })
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: {
          renderIntents: [textRender(
            renderId,
            `当前会话已切换到 \`${switched.agentId}\`${switched.sessionId === undefined ? '' : `，session \`${switched.sessionId}\``}。`,
          )],
        },
      }
    } catch (error) {
      if (error instanceof TaskServiceError || error instanceof TopicManagementError) return this.error(command.requestId, renderId, error.code, error.message)
      throw error
    }
  }

  private async model(command: GatewayCommandInvocation, renderId: string, body: string): Promise<GatewayCommandResult> {
    if (body.startsWith('agent ')) {
      return await this.agentModel(command, renderId, body.slice('agent '.length).trim())
    }
    if (this.deps.resolveModelCatalog === undefined) {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '模型选择尚未配置。')] } }
    }
    const catalog = await this.deps.resolveModelCatalog(command)
    if (catalog === undefined) {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '当前连接没有可用的 Secretary Agent 模型目录。')] } }
    }
    if (body === '') {
      const current = catalog.current === undefined ? '未设置' : `${catalog.current.providerId}/${catalog.current.modelId}${catalog.current.effort === undefined ? '' : ` · effort ${catalog.current.effort}`}`
      const card: CardRenderIntent = {
        kind: 'card',
        renderId,
        sequence: 1,
        title: 'SHE model',
        blocks: [
          { type: 'fields', fields: [
            { label: 'Current', value: current },
            { label: 'Live switch', value: catalog.supportsLiveSwitch ? 'supported' : 'next session' },
          ] },
          ...(catalog.models.length === 0
            ? [{ type: 'text' as const, text: '没有可用模型。请先在 Model Access 配置 Provider Route 模型目录。', format: 'plain' as const }]
            : [{ type: 'list' as const, items: catalog.models.slice(0, 80).map(model => ({
                id: `${model.providerId}/${model.modelId}`,
                primary: `${model.providerId}/${model.modelId}${model.name === undefined ? '' : ` · ${model.name}`}`,
                ...((model.efforts ?? model.variants).length === 0
                  ? {}
                  : { secondary: `effort: ${(model.efforts ?? model.variants).join(' / ')}` }),
              })) }]),
        ],
      }
      return { accepted: true, requestId: command.requestId, commandResult: { renderIntents: [card] } }
    }
    if (body === 'effort' || body.startsWith('effort ')) {
      if (catalog.current === undefined) {
        return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '当前 session 还没有模型选择，请先使用 `/model <provider>/<model>`。')] } }
      }
      const effort = body.slice('effort'.length).trim()
      if (effort === '') {
        return { accepted: true, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, `当前模型 ${catalog.current.providerId}/${catalog.current.modelId} 的 effort：${catalog.current.effort ?? 'default'}`)] } }
      }
      const next: AgentModelRef = {
        ...catalog.current,
        ...(effort === 'default' ? {} : { effort }),
      }
      if (effort === 'default') delete (next as { effort?: string }).effort
      const selected = await this.deps.selectModel?.(command, next)
      if (selected === undefined) return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '模型切换失败。')] } }
      return { accepted: true, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, `${selected.live ? '当前 session 已切换' : '已保存为下一 session 默认值'}：${next.providerId}/${next.modelId} · effort ${next.effort ?? 'default'}。`)] } }
    }
    const separator = body.indexOf('/')
    if (separator <= 0 || separator === body.length - 1) {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '用法：`/model` 或 `/model <provider>/<model>` 或 `/model effort <level>`。')] } }
    }
    const providerId = body.slice(0, separator).trim()
    const modelId = body.slice(separator + 1).trim()
    const option = catalog.models.find(model => model.providerId === providerId && model.modelId === modelId)
    if (option === undefined) {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, `模型不可用或未在 SHE Provider Route 中启用：${providerId}/${modelId}`)] } }
    }
    const model: AgentModelRef = {
      ...(option.routeId === undefined ? {} : { routeId: option.routeId }),
      providerId: option.providerId,
      modelId: option.modelId,
    }
    const selected = await this.deps.selectModel?.(command, model)
    if (selected === undefined) return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '模型切换失败。')] } }
    return { accepted: true, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, `${selected.live ? '模型已切换' : '已保存为下一 session 默认模型'}：${model.providerId}/${model.modelId}。`)] } }
  }

  private async agentModel(command: GatewayCommandInvocation, renderId: string, body: string): Promise<GatewayCommandResult> {
    if (this.deps.resolveAgentModelCatalog === undefined) {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '跨 Agent 模型控制尚未配置。')] } }
    }
    const match = /^(\S+)(?:\s+(\S+\/\S+))?$/.exec(body)
    if (match === null) {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, '用法：`/model agent <agent-id>` 或 `/model agent <agent-id> <provider>/<model>`。')] } }
    }
    const agentId = match[1]!
    const catalog = await this.deps.resolveAgentModelCatalog(command, agentId)
    if (catalog === undefined) {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, `Agent 模型目录不可用：${agentId}`)] } }
    }
    if (match[2] === undefined) {
      const card: CardRenderIntent = {
        kind: 'card',
        renderId,
        sequence: 1,
        title: `Agent model · ${agentId}`,
        blocks: [
          { type: 'fields', fields: [
            { label: 'Current', value: catalog.current === undefined ? 'runtime default' : `${catalog.current.providerId}/${catalog.current.modelId}` },
            { label: 'Models', value: String(catalog.models.length) },
          ] },
          { type: 'list', items: catalog.models.slice(0, 80).map(model => ({
            id: `${model.providerId}/${model.modelId}`,
            primary: `${model.providerId}/${model.modelId}${model.name === undefined ? '' : ` · ${model.name}`}`,
          })) },
        ],
      }
      return { accepted: true, requestId: command.requestId, commandResult: { renderIntents: [card] } }
    }
    const separator = match[2].indexOf('/')
    const providerId = match[2].slice(0, separator).trim()
    const modelId = match[2].slice(separator + 1).trim()
    const option = catalog.models.find(model => model.providerId === providerId && model.modelId === modelId)
    if (option === undefined) {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, `模型不可用或未启用：${providerId}/${modelId}`)] } }
    }
    const selected = this.deps.selectAgentModel === undefined
      ? undefined
      : await this.deps.selectAgentModel(command, agentId, {
          ...(option.routeId === undefined ? {} : { routeId: option.routeId }),
          providerId: option.providerId,
          modelId: option.modelId,
        })
    if (selected === undefined) {
      return { accepted: false, requestId: command.requestId, commandResult: { renderIntents: [textRender(renderId, 'Agent 模型切换失败或当前用户无权限。')] } }
    }
    return {
      accepted: true,
      requestId: command.requestId,
      commandResult: { renderIntents: [textRender(renderId, `Agent ${agentId} 默认模型已设置为 ${providerId}/${modelId}；新 session 生效。`)] },
    }
  }

  private backupActor(command: GatewayCommandInvocation): { readonly kind: 'user' | 'agent'; readonly id: string; readonly channel: 'feishu' | 'dingtalk' | 'api' | 'pwa' | 'cli' | 'agent' } {
    return {
      kind: command.actor.kind === 'agent' ? 'agent' : 'user',
      id: command.actor.id,
      channel: 'api',
    }
  }

  private async backup(command: GatewayCommandInvocation, renderId: string, args: string): Promise<GatewayCommandResult> {
    if (this.deps.groupBackup === undefined) return this.notFound(command.requestId, renderId, 'group backup')
    const parts = args.trim().split(/\s+/).filter(part => part !== '')
    if (parts.length === 0 || parts[0] === 'help') {
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(renderId, 'Usage: /backup preview <groupId> | run <groupId> <previewId> <scopeDigest> | status <groupId> <jobId> | list <groupId>')] },
      }
    }
    if (parts[0] === 'preview' && parts[1] !== undefined) {
      const preview = await this.deps.groupBackup.preview(parts[1], this.backupActor(command))
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(renderId, `Backup preview ${preview.previewId}\nSources: ${String(preview.sources.length)}\nScope digest: \`${preview.scopeDigest}\`\n\nRun: /backup run ${parts[1]} ${preview.previewId} ${preview.scopeDigest}`)] },
      }
    }
    if (parts[0] === 'run' && parts[1] !== undefined && parts[2] !== undefined && parts[3] !== undefined) {
      const job = await this.deps.groupBackup.start(parts[1], { previewId: parts[2], scopeDigest: parts[3] }, this.backupActor(command))
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(renderId, `Backup job started: \`${job.id}\`\nState: ${job.state}`)] },
      }
    }
    if (parts[0] === 'status' && parts[1] !== undefined && parts[2] !== undefined) {
      const job = await this.deps.groupBackup.get(parts[1], parts[2])
      if (job === undefined) return this.notFound(command.requestId, renderId, parts[2])
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(renderId, `Backup job \`${job.id}\`\nState: ${job.state}\nFiles: ${String(job.progress.filesDone)} / ${String(job.progress.filesTotal)}${job.error === undefined ? '' : `\nError: ${job.error}`}`)] },
      }
    }
    if (parts[0] === 'list' && parts[1] !== undefined) {
      const jobs = await this.deps.groupBackup.list(parts[1])
      return {
        accepted: true,
        requestId: command.requestId,
        commandResult: { renderIntents: [textRender(renderId, jobs.length === 0 ? 'No backup jobs.' : jobs.map(job => `${job.id} · ${job.state} · ${job.snapshotId ?? 'no snapshot'}`).join('\n'))] },
      }
    }
    return this.invalid(command.requestId, renderId, '/backup preview <groupId> | run <groupId> <previewId> <scopeDigest> | status <groupId> <jobId> | list <groupId>')
  }

  private invalid(requestId: string, renderId: string, usage: string): GatewayCommandResult {
    return {
      accepted: false,
      requestId,
      commandResult: { renderIntents: [textRender(renderId, `Usage: \`${usage}\``)] },
    }
  }

  private notFound(requestId: string, renderId: string, taskId: string): GatewayCommandResult {
    return {
      accepted: false,
      requestId,
      commandResult: { renderIntents: [textRender(renderId, `Task not found: \`${taskId}\``)] },
    }
  }

  private error(requestId: string, renderId: string, code: string, message: string): GatewayCommandResult {
    return {
      accepted: false,
      requestId,
      commandResult: { renderIntents: [textRender(renderId, `SHE error (${code}): ${message}`)] },
    }
  }
}
