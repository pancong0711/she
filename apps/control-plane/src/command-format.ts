/** Pure command parsing, help rendering and task projection helpers. */

import { sheError, type GatewayTaskSnapshot, type RenderIntent, type SheError } from '@she/protocol'
import type { Task } from '@she/core'

export function textRender(renderId: string, text: string, format: 'plain' | 'markdown' = 'markdown'): RenderIntent {
  return { kind: 'text', renderId, sequence: 1, format, text }
}

interface HelpCommand {
  readonly usage: string
  readonly description: string
}

interface HelpSection {
  readonly id: string
  readonly title: string
  readonly summary: string
  /** Top-level command names shown by `/help` without expanding subcommands. */
  readonly topLevelCommands: readonly string[]
  readonly commands: readonly HelpCommand[]
}

/**
 * Help is intentionally hierarchical: `/help` lists category names only and
 * `/help <category>` expands one category. Each expanded command stays in its
 * own card text block so text-only connector fallbacks (for example DingTalk)
 * cannot collapse a command list into one unreadable line.
 */
export const HELP_SECTIONS: readonly HelpSection[] = [
  {
    id: 'tasks',
    title: 'Tasks',
    summary: '提交、查看、取消任务',
    topLevelCommands: ['/submit', '/list', '/status', '/cancel', '/stop'],
    commands: [
      { usage: '/submit <request>', description: '提交任务到当前会话队列' },
      { usage: '/list', description: '列出当前会话的任务' },
      { usage: '/status <task-id>', description: '查看任务状态' },
      { usage: '/cancel [task-id]', description: '取消指定任务；不带参数时取消当前会话最近活跃任务（等同 /stop）' },
      { usage: '/stop [task-id]', description: '取消当前会话最近活跃任务；可选指定 task-id 精确取消' },
    ],
  },
  {
    id: 'agents',
    title: 'Agents',
    summary: '查看 TeamGroup Agent 与切换会话入口',
    topLevelCommands: ['/agent'],
    commands: [
      { usage: '/agent', description: '列出当前 TeamGroup 的 Agent（含 alias 与模型）' },
      { usage: '/agent new <agent-id|alias>', description: '高级：切换入口 Agent 并创建新的 AgentSession' },
      { usage: '/agent alias', description: '列出 Agent ID 与 owner 设置的短别名' },
      { usage: '/agent alias <agent-id|alias> <new-alias>', description: '设置或修改 Agent 别名（仅 owner）' },
      { usage: '/agent alias remove <agent-id|alias>', description: '删除 Agent 别名（仅 owner）' },
    ],
  },
  {
    id: 'mailbox',
    title: 'Mailbox',
    summary: '查看当前入口 Agent 的收发件箱与单条消息',
    topLevelCommands: ['/mailbox'],
    commands: [
      { usage: '/mailbox [inbox|sent|all] [limit]', description: '查看当前入口 Agent 的信箱（默认收件箱，最近 10 条）' },
      { usage: '/mailbox show <message-id>', description: '查看单条 mailbox 消息详情' },
    ],
  },
  {
    id: 'models',
    title: 'Models',
    summary: '查看与切换当前 Agent 或其他 Agent 的模型',
    topLevelCommands: ['/model'],
    commands: [
      { usage: '/model', description: '查看当前 Agent 的模型与可用模型（按该 Agent 的 Provider Route）' },
      { usage: '/model <provider/model>', description: '切换当前 Agent/session 的模型' },
      { usage: '/model <agent-id|alias>', description: '查看指定 Team Agent 的当前模型与可用模型（owner）' },
      { usage: '/model <agent-id|alias> <provider/model>', description: '设置指定 Team Agent 的默认模型（owner；新 session 生效）' },
      { usage: '/model list', description: '列出 TeamGroup Agent 及其当前模型' },
      { usage: '/model select', description: '交互式选择 Team Agent 和默认模型（支持交互卡片/表单的通道，如飞书）' },
      { usage: '/model effort <level>', description: '设置当前模型的 reasoning effort' },
    ],
  },
  {
    id: 'sessions',
    title: 'Sessions',
    summary: '管理当前 Agent 的 AgentSession',
    topLevelCommands: ['/session', '/compact'],
    commands: [
      { usage: '/session', description: '列出当前会话与 Agent 的 sessions' },
      { usage: '/session new', description: '创建新的 session 并设为 active（群共享模式下全群共享新会话）' },
      { usage: '/session use <session-id>', description: '选择已有 session' },
      { usage: '/session resume <session-id>', description: '恢复已关闭的 session 并设为 active' },
      { usage: '/compact [N] [问题]', description: '压缩上下文：旧历史总结为摘要文件（.she/compact/）并开启新会话；N=最近 N 轮原文随行；问题=新会话首问' },
    ],
  },
  {
    id: 'tags',
    title: 'Topic tags',
    summary: '查看或设置当前会话的可选 Topic 归类标签',
    topLevelCommands: ['/tag'],
    commands: [
      { usage: '/tag', description: '查看当前会话的 Topic 标签（仅归类，不改变执行/权限）' },
      { usage: '/tag <topic-id|标题>', description: '将当前会话标记到指定 Topic 标签（`/tag use` 的兼容写法）' },
      { usage: '/tag use <topic-id|标题>', description: '按 Topic ID 或精确标题选择当前会话的 Topic 标签' },
      { usage: '/tag set <topic-id>', description: '按 Topic ID 设置当前会话的 Topic 标签' },
      { usage: '/tag clear', description: '清除当前会话的 Topic 标签（写 NULL，不改变 Workspace/Agent/Session）' },
      { usage: '/tag list [关键字]', description: '列出或按标题/ID/tags 过滤可选 Topic 标签，并显示 topic.tags' },
      { usage: '/tag new <标题> [--tags a,b]', description: '新建 Topic 并绑定到当前会话（owner）' },
      { usage: '/tag rename <topic-id|current> <新标题>', description: '修改 Topic 标题（owner）' },
      { usage: '/tag archive <topic-id|current>', description: '归档 Topic（owner）' },
      { usage: '/tag restore <topic-id|current>', description: '恢复已归档 Topic（owner）' },
    ],
  },
  {
    id: 'modes',
    title: 'Agent mode',
    summary: '查看或设置 dsh 的 standard / minimal 模式',
    topLevelCommands: ['/mode'],
    commands: [
      { usage: '/mode', description: '查看当前 session 模式与新 session 默认值' },
      { usage: '/mode standard|minimal|default', description: '设置 Connector 对新 session 的默认 dsh 模式（owner）' },
    ],
  },
  {
    id: 'routing',
    title: 'Owner routing',
    summary: '切换 owner 会话的入口 Agent',
    topLevelCommands: ['/connect'],
    commands: [
      { usage: '/connect', description: '列出 owner 可路由到的入口 Agent' },
      { usage: '/connect <agent-id|alias>', description: '选择本会话的入口 Agent；不改变 Team Coordinator' },
    ],
  },
  {
    id: 'updates',
    title: 'System updates',
    summary: '检查并更新 SHE App Shell 与 Core',
    topLevelCommands: ['/update'],
    commands: [
      { usage: '/update [stable|dev]', description: '按所选 release channel 检查并应用 App Shell + Core 更新（owner/本机）' },
      { usage: '/update status [stable|dev]', description: '比较本机版本与所选通道线上最新版，并显示最近更新任务' },
      { usage: '/update core [stable|dev]', description: '只更新 SHE Core' },
      { usage: '/update app [stable|dev]', description: '只更新 SHE App Shell' },
    ],
  },
  {
    id: 'approvals',
    title: 'Approvals',
    summary: '审批列表与文字审批兜底（无卡片渠道）',
    topLevelCommands: ['/approvals', '/approve', '/reject'],
    commands: [
      { usage: '/approvals', description: '列出待处理审批及其路由原因、Grant 和任务' },
      { usage: '/approve <approval-id>', description: '批准一条 Owner 权限/执行审批（owner）' },
      { usage: '/reject <approval-id>', description: '拒绝一条 Owner 权限/执行审批（owner）' },
      { usage: 'ApprovalGrant', description: 'Coordinator 代批 Worker 工具权限的授权；TeamLeadGrant 与 TaskExecutionGrant 不能替代' },
    ],
  },
  {
    id: 'backup',
    title: 'Team backup',
    summary: '群组工作区备份',
    topLevelCommands: ['/backup'],
    commands: [
      { usage: '/backup preview <groupId>', description: '预览群组 workspace 备份范围' },
      { usage: '/backup run <groupId> <previewId> <scopeDigest>', description: '启动群组 workspace 备份' },
      { usage: '/backup status <groupId> <jobId>', description: '查看备份任务状态' },
      { usage: '/backup list <groupId>', description: '列出群组备份任务' },
    ],
  },
  {
    id: 'general',
    title: 'General',
    summary: '帮助与通用入口',
    topLevelCommands: ['/help'],
    commands: [
      { usage: '/help [<分类>]', description: '查看分类总览；指定分类时显示该分类的命令' },
    ],
  },
]

/**
 * Parse the command body from direct SHE syntax (`/list`). The legacy
 * `/she list` alias is still accepted for backwards compatibility, but
 * standalone connectors forward any leading-slash message verbatim.
 */
export function parseSheCommand(rawCommand: string): string | undefined {
  const raw = rawCommand.trim()
  if (!raw.startsWith('/')) return undefined
  const body = raw.slice(1).trim()
  if (body === 'she') return ''
  if (body.startsWith('she ')) return body.slice(4).trim()
  return body
}

export function taskErrorOf(task: Task): SheError | undefined {
  if (task.error === null) return undefined
  return sheError('internal', task.error.message, {
    retryable: task.error.retryable,
    details: { domainCode: task.error.code },
  })
}

export function taskSnapshotOf(task: Task): GatewayTaskSnapshot {
  const error = taskErrorOf(task)
  return {
    taskId: task.id,
    ...(task.title === undefined ? {} : { title: task.title }),
    ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
    ...(task.workspaceId === undefined ? {} : { workspaceId: task.workspaceId }),
    ...(task.workspaceWriteIntent === undefined ? {} : { workspaceWriteIntent: task.workspaceWriteIntent }),
    seq: task.seq,
    status: task.status,
    priority: task.priority,
    risk: task.risk,
    excerpt: task.requestExcerpt,
    ...(task.attachments.length === 0 ? {} : { attachments: task.attachments }),
    ...(task.agentSessionId === null ? {} : { agentSessionId: task.agentSessionId }),
    ...(task.agentId === undefined ? {} : { agentId: task.agentId }),
    ...(task.resultPath === undefined ? {} : { resultPath: task.resultPath }),
    ...(task.sandboxName === null ? {} : { sandboxName: task.sandboxName }),
    ...(task.scheduleId === undefined ? {} : { scheduleId: task.scheduleId }),
    ...(task.parentTaskId === undefined ? {} : { parentTaskId: task.parentTaskId }),
    ...(task.rootTaskId === undefined ? {} : { rootTaskId: task.rootTaskId }),
    ...(task.coordinatorAgentId === undefined ? {} : { coordinatorAgentId: task.coordinatorAgentId }),
    ...(task.targetGroupId === undefined ? {} : { targetGroupId: task.targetGroupId }),
    ...(task.teamGroupId === undefined ? {} : { teamGroupId: task.teamGroupId }),
    ...(task.delegationDepth === undefined ? {} : { delegationDepth: task.delegationDepth }),
    ...(task.laneKey === undefined ? {} : { laneKey: task.laneKey }),
    ...(task.sessionMode === undefined ? {} : { sessionMode: task.sessionMode }),
    ...(error === undefined ? {} : { error }),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    ...(task.startedAt === null ? {} : { startedAt: task.startedAt }),
    ...(task.finishedAt === null ? {} : { finishedAt: task.finishedAt }),
  }
}

export function taskLabel(task: Task): string {
  const title = task.title?.trim() || '未命名任务'
  return `#${String(task.seq)} · ${title} · task ${task.id} · ${task.status}`
}

/**
 * Normalize a single user-supplied task reference. Accepts surrounding
 * whitespace, backticks, angle brackets, and a leading `#`; rejects multiple
 * whitespace-separated tokens so copy/paste accidents fail with Usage instead
 * of a misleading not-found.
 */
export function parseSingleTaskReference(raw: string): string | undefined {
  let value = raw.trim()
  if (value === '' || /\s/.test(value)) return undefined
  if (value.startsWith('`') && value.endsWith('`') && value.length >= 2) value = value.slice(1, -1).trim()
  if (value.startsWith('<') && value.endsWith('>') && value.length >= 2) value = value.slice(1, -1).trim()
  if (value.startsWith('#')) value = value.slice(1).trim()
  if (value === '' || /\s/.test(value)) return undefined
  return value
}
