<script setup lang="ts">
import { computed } from 'vue'
import type { AgentCapabilityProfileView } from '@she/protocol'

const props = defineProps<{
  profile?: AgentCapabilityProfileView | undefined
  compact?: boolean
}>()

const teamToolsLabel = computed(() => {
  const value = props.profile?.teamTools
  if (value === 'full') return 'Coordinator（完整 Team MCP）'
  if (value === 'readonly') return 'Worker（仅回复 Coordinator / 自己的任务）'
  return '无 Team MCP'
})

const rows = computed(() => [
  { key: 'execute', label: '可执行任务', checked: props.profile?.canExecute === true },
  { key: 'entry', label: '可作会话入口', checked: props.profile?.canBeEntry === true },
  {
    key: 'coordinate',
    label: '可被选为 Team Coordinator（实际角色由 Team 设置决定）',
    checked: props.profile?.canCoordinate === true && props.profile?.teamTools === 'full',
  },
  { key: 'teamTools', label: `Team 工具：${teamToolsLabel.value}`, checked: props.profile?.teamTools !== 'none' && props.profile?.teamTools !== undefined },
])
</script>

<template>
  <div :class="['agent-capability-matrix', { compact }]">
    <div v-if="profile === undefined" class="capability-empty muted">能力信息未探测</div>
    <template v-else>
      <div v-for="row in rows" :key="row.key" class="capability-row">
        <span :class="['capability-check', row.checked ? 'checked' : 'unchecked']">{{ row.checked ? '✓' : '—' }}</span>
        <span>{{ row.label }}</span>
      </div>
      <small class="muted capability-reason">{{ profile.reason || `source: ${profile.source}` }}</small>
    </template>
  </div>
</template>

<style scoped>
.agent-capability-matrix { display: flex; flex-direction: column; gap: 4px; padding: 8px 10px; border: 1px solid #334155; border-radius: 8px; background: #0b1220; }
.agent-capability-matrix.compact { padding: 6px 8px; }
.capability-row { display: flex; align-items: center; gap: 8px; font-size: 12px; }
.capability-check { width: 18px; height: 18px; display: inline-flex; align-items: center; justify-content: center; border-radius: 4px; font-weight: 700; }
.capability-check.checked { color: #052e16; background: #4ade80; }
.capability-check.unchecked { color: #94a3b8; background: #1e293b; border: 1px solid #475569; }
.capability-reason { line-height: 1.35; }
.capability-empty { font-size: 12px; }
</style>
