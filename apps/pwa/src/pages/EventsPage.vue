<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { EventInspectorItemView, EventInspectorPageView } from '../api'
import { loadEventInspector } from '../api'
import { jsonPreview, relativeTime } from '../format'

const page = ref<EventInspectorPageView | null>(null)
const aggregateType = ref('')
const aggregateId = ref('')
const cursor = ref('')
const limit = ref(100)
const loading = ref(false)
const error = ref('')

const events = computed(() => page.value?.events ?? [])

async function refresh(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    page.value = await loadEventInspector({
      ...(aggregateType.value.trim() === '' ? {} : { aggregateType: aggregateType.value.trim() }),
      ...(aggregateId.value.trim() === '' ? {} : { aggregateId: aggregateId.value.trim() }),
      ...(cursor.value.trim() === '' ? {} : { cursor: cursor.value.trim() }),
      limit: limit.value,
    })
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loading.value = false
  }
}

function nextPage(): void {
  if (page.value?.nextCursor) {
    cursor.value = page.value.nextCursor
    void refresh()
  }
}

function resetFilters(): void {
  aggregateType.value = ''
  aggregateId.value = ''
  cursor.value = ''
  void refresh()
}

onMounted(() => { void refresh() })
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
    <div class="job-actions">
      <button class="primary" :disabled="loading" @click="refresh">应用筛选</button>
      <button class="secondary" :disabled="loading" @click="resetFilters">清空筛选</button>
      <button class="secondary" :disabled="loading || !page?.hasMore" @click="nextPage">下一页</button>
    </div>
    <p v-if="error" class="error-text">{{ error }}</p>
    <p v-if="events.length === 0 && !loading" class="muted">没有匹配事件。</p>
    <ul v-else class="task-list event-list">
      <li v-for="event in events" :key="event.eventId">
        <div class="event-meta">
          <span class="pill">{{ event.type }}</span>
          <small><code>{{ event.cursor }}</code> · seq {{ event.sequence }} · {{ relativeTime(event.occurredAt) }}</small>
          <small>{{ event.aggregateType }} / <code>{{ event.aggregateId }}</code></small>
        </div>
        <pre class="task-event-json"><code>{{ jsonPreview(event.payload) }}</code></pre>
      </li>
    </ul>
    <p v-if="page" class="muted small-note">next cursor: <code>{{ page.nextCursor ?? '-' }}</code> · hasMore {{ page.hasMore }}</p>
  </section>
</template>

<style scoped>
.event-list li { align-items: stretch; flex-direction: column; }
.event-meta { display: flex; flex-wrap: wrap; gap: 0.5rem 1rem; align-items: center; }
</style>
