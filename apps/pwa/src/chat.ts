/** Pure helpers for displaying task reports and gateway render events in the PWA chat. */

import {
  buildTaskTerminalEnvelope,
  type AgentInstanceView,
  type RenderIntent,
  type TaskTerminalEnvelope,
  type TaskTerminalStatus,
} from '@she/protocol'

/**
 * Remove the deterministic SHE report header so the chat shows the agent's
 * answer rather than file metadata. Unknown/empty reports are returned as-is
 * after trimming.
 */
export function extractAgentReportText(markdown: string): string {
  const normalized = String(markdown ?? '').replace(/\r\n/g, '\n')
  const header = /^# SHE task report\n\n(?:- [^\n]*\n)+\n?/
  return normalized.replace(header, '').trim()
}

export interface TaskTerminalEventFields {
  readonly taskId: string
  readonly title?: string
  readonly seq?: number
  readonly parentTaskId?: string
  readonly rootTaskId?: string
  readonly sourceAgentId?: string
  readonly sourceAgentRole?: 'coordinator' | 'worker'
  readonly resultPath?: string
  readonly summary?: string
  readonly terminalEnvelope?: TaskTerminalEnvelope
}

/**
 * Resolve the host terminal envelope for a gateway task event. Newer hosts
 * send `terminalEnvelope`; older/synthetic events fall back to the same
 * canonical formatter so PWA and connectors stay byte-identical.
 */
export function terminalEnvelopeForTaskEvent(
  event: TaskTerminalEventFields,
  status: TaskTerminalStatus,
): TaskTerminalEnvelope {
  if (event.terminalEnvelope !== undefined) return event.terminalEnvelope
  return buildTaskTerminalEnvelope({
    taskId: event.taskId,
    status,
    ...(event.title === undefined ? {} : { title: event.title }),
    ...(event.seq === undefined ? {} : { seq: event.seq }),
    ...(event.parentTaskId === undefined ? {} : { parentTaskId: event.parentTaskId }),
    ...(event.rootTaskId === undefined ? {} : { rootTaskId: event.rootTaskId }),
    ...(event.sourceAgentId === undefined ? {} : { sourceAgentId: event.sourceAgentId }),
    ...(event.sourceAgentRole === undefined ? {} : { sourceAgentRole: event.sourceAgentRole }),
    ...(event.resultPath === undefined ? {} : { resultPath: event.resultPath }),
    ...(event.summary === undefined ? {} : { summary: event.summary }),
  })
}

/** Flatten gateway render intents into the incremental text shown in chat. */
export function renderIntentText(intents: readonly RenderIntent[] | undefined): string {
  if (intents === undefined || intents.length === 0) return ''
  return intents.map(intent => {
    if (intent.kind === 'text') return intent.text
    if (intent.kind === 'progress') return intent.label ?? intent.stage
    if (intent.kind === 'status') return intent.label
    if (intent.kind === 'card') return intent.title ?? 'SHE card'
    if (intent.kind === 'approval') return intent.title
    if (intent.kind === 'form') return intent.title
    if (intent.kind === 'file') return `file: ${intent.artifact.fileName}`
    return ''
  }).filter(Boolean).join('\n')
}


/** Prefer the latest non-closed session; fall back to the latest session of any state. */
export function pickPreferredAgentSession<T extends { readonly state: string; readonly updatedAt: number }>(
  sessions: readonly T[],
): T | undefined {
  const sorted = [...sessions].sort((left, right) => right.updatedAt - left.updatedAt)
  return sorted.find(session => session.state !== 'closed') ?? sorted[0]
}

export interface TaskFailureGuidance {
  readonly detail: string
  readonly actionLabel: string
}

export interface TaskFailureGuidanceAgent {
  readonly id: string
  readonly displayName: string
  readonly runtime: AgentInstanceView['runtime']
  readonly kind?: string
  readonly classification?: {
    readonly authMode?: NonNullable<AgentInstanceView['classification']>['authMode']
    readonly requiresUserLogin?: boolean
  }
}

/**
 * Build failure guidance for the active Agent instead of assuming the legacy
 * host OpenCode runtime. Host OpenCode keeps its settings/credential hint;
 * managed sandbox Agents point at model-proxy Route/protocol configuration,
 * and sandbox-native Agents point at their in-sandbox login/API key state.
 */
export function taskFailureGuidance(agent: TaskFailureGuidanceAgent | undefined): TaskFailureGuidance {
  if (agent === undefined) {
    return {
      detail: '请到 Agents 查看当前 Agent 的 health 和 last error；认证失败请检查该 Agent 的模型路由、凭据与运行时配置。',
      actionLabel: '打开 Agents 查看 Agent 状态',
    }
  }
  const label = agent.displayName.trim() || agent.id
  if (agent.runtime === 'host' && (agent.kind === 'opencode' || agent.id === 'host:opencode-default')) {
    return {
      detail: '请到 Agents 查看 OpenCode health 和 last error；认证失败通常说明 Settings 中的 URL 或凭据文件与正在运行的 OpenCode 服务不一致。',
      actionLabel: '打开 Agents 查看 OpenCode 状态',
    }
  }
  if (agent.runtime === 'sandbox') {
    if (agent.classification?.authMode === 'host-model-proxy') {
      return {
        detail: `请到 Agents 查看 ${label} 的 health 和 last error；认证失败通常说明所选 Model Access Route、模型协议或 sandbox model-proxy 凭据配置与上游不一致。`,
        actionLabel: `打开 Agents 查看 ${label} 状态`,
      }
    }
    if (agent.classification?.authMode === 'sandbox-native-account' || agent.classification?.requiresUserLogin === true) {
      return {
        detail: `请到 Agents 查看 ${label} 的 health 和 last error；认证失败通常说明 sandbox 内登录态或 API Key 尚未初始化、已过期，或与所选模型不一致。`,
        actionLabel: `打开 Agents 查看 ${label} 状态`,
      }
    }
    return {
      detail: `请到 Agents 查看 ${label} 的 health 和 last error；认证失败请检查该 Agent 的模型路由、sandbox 配置与上游凭据。`,
      actionLabel: `打开 Agents 查看 ${label} 状态`,
    }
  }
  return {
    detail: `请到 Agents 查看 ${label} 的 health 和 last error；认证失败请检查对应服务的 URL、凭据与模型路由配置。`,
    actionLabel: `打开 Agents 查看 ${label} 状态`,
  }
}
