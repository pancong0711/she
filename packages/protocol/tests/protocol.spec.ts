import { describe, expect, it } from 'vitest'
import {
  AGENT_PROTOCOL_VERSION,
  CHANNEL_CAPABILITIES_V1,
  GATEWAY_TASK_PROGRESS_STAGES_V1,
  GATEWAY_V1_FIXTURES,
  GATEWAY_PROTOCOL_VERSION,
  type CardRenderIntent,
  type GatewayCommandResult,
  SANDBOX_PROTOCOL_VERSION,
  err,
  hasCapability,
  makeCapabilitySet,
  missingCapabilities,
  ok,
  sheError,
  isAgentCoordinatorCapable,
  buildTaskTerminalEnvelope,
  taskTerminalMessageText,
} from '@she/protocol'

describe('protocol common primitives', () => {
  it('exposes protocol v1 identifiers', () => {
    expect(GATEWAY_PROTOCOL_VERSION).toBe('gateway.v1')
    expect(AGENT_PROTOCOL_VERSION).toBe('agent.v1')
    expect(SANDBOX_PROTOCOL_VERSION).toBe('sandbox.v1')
  })

  it('normalizes and queries capability sets', () => {
    const capabilities = makeCapabilitySet(['file.outbound', 'text.outbound', 'text.outbound'])
    expect(capabilities.values).toEqual(['file.outbound', 'text.outbound'])
    expect(hasCapability(capabilities, 'text.outbound')).toBe(true)
    expect(hasCapability(capabilities, 'card.outbound')).toBe(false)
    expect(missingCapabilities(['card.outbound', 'text.outbound'], capabilities)).toEqual(['card.outbound'])
  })

  it('locks the canonical gateway.v1 channel capability names', () => {
    expect(CHANNEL_CAPABILITIES_V1).toEqual([
      'text.inbound',
      'text.outbound',
      'markdown.outbound',
      'stream.outbound',
      'card.outbound',
      'form.outbound',
      'selector.outbound',
      'approval.interactive',
      'file.inbound',
      'file.outbound',
      'thread.reply',
      'mention',
      'reaction',
    ])
  })

  it('represents semantic cards and immediate command output', () => {
    const card: CardRenderIntent = {
      kind: 'card',
      renderId: 'render-1',
      sequence: 1,
      title: 'SHE status',
      blocks: [
        { type: 'text', text: 'control plane is healthy', format: 'markdown' },
        { type: 'fields', fields: [{ label: 'Tasks', value: '3 queued' }] },
      ],
      actions: [{ id: 'refresh', label: 'Refresh' }],
    }
    const result: GatewayCommandResult = {
      accepted: true,
      requestId: 'req-1',
      commandResult: { renderIntents: [card] },
    }
    expect(result.commandResult?.renderIntents[0]?.kind).toBe('card')
  })

  it('exposes stable gateway.v1 golden fixtures', () => {
    expect(GATEWAY_V1_FIXTURES.protocolVersion).toBe('gateway.v1')
    expect(GATEWAY_V1_FIXTURES.channelCapabilities).toHaveLength(13)
    expect(GATEWAY_V1_FIXTURES.commandResult.commandResult?.renderIntents).toHaveLength(2)
    expect(GATEWAY_V1_FIXTURES.messageRequest.message.kind).toBe('message')
    expect(GATEWAY_V1_FIXTURES.messageResult.taskId).toBe('task-fixture-1')
    expect(GATEWAY_V1_FIXTURES.serverEvent.type).toBe('task')
    expect(GATEWAY_V1_FIXTURES.snapshot.cursor).toBe('evt:1')
  })

  it('locks task event fixtures and additive folding fields', () => {
    expect(GATEWAY_TASK_PROGRESS_STAGES_V1).toEqual(['queued', 'dispatching', 'submitted', 'running'])
    expect(GATEWAY_V1_FIXTURES.taskProgressStages).toEqual(GATEWAY_TASK_PROGRESS_STAGES_V1)
    expect(GATEWAY_V1_FIXTURES.taskEvents.map(event => event.type)).toEqual([
      'task.accepted',
      'task.progress',
      'agent.delta',
      'tool.call',
      'user.message',
      'interaction.requested',
      'approval.requested',
      'approval.resolved',
      'artifact.created',
      'task.completed',
      'task.failed',
    ])
    expect(GATEWAY_V1_FIXTURES.artifactEvent).toMatchObject({
      type: 'artifact.created',
      topicId: 'topic-fixture-1',
      artifact: { kind: 'report', final: true, caption: 'Final task report' },
    })
    expect(GATEWAY_V1_FIXTURES.failedEvent).toMatchObject({
      type: 'task.failed',
      outcome: 'cancelled',
      terminal: true,
    })
  })

  it('fails closed when coordinator capability has neither a profile nor an explicit legacy role', () => {
    expect(isAgentCoordinatorCapable({})).toBe(false)
    expect(isAgentCoordinatorCapable({ agentRole: 'worker' })).toBe(false)
    expect(isAgentCoordinatorCapable({ agentRole: 'secretary' })).toBe(true)
    expect(isAgentCoordinatorCapable({
      capabilityProfile: {
        canExecute: true,
        canBeEntry: true,
        canCoordinate: false,
        teamTools: 'readonly',
        teamToolsPolicy: 'worker',
        source: 'probe',
      },
    })).toBe(false)
    expect(isAgentCoordinatorCapable({
      capabilityProfile: {
        canExecute: true,
        canBeEntry: true,
        canCoordinate: true,
        teamTools: 'full',
        teamToolsPolicy: 'coordinator',
        source: 'probe',
      },
    })).toBe(true)
  })

  it('builds one canonical, idempotent task terminal headline for every status', () => {
    const completed = buildTaskTerminalEnvelope({
      taskId: 'task-child-1',
      title: '迁移脚本',
      seq: 7,
      status: 'succeeded',
      parentTaskId: 'task-root-1',
      sourceAgentId: 'worker-1',
      sourceAgentRole: 'worker',
    })
    expect(completed.headline).toBe('任务已完成 · 任务编号 #7 · task task-child-1 · 迁移脚本')
    expect(completed).toMatchObject({
      status: 'succeeded',
      statusLabel: '任务已完成',
      parentTaskId: 'task-root-1',
      sourceAgentRole: 'worker',
    })
    expect(buildTaskTerminalEnvelope({
      taskId: 'task-2', status: 'failed', title: '   ', seq: 2,
    }).headline).toBe('任务失败 · 任务编号 #2 · task task-2 · 未命名任务')
    expect(buildTaskTerminalEnvelope({ taskId: 'task-3', status: 'cancelled', title: '取消测试' }).headline)
      .toBe('任务已取消 · 任务编号 #? · task task-3 · 取消测试')
    expect(buildTaskTerminalEnvelope({ taskId: 'task-4', status: 'interrupted', title: '中断测试', seq: 4 }).headline)
      .toBe('任务已中断 · 任务编号 #4 · task task-4 · 中断测试')
    expect(buildTaskTerminalEnvelope({ taskId: 'task-5', status: 'needs_attention', title: '补充信息', seq: 5 }).headline)
      .toBe('任务等待补充信息 · 任务编号 #5 · task task-5 · 补充信息')

    const body = '最终答复原文\n第二行'
    const prefixed = taskTerminalMessageText(completed, body)
    expect(prefixed).toBe(`${completed.headline}\n${body}`)
    expect(taskTerminalMessageText(completed, prefixed)).toBe(prefixed)
    expect(taskTerminalMessageText(completed)).toBe(completed.headline)
  })

  it('builds stable result and error values', () => {
    const failure = sheError('unavailable', 'control plane unavailable', {
      retryable: true,
      details: { socket: '/run/she.sock' },
    })
    expect(failure).toEqual({
      code: 'unavailable',
      message: 'control plane unavailable',
      retryable: true,
      details: { socket: '/run/she.sock' },
    })
    expect(ok(1)).toEqual({ ok: true, value: 1 })
    expect(err(failure)).toEqual({ ok: false, error: failure })
  })
})
