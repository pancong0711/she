<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { AgentDiagnosticsView, AgentInstanceView } from '../api'
import { loadAgentDiagnostics, selectAgentSessionModel, setAgentModel } from '../api'

const props = defineProps<{
  readonly diagnostics: AgentDiagnosticsView
  readonly sessionId?: string
}>()

const emit = defineEmits<{
  updated: [agent: AgentInstanceView, diagnostics: AgentDiagnosticsView]
}>()

const selectionKey = ref('')
const thinkingEffort = ref('')
const saving = ref(false)
const error = ref('')
const message = ref('')

const selectedModel = computed(() => props.diagnostics.models.find(model => `${model.providerId}/${model.modelId}` === selectionKey.value))
const managedCatalog = computed(() => props.diagnostics.info?.modelCatalog === 'managed-routes')
const variants = computed(() => selectedModel.value?.efforts ?? selectedModel.value?.variants ?? [])
const noModelHint = computed(() => {
  const discovery = props.diagnostics.checks.find(check => check.id === 'models')
  if (discovery !== undefined) return discovery.detail ?? discovery.label
  return '当前 runtime 没有返回可选模型。这可能是该 runtime 不支持模型发现，或 sandbox provider/auth 尚未配置；不一定代表 bridge 或 egress 故障。'
})
const thinkingEffortOptions = computed(() => {
  const common = ['low', 'medium', 'high', 'xhigh']
  return [...new Set([...variants.value, ...common])]
})

function syncFromDiagnostics(): void {
  const configured = props.diagnostics.agent.model
  selectionKey.value = configured === undefined ? '' : `${configured.providerId}/${configured.modelId}`
  thinkingEffort.value = configured?.variant ?? configured?.effort ?? ''
  error.value = ''
  message.value = ''
}

watch(() => props.diagnostics.agent.id, syncFromDiagnostics, { immediate: true })
watch(selectionKey, () => {
  thinkingEffort.value = ''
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
    const effortValue = thinkingEffort.value.trim()
    const useVariant = effortValue !== '' && variants.value.includes(effortValue)
    const model = {
      ...(option.routeId === undefined ? {} : { routeId: option.routeId }),
      providerId: option.providerId,
      modelId: option.modelId,
      ...(effortValue === '' ? {} : useVariant ? { variant: effortValue } : { effort: effortValue }),
    }
    if (props.sessionId !== undefined && props.sessionId !== '') {
      await selectAgentSessionModel(props.sessionId, model)
      const diagnostics = await loadAgentDiagnostics(props.diagnostics.agent.id)
      emit('updated', props.diagnostics.agent, diagnostics)
      message.value = '当前 session 模型已切换；DSH web 会立即生效，不支持 live switch 的 runtime 会在下一个 session 生效。'
      return
    }
    await setAgentModel(props.diagnostics.agent.id, model)
    const diagnostics = await loadAgentDiagnostics(props.diagnostics.agent.id)
    emit('updated', diagnostics.agent, diagnostics)
    message.value = 'Agent 默认模型已保存。新建 AgentSession 会使用该模型；已有 session 可能保留旧模型。'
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
    await setAgentModel(props.diagnostics.agent.id, null)
    const diagnostics = await loadAgentDiagnostics(props.diagnostics.agent.id)
    emit('updated', diagnostics.agent, diagnostics)
    message.value = '已清除 SHE 模型覆盖；新 session 将使用 sandbox 自身默认配置。'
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
          <template v-if="managedCatalog">当前 sandbox 通过 SHE Provider Route 使用宿主保存的上游凭据，列表只显示 Route allowlist 内可调用的模型；sandbox 内置官方 provider/模型已隐藏，避免误选后因无本地 API Key 失败。</template>
          <template v-else>模型列表来自该 agent 的 runtime 模型发现接口。</template>
          Thinking effort 是同一个语义：模型声明了 variants 时保存为 variant，否则保存为 effort fallback。SHE 只保存非 secret 的 provider/model/thinking 选择。
        </p>
      </div>
      <span class="pill">{{ diagnostics.models.length }} models</span>
    </div>
    <div v-if="diagnostics.models.length === 0" class="alert">
      <strong>没有可用模型</strong>
      <p>{{ noModelHint }}</p>
      <p class="muted small-note">Qwen Code command runtime 等旧 command runtime 不支持模型发现，会使用 sandbox 内默认模型；OpenCode、dsh、Kimi、MCode、Qwen Code 0、Claude Code 与 Codex ACP sidecar 会通过 runtime 接口返回模型。</p>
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
      <label>Thinking effort
        <input v-model="thinkingEffort" list="agent-thinking-effort-options" placeholder="provider 默认或 high" />
      </label>
      <datalist id="agent-thinking-effort-options">
        <option v-for="item in thinkingEffortOptions" :key="item" :value="item" />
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
