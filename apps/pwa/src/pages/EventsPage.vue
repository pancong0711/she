<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { EventInspectorItemView, EventInspectorPageView } from '../api'
import { loadEventInspector } from '../api'
import { jsonPreview, relativeTime } from '../format'
import VirtualList from '../components/VirtualList.vue'

const page = ref<EventInspectorPageView | null>(null)
const aggregateType = ref('')
const aggregateId = ref('')
/** Manual cursor input; only committed by "应用筛选" or page navigation. */
const cursorInput = ref('')
/** Cursor that produced the currently displayed page. */
const appliedCursor = ref('')
const cursorHistory = ref<string[]>([])
const limit = ref(100)
/** Limit used by the currently displayed page. */
const appliedLimit = ref(100)
const loading = ref(false)
const error = ref('')
const selectedEvent = ref<EventInspectorItemView | null>(null)
const listRevision = ref(0)
let requestVersion = 0

type FetchPageResult = 'ok' | 'failed' | 'superseded'

const events = computed(() => page.value?.events ?? [])
const pageNumber = computed(() => cursorHistory.value.length + 1)
const canPrevious = computed(() => cursorHistory.value.length > 0)
const canNext = computed(() => page.value?.hasMore === true && page.value.nextCursor !== null)
const eventJson = computed(() => selectedEvent.value === null ? '' : JSON.stringify(selectedEvent.value.payload, null, 2))
const pageResetKey = computed(() => `${String(listRevision.value)}:${appliedCursor.value}:${String(appliedLimit.value)}`)

function normalizeLimit(value: unknown): number {
  // Clearing a numeric input produces '' (or null in some browsers); keep the
  // default instead of coercing it to 0 and silently clamping to one row.
  if (value === '' || value === null || value === undefined) return 100
  const raw = Number(value)
  if (!Number.isFinite(raw)) return 100
  return Math.min(500, Math.max(1, Math.trunc(raw)))
}

async function fetchPage(targetCursor: string): Promise<FetchPageResult> {
  const normalizedCursor = targetCursor.trim()
  const version = ++requestVersion
  loading.value = true
  error.value = ''
  try {
    const safeLimit = normalizeLimit(limit.value)
    limit.value = safeLimit
    const result = await loadEventInspector({
      ...(aggregateType.value.trim() === '' ? {} : { aggregateType: aggregateType.value.trim() }),
      ...(aggregateId.value.trim() === '' ? {} : { aggregateId: aggregateId.value.trim() }),
      ...(normalizedCursor === '' ? {} : { cursor: normalizedCursor }),
      limit: safeLimit,
    })
    if (version !== requestVersion) return 'superseded'
    page.value = result
    appliedCursor.value = normalizedCursor
    appliedLimit.value = safeLimit
    cursorInput.value = normalizedCursor
    selectedEvent.value = null
    listRevision.value += 1
    return 'ok'
  } catch (cause) {
    if (version !== requestVersion) return 'superseded'
    error.value = cause instanceof Error ? cause.message : String(cause)
    return 'failed'
  } finally {
    if (version === requestVersion) loading.value = false
  }
}

async function applyFilters(): Promise<void> {
  if (loading.value) return
  const result = await fetchPage(cursorInput.value)
  if (result === 'ok') cursorHistory.value = []
}

async function resetFilters(): Promise<void> {
  if (loading.value) return
  const previous = {
    aggregateType: aggregateType.value,
    aggregateId: aggregateId.value,
    cursorInput: cursorInput.value,
  }
  aggregateType.value = ''
  aggregateId.value = ''
  cursorInput.value = ''
  const result = await fetchPage('')
  if (result === 'ok') {
    cursorHistory.value = []
  } else if (result === 'failed') {
    aggregateType.value = previous.aggregateType
    aggregateId.value = previous.aggregateId
    cursorInput.value = previous.cursorInput
  }
}

async function nextPage(): Promise<void> {
  if (loading.value || !canNext.value || page.value?.nextCursor === null || page.value?.nextCursor === undefined) return
  const previousCursor = appliedCursor.value
  const result = await fetchPage(page.value.nextCursor)
  if (result === 'ok') cursorHistory.value = [...cursorHistory.value, previousCursor]
}

async function previousPage(): Promise<void> {
  if (loading.value || !canPrevious.value) return
  const target = cursorHistory.value.at(-1) ?? ''
  const result = await fetchPage(target)
  if (result === 'ok') cursorHistory.value = cursorHistory.value.slice(0, -1)
}

function refresh(): void {
  if (loading.value) return
  void fetchPage(appliedCursor.value)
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
      <label>Cursor<input v-model="cursorInput" placeholder="evt:123（可选）" /></label>
      <label>Limit<input v-model.number="limit" type="number" min="1" max="500" /></label>
    </div>
    <div class="job-actions event-pager">
      <button class="primary" :disabled="loading" @click="applyFilters">应用筛选</button>
      <button class="secondary" :disabled="loading" @click="resetFilters">清空筛选</button>
      <button class="secondary" :disabled="loading || !canPrevious" @click="previousPage">上一页</button>
      <button class="secondary" :disabled="loading || !canNext" @click="nextPage">下一页</button>
      <span class="muted small-note">第 {{ pageNumber }} 页 · 每页最多 {{ appliedLimit }} 条</span>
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
