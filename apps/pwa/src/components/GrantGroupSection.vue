<script setup lang="ts">
defineProps<{
  readonly title: string
  readonly description?: string
  readonly count: number
  readonly emptyText: string
  readonly countLabel?: string
}>()
</script>

<template>
  <section class="grant-group-section">
    <div class="grant-group-head">
      <div>
        <h4>{{ title }}</h4>
        <p v-if="description" class="muted small-note">{{ description }}</p>
      </div>
      <div class="grant-group-head-actions">
        <span class="pill pill-muted">{{ count }} {{ countLabel ?? 'active' }}</span>
        <slot name="header-actions" />
      </div>
    </div>
    <slot v-if="count > 0" />
    <p v-else class="muted grant-group-empty">{{ emptyText }}</p>
    <slot name="footer" />
  </section>
</template>

<style scoped>
.grant-group-section { display: flex; flex-direction: column; gap: 10px; padding-top: 12px; border-top: 1px solid #334155; }
.grant-group-head { display: flex; gap: 10px; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; }
.grant-group-head h4 { margin: 0; }
.grant-group-head-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.grant-group-empty { margin: 0; }
</style>
