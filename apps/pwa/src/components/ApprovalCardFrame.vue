<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  readonly kind: 'permission' | 'task_execution'
  readonly status: string
  readonly risk: 'low' | 'medium' | 'high' | 'critical'
  readonly summary: string
  readonly requestedBy: string
  readonly requestedAt: number
  readonly expiresAt?: number | undefined
  readonly resolvedBy?: string | undefined
  readonly resolvedAt?: number | undefined
  readonly reason?: string | undefined
}>()

const statusClass = computed(() => {
  if (props.status === 'approved') return 'succeeded'
  if (props.status === 'denied' || props.status === 'reply_failed' || props.status === 'expired') return 'failed'
  if (props.status === 'pending') return 'running'
  return ''
})

function time(value: number | undefined): string {
  return value === undefined ? '' : new Date(value).toLocaleString()
}
</script>

<template>
  <article :class="['approval-card', `risk-${risk}`]">
    <header class="approval-card-head">
      <div>
        <span class="eyebrow">{{ kind === 'permission' ? 'TOOL PERMISSION' : 'TASK APPROVAL' }}</span>
        <strong>{{ summary }}</strong>
      </div>
      <span :class="['pill', statusClass]">{{ status }}</span>
    </header>
    <div class="approval-meta">
      <span>requested by <b>{{ requestedBy }}</b></span>
      <span>at <b>{{ time(requestedAt) }}</b></span>
      <span v-if="expiresAt">expires <b>{{ time(expiresAt) }}</b></span>
      <span v-if="resolvedBy">resolved by <b>{{ resolvedBy }}</b></span>
      <span v-if="resolvedAt">resolved at <b>{{ time(resolvedAt) }}</b></span>
    </div>
    <p v-if="reason" class="muted small-note">{{ reason }}</p>
    <slot />
  </article>
</template>

<style scoped>
.approval-card {
  border: 1px solid var(--border, #d6d6d6);
  border-left: 4px solid #8a8a8a;
  border-radius: 10px;
  padding: 12px;
  background: var(--surface, #fff);
}
.approval-card.risk-medium { border-left-color: #d99a00; }
.approval-card.risk-high { border-left-color: #d4552b; }
.approval-card.risk-critical { border-left-color: #b00020; }
.approval-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.approval-card-head strong { display: block; margin-top: 2px; }
.approval-meta { display: flex; flex-wrap: wrap; gap: 8px 14px; margin: 10px 0; color: #666; font-size: 12px; }
</style>
