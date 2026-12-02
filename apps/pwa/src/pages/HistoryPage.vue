<script setup lang="ts">
import { ref, watch } from 'vue'
import TasksPage from './TasksPage.vue'
import EventsPage from './EventsPage.vue'

const props = defineProps<{
  readonly initialTaskId?: string | undefined
  readonly initialMode?: 'tasks' | 'events' | undefined
}>()

const emit = defineEmits<{
  openTask: [taskId: string]
  closeTask: []
  openSetup: []
}>()

const mode = ref<'tasks' | 'events'>(props.initialMode ?? 'tasks')

watch(() => props.initialMode, value => {
  if (value !== undefined) mode.value = value
})
</script>

<template>
  <section class="history-page">
    <div class="card history-shell">
      <div class="section-head">
        <div>
          <h2>History / 历史</h2>
          <p class="muted">Task 是操作记录与结果；Event 是同一操作的底层持久事件。两个视图共享同一份历史数据。</p>
        </div>
        <div class="job-actions">
          <button :class="mode === 'tasks' ? 'primary' : 'secondary'" @click="mode = 'tasks'">Tasks</button>
          <button :class="mode === 'events' ? 'primary' : 'secondary'" @click="mode = 'events'">Events</button>
        </div>
      </div>
    </div>
    <TasksPage
      v-if="mode === 'tasks'"
      :initial-task-id="initialTaskId"
      @open-task="taskId => emit('openTask', taskId)"
      @close-task="emit('closeTask')"
      @open-setup="emit('openSetup')"
    />
    <EventsPage v-else />
  </section>
</template>
