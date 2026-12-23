<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import type { AgentSessionView, ConversationBindingView, GatewayTaskSnapshot, TopicConcurrencyPolicyView, TopicDetailView, TopicSummaryView } from '../api'
import {
  archiveTopic,
  clearSessionHistory,
  clearTopicHistory,
  closeAgentSession,
  createAgentSession,
  createConversationBinding,
  createTopic,
  loadGatewayHealth,
  loadTopic,
  loadTopics,
  resumeAgentSession,
  unbindConversation,
  updateTopic,
} from '../api'
import { relativeTime } from '../format'

const props = defineProps<{
  readonly initialTopicId?: string
}>()

const emit = defineEmits<{
  openTopic: [topicId: string]
  closeTopic: []
  openTask: [taskId: string]
  openChat: [topicId: string, sessionId?: string, workspaceId?: string]
  openSetup: []
}>()

const topics = ref<readonly TopicSummaryView[]>([])
const selected = ref<TopicDetailView | null>(null)
const online = ref(false)
const loading = ref(false)
const error = ref('')
const selectedError = ref('')
const mutationMessage = ref('')
const createOpen = ref(false)
const createBusy = ref(false)
const createError = ref('')
const createDraft = ref({
  title: '',
  workspaceKey: 'default',
  description: '',
  defaultAgentId: 'opencode',
  concurrencyPolicy: 'per-session' as TopicConcurrencyPolicyView,
  tags: '',
})
const editBusy = ref(false)
const editError = ref('')
const editDraft = ref({
  title: '',
  workspaceKey: '',
  description: '',
  defaultAgentId: '',
  concurrencyPolicy: 'serial' as TopicConcurrencyPolicyView,
  tags: '',
})
const bindingDraft = ref({ conversationKey: '', channel: 'pwa', displayName: '', externalChatId: '' })
const bindingBusy = ref(false)
const bindingError = ref('')
const sessionDraft = ref({ agentId: 'opencode', adapterId: 'opencode', sandboxName: '', externalSessionId: '', workspaceKey: '' })
const sessionBusy = ref(false)
const sessionError = ref('')

function sessionHue(sessionId: string): number {
  let hash = 0
  for (const character of sessionId) hash = (hash * 31 + character.charCodeAt(0)) % 360
  return hash
}

function sessionStyle(sessionId: string): Record<string, string> {
  return { '--session-hue': String(sessionHue(sessionId)) }
}

function sessionLabel(session: AgentSessionView): string {
  return session.agentId.split(':').slice(-1)[0] ?? session.agentId
}

function applyEditDraft(topic: TopicDetailView): void {
  editDraft.value = {
    title: topic.title,
    workspaceKey: topic.workspaceKey,
    description: topic.description ?? '',
    defaultAgentId: topic.defaultAgentId ?? '',
    concurrencyPolicy: topic.concurrencyPolicy,
    tags: topic.tags?.join(', ') ?? '',
  }
  bindingDraft.value = { conversationKey: '', channel: 'pwa', displayName: '', externalChatId: '' }
  sessionDraft.value = {
    agentId: topic.defaultAgentId ?? 'opencode',
    adapterId: topic.defaultAgentId ?? 'opencode',
    sandboxName: '',
    externalSessionId: '',
    workspaceKey: topic.workspaceKey,
  }
}

async function refreshList(): Promise<void> {
  loading.value = true
  try {
    const [health, items] = await Promise.all([loadGatewayHealth(), loadTopics()])
    online.value = health.status === 'ok'
    topics.value = items
    error.value = ''
  } catch (cause) {
    online.value = false
    topics.value = []
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loading.value = false
  }
}

async function openTopic(topicId: string): Promise<void> {
  selectedError.value = ''
  try {
    selected.value = await loadTopic(topicId)
    applyEditDraft(selected.value)
    editError.value = ''
    emit('openTopic', topicId)
  } catch (cause) {
    selected.value = null
    selectedError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

function closeTopic(): void {
  selected.value = null
  emit('closeTopic')
}

async function createTopicAction(): Promise<void> {
  if (createBusy.value) return
  const title = createDraft.value.title.trim()
  const workspaceKey = createDraft.value.workspaceKey.trim()
  if (title === '' || workspaceKey === '') {
    createError.value = '标题和 workspaceKey 不能为空。'
    return
  }
  createBusy.value = true
  createError.value = ''
  try {
    const created = await createTopic({
      title,
      workspaceKey,
      ...(createDraft.value.description.trim() === '' ? {} : { description: createDraft.value.description.trim() }),
      ...(createDraft.value.defaultAgentId.trim() === '' ? {} : { defaultAgentId: createDraft.value.defaultAgentId.trim() }),
      concurrencyPolicy: createDraft.value.concurrencyPolicy,
      ...(createDraft.value.tags.trim() === '' ? {} : { tags: createDraft.value.tags.split(',').map(tag => tag.trim()).filter(Boolean) }),
    })
    selected.value = created
    applyEditDraft(created)
    emit('openTopic', created.id)
    mutationMessage.value = `已创建 Topic ${created.id}。`
    createOpen.value = false
    createDraft.value = { title: '', workspaceKey: 'default', description: '', defaultAgentId: 'opencode', concurrencyPolicy: 'per-session', tags: '' }
    await refreshList()
  } catch (cause) {
    createError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    createBusy.value = false
  }
}

async function saveDetails(): Promise<void> {
  if (selected.value === null || editBusy.value) return
  const title = editDraft.value.title.trim()
  const workspaceKey = editDraft.value.workspaceKey.trim()
  if (title === '' || workspaceKey === '') {
    editError.value = '标题和 workspaceKey 不能为空。'
    return
  }
  editBusy.value = true
  editError.value = ''
  try {
    selected.value = await updateTopic(selected.value.id, {
      title,
      workspaceKey,
      description: editDraft.value.description.trim() === '' ? null : editDraft.value.description.trim(),
      defaultAgentId: editDraft.value.defaultAgentId.trim() === '' ? null : editDraft.value.defaultAgentId.trim(),
      concurrencyPolicy: editDraft.value.concurrencyPolicy,
      tags: editDraft.value.tags.trim() === '' ? null : editDraft.value.tags.split(',').map(tag => tag.trim()).filter(Boolean),
    })
    applyEditDraft(selected.value)
    await refreshList()
    mutationMessage.value = 'Topic 元数据已保存。'
  } catch (cause) {
    editError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    editBusy.value = false
  }
}

async function setStatus(status: 'active' | 'paused' | 'archived'): Promise<void> {
  if (selected.value === null) return
  if (status === 'archived' && !window.confirm(`归档 Topic ${selected.value.id}？历史 task/artifact 不会被删除。`)) return
  mutationMessage.value = ''
  try {
    selected.value = status === 'archived'
      ? await archiveTopic(selected.value.id)
      : await updateTopic(selected.value.id, { status })
    applyEditDraft(selected.value)
    await refreshList()
    mutationMessage.value = `Topic 状态已设为 ${status}。`
  } catch (cause) {
    editError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function addBinding(): Promise<void> {
  if (selected.value === null || bindingBusy.value) return
  const conversationKey = bindingDraft.value.conversationKey.trim()
  if (conversationKey === '') {
    bindingError.value = 'conversationKey 不能为空。'
    return
  }
  bindingBusy.value = true
  bindingError.value = ''
  try {
    await createConversationBinding(selected.value.id, {
      conversationKey,
      channel: bindingDraft.value.channel.trim() || 'unknown',
      ...(bindingDraft.value.displayName.trim() === '' ? {} : { displayName: bindingDraft.value.displayName.trim() }),
      ...(bindingDraft.value.externalChatId.trim() === '' ? {} : { externalChatId: bindingDraft.value.externalChatId.trim() }),
    })
    await openTopic(selected.value.id)
    await refreshList()
    mutationMessage.value = `已绑定 ${conversationKey}。`
  } catch (cause) {
    bindingError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    bindingBusy.value = false
  }
}

async function removeBinding(binding: ConversationBindingView): Promise<void> {
  if (!window.confirm(`解绑 ${binding.conversationKey}？`)) return
  bindingBusy.value = true
  bindingError.value = ''
  try {
    await unbindConversation(binding.id)
    if (selected.value !== null) await openTopic(selected.value.id)
    await refreshList()
    mutationMessage.value = `已解绑 ${binding.conversationKey}。`
  } catch (cause) {
    bindingError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    bindingBusy.value = false
  }
}

async function addSession(): Promise<void> {
  if (selected.value === null || sessionBusy.value) return
  const agentId = sessionDraft.value.agentId.trim()
  if (agentId === '') {
    sessionError.value = 'agentId 不能为空。'
    return
  }
  sessionBusy.value = true
  sessionError.value = ''
  try {
    await createAgentSession(selected.value.id, {
      agentId,
      adapterId: sessionDraft.value.adapterId.trim() || agentId,
      ...(sessionDraft.value.sandboxName.trim() === '' ? {} : { sandboxName: sessionDraft.value.sandboxName.trim() }),
      ...(sessionDraft.value.externalSessionId.trim() === '' ? {} : { externalSessionId: sessionDraft.value.externalSessionId.trim() }),
      ...(sessionDraft.value.workspaceKey.trim() === '' ? {} : { workspaceKey: sessionDraft.value.workspaceKey.trim() }),
      state: 'idle',
    })
    await openTopic(selected.value.id)
    await refreshList()
    mutationMessage.value = `已为 ${agentId} 创建 AgentSession。`
  } catch (cause) {
    sessionError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    sessionBusy.value = false
  }
}

async function changeSessionState(session: AgentSessionView, action: 'resume' | 'close'): Promise<void> {
  if (sessionBusy.value) return
  if (action === 'close' && !window.confirm(`关闭 session ${session.id}？历史 task 不会删除。`)) return
  sessionBusy.value = true
  sessionError.value = ''
  try {
    if (action === 'resume') await resumeAgentSession(session.id)
    else await closeAgentSession(session.id)
    if (selected.value !== null) await openTopic(selected.value.id)
    mutationMessage.value = action === 'resume' ? 'Session 已恢复为 idle。' : 'Session 已关闭。'
  } catch (cause) {
    sessionError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    sessionBusy.value = false
  }
}

async function clearSessionHistoryAction(session: AgentSessionView): Promise<void> {
  if (sessionBusy.value) return
  if (!window.confirm(`清空 ${session.id} 的 Chat 历史？Task/Event/Artifact 与审计记录不会删除。`)) return
  sessionBusy.value = true
  sessionError.value = ''
  try {
    await clearSessionHistory(session.id)
    if (selected.value !== null) await openTopic(selected.value.id)
    mutationMessage.value = `已清空 ${session.id} 的 Chat 历史；底层历史仍保留。`
  } catch (cause) {
    sessionError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    sessionBusy.value = false
  }
}

async function clearTopicHistoryAction(): Promise<void> {
  if (selected.value === null || sessionBusy.value) return
  if (!window.confirm(`清空 ${selected.value.title} 下所有 session 的 Chat 历史？Task/Event/Artifact 与审计记录不会删除。`)) return
  sessionBusy.value = true
  sessionError.value = ''
  try {
    await clearTopicHistory(selected.value.id)
    await openTopic(selected.value.id)
    mutationMessage.value = '已清空本 Topic 的 Chat 历史；底层历史仍保留在 History。'
  } catch (cause) {
    sessionError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    sessionBusy.value = false
  }
}

function openTopicTask(task: GatewayTaskSnapshot): void {
  emit('openTask', task.taskId)
}

onMounted(() => {
  void refreshList().then(() => {
    if (props.initialTopicId !== undefined && props.initialTopicId !== '') void openTopic(props.initialTopicId)
  })
})

watch(() => props.initialTopicId, topicId => {
  if (topicId === undefined || topicId === '') {
    selected.value = null
    return
  }
  if (selected.value?.id !== topicId) void openTopic(topicId)
})
</script>

<template>
  <section class="card">
    <div v-if="!online" class="offline-card compact">
      <h2>Topics 需要控制面</h2>
      <p class="muted">{{ error || '先连接 companion 并启动 control plane。' }}</p>
      <button class="primary" @click="$emit('openSetup')">打开 Install &amp; Doctor</button>
    </div>
    <template v-else>
      <div class="section-head">
        <div>
          <h2>Topics / 项目</h2>
          <p class="muted">Topic 是项目容器。这里可创建/编辑 Topic、绑定 conversation、创建/恢复/关闭 AgentSession，并查看 tasks。</p>
        </div>
        <div class="job-actions">
          <button class="primary" @click="createOpen = !createOpen">{{ createOpen ? '收起新建表单' : '新建 Topic' }}</button>
          <button class="secondary" :disabled="loading" @click="refreshList">刷新 Topics</button>
        </div>
      </div>
      <p v-if="error" class="error-text">{{ error }}</p>
      <p v-if="mutationMessage" class="success-text">{{ mutationMessage }}</p>

      <div v-if="createOpen" class="topic-editor">
        <h3>新建 Topic</h3>
        <div class="settings-grid">
          <label>标题<input v-model="createDraft.title" placeholder="例如：论文项目" /></label>
          <label>Workspace key<input v-model="createDraft.workspaceKey" placeholder="default" /></label>
          <label>默认 Agent<input v-model="createDraft.defaultAgentId" placeholder="opencode" /></label>
          <label>并发策略
            <select v-model="createDraft.concurrencyPolicy">
              <option value="serial">serial（Topic 串行）</option>
              <option value="per-agent">per-agent</option>
              <option value="per-session">per-session（推荐）</option>
              <option value="parallel">parallel（高风险）</option>
            </select>
          </label>
          <label>标签（逗号分隔）<input v-model="createDraft.tags" placeholder="research, writing" /></label>
          <label>描述<input v-model="createDraft.description" placeholder="项目目标、范围或备注" /></label>
        </div>
        <p class="muted small-note">per-session 允许不同 AgentSession 并行，同一 session 仍然串行；parallel 仅适合明确知道写入冲突风险的项目。</p>
        <p v-if="createError" class="error-text">{{ createError }}</p>
        <div class="job-actions">
          <button class="primary" :disabled="createBusy" @click="createTopicAction">{{ createBusy ? '创建中…' : '创建 Topic' }}</button>
          <button class="secondary" :disabled="createBusy" @click="createOpen = false">取消</button>
        </div>
      </div>

      <p v-if="topics.length === 0 && !createOpen" class="muted">还没有 Topic。点击右上角“新建 Topic”开始。</p>
      <div v-else-if="topics.length > 0" class="support-table-wrap">
        <table class="support-table">
        <thead><tr><th>Topic</th><th>Workspace</th><th>Agents / Sessions</th><th>Tasks</th><th>Updated</th></tr></thead>
        <tbody>
          <tr v-for="topic in topics" :key="topic.id">
            <td>
              <button class="link-button" @click="openTopic(topic.id)"><strong>{{ topic.title }}</strong></button>
              <br /><small>{{ topic.id }} · {{ topic.status }} · {{ topic.concurrencyPolicy }}</small>
              <div class="job-actions"><button class="secondary" @click="$emit('openChat', topic.id)">在 Chat 中继续</button></div>
            </td>
            <td><code>{{ topic.workspaceKey }}</code></td>
            <td>{{ topic.counts.agents }} agents / {{ topic.counts.sessions }} sessions</td>
            <td>{{ topic.counts.tasks }} total · {{ topic.counts.runningTasks }} running</td>
            <td>{{ relativeTime(topic.updatedAt) }}</td>
          </tr>
        </tbody>
        </table>
      </div>

      <p v-if="selectedError" class="error-text">{{ selectedError }}</p>
      <div v-if="selected" class="topic-detail">
        <div class="section-head">
          <div>
            <h3>{{ selected.title }}</h3>
            <p class="muted"><code>{{ selected.id }}</code> · <span :class="['pill', selected.status]">{{ selected.status }}</span> · {{ selected.concurrencyPolicy }}</p>
          </div>
          <div class="job-actions">
            <button v-if="selected.status !== 'active'" class="secondary" @click="setStatus('active')">恢复为 active</button>
            <button v-if="selected.status === 'active'" class="secondary" @click="setStatus('paused')">暂停</button>
            <button class="secondary" :disabled="selected.status === 'archived'" @click="setStatus('archived')">归档</button>
            <button class="primary" @click="$emit('openChat', selected.id)">在 Chat 中继续</button>
            <button class="secondary danger" :disabled="sessionBusy" @click="clearTopicHistoryAction">清空聊天历史</button>
            <button class="secondary" @click="closeTopic">关闭详情</button>
          </div>
        </div>

        <article class="card wide topic-editor">
          <h3>Topic 设置</h3>
          <div class="settings-grid">
            <label>标题<input v-model="editDraft.title" /></label>
            <label>Workspace key<input v-model="editDraft.workspaceKey" /></label>
            <label>默认 Agent<input v-model="editDraft.defaultAgentId" placeholder="留空表示未指定" /></label>
            <label>并发策略
              <select v-model="editDraft.concurrencyPolicy">
                <option value="serial">serial</option>
                <option value="per-agent">per-agent</option>
                <option value="per-session">per-session</option>
                <option value="parallel">parallel</option>
              </select>
            </label>
            <label>标签（逗号分隔）<input v-model="editDraft.tags" /></label>
            <label>描述<input v-model="editDraft.description" /></label>
          </div>
          <p v-if="editError" class="error-text">{{ editError }}</p>
          <div class="job-actions">
            <button class="primary" :disabled="editBusy" @click="saveDetails">{{ editBusy ? '保存中…' : '保存设置' }}</button>
          </div>
        </article>

        <div class="grid">
          <article class="card">
            <h3>Conversation bindings</h3>
            <p v-if="selected.bindings.length === 0" class="muted">尚未绑定外部会话。</p>
            <ul v-else class="task-list">
              <li v-for="binding in selected.bindings" :key="binding.id">
                <span :class="['pill', binding.active ? 'succeeded' : 'stopped']">{{ binding.active ? binding.channel : 'inactive' }}</span>
                <div style="flex: 1">
                  <strong>{{ binding.conversationKey }}</strong><br />
                  <small>{{ binding.displayName ?? binding.externalChatId ?? '-' }} · {{ relativeTime(binding.lastSeenAt) }}</small>
                </div>
                <button v-if="binding.active" class="secondary" :disabled="bindingBusy" @click="removeBinding(binding)">解绑</button>
              </li>
            </ul>
            <div class="topic-inline-form">
              <input v-model="bindingDraft.conversationKey" placeholder="conversationKey，例如 feishu:chat-1" />
              <input v-model="bindingDraft.channel" placeholder="channel，例如 feishu / pwa / cli" />
              <input v-model="bindingDraft.displayName" placeholder="显示名（可选）" />
              <input v-model="bindingDraft.externalChatId" placeholder="externalChatId（可选）" />
              <button class="secondary" :disabled="bindingBusy" @click="addBinding">{{ bindingBusy ? '绑定中…' : '绑定 conversation' }}</button>
            </div>
            <p v-if="bindingError" class="error-text">{{ bindingError }}</p>
          </article>

          <article class="card">
            <h3>Agent sessions</h3>
            <p v-if="selected.preferredSessions && selected.preferredSessions.length > 0" class="muted small-note">
              preferred:
              <span v-for="preference in selected.preferredSessions" :key="preference.agentId" class="pill">
                {{ preference.agentId }} → {{ preference.sessionId }}
              </span>
            </p>
            <p v-if="selected.sessions.length === 0" class="muted">尚未创建 agent session。</p>
            <ul v-else class="task-list topic-session-list">
              <li v-for="session in selected.sessions" :key="session.id" class="topic-session-row" :style="sessionStyle(session.id)">
                <span class="session-color-dot"></span>
                <div style="flex: 1">
                  <strong>{{ sessionLabel(session) }} · {{ session.id }}</strong><br />
                  <small>
                    <span :class="['pill', session.state]">{{ session.state }}</span>
                    {{ session.externalSessionId ?? 'no external session' }} · {{ session.sandboxName ?? 'host' }} · {{ relativeTime(session.updatedAt) }}
                  </small>
                </div>
                <button class="primary" @click="$emit('openChat', selected.id, session.id, session.workspaceId)">进入会话</button>
                <button class="secondary" :disabled="sessionBusy" @click="clearSessionHistoryAction(session)">清空历史</button>
                <button v-if="session.state === 'closed' || session.state === 'failed'" class="secondary" :disabled="sessionBusy" @click="changeSessionState(session, 'resume')">恢复</button>
                <button v-if="session.state !== 'closed' && session.state !== 'busy' && session.state !== 'starting'" class="secondary" :disabled="sessionBusy" @click="changeSessionState(session, 'close')">关闭</button>
              </li>
            </ul>
            <div class="topic-inline-form">
              <input v-model="sessionDraft.agentId" placeholder="agentId，例如 opencode" />
              <input v-model="sessionDraft.adapterId" placeholder="adapterId（默认同 agentId）" />
              <input v-model="sessionDraft.sandboxName" placeholder="sandboxName（可选）" />
              <input v-model="sessionDraft.externalSessionId" placeholder="externalSessionId（可选）" />
              <button class="secondary" :disabled="sessionBusy" @click="addSession">{{ sessionBusy ? '创建中…' : '创建 AgentSession' }}</button>
            </div>
            <p v-if="sessionError" class="error-text">{{ sessionError }}</p>
          </article>

          <article class="card wide">
            <h3>Tasks</h3>
            <p v-if="selected.tasks.length === 0" class="muted">Topic 下还没有 task。</p>
            <ul v-else class="task-list">
              <li v-for="task in selected.tasks" :key="task.taskId">
                <span :class="['pill', task.status]">{{ task.status }}</span>
                <div style="flex: 1">
                  <button class="link-button" @click="openTopicTask(task)"><strong>#{{ task.seq }} {{ task.excerpt }}</strong></button><br />
                  <small>{{ task.taskId }} · {{ task.agentId ?? 'agent?' }} · {{ task.sandboxName ?? 'no sandbox' }}</small>
                </div>
              </li>
            </ul>
          </article>
        </div>
      </div>
    </template>
  </section>
</template>
