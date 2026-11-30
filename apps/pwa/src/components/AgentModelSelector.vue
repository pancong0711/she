<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { AgentDiagnosticsView, AgentInstanceView } from '../api'
import { loadAgentDiagnostics, updateAgentRegistration } from '../api'

const props = defineProps<{
  readonly diagnostics: AgentDiagnosticsView
}>()

const emit = defineEmits<{
  updated: [agent: AgentInstanceView, diagnostics: AgentDiagnosticsView]
}>()

const selectionKey = ref('')
const variant = ref('')
const effort = ref('')
const saving = ref(false)
const error = ref('')
const message = ref('')

const selectedModel = computed(() => props.diagnostics.models.find(model => `${model.providerId}/${model.modelId}` === selectionKey.value))
const variants = computed(() => selectedModel.value?.variants ?? [])

function syncFromDiagnostics(): void {
  const configured = props.diagnostics.agent.model
  selectionKey.value = configured === undefined ? '' : `${configured.providerId}/${configured.modelId}`
  variant.value = configured?.variant ?? ''
  effort.value = configured?.effort ?? ''
  error.value = ''
  message.value = ''
}

watch(() => props.diagnostics.agent.id, syncFromDiagnostics, { immediate: true })
watch(selectionKey, () => {
  if (variant.value !== '' && !variants.value.includes(variant.value)) variant.value = ''
})

async function apply(): Promise<void> {
  if (saving.value) return
  const option = selectedModel.value
  if (option === undefined) {
    error.value = '请选择一个模型。'
    return
  }
  saving.value = true
  error.value = ''
  message.value = ''
  try {
    const updated = await updateAgentRegistration(props.diagnostics.agent.id, {
      model: {
        providerId: option.providerId,
        modelId: option.modelId,
        ...(variant.value.trim() === '' ? {} : { variant: variant.value.trim() }),
        ...(effort.value.trim() === '' ? {} : { effort: effort.value.trim() }),
      },
    })
    const diagnostics = await loadAgentDiagnostics(props.diagnostics.agent.id)
    emit('updated', updated, diagnostics)
    message.value = '模型配置已保存。新建 AgentSession 会使用该模型；已有 session 可能保留旧模型。'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    saving.value = false
  }
}

async function clear(): Promise<void> {
  if (saving.value) return
  saving.value = true
  error.value = ''
  message.value = ''
  try {
    const updated = await updateAgentRegistration(props.diagnostics.agent.id, { model: null })
    const diagnostics = await loadAgentDiagnostics(props.diagnostics.agent.id)
    emit('updated', updated, diagnostics)
    message.value = '已清除 SHE 模型覆盖；新 session 将使用 sandbox 自身 OpenCode 默认配置。'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="model-config-card">
    <div class="section-head">
      <div>
        <h4>模型与思考强度</h4>
        <p class="muted small-note">
          模型列表来自该 agent 的 OpenCode <code>/api/model</code>。SHE 只保存非 secret 的 provider/model/variant/effort 选择。当前 provider auth 仍在 sandbox 内，属于过渡方案；目标是由宿主侧 credential broker 注入，不把 raw key 放进 sandbox。
        </p>
      </div>
      <span class="pill">{{ diagnostics.models.length }} models</span>
    </div>
    <div v-if="diagnostics.models.length === 0" class="alert">
      <strong>没有可用模型</strong>
      <p>请先在该 sandbox 内配置 OpenCode provider/auth，确认 egress 可用，然后重启 agent 服务并重新诊断。</p>
    </div>
    <div class="settings-grid">
      <label>模型
        <select v-model="selectionKey">
          <option value="">使用 agent 自身默认模型</option>
          <option v-for="model in diagnostics.models" :key="`${model.providerId}/${model.modelId}`" :value="`${model.providerId}/${model.modelId}`">
            {{ model.providerId }} / {{ model.modelId }}{{ model.name ? ` · ${model.name}` : '' }}
          </option>
        </select>
      </label>
      <label>Thinking / variant
        <select v-model="variant">
          <option value="">provider 默认</option>
          <option v-for="item in variants" :key="item" :value="item">{{ item }}</option>
        </select>
      </label>
      <label>Effort（可选；variant 为空时作为 fallback）
        <input v-model="effort" list="agent-effort-options" placeholder="例如 high" />
      </label>
      <datalist id="agent-effort-options">
        <option value="low" />
        <option value="medium" />
        <option value="high" />
        <option value="xhigh" />
      </datalist>
    </div>
    <div class="job-actions">
      <button class="primary" :disabled="saving || selectionKey === ''" @click="apply">{{ saving ? '保存中…' : '应用模型配置' }}</button>
      <button class="secondary" :disabled="saving" @click="clear">清除 SHE 覆盖</button>
    </div>
    <p v-if="message" class="success-text">{{ message }}</p>
    <p v-if="error" class="error-text">{{ error }}</p>
  </div>
</template>
