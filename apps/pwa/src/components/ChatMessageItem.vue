<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import PermissionApprovalCard from './PermissionApprovalCard.vue'
import { interactionAnswersReady, sessionStyle, type ChatMessage } from '../chat-message'

const props = defineProps<{
  readonly message: ChatMessage
  readonly selectedSessionId: string
}>()

const emit = defineEmits<{
  reply: [message: ChatMessage, answer: Readonly<Record<string, string>>]
  decideApproval: [message: ChatMessage, input: { readonly decision: 'approve' | 'reject'; readonly optionId: string }]
  openApprovals: []
}>()

const answers = reactive<Record<string, string>>({})
const answerError = computed(() => props.message.interaction === undefined
  ? ''
  : props.message.interaction.fields
    .filter(field => field.required === true && (answers[field.key]?.trim() ?? '') === '')
    .map(field => field.title)
    .join('、'))

watch(() => props.message.interaction?.interactionId, () => {
  for (const key of Object.keys(answers)) delete answers[key]
}, { immediate: true })

function submitReply(): void {
  const interaction = props.message.interaction
  if (interaction === undefined) return
  if (!interactionAnswersReady(interaction.fields, answers)) return
  const answer: Record<string, string> = {}
  for (const field of interaction.fields) {
    const value = answers[field.key]?.trim() ?? ''
    if (value !== '') answer[field.key] = value
  }
  emit('reply', props.message, answer)
}
</script>

<template>
  <div :class="['chat-message', message.role]" :style="selectedSessionId ? sessionStyle(selectedSessionId) : undefined">
    <span>{{ message.role }}</span>
    <div>
      <p>{{ message.text }}</p>
      <div v-if="message.role === 'approval' && message.approval" class="chat-approval">
        <PermissionApprovalCard
          v-if="message.approval.request.kind === 'permission'"
          :approval="message.approval"
          :busy="message.approvalBusy === true"
          @decide="emit('decideApproval', message, $event)"
        />
        <div v-else class="chat-approval-head">
          <strong>任务执行审批</strong>
          <span class="pill">{{ message.approval.status }}</span>
          <span class="pill">{{ message.approval.request.risk }}</span>
          <p class="muted small-note">{{ message.approval.request.summary }}</p>
        </div>
        <button class="secondary" @click="emit('openApprovals')">打开 Approvals 处理</button>
      </div>
      <div v-if="message.role === 'interaction' && message.interaction" class="chat-interaction">
        <p v-if="message.interaction.body" class="muted small-note">{{ message.interaction.body }}</p>
        <label v-for="field in message.interaction.fields" :key="field.key" class="chat-interaction-field">
          <span>{{ field.title }}<template v-if="field.description"> · {{ field.description }}</template></span>
          <select
            v-if="field.options && field.options.length > 0"
            v-model="answers[field.key]"
            :disabled="message.interaction.resolved === true || message.replyBusy === true"
          >
            <option value="" disabled>请选择</option>
            <option v-for="option in field.options" :key="option.value" :value="option.value">{{ option.label }}</option>
          </select>
          <input
            v-else
            v-model="answers[field.key]"
            :disabled="message.interaction.resolved === true || message.replyBusy === true"
            placeholder="输入回答"
          />
        </label>
        <div class="job-actions">
          <button
            class="primary"
            :disabled="message.interaction.resolved === true || message.replyBusy === true || answerError !== ''"
            @click="submitReply"
          >
            {{ message.replyBusy ? '提交中…' : message.interaction.resolved ? '已回复' : '提交回答' }}
          </button>
          <span v-if="answerError && message.interaction.resolved !== true" class="warn-text small-note">请填写：{{ answerError }}</span>
          <span v-if="message.interaction.resolved" class="pill succeeded">resolved</span>
        </div>
      </div>
    </div>
  </div>
</template>
