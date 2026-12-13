<script setup lang="ts">
defineProps<{
  readonly title: string
  readonly subtitle?: string
}>()
</script>

<template>
  <li class="grant-summary-card">
    <div class="grant-summary-main">
      <div class="grant-summary-title">
        <strong>{{ title }}</strong>
        <slot name="badges" />
      </div>
      <small v-if="subtitle" class="muted">{{ subtitle }}</small>
      <div class="grant-summary-detail">
        <slot />
      </div>
    </div>
    <div class="grant-summary-actions">
      <slot name="actions" />
    </div>
  </li>
</template>

<style scoped>
.grant-summary-card { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 12px; align-items: center; padding: 10px; border: 1px solid #334155; border-radius: 8px; background: #0b1220aa; }
.grant-summary-main { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.grant-summary-title { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.grant-summary-detail { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; color: #94a3b8; font-size: 12px; }
.grant-summary-actions { display: flex; gap: 8px; align-items: center; }
@media (max-width: 760px) { .grant-summary-card { grid-template-columns: 1fr; } }
</style>
