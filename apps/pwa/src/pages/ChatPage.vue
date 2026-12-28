<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  buildTaskTerminalEnvelope,
  taskTerminalMessageText,
  type TaskTerminalEnvelope,
  type TaskTerminalStatus,
} from '@she/protocol'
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
  TopicSummaryView,
  WorkspaceView,
} from '../api'
import {
  artifactDownloadUrl,
  cancelTaskRequest,
  clearSessionHistory,
  createManagedWorkspace,
  createTopic,
  loadAgentDiagnostics,
  loadAgentRegistry,
  loadAgentSessions,
  loadArtifactText,
  loadManagedWorkspaces,
  loadSessionTranscript,
  loadTaskArtifacts,
  loadTopics,
  replySessionInteraction,
  resolveApproval,
  submitTaskToTarget,
  subscribeGatewayEvents,
} from '../api'
import { extractAgentReportText, pickPreferredAgentSession, renderIntentText, taskFailureGuidance, terminalEnvelopeForTaskEvent as terminalEnvelopeForTaskEventFields } from '../chat'
import { chatSubmitTarget, resolveChatScope } from '../chat-scope'
import { filterTopicsByQuery, topicOptionLabel } from '../topic-labels'
import { sessionStyle, type ChatMessage } from '../chat-message'
import ChatMessageItem from '../components/ChatMessageItem.vue'
import { formatBytes, relativeTime } from '../format'
import PermissionApprovalCard from '../components/PermissionApprovalCard.vue'
import AgentModelSelector from '../components/AgentModelSelector.vue'

const props = defineProps<{
  readonly health: GatewayHealth | null
  readonly initialAgentId?: string
  readonly initialWorkspaceId?: string
  /** Optional Topic label or legacy `#/chat/<topicId>` deep link. */
  readonly initialTopicId?: string
  readonly initialSessionId?: string
  readonly initialPrompt?: string
}>()

const emit = defineEmits<{
  openSetup: []
  openAgents: []
  openSettings: []
  openApprovals: []
  workspaceChanged: [workspaceId: string]
  topicChanged: [topicId: string]
  sessionChanged: [sessionId: string | undefined]
}>()

const agentRegistry = ref<readonly AgentInstanceView[]>([])
const agentRegistryError = ref('')
const selectedAgentId = ref('')
const workspaces = ref<readonly WorkspaceView[]>([])
const topics = ref<readonly TopicSummaryView[]>([])
const activeWorkspaceId = ref(props.initialWorkspaceId ?? '')
const tagTopicId = ref(props.initialTopicId ?? '')
const topicFilter = ref('')
const topicCreateOpen = ref(false)
const topicCreateTitle = ref('')
const topicCreateBusy = ref(false)
const topicCreateError = ref('')
const topicOptions = computed(() => {
  const filtered = filterTopicsByQuery(topics.value, topicFilter.value)
  const selectedId = tagTopicId.value
  if (selectedId === '' || filtered.some(topic => topic.id === selectedId)) return filtered
  const selected = topics.value.find(topic => topic.id === selectedId)
  return selected === undefined ? filtered : [selected, ...filtered]
})
const workspaceLoading = ref(true)
const workspaceError = ref('')
const workspaceCreateOpen = ref(false)
const workspaceCreateName = ref('')
const workspaceCreateBusy = ref(false)
const workspaceCreateError = ref('')
const sessions = ref<readonly AgentSessionView[]>([])
const selectedSessionId = ref('')
const sessionMode = ref<'new' | 'reuse' | 'resume'>('new')
/** Per-new-session mode override; ignored once an existing session is selected. */
const sessionAgentPreset = ref<'' | 'standard' | 'minimal'>('')
const sessionsLoading = ref(false)
const registryLoading = ref(false)

const messages = ref<ChatMessage[]>([])
const input = ref('')
const sending = ref(false)
const error = ref('')
const taskId = ref<string | null>(null)
const cancelTaskBusy = ref(false)
const artifacts = ref<readonly ArtifactListItem[]>([])
const streamMessageId = ref<string | null>(null)
const finalizedTaskId = ref<string | null>(null)
const finalizingTaskId = ref<string | null>(null)
const textDeltaTaskIds = new Set<string>()
const lastFailure = ref<{ taskId: string; message: string } | null>(null)
const MAX_SEEN_EVENTS = 10_000
const MAX_CHAT_MESSAGES = 1_000
const DELTA_FLUSH_MS = 50
const seenEvents = new Set<string>()
const transcriptLoading = ref(false)
const unreadBySession = ref<Record<string, number>>({})
const taskSessionIds = new Map<string, string>()
/** Direct message references keep streaming delta updates O(1). */
const streamMessageByTask = new Map<string, ChatMessage>()
interface PendingDelta {
  readonly key: string
  readonly taskId?: string
  text: string
}
const pendingDeltas = new Map<string, PendingDelta>()
let deltaFlushTimer: ReturnType<typeof setTimeout> | undefined
let scrollScheduled = false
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
const selectedWorkspace = computed(() => workspaces.value.find(workspace => workspace.id === activeWorkspaceId.value))
const activeWorkspaceName = computed(() => selectedWorkspace.value?.name ?? '未选择 Workspace')
const configuredModel = computed(() => selectedAgent.value?.model)
const failureGuidance = computed(() => taskFailureGuidance(selectedAgent.value))
const canOverrideAgentPreset = computed(() => {
  const agent = selectedAgent.value
  return agent !== undefined
    && agent.kind === 'dsh'
    && agent.capabilities.includes('agent.session.resume')
})
const agentDefaultPresetLabel = computed(() => selectedAgent.value?.agentPreset ?? '运行时默认')

function taskDeltaKey(task: string): string {
  return `task:${task}`
}

function resetStreamState(): void {
  if (deltaFlushTimer !== undefined) {
    clearTimeout(deltaFlushTimer)
    deltaFlushTimer = undefined
  }
  pendingDeltas.clear()
  streamMessageByTask.clear()
  streamMessageId.value = null
  textDeltaTaskIds.clear()
}

function trimMessagesIfNeeded(): void {
  if (messages.value.length <= MAX_CHAT_MESSAGES) return
  messages.value.splice(0, messages.value.length - MAX_CHAT_MESSAGES)
}

function appendMessage(
  role: ChatMessage['role'],
  text: string,
  extra: Partial<ChatMessage> = {},
): ChatMessage {
  messages.value.push({ id: crypto.randomUUID(), role, text, at: Date.now(), ...extra })
  trimMessagesIfNeeded()
  const message = messages.value[messages.value.length - 1]!
  scheduleScroll()
  return message
}

function append(role: ChatMessage['role'], text: string, extra: Partial<ChatMessage> = {}): string {
  return appendMessage(role, text, extra).id
}

function pendingDeltaKey(task?: string): string {
  return task === undefined || task === '' ? 'stream:default' : taskDeltaKey(task)
}

function appendDelta(text: string, task?: string): void {
  if (text === '') return
  const key = pendingDeltaKey(task)
  const existing = pendingDeltas.get(key)
  if (existing !== undefined) {
    existing.text += text
    return
  }
  pendingDeltas.set(key, {
    key,
    ...(task === undefined || task === '' ? {} : { taskId: task }),
    text,
  })
  if (deltaFlushTimer === undefined) {
    deltaFlushTimer = setTimeout(flushDeltas, DELTA_FLUSH_MS)
  }
}

/** Apply buffered text deltas once per animation-ish tick, O(batch) not O(messages). */
function flushDeltas(): void {
  if (deltaFlushTimer !== undefined) {
    clearTimeout(deltaFlushTimer)
    deltaFlushTimer = undefined
  }
  if (pendingDeltas.size === 0) return
  const batch = [...pendingDeltas.values()]
  pendingDeltas.clear()
  for (const delta of batch) {
    const existing = streamMessageByTask.get(delta.key)
    if (existing !== undefined) {
      existing.text += delta.text
      continue
    }
    const created = appendMessage(
      'assistant',
      delta.text,
      delta.taskId === undefined ? {} : { taskId: delta.taskId, status: 'running' },
    )
    streamMessageByTask.set(delta.key, created)
    if (delta.taskId === undefined) streamMessageId.value = created.id
  }
  scheduleScroll()
}

function scheduleScroll(force = false): void {
  if (!force && !stickToBottom.value) return
  if (scrollScheduled) return
  scrollScheduled = true
  const run = (): void => {
    scrollScheduled = false
    void scrollToLatest(force)
  }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run)
  else setTimeout(run, 32)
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

function markSeenEvent(key: string): boolean {
  if (seenEvents.has(key)) return false
  seenEvents.add(key)
  if (seenEvents.size > MAX_SEEN_EVENTS) {
    const oldest = seenEvents.values().next().value
    if (oldest !== undefined) seenEvents.delete(oldest)
  }
  return true
}

function onMessagesScroll(): void {
  const element = messagesEl.value
  if (element === null) return
  const distance = element.scrollHeight - element.scrollTop - element.clientHeight
  stickToBottom.value = distance < 80
  showJumpToLatest.value = distance >= 80
}

function sessionLabel(session: AgentSessionView): string {
  return `${session.agentId.split(':').slice(-1)[0] ?? session.agentId} · ${session.state}${session.agentPreset === undefined ? '' : ` · ${session.agentPreset}`}`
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
    const enabledAgents = registry.filter(agent => agent.enabled)
    const next = registry.find(agent => agent.id === wanted && agent.enabled)
      ?? registry.find(agent => agent.id === wanted)
      ?? enabledAgents.find(agent => !agent.id.startsWith('host:'))
      ?? enabledAgents[0]
    if (next !== undefined && next.id !== selectedAgentId.value) {
      selectedAgentId.value = next.id
      selectedSessionId.value = ''
      sessionMode.value = 'new'
      sessionAgentPreset.value = ''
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
      }
      if (message.interaction !== undefined) {
        mapped.interaction = { ...message.interaction }
      }
      if (message.approval !== undefined) {
        mapped.approval = message.approval as AnyApprovalView
      }
      return mapped
    })
    resetStreamState()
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
    messages.value = []; resetStreamState()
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

async function loadWorkspaceReferences(): Promise<void> {
  workspaceLoading.value = true
  workspaceError.value = ''
  try {
    const [workspaceResult, topicResult] = await Promise.allSettled([
      loadManagedWorkspaces(),
      loadTopics(),
    ])
    if (workspaceResult.status === 'fulfilled') {
      workspaces.value = workspaceResult.value
    } else {
      workspaces.value = []
      workspaceError.value = workspaceResult.reason instanceof Error ? workspaceResult.reason.message : String(workspaceResult.reason)
    }
    topics.value = topicResult.status === 'fulfilled' ? topicResult.value : []

    let requestedWorkspace = props.initialWorkspaceId ?? activeWorkspaceId.value
    let requestedTopic = props.initialTopicId ?? tagTopicId.value
    // Historical `#/chat/<topicId>` links keep working as a Topic label. Try
    // to recover the Workspace from the Topic's sessions before falling back
    // to the first active Workspace.
    if (
      requestedWorkspace !== ''
      && !workspaces.value.some(workspace => workspace.id === requestedWorkspace)
      && topics.value.some(topic => topic.id === requestedWorkspace)
    ) {
      const topicSessions = await loadAgentSessions({ topicId: requestedWorkspace }).catch(() => [])
      const inferredWorkspaceId = topicSessions
        .map(session => session.workspaceId)
        .find(workspaceId => workspaceId !== undefined && workspaces.value.some(workspace => workspace.id === workspaceId))
      if (inferredWorkspaceId !== undefined) {
        requestedTopic = requestedWorkspace
        requestedWorkspace = inferredWorkspaceId
      }
    }

    const scope = resolveChatScope({
      workspaces: workspaces.value,
      topics: topics.value,
      requestedWorkspaceId: requestedWorkspace,
      requestedTopicId: requestedTopic,
    })
    activeWorkspaceId.value = scope.workspaceId
    tagTopicId.value = scope.tagTopicId
    if (scope.workspaceId !== '') emit('workspaceChanged', scope.workspaceId)
    if (scope.tagTopicId !== '') emit('topicChanged', scope.tagTopicId)
  } finally {
    workspaceLoading.value = false
  }
}

async function changeWorkspace(): Promise<void> {
  autoSelectSession = true
  selectedSessionId.value = ''
  sessionMode.value = 'new'
  sessionAgentPreset.value = ''
  messages.value = []; resetStreamState()
  artifacts.value = []
  taskId.value = null
  emit('workspaceChanged', activeWorkspaceId.value)
  await loadSessions()
}

async function changeTag(): Promise<void> {
  emit('topicChanged', tagTopicId.value)
  // Topic is only a label when a Workspace is selected. Keep the current
  // Workspace/Session view stable; only legacy no-Workspace mode reloads.
  if (activeWorkspaceId.value === '') {
    autoSelectSession = true
    selectedSessionId.value = ''
    messages.value = []; resetStreamState()
    artifacts.value = []
    taskId.value = null
    await loadSessions()
  }
}

async function createTopicInline(): Promise<void> {
  if (topicCreateBusy.value) return
  const title = topicCreateTitle.value.trim()
  if (title === '') {
    topicCreateError.value = 'Topic 标题不能为空。'
    return
  }
  topicCreateBusy.value = true
  topicCreateError.value = ''
  try {
    const created = await createTopic({ title })
    topics.value = await loadTopics()
    tagTopicId.value = created.id
    topicFilter.value = ''
    topicCreateOpen.value = false
    topicCreateTitle.value = ''
    await changeTag()
  } catch (cause) {
    topicCreateError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    topicCreateBusy.value = false
  }
}

async function createWorkspaceAction(): Promise<void> {
  const name = workspaceCreateName.value.trim()
  if (name === '' || workspaceCreateBusy.value) return
  workspaceCreateBusy.value = true
  workspaceCreateError.value = ''
  try {
    const created = await createManagedWorkspace({ name })
    workspaces.value = [...workspaces.value, created]
    activeWorkspaceId.value = created.id
    tagTopicId.value = ''
    workspaceCreateName.value = ''
    workspaceCreateOpen.value = false
    emit('workspaceChanged', created.id)
    emit('topicChanged', '')
    autoSelectSession = true
    selectedSessionId.value = ''
    sessionMode.value = 'new'
    messages.value = []; resetStreamState()
    artifacts.value = []
    taskId.value = null
    await loadSessions()
  } catch (cause) {
    workspaceCreateError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    workspaceCreateBusy.value = false
  }
}

async function selectSession(sessionId: string | undefined, reload = true): Promise<void> {
  selectedSessionId.value = sessionId ?? ''
  const session = sessions.value.find(item => item.id === selectedSessionId.value)
  if (session !== undefined) {
    if (
      session.workspaceId !== undefined
      && session.workspaceId !== ''
      && session.workspaceId !== activeWorkspaceId.value
      && workspaces.value.some(workspace => workspace.id === session.workspaceId)
    ) {
      activeWorkspaceId.value = session.workspaceId
      emit('workspaceChanged', session.workspaceId)
    }
    selectedAgentId.value = session.agentId
    sessionMode.value = session.state === 'closed' || session.state === 'failed' ? 'resume' : 'reuse'
    sessionAgentPreset.value = ''
    diagnostics.value = null
    diagnosticsError.value = ''
  } else {
    sessionMode.value = 'new'
  }
  emit('sessionChanged', selectedSessionId.value === '' ? undefined : selectedSessionId.value)
  if (selectedSessionId.value === '') {
    messages.value = []; resetStreamState()
    artifacts.value = []
    taskId.value = null
    return
  }
  if (reload) await loadTranscript(selectedSessionId.value)
}

async function loadSessions(autoSelect = autoSelectSession): Promise<void> {
  if (activeWorkspaceId.value === '' && tagTopicId.value === '' && selectedAgentId.value === '') {
    sessions.value = []
    return
  }
  sessionsLoading.value = true
  try {
    sessions.value = activeWorkspaceId.value !== ''
      ? await loadAgentSessions({ workspaceId: activeWorkspaceId.value })
      : tagTopicId.value !== ''
        ? await loadAgentSessions({ topicId: tagTopicId.value })
        : []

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
      const candidatePool = selectedAgentId.value === ''
        ? sessions.value
        : sessions.value.filter(session => session.agentId === selectedAgentId.value && session.state !== 'closed')
      const preferred = pickPreferredAgentSession(candidatePool)
      if (preferred !== undefined) {
        await selectSession(preferred.id)
        return
      }
    }
    if (selectedSessionId.value === '' && autoSelect === false) {
      messages.value = []; resetStreamState()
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
  sessionAgentPreset.value = ''
  diagnostics.value = null
  diagnosticsError.value = ''
  messages.value = []; resetStreamState()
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
  sessionAgentPreset.value = ''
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

async function finalizeTask(task: string, terminal?: TaskTerminalEnvelope): Promise<void> {
  if (finalizedTaskId.value === task || finalizingTaskId.value === task) return
  finalizingTaskId.value = task
  flushDeltas()
  streamMessageByTask.delete(taskDeltaKey(task))
  const envelope = terminal ?? buildTaskTerminalEnvelope({ taskId: task, status: 'succeeded' })
  let list: readonly ArtifactListItem[] = []
  try {
    list = await loadTaskArtifacts(task)
    artifacts.value = list
  } catch {
    // The persisted report fallback is best effort.
  }
  const hasAssistantMessage = messages.value.some(message => message.taskId === task && message.role === 'assistant' && message.text.trim() !== '')
  let terminalNotified = false
  try {
    if (!textDeltaTaskIds.has(task) && !hasAssistantMessage) {
      const report = list.find(item => item.fileName.toLowerCase().endsWith('.md'))
      if (report !== undefined) {
        const text = extractAgentReportText(await loadArtifactText(report.id))
        if (text !== '') {
          append('assistant', text, { taskId: task, status: 'completed' })
          append('system', taskTerminalMessageText(envelope, '实时 agent 文本事件未到达；本回复已从任务报告 artifact 回填。'), {
            taskId: task,
            status: 'completed',
          })
        } else {
          append('system', taskTerminalMessageText(envelope, '未收到 agent 文本，任务报告为空。请检查 Agent 输出与 Agents 页的 last_error。'), {
            taskId: task,
            status: 'completed',
          })
        }
      } else {
        append('system', taskTerminalMessageText(envelope, '没有收到 agent 文本，也没有可读取的任务报告。请检查 event stream、worker 和 Agent 状态。'), {
          taskId: task,
          status: 'completed',
        })
      }
      terminalNotified = true
    }
    for (const message of messages.value) {
      if (message.taskId !== task) continue
      if (message.role === 'assistant') message.status = 'completed'
      if (message.role === 'interaction' && message.interaction !== undefined && message.interaction.resolved !== true) {
        message.interaction.resolved = true
        message.status = 'completed'
      }
    }
    if (!terminalNotified) {
      append('system', taskTerminalMessageText(envelope), { taskId: task, status: 'completed' })
    }
    finalizedTaskId.value = task
  } catch (cause) {
    append('system', taskTerminalMessageText(envelope, `读取最终回复失败：${cause instanceof Error ? cause.message : String(cause)}`), {
      taskId: task,
      status: 'completed',
    })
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
    if (!markSeenEvent(key)) return
    const text = renderIntentText([event.render])
    if (text !== '') appendDelta(text)
    return
  }
  if (event.type !== 'task') return
  const taskEvent = event.event
  if (!markSeenEvent(`event:${taskEvent.eventId}`)) return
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
    void finalizeTask(
      taskEvent.taskId,
      terminalEnvelopeForTaskEventFields(taskEvent, 'succeeded'),
    )
    return
  }
  if (taskEvent.type === 'task.failed') {
    const status: TaskTerminalStatus = taskEvent.outcome === 'cancelled'
      ? 'cancelled'
      : taskEvent.outcome === 'interrupted'
        ? 'interrupted'
        : taskEvent.outcome === 'needs_attention'
          ? 'needs_attention'
          : 'failed'
    const envelope = terminalEnvelopeForTaskEventFields(taskEvent, status)
    const nonTerminal = taskEvent.terminal === false || status === 'needs_attention'
    if (!nonTerminal) {
      flushDeltas()
      streamMessageByTask.delete(taskDeltaKey(taskEvent.taskId))
      finalizedTaskId.value = taskEvent.taskId
      for (const message of messages.value) {
        if (message.taskId === taskEvent.taskId && message.role === 'assistant') {
          message.status = status === 'cancelled' || status === 'interrupted' ? 'interrupted' : 'failed'
        }
      }
      void refreshArtifacts(taskEvent.taskId)
      if (taskId.value === taskEvent.taskId) taskId.value = null
      void loadSessions(false)
    }
    if (status === 'failed') {
      lastFailure.value = {
        taskId: taskEvent.taskId,
        message: taskTerminalMessageText(envelope, taskEvent.error.message),
      }
    } else if (status === 'needs_attention') {
      lastFailure.value = {
        taskId: taskEvent.taskId,
        message: taskTerminalMessageText(envelope, taskEvent.error.message),
      }
    }
    append('system', taskTerminalMessageText(envelope, taskEvent.error.message), {
      taskId: taskEvent.taskId,
      status: status === 'cancelled' || status === 'interrupted' ? 'interrupted' : 'failed',
    })
  }
}

async function cancelActiveTask(): Promise<void> {
  const active = taskId.value
  if (active === null || cancelTaskBusy.value) return
  cancelTaskBusy.value = true
  error.value = ''
  try {
    await cancelTaskRequest(active, { reason: 'PWA chat cancel', cancelChildren: true })
    append('system', `已请求取消任务 ${active}；等待 runtime 结束并释放会话。`, { taskId: active })
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    cancelTaskBusy.value = false
  }
}

async function replyInteraction(message: ChatMessage, answer: Readonly<Record<string, string>>): Promise<void> {
  if (message.interaction === undefined || message.replyBusy === true || selectedSessionId.value === '') return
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

async function submit(): Promise<void> {
  const text = input.value.trim()
  if (text === '' || sending.value) return
  sending.value = true
  error.value = ''
  lastFailure.value = null
  input.value = ''
  const localUserId = append('user', text)
  flushDeltas()
  resetStreamState()
  taskId.value = null
  finalizedTaskId.value = null
  finalizingTaskId.value = null
  artifacts.value = []
  try {
    if (activeWorkspaceId.value === '' && tagTopicId.value === '') {
      throw new Error('请先选择或新建 Workspace；Topic 只作可选标签，不能替代 Workspace。')
    }
    if (selectedAgentId.value === '') throw new Error('请先选择一个可用 Agent。')
    if (selectedSessionId.value !== '' && selectedSession.value !== undefined && selectedSession.value.agentId !== selectedAgentId.value) {
      throw new Error('所选 AgentSession 属于另一个 Agent。请重新选择 session 或新建 session。')
    }
    const perSessionPreset = selectedSessionId.value === '' && canOverrideAgentPreset.value
      ? sessionAgentPreset.value
      : ''
    const scope = chatSubmitTarget(activeWorkspaceId.value, tagTopicId.value)
    const result = await submitTaskToTarget({
      request: text,
      ...scope,
      workspaceKey: 'pwa',
      agentId: selectedAgentId.value,
      sessionMode: selectedSessionId.value === '' ? 'new' : sessionMode.value,
      ...(perSessionPreset === '' ? {} : { agentPreset: perSessionPreset }),
      ...(selectedSessionId.value === '' ? {} : { agentSessionId: selectedSessionId.value }),
    })
    if (finalizedTaskId.value === null) taskId.value = result.task.taskId
    const localUser = messages.value.find(message => message.id === localUserId)
    if (localUser !== undefined) localUser.taskId = result.task.taskId
    if (result.agentSessionId !== undefined) {
      selectedSessionId.value = result.agentSessionId
      taskSessionIds.set(result.task.taskId, result.agentSessionId)
      sessionMode.value = 'reuse'
      sessionAgentPreset.value = ''
      autoSelectSession = false
      const session = sessions.value.find(item => item.id === result.agentSessionId)
      if (session !== undefined) selectedAgentId.value = session.agentId
      emit('sessionChanged', result.agentSessionId)
      await loadSessions(false)
    }
    append(
      'system',
      `任务已入队：${result.task.taskId} · workspace: ${result.task.workspaceId || activeWorkspaceId.value || '-'} · tag: ${tagTopicId.value || '无'} · session: ${result.agentSessionId ?? '-'} · target: ${selectedAgent.value?.displayName ?? selectedAgentId.value}`,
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
watch(() => props.initialWorkspaceId, async workspaceId => {
  const next = workspaceId ?? ''
  if (next === activeWorkspaceId.value) return
  if (next !== '' && !workspaces.value.some(workspace => workspace.id === next)
    && topics.value.some(topic => topic.id === next)) {
    await loadWorkspaceReferences()
    await loadSessions()
    return
  }
  activeWorkspaceId.value = next
  selectedSessionId.value = ''
  sessionMode.value = 'new'
  autoSelectSession = true
  messages.value = []; resetStreamState()
  artifacts.value = []
  taskId.value = null
  await loadSessions()
})
watch(() => props.initialTopicId, async topicId => {
  const next = topicId ?? ''
  if (next === tagTopicId.value) return
  tagTopicId.value = next
  if (activeWorkspaceId.value === '') {
    selectedSessionId.value = ''
    sessionMode.value = 'new'
    autoSelectSession = true
    messages.value = []; resetStreamState()
    artifacts.value = []
    taskId.value = null
    await loadSessions()
  }
})
watch(() => props.initialSessionId, sessionId => {
  if (sessionId === undefined || sessionId === '' || selectedSessionId.value === sessionId) return
  if (sessions.value.some(session => session.id === sessionId)) {
    autoSelectSession = false
    void selectSession(sessionId)
  }
})
watch(() => props.initialPrompt, applyInitialPrompt)

onMounted(() => {
  eventAbortController = new AbortController()
  void (async () => {
    await loadWorkspaceReferences()
    await refreshRegistry(props.initialAgentId)
    applyInitialPrompt()
  })()
  void eventLoop(eventAbortController.signal)
})
onBeforeUnmount(() => {
  eventAbortController?.abort()
  if (deltaFlushTimer !== undefined) {
    clearTimeout(deltaFlushTimer)
    deltaFlushTimer = undefined
  }
})
</script>

<template>
  <section class="chat-page">
    <div class="card chat-card">
      <div class="section-head">
        <div>
          <h2>{{ activeWorkspaceName }}</h2>
          <p class="muted">
            workspace: <code>{{ activeWorkspaceId || '未选择' }}</code>
            · Topic 标签: <code>{{ tagTopicId || '无' }}</code>
            · sessions: {{ sessions.length }}
            · worker: {{ health?.worker?.state ?? 'unknown' }}
          </p>
        </div>
        <span :class="['pill', health?.worker?.state === 'running' ? 'running' : health?.worker?.state === 'idle' ? 'succeeded' : 'failed']">
          {{ health?.worker?.enabled ? health.worker.state : 'worker disabled' }}
        </span>
      </div>

      <div class="chat-target chat-scope">
        <div class="chat-scope-grid">
          <label>Workspace（硬范围）
            <select v-model="activeWorkspaceId" :disabled="workspaceLoading" @change="changeWorkspace">
              <option value="">未选择 Workspace</option>
              <option v-for="workspace in workspaces" :key="workspace.id" :value="workspace.id">
                {{ workspace.name }} · {{ workspace.id }}{{ workspace.status === 'archived' ? ' · archived' : '' }}
              </option>
            </select>
          </label>
          <label>Topic 标签（可选归类）
            <span class="topic-picker-row">
              <select v-model="tagTopicId" :disabled="workspaceLoading" @change="changeTag">
                <option value="">无标签（未归类占位）</option>
                <option v-for="topic in topicOptions" :key="topic.id" :value="topic.id">
                  {{ topicOptionLabel(topic) }}
                </option>
              </select>
              <button type="button" class="secondary" :disabled="workspaceLoading" @click="topicCreateOpen = !topicCreateOpen">
                {{ topicCreateOpen ? '收起' : '＋ 新建' }}
              </button>
            </span>
          </label>
          <div class="chat-scope-actions">
            <button class="secondary" :disabled="workspaceCreateBusy" @click="workspaceCreateOpen = !workspaceCreateOpen">
              {{ workspaceCreateOpen ? '收起新建' : '＋ 新建 Workspace' }}
            </button>
            <button class="secondary" :disabled="workspaceLoading" @click="loadWorkspaceReferences().then(() => loadSessions(false))">
              {{ workspaceLoading ? '刷新中…' : '刷新 Workspace' }}
            </button>
          </div>
        </div>
        <div v-if="topics.length > 4" class="chat-topic-filter">
          <input v-model="topicFilter" placeholder="筛选 Topic（标题 / ID / tags）" aria-label="筛选 Topic" />
          <span class="muted small-note">显示 {{ topicOptions.length }} / {{ topics.length }} 个 Topic</span>
        </div>
        <div v-if="topicCreateOpen" class="chat-scope-create">
          <label>新 Topic 标题
            <input v-model="topicCreateTitle" maxlength="120" placeholder="例如：论文调研" @keyup.enter="createTopicInline" />
          </label>
          <button class="primary" :disabled="topicCreateBusy || topicCreateTitle.trim() === ''" @click="createTopicInline">
            {{ topicCreateBusy ? '创建中…' : '创建并设为标签' }}
          </button>
          <button class="secondary" :disabled="topicCreateBusy" @click="topicCreateOpen = false">取消</button>
        </div>
        <p v-if="topicCreateError" class="error-text">{{ topicCreateError }}</p>
        <div v-if="workspaceCreateOpen" class="chat-scope-create">
          <label>新 Workspace 名称
            <input v-model="workspaceCreateName" maxlength="120" placeholder="例如：my-web-project" @keyup.enter="createWorkspaceAction" />
          </label>
          <button class="primary" :disabled="workspaceCreateBusy || workspaceCreateName.trim() === ''" @click="createWorkspaceAction">
            {{ workspaceCreateBusy ? '创建中…' : '创建并选择' }}
          </button>
          <button class="secondary" :disabled="workspaceCreateBusy" @click="workspaceCreateOpen = false">取消</button>
        </div>
        <p v-if="workspaceError" class="error-text">{{ workspaceError }}</p>
        <p v-if="workspaceCreateError" class="error-text">{{ workspaceCreateError }}</p>
        <p class="muted small-note">
          Workspace 决定项目与文件范围；Topic 仅作可选归类标签，不限制执行、队列、权限或文件可见性。
          发送时只带 Workspace（和可选标签）；无标签时由迁移期隐藏占位承接。
        </p>
      </div>

      <div v-if="activeWorkspaceId || tagTopicId || sessions.length > 0" class="chat-session-strip">
        <div class="section-head compact">
          <div>
            <strong>{{ activeWorkspaceId ? 'Workspace sessions' : 'Sessions' }}</strong>
            <p class="muted small-note">同一 Workspace 下不同 session 独立并行；同一 session 内消息串行。Topic 标签不切分 session。</p>
          </div>
          <div class="job-actions">
            <button class="secondary" :disabled="sessionsLoading" @click="startNewSession">＋ 新建 session</button>
            <button class="secondary" :disabled="sessionsLoading" @click="loadSessions(false)">刷新</button>
          </div>
        </div>
        <p v-if="sessions.length === 0" class="muted small-note">当前 Workspace 暂无 AgentSession。发送第一条消息会创建新 session。</p>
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
              {{ agent.displayName }} ({{ agent.id }}) · {{ agent.runtime }} · {{ agent.health }}
            </option>
          </select>
        </label>
        <label>AgentSession
          <select v-model="selectedSessionId" @change="changeSession" :disabled="sessionsLoading || selectedAgentId === ''">
            <option value="">新建 session（sessionMode=new）</option>
            <option v-for="session in sessions" :key="session.id" :value="session.id">
              {{ session.id }} · {{ session.state }}{{ session.agentPreset ? ` · ${session.agentPreset}` : '' }} · {{ session.externalSessionId ?? 'not started' }}
            </option>
          </select>
        </label>
        <label v-if="selectedSessionId === '' && canOverrideAgentPreset">
          新会话 dsh 模式
          <select v-model="sessionAgentPreset">
            <option value="">跟随 Agent 默认（{{ agentDefaultPresetLabel }}）</option>
            <option value="standard">standard · 完整工具面</option>
            <option value="minimal">minimal · 仅持久 shell</option>
          </select>
          <small class="muted small-note">仅对这次新建的 Session 生效；创建后模式固定，已有 Session 按原模式恢复。</small>
        </label>
        <div class="chat-target-meta">
          <span :class="['pill', selectedAgent?.health === 'healthy' ? 'succeeded' : selectedAgent?.health === 'unknown' ? 'unknown' : 'failed']">
            {{ selectedAgent?.health ?? 'no agent' }}
          </span>
          <span class="pill">{{ sessionMode }}</span>
          <span v-if="activeWorkspaceId" class="pill">workspace <code>{{ activeWorkspaceId }}</code></span>
          <span v-if="tagTopicId" class="pill">tag <code>{{ tagTopicId }}</code></span>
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
          AgentSession 归属 Workspace；选择现有 session 会复用/恢复同一个 agent 原生会话，新建 session 会创建新的 AgentSession。
          Topic 标签只影响归类与检索。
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
        <strong>Core 任务 worker 未启用</strong>
        <p>
          任务可以提交并排队，但不会执行；Team Coordinator 和 Worker 的任务都依赖这个 core 任务循环。
          请打开 Settings → Agent Worker，勾选“启用 core 任务 worker”，再点击“保存并重启 core”。
        </p>
        <p class="muted small-note">
          使用 sandbox Agent / Team Coordinator 时不需要宿主 OpenCode 服务；只有 <code>host:opencode-default</code>
          才需要配置 OpenCode URL 和凭据文件。
        </p>
        <button class="primary" @click="$emit('openSettings')">打开 Settings</button>
      </div>
      <div v-if="lastFailure" class="alert">
        <strong>最近一次任务执行失败</strong>
        <p>{{ lastFailure.message }}</p>
        <p class="muted small-note">
          worker 显示 idle 只表示它当前没有在轮询/等待新任务，不表示任务没有被处理。
          {{ failureGuidance.detail }}
        </p>
        <button class="secondary" @click="$emit('openAgents')">{{ failureGuidance.actionLabel }}</button>
      </div>
      <p v-if="transcriptLoading" class="muted small-note">正在加载 session transcript…</p>
      <div ref="messagesEl" class="chat-messages" @scroll.passive="onMessagesScroll">
        <p v-if="messages.length === 0" class="muted">
          先选择 Workspace、执行 Agent 和 AgentSession，再在下方输入任务。SHE 会写入 workspace/task target，并按所选 sandbox agent 执行。
          Topic 标签可选，只用于归类。
        </p>
        <ChatMessageItem
          v-for="message in messages"
          :key="message.id"
          :message="message"
          :selected-session-id="selectedSessionId"
          @reply="replyInteraction"
          @decide-approval="decideApproval"
          @open-approvals="$emit('openApprovals')"
        />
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
      <div v-if="taskId" class="job-actions chat-active-task">
        <span class="muted small-note">当前任务 <code>{{ taskId }}</code></span>
        <button class="secondary" :disabled="cancelTaskBusy" @click="cancelActiveTask">
          {{ cancelTaskBusy ? '取消中…' : '取消当前任务' }}
        </button>
      </div>
      <div class="chat-compose">
        <textarea v-model="input" rows="4" placeholder="描述要交给 agent 的工作…" @keydown.ctrl.enter.prevent="submit" @keydown.meta.enter.prevent="submit"></textarea>
        <button class="primary" :disabled="sending || input.trim() === ''" @click="submit">
          {{ sending ? '发送中…' : '布置任务' }}
        </button>
      </div>
      <p class="muted small-note">Ctrl/Cmd + Enter 发送。模型选择只保存 provider/model/variant/effort 等非 secret 参数；API key 不进入 PWA。</p>
    </div>
  </section>
</template>

<style scoped>
.chat-scope-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; align-items: end; }
.chat-scope-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.chat-scope-create { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 10px; align-items: end; }
.chat-scope-create input { width: 100%; }
.topic-picker-row { display: flex; gap: 6px; align-items: center; }
.topic-picker-row select { flex: 1 1 auto; min-width: 0; }
.chat-topic-filter { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 8px; }
.chat-topic-filter input { flex: 1 1 220px; max-width: 420px; }
@media (max-width: 720px) { .chat-scope-create { grid-template-columns: 1fr; } }
</style>
