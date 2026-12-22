<script setup lang="ts">
import { computed } from 'vue'
import { permissionApprovalCardView } from '@she/approval/card'
import type { ApprovalRecord } from '@she/approval'
import type { AnyApprovalView } from '@she/protocol'
import ApprovalCardFrame from './ApprovalCardFrame.vue'

const props = defineProps<{
  readonly approval: AnyApprovalView
  readonly busy?: boolean
}>()

const emit = defineEmits<{
  decide: [input: { readonly decision: 'approve' | 'reject'; readonly optionId: string }]
}>()

const view = computed(() => permissionApprovalCardView(props.approval as unknown as ApprovalRecord))
const pending = computed(() => props.approval.status === 'pending')

function decisionFor(effect: string): 'approve' | 'reject' | undefined {
  if (effect === 'approve') return 'approve'
  if (effect === 'reject' || effect === 'cancel') return 'reject'
  return undefined
}
</script>

<template>
  <ApprovalCardFrame
    v-if="view"
    kind="permission"
    :status="view.frame.status"
    :risk="view.frame.risk"
    :summary="view.frame.summary"
    :requested-by="view.frame.requestedBy"
    :requested-at="view.frame.requestedAt"
    :expires-at="view.frame.expiresAt"
    :resolved-by="view.frame.resolvedBy"
    :resolved-at="view.frame.resolvedAt"
    :reason="view.frame.reason"
  >
    <div class="approval-body">
      <div class="approval-action">
        <code>{{ view.body.toolName }}</code>
        <span>{{ view.body.actionKind }}</span>
        <strong>{{ view.body.actionPreview }}</strong>
      </div>
      <p v-if="view.body.policy" class="muted small-note">
        policy: {{ view.body.policy.decision }} · {{ view.body.policy.ruleId }} · {{ view.body.policy.reason }}
      </p>
      <p v-if="view.frame.routing" class="muted small-note">
        routing: {{ view.frame.routing.target }} · {{ view.frame.routing.reason }}
        <template v-if="view.frame.routing.grantId"> · grant {{ view.frame.routing.grantId }}</template>
        <template v-if="view.frame.routing.detail"> · {{ view.frame.routing.detail }}</template>
      </p>
      <div class="approval-actions">
        <button
          v-for="option in view.body.options"
          :key="option.optionId"
          :class="option.effect === 'approve' ? 'primary' : 'secondary'"
          :disabled="!pending || busy === true || option.scope === 'session' || decisionFor(option.effect) === undefined"
          :title="option.scope === 'session' ? '首版不支持 session-wide allow，请选择 once 选项' : undefined"
          @click="decisionFor(option.effect) && option.scope === 'once' && emit('decide', { decision: decisionFor(option.effect)!, optionId: option.optionId })"
        >
          {{ option.label }}{{ option.scope === 'session' ? '（暂不支持）' : '' }}
        </button>
        <span v-if="!pending" class="pill succeeded">resolved</span>
      </div>
    </div>
  </ApprovalCardFrame>
</template>

<style scoped>
.approval-body { margin-top: 8px; }
.approval-action { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.approval-action strong { word-break: break-all; }
.approval-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 12px; }
</style>
