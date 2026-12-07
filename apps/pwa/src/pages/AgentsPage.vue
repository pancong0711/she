<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { AgentDiagnosticsView, AgentInstanceView, AgentRuntimeStatus, GatewayHealth, TeamView } from '../api'
import {
  loadAgentDiagnostics,
  loadAgentRegistry,
  loadAgentRuntime,
  loadGatewayHealth,
  loadTeams,
  refreshAgentHealth,
  createTeam,
  addTeamMember,
  removeTeamMember,
  updateAgentRegistration,
  updateTeamMember,
} from '../api'
import { relativeTime } from '../format'
import AgentModelSelector from '../components/AgentModelSelector.vue'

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
const teams = ref<readonly TeamView[]>([])
const teamError = ref('')
const teamBusy = ref('')
const newTeamName = ref('')
const teamMemberDraft = ref<Record<string, string>>({})

const enabledRegistry = computed(() => registry.value.filter(agent => agent.enabled))

async function refresh(): Promise<void> {
  busy.value = 'refresh'
  const [healthResult, runtimeResult, registryResult, teamsResult] = await Promise.allSettled([
    loadGatewayHealth(),
    loadAgentRuntime(),
    loadAgentRegistry(),
    loadTeams(),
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
  if (teamsResult.status === 'fulfilled') {
    teams.value = teamsResult.value
    teamError.value = ''
  } else {
    teams.value = []
    teamError.value = teamsResult.reason instanceof Error ? teamsResult.reason.message : String(teamsResult.reason)
  }
  busy.value = ''
}

async function refreshTeams(): Promise<void> {
  try {
    teams.value = await loadTeams()
    teamError.value = ''
  } catch (cause) {
    teamError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function createFlatTeam(): Promise<void> {
  const name = newTeamName.value.trim()
  if (name === '') return
  teamBusy.value = 'create'
  try {
    await createTeam({ name })
    newTeamName.value = ''
    await refreshTeams()
  } catch (cause) {
    teamError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    teamBusy.value = ''
  }
}

function availableTeamAgents(team: TeamView): readonly AgentInstanceView[] {
  const memberIds = new Set(team.members.map(member => member.agentId))
  return registry.value.filter(agent => agent.enabled && !memberIds.has(agent.id))
}

async function addMemberToTeam(team: TeamView): Promise<void> {
  const agentId = teamMemberDraft.value[team.id] ?? availableTeamAgents(team)[0]?.id
  if (agentId === undefined || agentId === '') return
  teamBusy.value = `add:${team.id}`
  try {
    await addTeamMember(team.id, { agentId, canExecute: true, canDelegate: false })
    teamMemberDraft.value = { ...teamMemberDraft.value, [team.id]: '' }
    await refreshTeams()
  } catch (cause) {
    teamError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    teamBusy.value = ''
  }
}

async function toggleMemberDelegate(team: TeamView, agentId: string): Promise<void> {
  const member = team.members.find(item => item.agentId === agentId)
  if (member === undefined) return
  const canDelegate = !member.capabilities.canDelegate
  const allowedDelegateTargets = canDelegate
    ? team.members.filter(item => item.agentId !== agentId && item.capabilities.canExecute).map(item => item.agentId)
    : []
  teamBusy.value = `delegate:${team.id}:${agentId}`
  teamError.value = ''
  try {
    await updateTeamMember(team.id, agentId, { canDelegate, allowedDelegateTargets })
    await refreshTeams()
  } catch (cause) {
    teamError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    teamBusy.value = ''
  }
}

async function removeMemberFromTeam(team: TeamView, agentId: string): Promise<void> {
  if (!window.confirm(`从团队 ${team.name} 移除 ${agentId}？`)) return
  teamBusy.value = `remove:${team.id}:${agentId}`
  try {
    await removeTeamMember(team.id, agentId)
    await refreshTeams()
  } catch (cause) {
    teamError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    teamBusy.value = ''
  }
}

async function refreshRegistry(): Promise<void> {
  try {
    registry.value = await loadAgentRegistry()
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
    emit('openAgent', agent.id)
  } catch (cause) {
    diagnostics.value = null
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
  emit('closeAgent')
}

let registryTimer: ReturnType<typeof setInterval> | undefined

onMounted(() => {
  void refresh().then(() => {
    if (props.initialAgentId !== undefined && props.initialAgentId !== '') {
      const agent = registry.value.find(item => item.id === props.initialAgentId)
      if (agent !== undefined) void openDiagnostics(agent)
    }
  })
  registryTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && busy.value === '') void refreshRegistry()
  }, 30_000)
})
onBeforeUnmount(() => {
  if (registryTimer !== undefined) clearInterval(registryTimer)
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
            <thead><tr><th>ID</th><th>Runtime</th><th>Class / Auth</th><th>Endpoint / Sandbox</th><th>Health</th><th>Version</th><th>Workspace</th><th>Actions</th></tr></thead>
            <tbody>
              <tr v-for="agent in registry" :key="agent.id">
                <td><code>{{ agent.id }}</code><br /><small>{{ agent.displayName }}</small><br /><small v-if="agent.detail" class="error-text">{{ agent.detail }}</small></td>
                <td>{{ agent.runtime }}</td>
                <td>
                  <span :class="['pill', agent.classification?.runtimeClass === 'custom' ? 'warn' : 'succeeded']">
                    {{ agent.classification?.runtimeClass ?? 'unclassified' }}
                  </span>
                  <br />
                  <small>{{ agent.classification?.authMode ?? '-' }}</small>
                  <br />
                  <small v-if="agent.classification?.credentialBoundary" :class="agent.classification.credentialBoundary === 'long-lived-secret-in-sandbox' ? 'error-text' : 'muted'">
                    {{ agent.classification.credentialBoundary }}
                  </small>
                </td>
                <td><code>{{ agent.endpoint ?? '-' }}</code><br /><small>{{ agent.sandboxName ?? 'host' }}</small></td>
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
              <p v-if="diagnostics.agent.classification" class="muted small-note">
                class={{ diagnostics.agent.classification.runtimeClass }} ·
                auth={{ diagnostics.agent.classification.authMode }} ·
                boundary={{ diagnostics.agent.classification.credentialBoundary }}
              </p>
              <p v-if="diagnostics.agent.classification?.requiresUserLogin" class="warn-text small-note">
                ! 该 agent 会在 sandbox 内使用自有账号/登录态，输出应按不可信输入处理。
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
            <p class="eyebrow">FLAT TEAMS</p>
            <h2>扁平团队</h2>
            <p class="muted">成员是对等 agent；当前 lead 仍按 topic 选择。这里先管理成员与 delegate 能力，模型白名单通过 API 配置。</p>
          </div>
          <span class="pill">{{ teams.length }} teams</span>
        </div>
        <p v-if="teamError" class="error-text">{{ teamError }}</p>
        <div class="job-actions">
          <input v-model="newTeamName" placeholder="团队名称，例如 product-team" @keydown.enter="createFlatTeam" />
          <button class="primary" :disabled="teamBusy !== '' || newTeamName.trim() === ''" @click="createFlatTeam">创建团队</button>
        </div>
        <div v-for="team in teams" :key="team.id" class="agent-diagnostics">
          <div class="section-head">
            <div>
              <h3>{{ team.name }}</h3>
              <p class="muted"><code>{{ team.id }}</code> · {{ team.members.length }} members</p>
            </div>
          </div>
          <ul class="task-list">
            <li v-for="member in team.members" :key="member.agentId">
              <span :class="['pill', member.capabilities.canDelegate ? 'succeeded' : 'warn']">
                {{ member.capabilities.canDelegate ? 'can delegate' : 'member' }}
              </span>
              <div>
                <strong><code>{{ member.agentId }}</code></strong>
                <small>execute={{ member.capabilities.canExecute }} · readResults={{ member.capabilities.canReadTeamResults }} · cancelOwn={{ member.capabilities.canCancelOwnChildren }}</small>
                <small v-if="member.modelPolicy?.defaultModel">default model: {{ member.modelPolicy.defaultModel.providerId }}/{{ member.modelPolicy.defaultModel.modelId }}</small>
                <small v-if="member.modelPolicy?.allowedModels?.length">allowed models: {{ member.modelPolicy.allowedModels.map(model => `${model.providerId}/${model.modelId}`).join(', ') }}</small>
                <small>delegate targets: {{ member.allowedDelegateTargets.length === 0 ? 'none' : member.allowedDelegateTargets.join(', ') }}</small>
              </div>
              <button class="secondary" :disabled="teamBusy !== ''" @click="toggleMemberDelegate(team, member.agentId)">
                {{ member.capabilities.canDelegate ? '取消委派能力' : '设为可委派' }}
              </button>
              <button class="secondary" :disabled="teamBusy !== ''" @click="removeMemberFromTeam(team, member.agentId)">移除</button>
            </li>
          </ul>
          <div class="job-actions">
            <select v-model="teamMemberDraft[team.id]">
              <option value="">选择可加入的 agent</option>
              <option v-for="agent in availableTeamAgents(team)" :key="agent.id" :value="agent.id">{{ agent.displayName }} — {{ agent.id }}</option>
            </select>
            <button class="secondary" :disabled="teamBusy !== '' || availableTeamAgents(team).length === 0" @click="addMemberToTeam(team)">加入团队</button>
          </div>
        </div>
        <p v-if="teams.length === 0" class="muted small-note">还没有 team。创建 team 后，可从已注册 agent 中添加成员。</p>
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
