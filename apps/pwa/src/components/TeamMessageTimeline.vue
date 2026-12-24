<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type {
  AgentInstanceView,
  CommunicationMessageDetailView,
  CommunicationMessageView,
} from '@she/protocol'
import { loadCommunication, retryCommunication } from '../api'
import { groupMessageThreads } from '../team-thread'
import { agentReferenceForId } from '../agent-identity'

const props = defineProps<{
  readonly messages: readonly CommunicationMessageView[]
  readonly agents: readonly AgentInstanceView[]
  readonly loading: boolean
  readonly hasMore?: boolean
  readonly loadingMore?: boolean
}>()

const emit = defineEmits<{
  refresh: []
  loadMore: []
  retried: []
}>()

const stateFilter = defineModel<string>('stateFilter', { required: true })
const detailMessage = ref<CommunicationMessageDetailView | undefined>()
const detailBusy = ref('')
const retryBusy = ref('')
const error = ref('')
const threads = computed(() => groupMessageThreads(props.messages))

watch(stateFilter, () => { emit('refresh') })

function agentLabel(agentId: string | undefined): string {
  return agentReferenceForId(agentId, props.agents, 'unknown')
}

function formatTime(value: number): string {
  return new Date(value).toLocaleString()
}

function messageSummary(message: CommunicationMessageView): string {
  return message.summary ?? message.kind
}

function messagePayloadText(message: CommunicationMessageDetailView): string {
  if (message.payload.type === 'text') return message.payload.text
  if (message.payload.type === 'task-report') return message.payload.summary
  return JSON.stringify(message.payload.json, null, 2)
}

async function toggleMessageDetail(messageId: string): Promise<void> {
  if (detailMessage.value?.id === messageId) {
    detailMessage.value = undefined
    return
  }
  detailBusy.value = messageId
  error.value = ''
  try {
    detailMessage.value = await loadCommunication(messageId)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    detailBusy.value = ''
  }
}

async function retryMessage(messageId: string): Promise<void> {
  retryBusy.value = messageId
  error.value = ''
  try {
    await retryCommunication(messageId)
    detailMessage.value = undefined
    emit('retried')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    retryBusy.value = ''
  }
}
</script>

<template>
  <article class="card">
    <div class="team-head">
      <div>
        <h3>协作消息时间线</h3>
        <p class="muted small-note">按 recipientGroupId 分页读取；当前已加载 {{ props.messages.length }} 条。</p>
      </div>
      <div class="message-actions">
        <select v-model="stateFilter">
          <option value="">全部状态</option>
          <option value="deferred">deferred</option>
          <option value="queued">queued</option>
          <option value="claimed">claimed</option>
          <option value="delivered">delivered</option>
          <option value="acked">acked</option>
          <option value="failed">failed</option>
          <option value="expired">expired</option>
          <option value="dead-letter">dead-letter</option>
        </select>
        <button class="secondary" :disabled="loading" @click="emit('refresh')">刷新消息</button>
      </div>
    </div>
    <p v-if="error" class="error-text small-note">{{ error }}</p>
    <div v-if="threads.length === 0" class="muted">当前筛选下暂无 TeamGroup 协作消息。</div>
    <div v-else class="thread-list">
      <section v-for="thread in threads" :key="thread.id" class="thread-card">
        <div class="message-head">
          <div>
            <strong>Thread</strong>
            <code class="thread-id">{{ thread.id }}</code>
          </div>
          <div class="message-actions">
            <span class="pill pill-muted">{{ thread.messages.length }} messages</span>
            <span v-for="state in thread.states" :key="state" class="pill pill-muted">{{ state }}</span>
          </div>
        </div>
        <small class="muted">
          {{ thread.participants.map(agentLabel).join(' ↔ ') }} · last {{ formatTime(thread.lastAt) }}
        </small>
        <ol class="message-list">
          <li v-for="message in thread.messages" :key="message.id">
            <div class="message-head">
              <strong>{{ message.kind }}</strong>
              <span :class="['pill', message.state === 'dead-letter' ? 'failed' : 'pill-muted']">{{ message.state }}</span>
              <span class="muted small-note">{{ formatTime(message.createdAt) }}</span>
            </div>
            <p>{{ messageSummary(message) }}</p>
            <small class="muted">
              {{ agentLabel(message.senderAgentId) }} → {{ agentLabel(message.recipientAgentId) }}
              · {{ message.priority }} · attempt {{ message.attempt }}
              <template v-if="message.parentMessageId"> · reply to {{ message.parentMessageId }}</template>
            </small>
            <p v-if="message.lastError" class="error-text small-note">{{ message.lastError }}</p>
            <div class="message-actions">
              <button class="secondary small" :disabled="detailBusy !== ''" @click="toggleMessageDetail(message.id)">
                {{ detailMessage?.id === message.id ? '收起详情' : detailBusy === message.id ? '加载中…' : '详情' }}
              </button>
              <button
                v-if="message.state === 'dead-letter' || message.state === 'failed'"
                class="danger small"
                :disabled="retryBusy !== ''"
                @click="retryMessage(message.id)"
              >
                {{ retryBusy === message.id ? '重试中…' : '重新入队' }}
              </button>
            </div>
            <div v-if="detailMessage?.id === message.id" class="message-detail">
              <div><strong>idempotencyKey</strong><code>{{ detailMessage.idempotencyKey }}</code></div>
              <div><strong>sender</strong><span>{{ detailMessage.senderAgentId }} / {{ detailMessage.senderRole }}<template v-if="detailMessage.senderGroupId"> / {{ detailMessage.senderGroupId }}</template><template v-if="detailMessage.senderSessionId"> / {{ detailMessage.senderSessionId }}</template></span></div>
              <div><strong>recipient</strong><span>{{ detailMessage.recipientAgentId }} / {{ detailMessage.recipientRole }}<template v-if="detailMessage.recipientSessionId"> / {{ detailMessage.recipientSessionId }}</template></span></div>
              <div><strong>thread</strong><span>{{ detailMessage.correlation.threadId || '—' }}</span></div>
              <div><strong>parent</strong><span>{{ detailMessage.correlation.parentMessageId || '—' }}</span></div>
              <div><strong>attempt</strong><span>{{ detailMessage.attempt }}</span></div>
              <div v-if="detailMessage.lastError"><strong>lastError</strong><span class="error-text">{{ detailMessage.lastError }}</span></div>
              <div><strong>created</strong><span>{{ formatTime(detailMessage.createdAt) }}</span></div>
              <div v-if="detailMessage.claimedAt"><strong>claimed</strong><span>{{ formatTime(detailMessage.claimedAt) }}</span></div>
              <div v-if="detailMessage.deliveredAt"><strong>delivered</strong><span>{{ formatTime(detailMessage.deliveredAt) }}</span></div>
              <div v-if="detailMessage.ackedAt"><strong>acked</strong><span>{{ formatTime(detailMessage.ackedAt) }}</span></div>
              <pre>{{ messagePayloadText(detailMessage) }}</pre>
            </div>
          </li>
        </ol>
      </section>
    </div>
    <div v-if="hasMore" class="message-actions load-more">
      <button class="secondary" :disabled="loading || loadingMore === true" @click="emit('loadMore')">
        {{ loadingMore === true ? '加载更早消息中…' : '加载更早消息' }}
      </button>
    </div>
  </article>
</template>

<style scoped>
.team-head, .message-head { display: flex; gap: 10px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
.message-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.thread-list { display: flex; flex-direction: column; gap: 12px; margin-top: 12px; }
.load-more { margin-top: 12px; }
.thread-card { padding: 12px; border: 1px solid #334155; border-radius: 12px; background: #0b1220; min-width: 0; }
.thread-id { margin-left: 8px; color: #94a3b8; font-size: 12px; overflow-wrap: anywhere; }
.message-list { list-style: none; padding: 0; margin: 12px 0 0; display: flex; flex-direction: column; gap: 10px; }
.message-list li { padding: 10px; border: 1px solid #334155; border-radius: 10px; background: #0f172a; min-width: 0; }
.message-list p { margin: 6px 0; overflow-wrap: anywhere; }
.message-detail { display: flex; flex-direction: column; gap: 6px; margin-top: 10px; padding: 10px; border-top: 1px solid #334155; background: #020617; border-radius: 8px; min-width: 0; }
.message-detail > div { display: grid; grid-template-columns: 120px minmax(0, 1fr); gap: 8px; align-items: start; }
.message-detail code, .message-detail span { overflow-wrap: anywhere; }
.message-detail pre { margin: 6px 0 0; padding: 10px; border-radius: 8px; background: #0f172a; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }
@media (max-width: 520px) {
  .message-detail > div { grid-template-columns: minmax(0, 1fr); gap: 2px; }
}
</style>
