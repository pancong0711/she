<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { AgentDiagnosticsView, AgentInstanceView, AgentRuntimeStatus, GatewayHealth } from '../api'
import {
  loadAgentDiagnostics,
  loadAgentRegistry,
  loadAgentRuntime,
  loadGatewayHealth,
  refreshAgentHealth,
  updateAgentRegistration,
} from '../api'
import { relativeTime } from '../format'

const props = defineProps<{
  readonly initialAgentId?: string
}>()

const emit = defineEmits<{
  openSettings: []
  openSetup: []
  openAgent: [agentId: string]
  closeAgent: []
}>()

const health = ref<GatewayHealth | null>(null)
const runtime = ref<AgentRuntimeStatus | null>(null)
const runtimeError = ref('')
const registry = ref<readonly AgentInstanceView[]>([])
const registryError = ref('')
const busy = ref('')
const diagnostics = ref<AgentDiagnosticsView | null>(null)
const diagnosticsError = ref('')
const modelSelectionKey = ref('')
const modelVariant = ref('')
const modelEffort = ref('')
const modelSaving = ref(false)
const modelMessage = ref('')

const enabledRegistry = computed(() => registry.value.filter(agent => agent.enabled))
const selectedModelOption = computed(() => diagnostics.value?.models.find(model => `${model.providerId}/${model.modelId}` === modelSelectionKey.value))
const availableVariants = computed(() => selectedModelOption.value?.variants ?? [])

async function refresh(): Promise<void> {
  busy.value = 'refresh'
  const [healthResult, runtimeResult, registryResult] = await Promise.allSettled([
    loadGatewayHealth(),
    loadAgentRuntime(),
    loadAgentRegistry(),
  ])
  if (healthResult.status === 'fulfilled') health.value = healthResult.value
  if (runtimeResult.status === 'fulfilled') {
    runtime.value = runtimeResult.value
    runtimeError.value = ''
  } else {
    runtime.value = null
    runtimeError.value = runtimeResult.reason instanceof Error ? runtimeResult.reason.message : String(runtimeResult.reason)
  }
  if (registryResult.status === 'fulfilled') {
    registry.value = registryResult.value
    registryError.value = ''
  } else {
    registry.value = []
    registryError.value = registryResult.reason instanceof Error ? registryResult.reason.message : String(registryResult.reason)
  }
  busy.value = ''
}

async function refreshHealth(agent: AgentInstanceView): Promise<void> {
  busy.value = `health:${agent.id}`
  try {
    const updated = await refreshAgentHealth(agent.id)
    registry.value = registry.value.map(item => item.id === updated.id ? updated : item)
  } catch (cause) {
    registryError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function toggleEnabled(agent: AgentInstanceView): Promise<void> {
  busy.value = `toggle:${agent.id}`
  try {
    const updated = await updateAgentRegistration(agent.id, { enabled: !agent.enabled })
    registry.value = registry.value.map(item => item.id === updated.id ? updated : item)
  } catch (cause) {
    registryError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function rename(agent: AgentInstanceView): Promise<void> {
  const value = window.prompt(`设置 ${agent.id} 的显示名（留空恢复默认）`, agent.displayName)
  if (value === null) return
  busy.value = `rename:${agent.id}`
  try {
    const updated = await updateAgentRegistration(agent.id, { displayName: value.trim() || null })
    registry.value = registry.value.map(item => item.id === updated.id ? updated : item)
  } catch (cause) {
    registryError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function openDiagnostics(agent: AgentInstanceView): Promise<void> {
  busy.value = `diagnostics:${agent.id}`
  diagnosticsError.value = ''
  try {
    diagnostics.value = await loadAgentDiagnostics(agent.id)
    const configured = diagnostics.value.agent.model
    modelSelectionKey.value = configured === undefined ? '' : `${configured.providerId}/${configured.modelId}`
    modelVariant.value = configured?.variant ?? ''
    modelEffort.value = configured?.effort ?? ''
    modelMessage.value = ''
    emit('openAgent', agent.id)
  } catch (cause) {
    diagnostics.value = null
    diagnosticsError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function applyModelSelection(): Promise<void> {
  const current = diagnostics.value
  if (current === null || modelSaving.value) return
  const option = selectedModelOption.value
  if (option === undefined) {
    diagnosticsError.value = '请选择一个模型。'
    return
  }
  modelSaving.value = true
  diagnosticsError.value = ''
  modelMessage.value = ''
  try {
    const updated = await updateAgentRegistration(current.agent.id, {
      model: {
        providerId: option.providerId,
        modelId: option.modelId,
        ...(modelVariant.value.trim() === '' ? {} : { variant: modelVariant.value.trim() }),
        ...(modelEffort.value.trim() === '' ? {} : { effort: modelEffort.value.trim() }),
      },
    })
    registry.value = registry.value.map(item => item.id === updated.id ? updated : item)
    diagnostics.value = await loadAgentDiagnostics(current.agent.id)
    const configured = diagnostics.value.agent.model
    modelSelectionKey.value = configured === undefined ? '' : `${configured.providerId}/${configured.modelId}`
    modelVariant.value = configured?.variant ?? ''
    modelEffort.value = configured?.effort ?? ''
    modelMessage.value = '模型配置已保存。新建 AgentSession 会使用该模型；已有 session 可能保留旧模型。'
  } catch (cause) {
    diagnosticsError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    modelSaving.value = false
  }
}

async function clearModelSelection(): Promise<void> {
  const current = diagnostics.value
  if (current === null || modelSaving.value) return
  modelSaving.value = true
  diagnosticsError.value = ''
  modelMessage.value = ''
  try {
    const updated = await updateAgentRegistration(current.agent.id, { model: null })
    registry.value = registry.value.map(item => item.id === updated.id ? updated : item)
    diagnostics.value = await loadAgentDiagnostics(current.agent.id)
    modelSelectionKey.value = ''
    modelVariant.value = ''
    modelEffort.value = ''
    modelMessage.value = '已清除 SHE 模型覆盖；新 session 将使用 sandbox 自身 OpenCode 默认配置。'
  } catch (cause) {
    diagnosticsError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    modelSaving.value = false
  }
}

function closeDiagnostics(): void {
  diagnostics.value = null
  emit('closeAgent')
}

onMounted(() => {
  void refresh().then(() => {
    if (props.initialAgentId !== undefined && props.initialAgentId !== '') {
      const agent = registry.value.find(item => item.id === props.initialAgentId)
      if (agent !== undefined) void openDiagnostics(agent)
    }
  })
})

watch(() => props.initialAgentId, agentId => {
  if (agentId === undefined || agentId === '') {
    diagnostics.value = null
    return
  }
  const agent = registry.value.find(item => item.id === agentId)
  if (agent !== undefined && diagnostics.value?.agent.id !== agentId) void openDiagnostics(agent)
})
</script>

<template>
  <section class="agents-page">
    <div v-if="runtimeError" class="alert">
      <strong>Agent 运行时状态不可用</strong>
      <p>{{ runtimeError }}</p>
      <button class="primary" @click="$emit('openSetup')">打开 Install &amp; Doctor</button>
    </div>
    <div v-if="runtime" class="grid">
      <article class="card wide">
        <div class="section-head">
          <div>
            <p class="eyebrow">ROUTABLE AGENT INSTANCES</p>
            <h2>可路由 Agent 实例</h2>
            <p class="muted">Agent kind 相同不代表同一个实例；本机 OpenCode 与每个 sandbox 中的 OpenCode 使用不同稳定 ID。</p>
          </div>
          <span class="pill">{{ enabledRegistry.length }} enabled</span>
        </div>
        <p v-if="registryError" class="error-text">{{ registryError }}</p>
        <div class="support-table-wrap">
          <table class="support-table">
            <thead><tr><th>ID</th><th>Runtime</th><th>Endpoint / Sandbox</th><th>Health</th><th>Version</th><th>Workspace</th><th>Actions</th></tr></thead>
            <tbody>
              <tr v-for="agent in registry" :key="agent.id">
                <td><code>{{ agent.id }}</code><br /><small>{{ agent.displayName }}</small><br /><small v-if="agent.detail" class="error-text">{{ agent.detail }}</small></td>
                <td>{{ agent.runtime }}</td>
                <td><code>{{ agent.endpoint ?? '-' }}</code><br /><small>{{ agent.sandboxName ?? 'host' }}</small></td>
                <td><span :class="['pill', agent.enabled ? 'succeeded' : 'failed']">{{ agent.enabled ? agent.health : 'disabled' }}</span></td>
                <td>{{ agent.version ?? '-' }}</td>
                <td><code>{{ agent.workspaceKey ?? '-' }}</code></td>
                <td>
                  <div class="job-actions">
                    <button class="secondary" :disabled="busy !== ''" @click="openDiagnostics(agent)">诊断</button>
                    <button class="secondary" :disabled="busy !== ''" @click="refreshHealth(agent)">测健康</button>
                    <button class="secondary" :disabled="busy !== ''" @click="toggleEnabled(agent)">{{ agent.enabled ? '禁用' : '启用' }}</button>
                    <button class="secondary" :disabled="busy !== ''" @click="rename(agent)">重命名</button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="diagnosticsError" class="error-text">{{ diagnosticsError }}</p>
        <div v-if="diagnostics" class="agent-diagnostics">
          <div class="section-head">
            <div>
              <h3>Agent 诊断 · {{ diagnostics.agent.displayName }}</h3>
              <p class="muted">
                {{ diagnostics.agent.id }} · credential {{ diagnostics.credentialAvailable ? 'readable' : 'unavailable' }} ·
                {{ diagnostics.models.length }} models
              </p>
            </div>
            <button class="secondary" @click="closeDiagnostics">关闭诊断</button>
          </div>
          <ul class="task-list">
            <li v-for="check in diagnostics.checks" :key="check.id">
              <span :class="['pill', check.status === 'ok' ? 'succeeded' : check.status === 'warn' ? 'warn' : 'failed']">{{ check.status }}</span>
              <div>
                <strong>{{ check.label }}</strong>
                <small v-if="check.detail">{{ check.detail }}</small>
              </div>
            </li>
          </ul>
          <div class="model-config-card">
            <h4>模型与思考强度</h4>
            <p class="muted small-note">
              API key/provider 凭据必须在该 sandbox 内通过 OpenCode auth 配置，SHE 不接收 secret。
              这里只保存 model provider/id/variant 选择。变体（variants）通常对应 provider 的 thinking/reasoning 强度。
            </p>
            <div class="settings-grid">
              <label>模型
                <select v-model="modelSelectionKey">
                  <option value="">使用 sandbox OpenCode 默认模型</option>
                  <option v-for="model in diagnostics.models" :key="`${model.providerId}/${model.modelId}`" :value="`${model.providerId}/${model.modelId}`">
                    {{ model.providerId }} / {{ model.modelId }}{{ model.name ? ` · ${model.name}` : '' }}
                  </option>
                </select>
              </label>
              <label>Thinking / variant
                <select v-model="modelVariant">
                  <option value="">provider 默认</option>
                  <option v-for="variant in availableVariants" :key="variant" :value="variant">{{ variant }}</option>
                </select>
              </label>
              <label>Effort（可选）<input v-model="modelEffort" placeholder="例如 high" /></label>
            </div>
            <div class="job-actions">
              <button class="primary" :disabled="modelSaving || modelSelectionKey === ''" @click="applyModelSelection">{{ modelSaving ? '保存中…' : '应用模型配置' }}</button>
              <button class="secondary" :disabled="modelSaving" @click="clearModelSelection">清除 SHE 覆盖</button>
            </div>
            <p v-if="modelMessage" class="success-text">{{ modelMessage }}</p>
            <p class="muted small-note">已有 AgentSession 可能保留原模型；需要切换时在 Chat 选择“新建 session”。</p>
          </div>
          <div v-if="diagnostics.models.length > 0">
            <h4>可用模型</h4>
            <div class="support-table-wrap">
              <table class="support-table">
                <thead><tr><th>Provider</th><th>Model</th><th>Name</th><th>Variants</th></tr></thead>
                <tbody>
                  <tr v-for="model in diagnostics.models.slice(0, 100)" :key="`${model.providerId}/${model.modelId}`">
                    <td><code>{{ model.providerId }}</code></td>
                    <td><code>{{ model.modelId }}</code></td>
                    <td>{{ model.name ?? '-' }}</td>
                    <td>{{ model.variants.join(', ') || '-' }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
          <div v-if="diagnostics.agent.runtime === 'sandbox'" class="container-setting-explain">
            <p><b>Sandbox 配置位置</b>：OpenCode 配置和凭据只存在于该 sandbox 的持久 home 中。容器内路径：</p>
            <pre><code>配置: /home/agent/.config/opencode/opencode.jsonc
凭据: /home/agent/.local/share/opencode/auth.json
模型缓存/登录态: /home/agent/.local/share/opencode/</code></pre>
            <p class="muted small-note">SHE 不复制宿主 OpenCode 的 auth，也不在 PWA/日志中展示 secret。</p>
          </div>
        </div>
        <p class="muted small-note">
          <strong>默认布局建议：一个 sandbox 只运行一个 agent。</strong>
          workspace、凭据、CPU/内存和任务并发边界按 sandbox 隔离。
        </p>
      </article>

      <article class="card wide">
        <div class="section-head">
          <div>
            <p class="eyebrow">AGENT RUNTIME</p>
            <h2>{{ runtime.displayName }} · {{ runtime.adapterId }}</h2>
            <p class="muted">只读状态来自 control plane，不在 PWA 维护第二状态源。</p>
          </div>
          <span :class="['pill', runtime.health.ok ? 'succeeded' : 'failed']">{{ runtime.health.ok ? 'healthy' : 'unavailable' }}</span>
        </div>
        <div class="health-grid">
          <div><span>configured</span><b>{{ runtime.configured ? 'yes' : 'no' }}</b></div>
          <div><span>worker</span><b>{{ health?.worker?.state ?? 'unknown' }} · {{ health?.worker?.enabled ? 'enabled' : 'disabled' }}</b></div>
          <div><span>OpenCode URL</span><b>{{ runtime.url }}</b></div>
          <div><span>username</span><b>{{ runtime.username }}</b></div>
          <div><span>credential file</span><b><code>{{ runtime.credentialFile }}</code>（仅路径，不读取内容）</b></div>
          <div><span>version</span><b>{{ runtime.health.version ?? '-' }}</b></div>
          <div><span>checked</span><b>{{ relativeTime(runtime.health.checkedAt) }}</b></div>
          <div><span>model</span><b>{{ runtime.model ? `${runtime.model.providerId} / ${runtime.model.modelId}` : 'not configured' }}</b></div>
          <div v-if="runtime.health.detail"><span>detail</span><b class="error-text">{{ runtime.health.detail }}</b></div>
          <div v-if="health?.worker?.lastTaskId"><span>last task</span><b>{{ health.worker.lastTaskId }}</b></div>
          <div v-if="health?.worker?.lastError"><span>last error</span><b class="error-text">{{ health.worker.lastError }}</b></div>
        </div>
        <div v-if="!runtime.configured || !runtime.health.ok" class="alert">
          <strong>Agent runtime 尚未就绪</strong>
          <p>{{ runtime.configured ? `OpenCode 健康检查失败：${runtime.health.detail ?? 'unavailable'}。` : 'Worker 未启用。请在 Settings 配置 OpenCode 和 worker，然后保存并重启 core。' }}</p>
          <button class="primary" @click="$emit('openSettings')">打开 Settings</button>
        </div>
      </article>

      <article class="card wide">
        <div class="section-head">
          <div>
            <h2>Workspace 授权（只读）</h2>
            <p class="muted">当前 worker 使用单一 workspace；只显示配置来源、真实路径和当前用户访问权限。</p>
          </div>
          <span :class="['pill', runtime.workspace.leafAuthorized && runtime.workspace.writable ? 'succeeded' : 'warn']">
            {{ runtime.workspace.leafAuthorized ? (runtime.workspace.writable ? 'read-write' : 'read-only') : 'needs attention' }}
          </span>
        </div>
        <div class="health-grid">
          <div><span>source</span><b>{{ runtime.workspace.source }}</b></div>
          <div><span>path</span><b><code>{{ runtime.workspace.path }}</code></b></div>
          <div><span>real path</span><b><code>{{ runtime.workspace.realPath ?? '-' }}</code></b></div>
          <div><span>exists</span><b>{{ runtime.workspace.exists ? 'yes' : 'no' }}</b></div>
          <div><span>read / write / execute</span><b>{{ runtime.workspace.readable ? 'r' : '-' }}{{ runtime.workspace.writable ? 'w' : '-' }}{{ runtime.workspace.executable ? 'x' : '-' }}</b></div>
          <div><span>leaf authorized</span><b>{{ runtime.workspace.leafAuthorized ? 'yes' : 'no' }}</b></div>
        </div>
        <div v-for="warning in runtime.workspace.warnings" :key="warning" class="warn-text">! {{ warning }}</div>
      </article>
    </div>
  </section>
</template>
