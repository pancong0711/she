<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type {
  AgentDiagnosticsView,
  AgentInstanceView,
  AgentSessionView,
  ArtifactListItem,
  GatewayHealth,
  GatewayServerEvent,
} from '../api'
import {
  artifactDownloadUrl,
  loadAgentDiagnostics,
  loadAgentRegistry,
  loadAgentSessions,
  loadArtifactText,
  loadTaskArtifacts,
  loadTopic,
  submitTaskToTarget,
  subscribeGatewayEvents,
} from '../api'
import { extractAgentReportText, pickPreferredAgentSession, renderIntentText } from '../chat'
import { formatBytes } from '../format'
import AgentModelSelector from '../components/AgentModelSelector.vue'

const props = defineProps<{
  readonly health: GatewayHealth | null
  readonly initialAgentId?: string
  readonly initialTopicId?: string
  readonly initialPrompt?: string
}>()

const emit = defineEmits<{
  openSetup: []
  openAgents: []
  topicChanged: [topicId: string]
}>()

interface ChatMessage { readonly id: string; readonly role: 'user' | 'assistant' | 'system'; text: string; readonly at: number }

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

const diagnostics = ref<AgentDiagnosticsView | null>(null)
const diagnosticsLoading = ref(false)
const diagnosticsError = ref('')
let eventAbortController: AbortController | undefined
let lastAppliedPrompt = ''

const selectedAgent = computed(() => agentRegistry.value.find(agent => agent.id === selectedAgentId.value))
const selectedSession = computed(() => sessions.value.find(session => session.id === selectedSessionId.value))
const configuredModel = computed(() => selectedAgent.value?.model)

function append(role: ChatMessage['role'], text: string): string {
  const id = crypto.randomUUID()
  messages.value.push({ id, role, text, at: Date.now() })
  return id
}

function appendDelta(text: string): void {
  if (text === '') return
  let id = streamMessageId.value
  if (id === null) {
    id = append('assistant', text)
    streamMessageId.value = id
    return
  }
  const message = messages.value.find(item => item.id === id)
  if (message === undefined) {
    streamMessageId.value = append('assistant', text)
    return
  }
  message.text += text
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

async function loadSessions(): Promise<void> {
  if (selectedAgentId.value === '') {
    sessions.value = []
    return
  }
  sessionsLoading.value = true
  try {
    sessions.value = await loadAgentSessions(
      selectedAgentId.value,
      activeTopicId.value === '' ? undefined : activeTopicId.value,
      activeTopicId.value === '' ? 'pwa:local' : undefined,
    )
    if (selectedSessionId.value !== '' && !sessions.value.some(session => session.id === selectedSessionId.value)) {
      selectedSessionId.value = ''
      sessionMode.value = 'new'
    }
    if (selectedSessionId.value === '') {
      const topicDetail = activeTopicId.value === ''
        ? undefined
        : await loadTopic(activeTopicId.value).catch(() => undefined)
      const preferredSessionId = topicDetail?.preferredSessions
        ?.find(item => item.agentId === selectedAgentId.value)
        ?.sessionId
      const persistedPreference = preferredSessionId === undefined
        ? undefined
        : sessions.value.find(session => session.id === preferredSessionId)
      const preferred = persistedPreference ?? pickPreferredAgentSession(sessions.value)
      if (preferred !== undefined) {
        selectedSessionId.value = preferred.id
        sessionMode.value = preferred.state === 'failed' || preferred.state === 'closed' ? 'resume' : 'reuse'
      }
    }
  } catch (cause) {
    sessions.value = []
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    sessionsLoading.value = false
  }
}

function changeAgent(): void {
  selectedSessionId.value = ''
  sessionMode.value = 'new'
  diagnostics.value = null
  diagnosticsError.value = ''
  void loadSessions()
}

function changeSession(): void {
  const session = selectedSession.value
  sessionMode.value = session === undefined ? 'new' : session.state === 'closed' || session.state === 'failed' ? 'resume' : 'reuse'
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
  streamMessageId.value = null
  let list: readonly ArtifactListItem[] = []
  try {
    list = await loadTaskArtifacts(task)
    artifacts.value = list
  } catch {
    // The persisted report fallback is best effort.
  }
  try {
    if (!textDeltaTaskIds.has(task)) {
      const report = list.find(item => item.fileName.toLowerCase().endsWith('.md'))
      if (report !== undefined) {
        const text = extractAgentReportText(await loadArtifactText(report.id))
        if (text !== '') {
          append('assistant', text)
          append('system', '实时 agent 文本事件未到达；本回复已从任务报告 artifact 回填。')
        } else {
          append('system', '任务已完成，但任务报告为空。请检查 OpenCode 输出与 Agents 页的 lastError。')
        }
      } else {
        append('system', '任务已完成，但没有收到 agent 文本，也没有可读取的任务报告。请检查 event stream、worker 和 OpenCode 状态。')
      }
    }
    append('system', '任务完成')
    finalizedTaskId.value = task
  } catch (cause) {
    append('system', `任务已完成，但读取最终回复失败：${cause instanceof Error ? cause.message : String(cause)}`)
    finalizedTaskId.value = task
  } finally {
    finalizingTaskId.value = null
    if (taskId.value === task) taskId.value = null
  }
}

function handleGatewayEvent(event: GatewayServerEvent): void {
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
  if (taskId.value !== null && taskEvent.taskId !== taskId.value) return
  if (taskEvent.type === 'agent.delta') {
    if (finalizedTaskId.value === taskEvent.taskId) return
    if (taskEvent.channel === 'text') textDeltaTaskIds.add(taskEvent.taskId)
    appendDelta(taskEvent.text)
    return
  }
  if (taskEvent.type === 'tool.call') {
    append('system', `tool ${taskEvent.toolName}: ${taskEvent.status}`)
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
    streamMessageId.value = null
    finalizedTaskId.value = taskEvent.taskId
    lastFailure.value = { taskId: taskEvent.taskId, message: taskEvent.error.message }
    append('system', `任务失败（${taskEvent.taskId}）：${taskEvent.error.message}`)
    void refreshArtifacts(taskEvent.taskId)
    taskId.value = null
  }
}

async function submit(): Promise<void> {
  const text = input.value.trim()
  if (text === '' || sending.value) return
  sending.value = true
  error.value = ''
  lastFailure.value = null
  input.value = ''
  append('user', text)
  streamMessageId.value = null
  taskId.value = null
  finalizedTaskId.value = null
  finalizingTaskId.value = null
  artifacts.value = []
  try {
    if (selectedAgentId.value === '') throw new Error('请先选择一个可用 Agent。')
    const result = await submitTaskToTarget({
      request: text,
      ...(activeTopicId.value === '' ? { conversationKey: 'pwa:local' } : { topicId: activeTopicId.value }),
      workspaceKey: 'pwa',
      agentId: selectedAgentId.value,
      sessionMode: sessionMode.value,
      ...(selectedSessionId.value === '' ? {} : { agentSessionId: selectedSessionId.value }),
    })
    if (finalizedTaskId.value === null) taskId.value = result.task.taskId
    activeTopicId.value = result.topicId
    emit('topicChanged', result.topicId)
    if (result.agentSessionId !== undefined) {
      selectedSessionId.value = result.agentSessionId
      sessionMode.value = 'reuse'
      void loadSessions()
    }
    append(
      'assistant',
      `Task queued: ${result.task.taskId} · topic: ${result.topicId} · session: ${result.agentSessionId ?? '-'} · target: ${selectedAgent.value?.displayName ?? selectedAgentId.value}`,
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
watch(() => props.initialTopicId, topicId => {
  const next = topicId ?? ''
  if (next === activeTopicId.value) return
  activeTopicId.value = next
  selectedSessionId.value = ''
  sessionMode.value = 'new'
  void loadSessions()
})
watch(() => props.initialPrompt, applyInitialPrompt)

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
          <h2>Agent Chat</h2>
          <p class="muted">conversation: <code>pwa:local</code> · worker: {{ health?.worker?.state ?? 'unknown' }}</p>
        </div>
        <span :class="['pill', health?.worker?.state === 'running' ? 'running' : health?.worker?.state === 'idle' ? 'succeeded' : 'failed']">
          {{ health?.worker?.enabled ? health.worker.state : 'worker disabled' }}
        </span>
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
      <AgentModelSelector v-if="diagnostics" :diagnostics="diagnostics" @updated="handleModelUpdated" />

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
      <div class="chat-messages">
        <p v-if="messages.length === 0" class="muted">
          先选择执行 Agent 和 AgentSession，再在下方输入任务。SHE 会写入 topic/task target，并按所选 sandbox agent 执行。
        </p>
        <div v-for="message in messages" :key="message.id" :class="['chat-message', message.role]">
          <span>{{ message.role }}</span>
          <p>{{ message.text }}</p>
        </div>
      </div>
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
