<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { AgentSessionView, ConversationBindingView, GatewayTaskSnapshot, TopicDetailView, TopicSummaryView } from '../api'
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
import { addTopicTags, filterTopicsByQuery, removeTopicTag } from '../topic-labels'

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
  description: '',
  defaultAgentId: 'opencode',
  tags: [] as string[],
})
const createTagInput = ref('')
const editBusy = ref(false)
const editError = ref('')
const editDraft = ref({
  title: '',
  description: '',
  defaultAgentId: '',
  tags: [] as string[],
})
const editTagInput = ref('')
const topicSearch = ref('')
const filteredTopics = computed(() => filterTopicsByQuery(topics.value, topicSearch.value))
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
    description: topic.description ?? '',
    defaultAgentId: topic.defaultAgentId ?? '',
    tags: [...(topic.tags ?? [])],
  }
  editTagInput.value = ''
  bindingDraft.value = { conversationKey: '', channel: 'pwa', displayName: '', externalChatId: '' }
  sessionDraft.value = {
    agentId: topic.defaultAgentId ?? 'opencode',
    adapterId: topic.defaultAgentId ?? 'opencode',
    sandboxName: '',
    externalSessionId: '',
    workspaceKey: '',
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
  if (title === '') {
    createError.value = '标题不能为空。'
    return
  }
  createBusy.value = true
  createError.value = ''
  try {
    const created = await createTopic({
      title,
      ...(createDraft.value.description.trim() === '' ? {} : { description: createDraft.value.description.trim() }),
      ...(createDraft.value.defaultAgentId.trim() === '' ? {} : { defaultAgentId: createDraft.value.defaultAgentId.trim() }),
      ...(createDraft.value.tags.length === 0 ? {} : { tags: [...createDraft.value.tags] }),
    })
    selected.value = created
    applyEditDraft(created)
    emit('openTopic', created.id)
    mutationMessage.value = `已创建标签 ${created.id}。`
    createOpen.value = false
    createDraft.value = { title: '', description: '', defaultAgentId: 'opencode', tags: [] }
    createTagInput.value = ''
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
  if (title === '') {
    editError.value = '标题不能为空。'
    return
  }
  editBusy.value = true
  editError.value = ''
  try {
    selected.value = await updateTopic(selected.value.id, {
      title,
      description: editDraft.value.description.trim() === '' ? null : editDraft.value.description.trim(),
      defaultAgentId: editDraft.value.defaultAgentId.trim() === '' ? null : editDraft.value.defaultAgentId.trim(),
      tags: editDraft.value.tags.length === 0 ? null : [...editDraft.value.tags],
    })
    applyEditDraft(selected.value)
    await refreshList()
    mutationMessage.value = '标签元数据已保存。'
  } catch (cause) {
    editError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    editBusy.value = false
  }
}

function addCreateTag(): void {
  const next = addTopicTags(createDraft.value.tags, createTagInput.value)
  createDraft.value.tags = [...next]
  createTagInput.value = ''
}

function removeCreateTag(tag: string): void {
  createDraft.value.tags = [...removeTopicTag(createDraft.value.tags, tag)]
}

function addEditTag(): void {
  const next = addTopicTags(editDraft.value.tags, editTagInput.value)
  editDraft.value.tags = [...next]
  editTagInput.value = ''
}

function removeEditTag(tag: string): void {
  editDraft.value.tags = [...removeTopicTag(editDraft.value.tags, tag)]
}

async function setStatus(status: 'active' | 'paused' | 'archived'): Promise<void> {
  if (selected.value === null) return
  if (status === 'archived' && !window.confirm(`归档标签 ${selected.value.id}？历史 task/artifact 不会被删除。`)) return
  mutationMessage.value = ''
  try {
    selected.value = status === 'archived'
      ? await archiveTopic(selected.value.id)
      : await updateTopic(selected.value.id, { status })
    applyEditDraft(selected.value)
    await refreshList()
    mutationMessage.value = `标签状态已设为 ${status}。`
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
  if (!window.confirm(`清空标签“${selected.value.title}”下所有会话的聊天历史？Task/Event/Artifact 与审计记录不会删除。`)) return
  sessionBusy.value = true
  sessionError.value = ''
  try {
    await clearTopicHistory(selected.value.id)
    await openTopic(selected.value.id)
    mutationMessage.value = '已清空该标签下的聊天历史；底层历史仍保留在 History。'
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
      <h2>标签需要控制面</h2>
      <p class="muted">{{ error || '先连接 companion 并启动 control plane。' }}</p>
      <button class="primary" @click="$emit('openSetup')">打开 Install &amp; Doctor</button>
    </div>
    <template v-else>
      <div class="section-head">
        <div>
          <h2>标签</h2>
          <p class="muted">标签仅用于归类和检索，不影响执行与文件。可在这里创建/编辑标签、维护二级标签（<code>Topic.tags</code>）并查看相关任务。</p>
        </div>
        <div class="job-actions">
          <button class="primary" @click="createOpen = !createOpen">{{ createOpen ? '收起新建表单' : '新建标签' }}</button>
          <button class="secondary" :disabled="loading" @click="refreshList">刷新标签</button>
        </div>
      </div>
      <p v-if="error" class="error-text">{{ error }}</p>
      <p v-if="mutationMessage" class="success-text">{{ mutationMessage }}</p>

      <div v-if="createOpen" class="topic-editor">
        <h3>新建标签</h3>
        <div class="settings-grid">
          <label>标题<input v-model="createDraft.title" placeholder="例如：论文项目" /></label>
          <label>默认 Agent<input v-model="createDraft.defaultAgentId" placeholder="opencode" /></label>
          <label>二级标签（Topic.tags）
            <span v-if="createDraft.tags.length > 0" class="tag-chips">
              <span v-for="tag in createDraft.tags" :key="tag" class="tag-chip">
                {{ tag }}
                <button type="button" aria-label="移除标签" @click="removeCreateTag(tag)">×</button>
              </span>
            </span>
            <span class="tag-input-row">
              <input v-model="createTagInput" placeholder="输入二级标签，回车添加" @keydown.enter.prevent="addCreateTag" />
              <button type="button" class="secondary" @click="addCreateTag">添加</button>
            </span>
          </label>
          <label>描述<input v-model="createDraft.description" placeholder="项目目标、范围或备注" /></label>
        </div>
        <p class="muted small-note">标签只是可选归类，不影响执行与文件；二级标签（Topic.tags）仅作元数据，不会限制或拆分执行。</p>
        <p v-if="createError" class="error-text">{{ createError }}</p>
        <div class="job-actions">
          <button class="primary" :disabled="createBusy" @click="createTopicAction">{{ createBusy ? '创建中…' : '创建标签' }}</button>
          <button class="secondary" :disabled="createBusy" @click="createOpen = false">取消</button>
        </div>
      </div>

      <div v-if="topics.length > 0" class="topic-list-toolbar">
        <input v-model="topicSearch" placeholder="搜索标签标题 / ID / 二级标签" aria-label="搜索标签" />
        <span class="muted small-note">显示 {{ filteredTopics.length }} / {{ topics.length }} 个标签</span>
      </div>
      <p v-if="topics.length === 0 && !createOpen" class="muted">还没有标签。点击右上角“新建标签”开始。</p>
      <div v-else-if="topics.length > 0 && filteredTopics.length === 0" class="muted">
        没有匹配的标签。<button class="secondary" type="button" @click="topicSearch = ''">清除搜索</button>
      </div>
      <div v-else-if="topics.length > 0" class="support-table-wrap">
        <table class="support-table">
        <thead><tr><th>标签</th><th>二级标签</th><th>Agent / 会话</th><th>任务</th><th>更新时间</th></tr></thead>
        <tbody>
          <tr v-for="topic in filteredTopics" :key="topic.id">
            <td>
              <button class="link-button" @click="openTopic(topic.id)"><strong>{{ topic.title }}</strong></button>
              <br /><small>{{ topic.id }} · {{ topic.status }}</small>
              <div class="job-actions"><button class="secondary" @click="$emit('openChat', topic.id)">在 Chat 中继续</button></div>
            </td>
            <td>
              <span v-if="topic.tags && topic.tags.length > 0" class="tag-chips">
                <span v-for="tag in topic.tags" :key="tag" class="tag-chip">{{ tag }}</span>
              </span>
              <span v-else class="muted">—</span>
            </td>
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
            <p class="muted"><code>{{ selected.id }}</code> · <span :class="['pill', selected.status]">{{ selected.status }}</span></p>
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
          <h3>标签设置</h3>
          <div class="settings-grid">
            <label>标题<input v-model="editDraft.title" /></label>
            <label>默认 Agent<input v-model="editDraft.defaultAgentId" placeholder="留空表示未指定" /></label>
            <label>二级标签（Topic.tags）
              <span v-if="editDraft.tags.length > 0" class="tag-chips">
                <span v-for="tag in editDraft.tags" :key="tag" class="tag-chip">
                  {{ tag }}
                  <button type="button" aria-label="移除标签" @click="removeEditTag(tag)">×</button>
                </span>
              </span>
              <span class="tag-input-row">
                <input v-model="editTagInput" placeholder="输入二级标签，回车添加；全部移除后保存即清空" @keydown.enter.prevent="addEditTag" />
                <button type="button" class="secondary" @click="addEditTag">添加</button>
              </span>
            </label>
            <label>描述<input v-model="editDraft.description" /></label>
          </div>
          <p v-if="editError" class="error-text">{{ editError }}</p>
          <div class="job-actions">
            <button class="primary" :disabled="editBusy" @click="saveDetails">{{ editBusy ? '保存中…' : '保存设置' }}</button>
          </div>
        </article>

        <details class="card wide topic-advanced">
          <summary>
            <strong>高级：会话绑定与 Agent 会话管理</strong>
            <span class="muted small-note">旧 Topic 中心能力；一般无需手动维护，会话路由以 Chat 为准。</span>
          </summary>
          <div class="topic-advanced-grid">
            <article class="card">
              <h3>会话绑定</h3>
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
              <h3>Agent 会话</h3>
              <p v-if="selected.preferredSessions && selected.preferredSessions.length > 0" class="muted small-note">
                preferred:
                <span v-for="preference in selected.preferredSessions" :key="preference.agentId" class="pill">
                  {{ preference.agentId }} → {{ preference.sessionId }}
                </span>
              </p>
              <p v-if="selected.sessions.length === 0" class="muted">尚未创建 Agent 会话。</p>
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
          </div>
        </details>

        <article class="card wide">
          <h3>相关任务</h3>
          <p v-if="selected.tasks.length === 0" class="muted">该标签下还没有任务。</p>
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
    </template>
  </section>
</template>

<style scoped>
.topic-advanced > summary { cursor: pointer; }
.topic-advanced > summary .small-note { margin-left: 8px; }
.topic-advanced-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; margin-top: 12px; }
.topic-list-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin: 12px 0; }
.topic-list-toolbar input { flex: 1 1 220px; max-width: 420px; }
.tag-chips { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.tag-chip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border: 1px solid var(--border, #334155); border-radius: 999px; background: #0f172a; color: var(--text, #e2e8f0); font-size: 12px; line-height: 1.4; }
.tag-chip button { border: 0; background: transparent; color: inherit; cursor: pointer; padding: 0 1px; font: inherit; line-height: 1; }
.tag-input-row { display: flex; gap: 6px; align-items: center; }
.tag-input-row input { flex: 1 1 auto; min-width: 0; }
</style>
