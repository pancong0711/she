<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { AgentDiagnosticsView, AgentInstanceView, AgentRuntimeStatus, AgentWorkView, GatewayHealth } from '../api'
import {
  loadAgentDiagnostics,
  loadAgentGroupMembers,
  loadAgentGroups,
  loadAgentRegistry,
  loadAgentWork,
  loadAgentRuntime,
  invalidateQueries,
  loadGatewayHealth,
  refreshAgentHealth,
  updateAgentRegistration,
} from '../api'
import { relativeTime } from '../format'
import { createLivePoller, type LivePoller } from '../live-poll'
import AgentModelSelector from '../components/AgentModelSelector.vue'
import AgentCapabilityMatrix from '../components/AgentCapabilityMatrix.vue'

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
const agentWork = ref<AgentWorkView | null>(null)
const workError = ref('')
const teamMembership = ref<Record<string, { readonly teamId: string; readonly teamName: string; readonly role: 'Coordinator' | 'Worker' }>>({})

const enabledRegistry = computed(() => registry.value.filter(agent => agent.enabled))

async function refresh(): Promise<void> {
  busy.value = 'refresh'
  invalidateQueries()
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
  await refreshTeamMembership()
  busy.value = ''
}

async function refreshTeamMembership(): Promise<void> {
  try {
    const groups = (await loadAgentGroups()).filter(group => group.kind === 'team' && group.enabled)
    const rows = await Promise.all(groups.map(async group => ({
      group,
      members: await loadAgentGroupMembers(group.id),
    })))
    const next: Record<string, { readonly teamId: string; readonly teamName: string; readonly role: 'Coordinator' | 'Worker' }> = {}
    for (const { group, members } of rows) {
      for (const member of members) {
        next[member.agentId] = {
          teamId: group.id,
          teamName: group.name,
          role: group.coordinatorAgentId === member.agentId ? 'Coordinator' : 'Worker',
        }
      }
    }
    teamMembership.value = next
  } catch {
    teamMembership.value = {}
  }
}

async function refreshRegistry(signal?: AbortSignal): Promise<void> {
  try {
    // Poll only the registry; Team membership is refreshed on manual refresh
    // to avoid a group x member N+1 fan-out on every background tick.
    registry.value = await loadAgentRegistry(signal)
    registryError.value = ''
  } catch (cause) {
    registryError.value = cause instanceof Error ? cause.message : String(cause)
  }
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
    const updated = await updateAgentRegistration(agent.id, { enabled: agent.disabledByUser === true })
    registry.value = registry.value.map(item => item.id === updated.id ? updated : item)
  } catch (cause) {
    registryError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function rename(agent: AgentInstanceView): Promise<void> {
  const value = window.prompt(`设置 ${agent.id} 的 displayName（用户给 worker agent 起的名字；留空恢复默认；不改变 Agent ID）`, agent.displayName)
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
    const [diagnosticsResult, workResult] = await Promise.allSettled([
      loadAgentDiagnostics(agent.id),
      loadAgentWork(agent.id),
    ])
    if (diagnosticsResult.status === 'fulfilled') diagnostics.value = diagnosticsResult.value
    else {
      diagnostics.value = null
      diagnosticsError.value = diagnosticsResult.reason instanceof Error
        ? diagnosticsResult.reason.message
        : String(diagnosticsResult.reason)
    }
    if (workResult.status === 'fulfilled') {
      agentWork.value = workResult.value
      workError.value = ''
    } else {
      agentWork.value = null
      workError.value = workResult.reason instanceof Error ? workResult.reason.message : String(workResult.reason)
    }
    emit('openAgent', agent.id)
  } finally {
    busy.value = ''
  }
}

async function configureConcurrency(): Promise<void> {
  const agent = diagnostics.value?.agent
  if (agent === undefined) return
  const value = window.prompt(
    `设置 ${agent.displayName} 的并发任务上限（留空恢复 CPU 默认；当前 ${agentWork.value?.configuredConcurrency ?? 'CPU 默认'}）`,
    agentWork.value?.configuredConcurrency === undefined ? '' : String(agentWork.value.configuredConcurrency),
  )
  if (value === null) return
  const trimmed = value.trim()
  const concurrencyLimit = trimmed === '' ? null : Number(trimmed)
  if (concurrencyLimit !== null && (!Number.isInteger(concurrencyLimit) || concurrencyLimit < 1 || concurrencyLimit > 64)) {
    workError.value = '并发上限必须是 1–64 的整数，或留空恢复默认。'
    return
  }
  busy.value = `concurrency:${agent.id}`
  try {
    const updated = await updateAgentRegistration(agent.id, { concurrencyLimit })
    registry.value = registry.value.map(item => item.id === updated.id ? updated : item)
    diagnostics.value = await loadAgentDiagnostics(agent.id)
    agentWork.value = await loadAgentWork(agent.id)
    workError.value = ''
  } catch (cause) {
    workError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function configureAgentPreset(): Promise<void> {
  const agent = diagnostics.value?.agent
  if (agent === undefined) return
  const value = window.prompt(
    `设置 ${agent.displayName} 的 dsh Agent 模式（standard / minimal；留空恢复运行时默认）`,
    agent.agentPreset ?? '',
  )
  if (value === null) return
  const trimmed = value.trim().toLowerCase()
  if (trimmed !== '' && trimmed !== 'standard' && trimmed !== 'minimal') {
    diagnosticsError.value = 'dsh Agent 模式只能是 standard 或 minimal，留空恢复运行时默认。'
    return
  }
  busy.value = `preset:${agent.id}`
  try {
    const updated = await updateAgentRegistration(agent.id, { agentPreset: trimmed === '' ? null : trimmed })
    registry.value = registry.value.map(item => item.id === updated.id ? updated : item)
    diagnostics.value = await loadAgentDiagnostics(agent.id)
    diagnosticsError.value = ''
  } catch (cause) {
    diagnosticsError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

function handleModelUpdated(agent: AgentInstanceView, refreshed: AgentDiagnosticsView): void {
  registry.value = registry.value.map(item => item.id === agent.id ? agent : item)
  diagnostics.value = refreshed
}

function closeDiagnostics(): void {
  diagnostics.value = null
  agentWork.value = null
  workError.value = ''
  emit('closeAgent')
}

let registryPoller: LivePoller | undefined

onMounted(() => {
  void refresh().then(() => {
    if (props.initialAgentId !== undefined && props.initialAgentId !== '') {
      const agent = registry.value.find(item => item.id === props.initialAgentId)
      if (agent !== undefined) void openDiagnostics(agent)
    }
  })
  registryPoller = createLivePoller({
    intervalMs: 45_000,
    task: async signal => {
      if (busy.value === '') await refreshRegistry(signal)
    },
  })
  registryPoller.start()
})
onBeforeUnmount(() => {
  registryPoller?.stop()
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
            <thead><tr><th>displayName / Agent ID</th><th>Runtime</th><th>Capabilities</th><th>Endpoint / Sandbox</th><th>Health</th><th>Version</th><th>Workspace</th><th>Actions</th></tr></thead>
            <tbody>
              <tr v-for="agent in registry" :key="agent.id">
                <td>
                  <strong>{{ agent.displayName }}</strong><br />
                  <small class="muted">Agent ID</small> <code>{{ agent.id }}</code>
                  <template v-if="agent.alias"><br /><small class="muted">alias</small> <code>{{ agent.alias }}</code></template>
                  <br /><small v-if="agent.detail" class="error-text">{{ agent.detail }}</small>
                </td>
                <td>{{ agent.runtime }}</td>
                <td><AgentCapabilityMatrix :profile="agent.capabilityProfile" compact /></td>
                <td>
                  <code>{{ agent.endpoint ?? '-' }}</code><br />
                  <small>{{ agent.sandboxName ?? 'host' }}</small>
                  <template v-if="teamMembership[agent.id]">
                    <br /><small>Team <b>{{ teamMembership[agent.id]?.teamName }}</b> · {{ teamMembership[agent.id]?.role }}</small>
                  </template>
                </td>
                <td>
                  <span :class="['pill', agent.disabledByUser ? 'warn' : agent.health === 'healthy' ? 'succeeded' : 'failed']">
                    {{ agent.disabledByUser ? 'disabled by user' : agent.health }}
                  </span>
                  <br />
                  <small>{{ agent.enabled ? 'routable' : 'not routable' }}</small>
                </td>
                <td>{{ agent.version ?? '-' }}</td>
                <td><code>{{ agent.workspaceKey ?? '-' }}</code></td>
                <td>
                  <div class="job-actions">
                    <button class="secondary" :disabled="busy !== ''" @click="openDiagnostics(agent)">诊断</button>
                    <button class="secondary" :disabled="busy !== ''" @click="refreshHealth(agent)">测健康</button>
                    <button class="secondary" :disabled="busy !== ''" @click="toggleEnabled(agent)">{{ agent.disabledByUser ? '启用' : '禁用' }}</button>
                    <button class="secondary" :disabled="busy !== ''" @click="rename(agent)">修改显示名</button>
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
            <div class="section-head">
              <div>
                <h4>Agent 工作队列</h4>
                <p class="muted small-note">
                  并发默认取 sandbox CPU 配额；同一 AgentSession 始终串行，超出上限的任务保持 queued。
                </p>
              </div>
              <button class="secondary" :disabled="busy !== ''" @click="configureConcurrency">调整并发上限</button>
            </div>
            <p v-if="workError" class="error-text">{{ workError }}</p>
            <div v-if="agentWork" class="health-grid">
              <div><span>configured</span><b>{{ agentWork.configuredConcurrency }}</b></div>
              <div><span>effective</span><b>{{ agentWork.effectiveConcurrency }}</b></div>
              <div><span>running</span><b>{{ agentWork.running.length }}</b></div>
              <div><span>queued</span><b>{{ agentWork.queued.length }}<template v-if="agentWork.maxQueuedTasks"> / {{ agentWork.maxQueuedTasks }}</template></b></div>
              <div><span>waiting</span><b>{{ agentWork.waiting?.length ?? 0 }}</b></div>
              <div><span>queue</span><b>{{ agentWork.queueFull ? 'full' : 'ok' }}</b></div>
            </div>
            <div v-if="agentWork && (agentWork.waiting?.length ?? 0) > 0">
              <h5>等待中的任务（已释放执行槽，保留 Session）</h5>
              <ul class="task-list">
                <li v-for="item in agentWork.waiting" :key="item.taskId">
                  <span class="pill pill-muted">{{ item.status }}</span>
                  <div><strong>{{ item.title }}</strong><small>{{ item.taskId }} · {{ item.agentSessionId ?? 'no session' }}</small></div>
                </li>
              </ul>
            </div>
            <div v-if="agentWork && agentWork.queued.length > 0">
              <h5>排队任务{{ agentWork.queueFull ? '（队列已满）' : '' }}</h5>
              <ol class="task-list">
                <li v-for="item in agentWork.queued" :key="item.taskId">
                  <span class="pill pill-muted">#{{ item.queuePosition }}</span>
                  <div><strong>{{ item.title }}</strong><small>{{ item.taskId }} · {{ item.status }}</small></div>
                </li>
              </ol>
            </div>
            <p v-else-if="agentWork" class="muted small-note">当前没有排队任务。</p>
          </div>
          <div v-if="diagnostics.agent.kind === 'dsh' && diagnostics.agent.capabilities.includes('agent.session.resume')" class="model-config-card">
            <div class="section-head">
              <div>
                <h4>dsh Agent 模式</h4>
                <p class="muted small-note">
                  控制该 Agent 新建的 dsh ACP 会话：standard = 完整工具面；minimal = 持久 shell + 自动压缩 + Team MCP。
                  已有会话按创建时的模式恢复，不会被静默改模式。
                </p>
              </div>
              <button class="secondary" :disabled="busy !== ''" @click="configureAgentPreset">
                {{ diagnostics.agent.agentPreset ?? '运行时默认' }} · 调整
              </button>
            </div>
          </div>
          <AgentModelSelector :diagnostics="diagnostics" @updated="handleModelUpdated" />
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
            <p class="eyebrow">OPTIONAL HOST RUNTIME</p>
            <h2>宿主 {{ runtime.displayName }} · {{ runtime.adapterId }}（可选 / legacy）</h2>
            <p class="muted">SHE 推荐在 sandbox 内安装和运行 Agent；宿主 OpenCode 仅用于 <code>host:opencode-default</code>，只读状态来自 control plane。</p>
          </div>
          <span :class="['pill', runtime.health.ok ? 'succeeded' : 'pill-muted']">{{ runtime.health.ok ? 'healthy' : 'optional / unavailable' }}</span>
        </div>
        <div class="health-grid">
          <div><span>core worker</span><b>{{ health?.worker?.state ?? 'unknown' }} · {{ health?.worker?.enabled ? 'enabled' : 'disabled' }}</b></div>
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
        <div v-if="!runtime.configured" class="alert">
          <strong>Core 任务 worker 未启用</strong>
          <p>
            所有 Agent 任务（包括 sandbox Agent 和 Team Coordinator）都会保持 queued。
            请在 Settings → Agent Worker 勾选“启用 core 任务 worker”并保存/重启 core。
          </p>
          <button class="primary" @click="$emit('openSettings')">打开 Settings</button>
        </div>
        <p v-else-if="!runtime.health.ok" class="muted small-note">
          未检测到宿主 OpenCode。这是可选的；sandbox Agent、Team Coordinator 与 Worker 不受影响。
        </p>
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
