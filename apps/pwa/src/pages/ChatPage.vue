<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type {
  AgentDiagnosticsView,
  AgentInstanceView,
  AgentSessionView,
  AnyApprovalView,
  ArtifactListItem,
  GatewayApprovalEvent,
  GatewayHealth,
  GatewayServerEvent,
  SessionMessageView,
  TopicConcurrencyPolicyView,
} from '../api'
import {
  artifactDownloadUrl,
  clearSessionHistory,
  clearTopicHistory,
  loadAgentDiagnostics,
  loadAgentRegistry,
  loadAgentSessions,
  loadArtifactText,
  loadSessionTranscript,
  loadTaskArtifacts,
  loadTopic,
  replySessionInteraction,
  resolveApproval,
  submitTaskToTarget,
  updateTopic,
  subscribeGatewayEvents,
} from '../api'
import { extractAgentReportText, pickPreferredAgentSession, renderIntentText } from '../chat'
import { formatBytes, relativeTime } from '../format'
import PermissionApprovalCard from '../components/PermissionApprovalCard.vue'
import AgentModelSelector from '../components/AgentModelSelector.vue'

const props = defineProps<{
  readonly health: GatewayHealth | null
  readonly initialAgentId?: string
  readonly initialTopicId?: string
  readonly initialSessionId?: string
  readonly initialPrompt?: string
}>()

const emit = defineEmits<{
  openSetup: []
  openAgents: []
  openApprovals: []
  topicChanged: [topicId: string]
  sessionChanged: [sessionId: string | undefined]
}>()

interface ChatMessage {
  readonly id: string
  readonly role: 'user' | 'assistant' | 'system' | 'tool' | 'interaction' | 'approval'
  text: string
  readonly at: number
  taskId?: string
  status?: 'running' | 'completed' | 'failed' | 'interrupted'
  interaction?: {
    readonly interactionId: string
    readonly title: string
    readonly body?: string
    readonly fields: readonly import('../api').AgentInteractionField[]
    resolved?: boolean
  }
  answers?: Record<string, string>
  replyBusy?: boolean
  approval?: AnyApprovalView
  approvalBusy?: boolean
}

const agentRegistry = ref<readonly AgentInstanceView[]>([])
const agentRegistryError = ref('')
const selectedAgentId = ref('')
const activeTopicId = ref(props.initialTopicId ?? '')
const sessions = ref<readonly AgentSessionView[]>([])
const selectedSessionId = ref('')
const sessionMode = ref<'new' | 'reuse' | 'resume'>('new')
const sessionsLoading = ref(false)
const registryLoading = ref(false)

const messages = ref<ChatMessage[]>([])
const input = ref('')
const sending = ref(false)
const error = ref('')
const taskId = ref<string | null>(null)
const artifacts = ref<readonly ArtifactListItem[]>([])
const streamMessageId = ref<string | null>(null)
const finalizedTaskId = ref<string | null>(null)
const finalizingTaskId = ref<string | null>(null)
const textDeltaTaskIds = new Set<string>()
const lastFailure = ref<{ taskId: string; message: string } | null>(null)
const seenEvents = new Set<string>()
const activeTopicTitle = ref('')
const activeTopicPolicy = ref<TopicConcurrencyPolicyView>('per-session')
const transcriptLoading = ref(false)
const unreadBySession = ref<Record<string, number>>({})
const taskSessionIds = new Map<string, string>()
const streamMessageByTask = new Map<string, string>()
const messagesEl = ref<HTMLElement | null>(null)
const stickToBottom = ref(true)
const showJumpToLatest = ref(false)
let autoSelectSession = true

const diagnostics = ref<AgentDiagnosticsView | null>(null)
const diagnosticsLoading = ref(false)
const diagnosticsError = ref('')
let eventAbortController: AbortController | undefined
let lastAppliedPrompt = ''

const selectedAgent = computed(() => agentRegistry.value.find(agent => agent.id === selectedAgentId.value))
const selectedSession = computed(() => sessions.value.find(session => session.id === selectedSessionId.value))
const configuredModel = computed(() => selectedAgent.value?.model)

function append(role: ChatMessage['role'], text: string, extra: Partial<ChatMessage> = {}): string {
  const id = crypto.randomUUID()
  messages.value.push({ id, role, text, at: Date.now(), ...extra })
  return id
}

function appendDelta(text: string, task?: string): void {
  if (text === '') return
  const key = task ?? streamMessageId.value ?? 'default'
  let id = streamMessageByTask.get(key) ?? (task === undefined ? streamMessageId.value : null)
  if (id === null) {
    id = append('assistant', text, task === undefined ? {} : { taskId: task, status: 'running' })
    streamMessageByTask.set(key, id)
    if (task === undefined) streamMessageId.value = id
    return
  }
  const message = messages.value.find(item => item.id === id)
  if (message === undefined) {
    id = append('assistant', text, task === undefined ? {} : { taskId: task, status: 'running' })
    streamMessageByTask.set(key, id)
    return
  }
  message.text += text
}

async function scrollToLatest(force = false): Promise<void> {
  await nextTick()
  const element = messagesEl.value
  if (element === null) return
  if (!force && !stickToBottom.value) return
  element.scrollTop = element.scrollHeight
  stickToBottom.value = true
  showJumpToLatest.value = false
}

function onMessagesScroll(): void {
  const element = messagesEl.value
  if (element === null) return
  const distance = element.scrollHeight - element.scrollTop - element.clientHeight
  stickToBottom.value = distance < 80
  showJumpToLatest.value = distance >= 80
}

function sessionHue(sessionId: string): number {
  let hash = 0
  for (const character of sessionId) hash = (hash * 31 + character.charCodeAt(0)) % 360
  return hash
}

function sessionStyle(sessionId: string): Record<string, string> {
  return { '--session-hue': String(sessionHue(sessionId)) }
}

function sessionLabel(session: AgentSessionView): string {
  return `${session.agentId.split(':').slice(-1)[0] ?? session.agentId} · ${session.state}`
}

function markUnread(sessionId: string): void {
  unreadBySession.value = { ...unreadBySession.value, [sessionId]: (unreadBySession.value[sessionId] ?? 0) + 1 }
}

function clearUnread(sessionId: string): void {
  if (unreadBySession.value[sessionId] === undefined) return
  const next = { ...unreadBySession.value }
  delete next[sessionId]
  unreadBySession.value = next
}

async function refreshRegistry(selectAgentId?: string): Promise<void> {
  registryLoading.value = true
  try {
    const registry = await loadAgentRegistry()
    agentRegistry.value = registry
    agentRegistryError.value = ''
    const wanted = selectAgentId ?? selectedAgentId.value
    const next = registry.find(agent => agent.id === wanted && agent.enabled)
      ?? registry.find(agent => agent.id === wanted)
      ?? registry.find(agent => agent.enabled)
      ?? registry.find(agent => agent.id === 'host:opencode-default')
    if (next !== undefined && next.id !== selectedAgentId.value) {
      selectedAgentId.value = next.id
      selectedSessionId.value = ''
      sessionMode.value = 'new'
    }
    if (next === undefined) selectedAgentId.value = ''
    await loadSessions()
  } catch (cause) {
    agentRegistry.value = []
    agentRegistryError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    registryLoading.value = false
  }
}

async function loadTranscript(sessionId: string): Promise<void> {
  transcriptLoading.value = true
  try {
    const transcript = await loadSessionTranscript(sessionId)
    messages.value = transcript.messages.map((message: SessionMessageView): ChatMessage => {
      const mapped: ChatMessage = {
        id: message.id,
        role: message.role,
        text: message.text,
        at: message.at,
        ...(message.taskId === undefined ? {} : { taskId: message.taskId }),
        ...(message.status === undefined ? {} : { status: message.status }),
        ...(message.role === 'interaction' ? { answers: {} } : {}),
      }
      if (message.interaction !== undefined) {
        mapped.interaction = { ...message.interaction }
      }
      if (message.approval !== undefined) {
        mapped.approval = message.approval as AnyApprovalView
      }
      return mapped
    })
    streamMessageByTask.clear()
    streamMessageId.value = null
    textDeltaTaskIds.clear()
    for (const task of transcript.tasks) {
      taskSessionIds.set(task.taskId, sessionId)
    }
    const activeTask = [...transcript.tasks].reverse().find(task => ['dispatching', 'submitted', 'running'].includes(task.status))
    taskId.value = activeTask?.taskId ?? null
    finalizedTaskId.value = null
    const latestTask = activeTask ?? transcript.tasks.at(-1)
    if (latestTask !== undefined) await refreshArtifacts(latestTask.taskId)
    else artifacts.value = []
    clearUnread(sessionId)
    stickToBottom.value = true
    showJumpToLatest.value = false
    await scrollToLatest(true)
  } catch (cause) {
    messages.value = []
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    transcriptLoading.value = false
  }
}

async function clearCurrentSessionHistory(): Promise<void> {
  if (selectedSessionId.value === '') return
  if (!window.confirm('清空当前 session 的 Chat 历史？Task、Event、Artifact 和审计记录不会删除，History 页面仍可查看。')) return
  try {
    await clearSessionHistory(selectedSessionId.value)
    await loadTranscript(selectedSessionId.value)
    await loadSessions(false)
    append('system', '当前 session 的 Chat 历史已清空；底层 Task/Event 历史仍保留。')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function clearCurrentTopicHistory(): Promise<void> {
  if (activeTopicId.value === '') return
  if (!window.confirm('清空当前 Topic 下所有 session 的 Chat 历史？Task、Event、Artifact 和审计记录不会删除。')) return
  try {
    const result = await clearTopicHistory(activeTopicId.value)
    sessions.value = result.sessions
    messages.value = []
    artifacts.value = []
    taskId.value = null
    append('system', `本 Topic 的 Chat 历史已清空（${result.sessions.length} 个 session）；底层历史仍保留在 History。`)
    stickToBottom.value = true
    await scrollToLatest(true)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function enablePerSessionConcurrency(): Promise<void> {
  if (activeTopicId.value === '') return
  try {
    await updateTopic(activeTopicId.value, { concurrencyPolicy: 'per-session' })
    activeTopicPolicy.value = 'per-session'
    await loadSessions(false)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function selectSession(sessionId: string | undefined, reload = true): Promise<void> {
  selectedSessionId.value = sessionId ?? ''
  const session = sessions.value.find(item => item.id === selectedSessionId.value)
  if (session !== undefined) {
    selectedAgentId.value = session.agentId
    sessionMode.value = session.state === 'closed' || session.state === 'failed' ? 'resume' : 'reuse'
    diagnostics.value = null
    diagnosticsError.value = ''
  } else {
    sessionMode.value = 'new'
  }
  emit('sessionChanged', selectedSessionId.value === '' ? undefined : selectedSessionId.value)
  if (selectedSessionId.value === '') {
    messages.value = []
    artifacts.value = []
    taskId.value = null
    return
  }
  if (reload) await loadTranscript(selectedSessionId.value)
}

async function loadSessions(autoSelect = autoSelectSession): Promise<void> {
  if (activeTopicId.value === '' && selectedAgentId.value === '') {
    sessions.value = []
    return
  }
  sessionsLoading.value = true
  try {
    sessions.value = activeTopicId.value === ''
      ? await loadAgentSessions(selectedAgentId.value, undefined, 'pwa:local')
      : await loadAgentSessions(undefined, activeTopicId.value)
    if (activeTopicId.value === '') {
      activeTopicTitle.value = ''
    } else {
      const topicDetail = await loadTopic(activeTopicId.value).catch(() => undefined)
      activeTopicTitle.value = topicDetail?.title ?? activeTopicId.value
      activeTopicPolicy.value = topicDetail?.concurrencyPolicy ?? 'serial'
      const requested = props.initialSessionId
      if (requested !== undefined && requested !== '' && sessions.value.some(session => session.id === requested)) {
        if (selectedSessionId.value !== requested) {
          await selectSession(requested)
          return
        }
      }
      if (selectedSessionId.value !== '' && !sessions.value.some(session => session.id === selectedSessionId.value)) {
        selectedSessionId.value = ''
        sessionMode.value = 'new'
      }
      if (autoSelect && selectedSessionId.value === '') {
        const preferredSessionId = topicDetail?.preferredSessions
          ?.find(item => item.agentId === selectedAgentId.value)
          ?.sessionId
        const persistedPreference = preferredSessionId === undefined
          ? undefined
          : sessions.value.find(session => session.id === preferredSessionId)
        const candidatePool = selectedAgentId.value === ''
          ? sessions.value
          : sessions.value.filter(session => session.agentId === selectedAgentId.value && session.state !== 'closed')
        const preferred = persistedPreference ?? pickPreferredAgentSession(candidatePool)
        if (preferred !== undefined) {
          await selectSession(preferred.id)
          return
        }
      }
    }
    if (selectedSessionId.value === '' && autoSelect === false) {
      messages.value = []
      artifacts.value = []
      taskId.value = null
    }
  } catch (cause) {
    sessions.value = []
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    sessionsLoading.value = false
  }
}

function changeAgent(): void {
  autoSelectSession = false
  selectedSessionId.value = ''
  sessionMode.value = 'new'
  diagnostics.value = null
  diagnosticsError.value = ''
  messages.value = []
  artifacts.value = []
  taskId.value = null
  emit('sessionChanged', undefined)
}

function changeSession(): void {
  autoSelectSession = false
  void selectSession(selectedSessionId.value === '' ? undefined : selectedSessionId.value)
}

function startNewSession(): void {
  autoSelectSession = false
  void selectSession(undefined)
}

async function openModelSettings(): Promise<void> {
  if (selectedAgentId.value === '' || diagnosticsLoading.value) return
  diagnosticsLoading.value = true
  diagnosticsError.value = ''
  try {
    diagnostics.value = await loadAgentDiagnostics(selectedAgentId.value)
  } catch (cause) {
    diagnostics.value = null
    diagnosticsError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    diagnosticsLoading.value = false
  }
}

function handleModelUpdated(agent: AgentInstanceView, refreshed: AgentDiagnosticsView): void {
  agentRegistry.value = agentRegistry.value.map(item => item.id === agent.id ? agent : item)
  diagnostics.value = refreshed
}

async function refreshArtifacts(task: string): Promise<void> {
  try {
    artifacts.value = await loadTaskArtifacts(task)
  } catch {
    // Artifact listing is auxiliary; the task result remains usable without it.
  }
}

async function finalizeTask(task: string): Promise<void> {
  if (finalizedTaskId.value === task || finalizingTaskId.value === task) return
  finalizingTaskId.value = task
  streamMessageByTask.delete(task)
  let list: readonly ArtifactListItem[] = []
  try {
    list = await loadTaskArtifacts(task)
    artifacts.value = list
  } catch {
    // The persisted report fallback is best effort.
  }
  const hasAssistantMessage = messages.value.some(message => message.taskId === task && message.role === 'assistant' && message.text.trim() !== '')
  try {
    if (!textDeltaTaskIds.has(task) && !hasAssistantMessage) {
      const report = list.find(item => item.fileName.toLowerCase().endsWith('.md'))
      if (report !== undefined) {
        const text = extractAgentReportText(await loadArtifactText(report.id))
        if (text !== '') {
          append('assistant', text, { taskId: task, status: 'completed' })
          append('system', '实时 agent 文本事件未到达；本回复已从任务报告 artifact 回填。', { taskId: task })
        } else {
          append('system', '任务已完成，但任务报告为空。请检查 Agent 输出与 Agents 页的 last_error。', { taskId: task })
        }
      } else {
        append('system', '任务已完成，但没有收到 agent 文本，也没有可读取的任务报告。请检查 event stream、worker 和 Agent 状态。', { taskId: task })
      }
    }
    for (const message of messages.value) {
      if (message.taskId !== task) continue
      if (message.role === 'assistant') message.status = 'completed'
      if (message.role === 'interaction' && message.interaction !== undefined && message.interaction.resolved !== true) {
        message.interaction.resolved = true
        message.status = 'completed'
      }
    }
    append('system', '任务完成', { taskId: task, status: 'completed' })
    finalizedTaskId.value = task
  } catch (cause) {
    append('system', `任务已完成，但读取最终回复失败：${cause instanceof Error ? cause.message : String(cause)}`, { taskId: task })
    finalizedTaskId.value = task
  } finally {
    finalizingTaskId.value = null
    if (taskId.value === task) taskId.value = null
    void loadSessions(false)
  }
}

function handleApprovalGatewayEvent(event: GatewayApprovalEvent): void {
  const existing = messages.value.find(message => message.approval?.request.approvalId === event.approvalId)
  if (existing !== undefined) {
    existing.approval = event.approval as AnyApprovalView
    existing.text = event.approval.request.summary
    existing.status = event.approval.status === 'approved'
      ? 'completed'
      : event.approval.status === 'pending'
        ? 'running'
        : 'failed'
    return
  }
  if (event.taskId !== undefined) {
    const mappedSessionId = taskSessionIds.get(event.taskId)
    if (mappedSessionId !== undefined && selectedSessionId.value !== '' && mappedSessionId !== selectedSessionId.value) {
      markUnread(mappedSessionId)
      return
    }
  }
  append('approval', event.approval.request.summary, {
    ...(event.taskId === undefined ? {} : { taskId: event.taskId }),
    status: event.approval.status === 'pending' ? 'running' : event.approval.status === 'approved' ? 'completed' : 'failed',
    approval: event.approval as AnyApprovalView,
  })
}

function handleGatewayEvent(event: GatewayServerEvent): void {
  if (event.type === 'approval') {
    handleApprovalGatewayEvent(event.event)
    return
  }
  if (event.type === 'render') {
    const key = `render:${event.render.renderId}:${String(event.render.sequence)}`
    if (seenEvents.has(key)) return
    seenEvents.add(key)
    const text = renderIntentText([event.render])
    if (text !== '') appendDelta(text)
    return
  }
  if (event.type !== 'task') return
  const taskEvent = event.event
  if (seenEvents.has(`event:${taskEvent.eventId}`)) return
  seenEvents.add(`event:${taskEvent.eventId}`)
  const mappedSessionId = taskEvent.agentSessionId ?? taskSessionIds.get(taskEvent.taskId)
  if (mappedSessionId !== undefined) taskSessionIds.set(taskEvent.taskId, mappedSessionId)
  if (mappedSessionId !== undefined && selectedSessionId.value !== '' && mappedSessionId !== selectedSessionId.value) {
    markUnread(mappedSessionId)
    if (taskEvent.type === 'task.completed' || taskEvent.type === 'task.failed') void loadSessions(false)
    return
  }
  if (selectedSessionId.value === '' && taskEvent.taskId !== taskId.value) return

  if (taskEvent.type === 'user.message') {
    const duplicate = messages.value.some(message => message.role === 'user' && (
      message.taskId === taskEvent.taskId
      || (message.text === taskEvent.text && Math.abs(message.at - taskEvent.emittedAt) < 10_000)
    ))
    if (!duplicate) append('user', taskEvent.text, { taskId: taskEvent.taskId })
    return
  }
  if (taskEvent.type === 'agent.delta') {
    if (finalizedTaskId.value === taskEvent.taskId) return
    if (taskEvent.channel === 'text') textDeltaTaskIds.add(taskEvent.taskId)
    appendDelta(taskEvent.text, taskEvent.taskId)
    return
  }
  if (taskEvent.type === 'interaction.requested') {
    const duplicate = messages.value.some(message => message.interaction?.interactionId === taskEvent.interactionId)
    if (!duplicate) {
      append('interaction', taskEvent.title, {
        taskId: taskEvent.taskId,
        status: 'running',
        interaction: {
          interactionId: taskEvent.interactionId,
          title: taskEvent.title,
          ...(taskEvent.body === undefined ? {} : { body: taskEvent.body }),
          fields: taskEvent.fields,
        },
        answers: {},
      })
    }
    return
  }
  if (taskEvent.type === 'tool.call') {
    append('tool', `${taskEvent.toolName}: ${taskEvent.status}${taskEvent.detail === undefined ? '' : ` · ${taskEvent.detail}`}`, {
      taskId: taskEvent.taskId,
      status: taskEvent.status === 'completed' ? 'completed' : taskEvent.status === 'failed' ? 'failed' : 'running',
    })
    return
  }
  if (taskEvent.type === 'artifact.created') {
    const artifact = { ...taskEvent.artifact, downloadPath: artifactDownloadUrl(taskEvent.artifact.id) }
    artifacts.value = [...artifacts.value.filter(item => item.id !== artifact.id), artifact]
    return
  }
  if (taskEvent.type === 'task.completed') {
    void finalizeTask(taskEvent.taskId)
    return
  }
  if (taskEvent.type === 'task.failed') {
    streamMessageByTask.delete(taskEvent.taskId)
    finalizedTaskId.value = taskEvent.taskId
    lastFailure.value = { taskId: taskEvent.taskId, message: taskEvent.error.message }
    append('system', `任务失败（${taskEvent.taskId}）：${taskEvent.error.message}`, { taskId: taskEvent.taskId, status: 'failed' })
    for (const message of messages.value) {
      if (message.taskId === taskEvent.taskId && message.role === 'assistant') message.status = 'failed'
    }
    void refreshArtifacts(taskEvent.taskId)
    if (taskId.value === taskEvent.taskId) taskId.value = null
    void loadSessions(false)
  }
}

async function replyInteraction(message: ChatMessage): Promise<void> {
  if (message.interaction === undefined || message.replyBusy === true || selectedSessionId.value === '') return
  const answer: Record<string, string> = {}
  for (const field of message.interaction.fields) {
    const value = message.answers?.[field.key]?.trim() ?? ''
    if (field.required === true && value === '') {
      error.value = `请回答：${field.title}`
      return
    }
    if (value !== '') answer[field.key] = value
  }
  message.replyBusy = true
  error.value = ''
  try {
    await replySessionInteraction(selectedSessionId.value, message.interaction.interactionId, { answer })
    message.interaction.resolved = true
    message.status = 'completed'
    append('system', `已回复：${Object.values(answer).join('、')}`, message.taskId === undefined ? {} : { taskId: message.taskId })
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    message.replyBusy = false
  }
}

async function decideApproval(
  message: ChatMessage,
  input: { readonly decision: 'approve' | 'reject'; readonly optionId: string },
): Promise<void> {
  const approval = message.approval
  if (approval === undefined || approval.status !== 'pending' || message.approvalBusy === true) return
  message.approvalBusy = true
  error.value = ''
  try {
    message.approval = await resolveApproval(approval.request.approvalId, input)
    message.status = message.approval.status === 'approved' ? 'completed' : 'failed'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    message.approvalBusy = false
  }
}

function interactionReady(message: ChatMessage): boolean {
  if (message.interaction === undefined || message.answers === undefined) return false
  return message.interaction.fields.every(field => field.required !== true || (message.answers?.[field.key]?.trim() ?? '') !== '')
}

async function submit(): Promise<void> {
  const text = input.value.trim()
  if (text === '' || sending.value) return
  sending.value = true
  error.value = ''
  lastFailure.value = null
  input.value = ''
  const localUserId = append('user', text)
  streamMessageId.value = null
  taskId.value = null
  finalizedTaskId.value = null
  finalizingTaskId.value = null
  artifacts.value = []
  try {
    if (selectedAgentId.value === '') throw new Error('请先选择一个可用 Agent。')
    if (selectedSessionId.value !== '' && selectedSession.value !== undefined && selectedSession.value.agentId !== selectedAgentId.value) {
      throw new Error('所选 AgentSession 属于另一个 Agent。请重新选择 session 或新建 session。')
    }
    const result = await submitTaskToTarget({
      request: text,
      ...(activeTopicId.value === '' ? { conversationKey: 'pwa:local' } : { topicId: activeTopicId.value }),
      workspaceKey: 'pwa',
      agentId: selectedAgentId.value,
      sessionMode: selectedSessionId.value === '' ? 'new' : sessionMode.value,
      ...(selectedSessionId.value === '' ? {} : { agentSessionId: selectedSessionId.value }),
    })
    if (finalizedTaskId.value === null) taskId.value = result.task.taskId
    activeTopicId.value = result.topicId
    emit('topicChanged', result.topicId)
    const localUser = messages.value.find(message => message.id === localUserId)
    if (localUser !== undefined) localUser.taskId = result.task.taskId
    if (result.agentSessionId !== undefined) {
      selectedSessionId.value = result.agentSessionId
      taskSessionIds.set(result.task.taskId, result.agentSessionId)
      sessionMode.value = 'reuse'
      autoSelectSession = false
      const session = sessions.value.find(item => item.id === result.agentSessionId)
      if (session !== undefined) selectedAgentId.value = session.agentId
      emit('sessionChanged', result.agentSessionId)
      await loadSessions(false)
    }
    append(
      'system',
      `任务已入队：${result.task.taskId} · session: ${result.agentSessionId ?? '-'} · target: ${selectedAgent.value?.displayName ?? selectedAgentId.value}`,
      { taskId: result.task.taskId },
    )
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
    append('system', `发送失败：${error.value}`)
  } finally {
    sending.value = false
  }
}

async function eventLoop(signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    try {
      for await (const event of subscribeGatewayEvents(signal)) handleGatewayEvent(event)
    } catch (cause) {
      if (signal.aborted) return
      error.value = cause instanceof Error ? cause.message : String(cause)
      await new Promise(resolvePromise => setTimeout(resolvePromise, 2_000))
    }
  }
}

function applyInitialPrompt(): void {
  const prompt = props.initialPrompt?.trim() ?? ''
  if (prompt === '' || prompt === lastAppliedPrompt || input.value !== '') return
  input.value = prompt
  lastAppliedPrompt = prompt
  void nextTick(() => document.querySelector<HTMLTextAreaElement>('.chat-compose textarea')?.focus())
}

watch(() => props.initialAgentId, agentId => {
  if (agentId !== undefined && agentId !== '') void refreshRegistry(agentId)
})
watch(() => props.initialTopicId, async topicId => {
  const next = topicId ?? ''
  if (next === activeTopicId.value) return
  activeTopicId.value = next
  selectedSessionId.value = ''
  sessionMode.value = 'new'
  autoSelectSession = true
  messages.value = []
  artifacts.value = []
  taskId.value = null
  await loadSessions()
})
watch(() => props.initialSessionId, sessionId => {
  if (sessionId === undefined || sessionId === '' || selectedSessionId.value === sessionId) return
  if (sessions.value.some(session => session.id === sessionId)) {
    autoSelectSession = false
    void selectSession(sessionId)
  }
})
watch(() => props.initialPrompt, applyInitialPrompt)

watch(
  () => messages.value.map(message => `${message.id}:${message.text.length}:${message.status ?? ''}`).join('|'),
  () => { void scrollToLatest() },
)

onMounted(() => {
  eventAbortController = new AbortController()
  void refreshRegistry(props.initialAgentId).then(applyInitialPrompt)
  void eventLoop(eventAbortController.signal)
})
onBeforeUnmount(() => eventAbortController?.abort())
</script>

<template>
  <section class="chat-page">
    <div class="card chat-card">
      <div class="section-head">
        <div>
          <h2>{{ activeTopicTitle || 'Agent Chat' }}</h2>
          <p class="muted">
            topic: <code>{{ activeTopicId || '未选择' }}</code>
            · sessions: {{ sessions.length }}
            · concurrency: {{ activeTopicPolicy }}
            · worker: {{ health?.worker?.state ?? 'unknown' }}
          </p>
        </div>
        <span :class="['pill', health?.worker?.state === 'running' ? 'running' : health?.worker?.state === 'idle' ? 'succeeded' : 'failed']">
          {{ health?.worker?.enabled ? health.worker.state : 'worker disabled' }}
        </span>
      </div>

      <div v-if="activeTopicId" class="chat-session-strip">
        <div class="section-head compact">
          <div>
            <strong>Topic sessions</strong>
            <p class="muted small-note">不同 session 独立并行；同一 session 内消息按队列串行。颜色用于区分 session。</p>
          </div>
          <div class="job-actions">
            <button class="secondary" :disabled="sessionsLoading" @click="startNewSession">＋ 新建 session</button>
            <button class="secondary" :disabled="sessionsLoading" @click="loadSessions(false)">刷新</button>
            <button class="secondary danger" @click="clearCurrentTopicHistory">清空 Topic 聊天历史</button>
          </div>
        </div>
        <p v-if="activeTopicPolicy === 'serial'" class="warn-text small-note">
          当前 Topic 是 serial 队列，新 session 仍会排队。不同 session 需要并行时，请切换为 per-session。
          <button class="secondary" @click="enablePerSessionConcurrency">切换为 per-session</button>
        </p>
        <p v-if="sessions.length === 0" class="muted small-note">暂无 AgentSession。发送第一条消息会创建新 session。</p>
        <div v-else class="chat-session-list">
          <button
            v-for="session in sessions"
            :key="session.id"
            type="button"
            :class="['chat-session-chip', selectedSessionId === session.id ? 'active' : '']"
            :style="sessionStyle(session.id)"
            @click="autoSelectSession = false; selectSession(session.id)"
          >
            <span class="session-color-dot"></span>
            <span class="session-chip-main">
              <b>{{ sessionLabel(session) }}</b>
              <small>{{ session.id }} · {{ relativeTime(session.updatedAt) }}</small>
            </span>
            <span v-if="(unreadBySession[session.id] ?? 0) > 0" class="session-unread">{{ unreadBySession[session.id] }}</span>
          </button>
        </div>
      </div>

      <div class="chat-target">
        <label>执行 Agent
          <select v-model="selectedAgentId" :disabled="registryLoading" @change="changeAgent">
            <option value="" disabled>选择 Agent</option>
            <option v-for="agent in agentRegistry" :key="agent.id" :value="agent.id" :disabled="!agent.enabled">
              {{ agent.displayName }} · {{ agent.runtime }} · {{ agent.health }}
            </option>
          </select>
        </label>
        <label>AgentSession
          <select v-model="selectedSessionId" @change="changeSession" :disabled="sessionsLoading || selectedAgentId === ''">
            <option value="">新建 session（sessionMode=new）</option>
            <option v-for="session in sessions" :key="session.id" :value="session.id">
              {{ session.id }} · {{ session.state }} · {{ session.externalSessionId ?? 'not started' }}
            </option>
          </select>
        </label>
        <div class="chat-target-meta">
          <span :class="['pill', selectedAgent?.health === 'healthy' ? 'succeeded' : selectedAgent?.health === 'unknown' ? 'unknown' : 'failed']">
            {{ selectedAgent?.health ?? 'no agent' }}
          </span>
          <span class="pill">{{ sessionMode }}</span>
          <span v-if="activeTopicId" class="pill">topic <code>{{ activeTopicId }}</code></span>
          <span v-if="selectedSessionId" class="pill">session <code>{{ selectedSessionId }}</code></span>
          <span class="pill">
            {{ configuredModel ? `${configuredModel.providerId}/${configuredModel.modelId}` : 'agent 默认模型' }}
            <template v-if="configuredModel?.variant || configuredModel?.effort"> · {{ configuredModel.variant ?? configuredModel.effort }}</template>
          </span>
          <small v-if="selectedAgent?.sandboxName">sandbox: <code>{{ selectedAgent.sandboxName }}</code> · workspace: <code>/workspace</code></small>
          <small v-else-if="selectedAgent">host endpoint: <code>{{ selectedAgent.endpoint ?? '-' }}</code></small>
          <button class="secondary" :disabled="selectedAgentId === '' || diagnosticsLoading" @click="openModelSettings">
            {{ diagnosticsLoading ? '读取模型…' : '模型与 effort' }}
          </button>
          <button v-if="selectedSessionId" class="secondary danger" @click="clearCurrentSessionHistory">清空当前会话历史</button>
        </div>
        <p v-if="agentRegistryError" class="error-text">{{ agentRegistryError }}</p>
        <p class="muted small-note">
          推荐一个 sandbox 只运行一个 agent 实例，使不同 agent 的 workspace、凭据和资源互不干扰，再由 SHE 统一路由与协同。
          AgentSession 属于 Topic；选择现有 session 会复用/恢复同一个 agent 原生会话，新建 session 会创建新的 AgentSession。
        </p>
      </div>

      <div v-if="diagnosticsError" class="alert">
        <strong>模型诊断不可用</strong>
        <p>{{ diagnosticsError }}</p>
        <button class="secondary" @click="$emit('openAgents')">打开 Agents 查看完整诊断</button>
      </div>
      <AgentModelSelector v-if="diagnostics" :diagnostics="diagnostics" v-bind="selectedSessionId ? { sessionId: selectedSessionId } : {}" @updated="handleModelUpdated" />

      <div v-if="health === null" class="alert">
        <strong>需要先启动 control plane</strong>
        <p>Chat 通过 control plane 提交任务并订阅 agent 事件。</p>
        <button class="primary" @click="$emit('openSetup')">打开 Install &amp; Doctor</button>
      </div>
      <div v-else-if="!health.worker?.enabled" class="alert">
        <strong>Worker 未启用</strong>
        <p>
          任务可以提交并排队，但不会执行。请用 OpenCode 配置启动 control plane worker：
          <code>SHE_WORKER_ENABLED=1</code>、<code>SHE_OPENCODE_URL</code>、<code>SHE_OPENCODE_PASSWORD_FILE</code>、
          <code>SHE_WORKSPACE_PATH</code>。
        </p>
      </div>
      <div v-if="lastFailure" class="alert">
        <strong>最近一次任务执行失败</strong>
        <p>{{ lastFailure.taskId }}：{{ lastFailure.message }}</p>
        <p class="muted small-note">
          worker 显示 idle 只表示它当前没有在轮询/等待新任务，不表示任务没有被处理。
          请到 Agents 查看 OpenCode health 和 last error；认证失败通常说明 Settings 中的 URL
          或凭据文件与正在运行的 OpenCode 服务不一致。
        </p>
        <button class="secondary" @click="$emit('openAgents')">打开 Agents 查看 OpenCode 状态</button>
      </div>
      <p v-if="transcriptLoading" class="muted small-note">正在加载 session transcript…</p>
      <div ref="messagesEl" class="chat-messages" @scroll.passive="onMessagesScroll">
        <p v-if="messages.length === 0" class="muted">
          先选择执行 Agent 和 AgentSession，再在下方输入任务。SHE 会写入 topic/task target，并按所选 sandbox agent 执行。
        </p>
        <div
          v-for="message in messages"
          :key="message.id"
          :class="['chat-message', message.role]"
          :style="selectedSessionId ? sessionStyle(selectedSessionId) : undefined"
        >
          <span>{{ message.role }}</span>
          <div>
            <p>{{ message.text }}</p>
            <div v-if="message.role === 'approval' && message.approval" class="chat-approval">
              <PermissionApprovalCard
                v-if="message.approval.request.kind === 'permission'"
                :approval="message.approval"
                :busy="message.approvalBusy === true"
                @decide="decideApproval(message, $event)"
              />
              <div v-else class="chat-approval-head">
                <strong>任务执行审批</strong>
                <span class="pill">{{ message.approval.status }}</span>
                <span class="pill">{{ message.approval.request.risk }}</span>
                <p class="muted small-note">{{ message.approval.request.summary }}</p>
              </div>
              <button class="secondary" @click="$emit('openApprovals')">打开 Approvals 处理</button>
            </div>
            <div v-if="message.role === 'interaction' && message.interaction" class="chat-interaction">
              <p v-if="message.interaction.body" class="muted small-note">{{ message.interaction.body }}</p>
              <label v-for="field in message.interaction.fields" :key="field.key" class="chat-interaction-field">
                <span>{{ field.title }}<template v-if="field.description"> · {{ field.description }}</template></span>
                <select
                  v-if="field.options && field.options.length > 0"
                  v-model="message.answers![field.key]"
                  :disabled="message.interaction.resolved === true || message.replyBusy === true"
                >
                  <option value="" disabled>请选择</option>
                  <option v-for="option in field.options" :key="option.value" :value="option.value">{{ option.label }}</option>
                </select>
                <input
                  v-else
                  v-model="message.answers![field.key]"
                  :disabled="message.interaction.resolved === true || message.replyBusy === true"
                  placeholder="输入回答"
                />
              </label>
              <div class="job-actions">
                <button
                  class="primary"
                  :disabled="message.interaction.resolved === true || message.replyBusy === true || !interactionReady(message)"
                  @click="replyInteraction(message)"
                >
                  {{ message.replyBusy ? '提交中…' : message.interaction.resolved ? '已回复' : '提交回答' }}
                </button>
                <span v-if="message.interaction.resolved" class="pill succeeded">resolved</span>
              </div>
            </div>
          </div>
        </div>
      </div>
      <button v-if="showJumpToLatest" class="secondary chat-jump-latest" @click="scrollToLatest(true)">↓ 跳到最新消息</button>
      <div v-if="artifacts.length > 0" class="chat-artifacts">
        <div class="section-head">
          <h3>报告与产物</h3>
          <span class="pill">{{ artifacts.length }}</span>
        </div>
        <a v-for="artifact in artifacts" :key="artifact.id" :href="artifactDownloadUrl(artifact.id)" target="_blank" rel="noreferrer">
          {{ artifact.fileName }} · {{ formatBytes(artifact.bytes) }} ↗
        </a>
      </div>
      <p v-if="error" class="error-text">{{ error }}</p>
      <div class="chat-compose">
        <textarea v-model="input" rows="4" placeholder="描述要交给 agent 的工作…" @keydown.ctrl.enter.prevent="submit"></textarea>
        <button class="primary" :disabled="sending || input.trim() === ''" @click="submit">
          {{ sending ? 'Sending…' : '布置任务' }}
        </button>
      </div>
      <p class="muted small-note">Ctrl/Cmd + Enter 发送。模型选择只保存 provider/model/variant/effort 等非 secret 参数；API key 不进入 PWA。</p>
    </div>
  </section>
</template>
