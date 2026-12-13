<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  readonly expiresAt?: number | undefined
  readonly revokedAt?: number | undefined
  readonly enabled?: boolean | undefined
}>()

const state = computed(() => {
  if (props.revokedAt !== undefined || props.enabled === false) return 'revoked'
  if (props.expiresAt === undefined) return 'active'
  const remaining = props.expiresAt - Date.now()
  if (remaining <= 0) return 'expired'
  if (remaining <= 60 * 60_000) return 'expiring'
  return 'active'
})

const label = computed(() => {
  if (state.value === 'revoked') return 'revoked'
  if (state.value === 'expired') return 'expired'
  if (props.expiresAt === undefined) return 'active'
  const remaining = props.expiresAt - Date.now()
  if (remaining <= 60 * 60_000) return `expires in ${String(Math.max(1, Math.ceil(remaining / 60_000)))}m`
  return `expires ${new Date(props.expiresAt).toLocaleString()}`
})
</script>

<template>
  <span :class="['pill', state === 'active' ? 'succeeded' : state === 'expiring' ? 'warn' : 'failed']">
    {{ label }}
  </span>
</template>
