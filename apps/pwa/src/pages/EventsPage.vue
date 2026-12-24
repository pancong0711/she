<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { EventInspectorItemView, EventInspectorPageView } from '../api'
import { loadEventInspector } from '../api'
import { jsonPreview, relativeTime } from '../format'
import VirtualList from '../components/VirtualList.vue'

const page = ref<EventInspectorPageView | null>(null)
const aggregateType = ref('')
const aggregateId = ref('')
const cursor = ref('')
const cursorHistory = ref<string[]>([])
const limit = ref(100)
const loading = ref(false)
const error = ref('')
const selectedEvent = ref<EventInspectorItemView | null>(null)

const events = computed(() => page.value?.events ?? [])
const pageNumber = computed(() => cursorHistory.value.length + 1)
const canPrevious = computed(() => cursorHistory.value.length > 0)
const canNext = computed(() => page.value?.hasMore === true && page.value.nextCursor !== null)
const eventJson = computed(() => selectedEvent.value === null ? '' : JSON.stringify(selectedEvent.value.payload, null, 2))
const pageResetKey = computed(() => `${cursor.value}:${String(limit.value)}:${String(events.value[0]?.eventId ?? '')}`)

async function fetchPage(targetCursor: string): Promise<boolean> {
  loading.value = true
  error.value = ''
  try {
    const safeLimit = Math.min(500, Math.max(1, Math.trunc(Number(limit.value) || 100)))
    limit.value = safeLimit
    const result = await loadEventInspector({
      ...(aggregateType.value.trim() === '' ? {} : { aggregateType: aggregateType.value.trim() }),
      ...(aggregateId.value.trim() === '' ? {} : { aggregateId: aggregateId.value.trim() }),
      ...(targetCursor.trim() === '' ? {} : { cursor: targetCursor.trim() }),
      limit: safeLimit,
    })
    page.value = result
    cursor.value = targetCursor.trim()
    selectedEvent.value = null
    return true
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
    return false
  } finally {
    loading.value = false
  }
}

async function applyFilters(): Promise<void> {
  cursorHistory.value = []
  await fetchPage(cursor.value)
}

async function resetFilters(): Promise<void> {
  aggregateType.value = ''
  aggregateId.value = ''
  cursor.value = ''
  cursorHistory.value = []
  await fetchPage('')
}

async function nextPage(): Promise<void> {
  if (!canNext.value || page.value?.nextCursor === null || page.value?.nextCursor === undefined) return
  const target = page.value.nextCursor
  const previous = cursor.value
  cursorHistory.value = [...cursorHistory.value, previous]
  const ok = await fetchPage(target)
  if (!ok) cursorHistory.value = cursorHistory.value.slice(0, -1)
}

async function previousPage(): Promise<void> {
  if (!canPrevious.value || loading.value) return
  const nextHistory = [...cursorHistory.value]
  const target = nextHistory.pop() ?? ''
  const ok = await fetchPage(target)
  if (ok) cursorHistory.value = nextHistory
}

function refresh(): void {
  void fetchPage(cursor.value)
}

function selectEvent(event: EventInspectorItemView): void {
  selectedEvent.value = selectedEvent.value?.eventId === event.eventId ? null : event
}

onMounted(() => { void fetchPage('') })
</script>

<template>
  <section class="card">
    <div class="section-head">
      <div>
        <h2>Event Inspector</h2>
        <p class="muted">只读查看持久化控制面事件。可按 aggregate 过滤并检查 payload JSON。</p>
      </div>
      <button class="secondary" :disabled="loading" @click="refresh">{{ loading ? '加载中…' : '刷新' }}</button>
    </div>
    <div class="settings-grid">
      <label>Aggregate type<input v-model="aggregateType" placeholder="task / topic / artifact / schedule" /></label>
      <label>Aggregate ID<input v-model="aggregateId" placeholder="task-id / topic-id" /></label>
      <label>Cursor<input v-model="cursor" placeholder="evt:123（可选）" /></label>
      <label>Limit<input v-model.number="limit" type="number" min="1" max="500" /></label>
    </div>
    <div class="job-actions event-pager">
      <button class="primary" :disabled="loading" @click="applyFilters">应用筛选</button>
      <button class="secondary" :disabled="loading" @click="resetFilters">清空筛选</button>
      <button class="secondary" :disabled="loading || !canPrevious" @click="previousPage">上一页</button>
      <button class="secondary" :disabled="loading || !canNext" @click="nextPage">下一页</button>
      <span class="muted small-note">第 {{ pageNumber }} 页 · 每页最多 {{ limit }} 条</span>
    </div>
    <p v-if="error" class="error-text">{{ error }}</p>
    <p v-if="events.length === 0 && !loading" class="muted">没有匹配事件。</p>
    <VirtualList
      v-else
      :items="events"
      :item-height="108"
      :height="460"
      :overscan="4"
      :item-key="event => event.eventId"
      :reset-key="pageResetKey"
      aria-label="持久化控制面事件列表"
    >
      <template #default="{ item }">
        <div class="event-row" :class="{ selected: selectedEvent?.eventId === item.eventId }" @click="selectEvent(item)">
          <div class="event-meta">
            <span class="pill">{{ item.type }}</span>
            <small><code>{{ item.cursor }}</code> · seq {{ item.sequence }} · {{ relativeTime(item.occurredAt) }}</small>
            <small>{{ item.aggregateType }} / <code>{{ item.aggregateId }}</code></small>
          </div>
          <pre class="event-preview"><code>{{ jsonPreview(item.payload) }}</code></pre>
        </div>
      </template>
    </VirtualList>
    <div v-if="selectedEvent" class="event-detail">
      <div class="section-head">
        <div>
          <strong>{{ selectedEvent.type }}</strong>
          <p class="muted small-note">
            <code>{{ selectedEvent.cursor }}</code> · {{ selectedEvent.aggregateType }} / {{ selectedEvent.aggregateId }}
          </p>
        </div>
        <button class="secondary small" @click="selectedEvent = null">关闭 payload</button>
      </div>
      <pre class="event-json"><code>{{ eventJson }}</code></pre>
    </div>
    <p v-if="page" class="muted small-note">
      next cursor: <code>{{ page.nextCursor ?? '-' }}</code> · hasMore {{ page.hasMore }}
    </p>
  </section>
</template>

<style scoped>
.event-pager { align-items: center; }
.event-row {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  height: 100%;
  padding: 0.6rem 0.75rem;
  box-sizing: border-box;
  border-bottom: 1px solid var(--border, #334155);
  cursor: pointer;
  min-width: 0;
}
.event-row:hover { background: rgba(148, 163, 184, 0.08); }
.event-row.selected { background: rgba(59, 130, 246, 0.14); }
.event-meta { display: flex; flex-wrap: wrap; gap: 0.35rem 0.8rem; align-items: center; min-width: 0; }
.event-preview {
  margin: 0;
  padding: 0.35rem 0.5rem;
  border-radius: 6px;
  background: rgba(2, 6, 23, 0.62);
  font-size: 11px;
  line-height: 1.35;
  max-height: 3.7em;
  overflow: hidden;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.event-detail { margin-top: 12px; display: grid; gap: 8px; min-width: 0; }
.event-json {
  margin: 0;
  padding: 10px;
  border-radius: 8px;
  background: #0f172a;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 360px;
  overflow: auto;
  font-size: 12px;
}
</style>
