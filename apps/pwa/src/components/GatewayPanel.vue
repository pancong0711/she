<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  controlFeishuGateway,
  loadAgentRegistry,
  loadConnectorStatuses,
  loadConnectors,
  restartConnector,
  saveConnectors,
  startConnector,
  stopConnector,
  loadFeishuGatewayStatus,
  loadGatewayStatus,
  loadFeishu4dshConnectorStatus,
  loadSecretaryRoutes,
  installFeishu4dshConnector,
  streamJobEvents,
  saveGatewayConfig,
  saveSecretaryRoutes,
  type AgentInstanceView,
  type ConnectorInstanceView,
  type ConnectorStatusView,
  type ConnectorRegistryView,
  type Feishu4dshConnectorStatus,
  type FeishuGatewayStatus,
  type JobEvent,
  type GatewayStatus,
  type SecretaryRouteView,
} from '../api'

interface EditableRoute {
  id: string
  connectorId: string
  channel: string
  externalUserId: string
  conversationKey: string
  workspaceKey: string
  agentId: string
  enabled: boolean
}

const status = ref<GatewayStatus | null>(null)
const legacy = ref<FeishuGatewayStatus | null>(null)
const agentRegistry = ref<readonly AgentInstanceView[]>([])
const connectors = ref<readonly ConnectorInstanceView[]>([])
const connectorStatuses = ref<readonly ConnectorStatusView[]>([])
const feishu4dshConnector = ref<Feishu4dshConnectorStatus | null>(null)
const feishu4dshInstalling = ref(false)
const feishu4dshInstallError = ref('')
const feishu4dshInstallEvents = ref<JobEvent[]>([])
interface EditableConnector {
  id: string
  channel: string
  label: string
  statusEndpoint: string
  processMode: '' | 'companion-managed' | 'external'
  envFile: string
  restartPolicy: '' | 'never' | 'on-failure'
  restartDelayMs: string
  capabilities: string
  enabled: boolean
}
const editableConnectors = ref<EditableConnector[]>([])
const connectorsSaving = ref(false)
const connectorsError = ref('')
const connectorsMessage = ref('')
const enabled = ref(false)
const adapterHealthUrl = ref('')
const loading = ref(false)
const saving = ref(false)
const legacyBusy = ref<'' | 'stop'>('')
const error = ref('')
const message = ref('')
const legacyError = ref('')

const routesLoading = ref(false)
const routesSaving = ref(false)
const routesError = ref('')
const routesMessage = ref('')
const defaultAgentId = ref('')
const defaultWorkspaceKey = ref('')
const routes = ref<EditableRoute[]>([])

const controlCapabilities = computed(() => {
  const response = status.value?.controlPlane.response as { capabilities?: { values?: string[] } } | undefined
  return response?.capabilities?.values ?? []
})

const hasLegacy = computed(() => legacy.value !== null && (
  legacy.value.runtime.running
  || legacy.value.envFile.appSecretConfigured
  || legacy.value.envFile.exists
))

const healthyAgents = computed(() => agentRegistry.value.filter(agent => agent.enabled))
const secretaryAgentOptions = computed(() => {
  const secretaryAgents = healthyAgents.value.filter(agent =>
    agent.agentRole === undefined || agent.agentRole === 'secretary',
  )
  const byId = new Map(secretaryAgents.map(agent => [agent.id, agent]))
  for (const route of routes.value) {
    if (route.agentId.trim() === '' || byId.has(route.agentId)) continue
    const known = agentRegistry.value.find(agent => agent.id === route.agentId)
    if (known !== undefined) byId.set(known.id, known)
  }
  return [...byId.values()]
})

function agentUsedByAnotherRoute(agentId: string, index: number): boolean {
  if (agentId === '') return false
  return routes.value.some((route, current) =>
    current !== index && route.enabled && route.agentId.trim() === agentId,
  )
}

function routeFromView(route: SecretaryRouteView): EditableRoute {
  return {
    id: route.id,
    connectorId: route.connectorId ?? '',
    channel: route.channel ?? '',
    externalUserId: route.externalUserId ?? '',
    conversationKey: route.conversationKey ?? '',
    workspaceKey: route.workspaceKey ?? '',
    agentId: route.agentId,
    enabled: route.enabled !== false,
  }
}

function compactRoute(route: EditableRoute): SecretaryRouteView {
  const base = {
    id: route.id.trim() || `route-${crypto.randomUUID()}`,
    agentId: route.agentId.trim(),
    enabled: route.enabled,
  }
  return {
    ...base,
    ...(route.connectorId.trim() === '' ? {} : { connectorId: route.connectorId.trim() }),
    ...(route.channel.trim() === '' ? {} : { channel: route.channel.trim() }),
    ...(route.externalUserId.trim() === '' ? {} : { externalUserId: route.externalUserId.trim() }),
    ...(route.conversationKey.trim() === '' ? {} : { conversationKey: route.conversationKey.trim() }),
    ...(route.workspaceKey.trim() === '' ? {} : { workspaceKey: route.workspaceKey.trim() }),
  }
}

function addRoute(): void {
  routes.value = [...routes.value, {
    id: `route-${crypto.randomUUID()}`,
    connectorId: '',
    channel: 'feishu',
    externalUserId: '',
    conversationKey: '',
    workspaceKey: '',
    agentId: '',
    enabled: true,
  }]
}

function removeRoute(index: number): void {
  routes.value = routes.value.filter((_route, current) => current !== index)
}

async function refresh(): Promise<void> {
  loading.value = true
  routesLoading.value = true
  error.value = ''
  legacyError.value = ''
  routesError.value = ''
  const [gatewayResult, legacyResult, routesResult, agentsResult, connectorsResult, connectorStatusesResult, feishu4dshConnectorResult] = await Promise.allSettled([
    loadGatewayStatus(),
    loadFeishuGatewayStatus(),
    loadSecretaryRoutes(),
    loadAgentRegistry(),
    loadConnectors(),
    loadConnectorStatuses(),
    loadFeishu4dshConnectorStatus(),
  ])
  if (gatewayResult.status === 'fulfilled') {
    status.value = gatewayResult.value
    enabled.value = gatewayResult.value.config.enabled
    adapterHealthUrl.value = gatewayResult.value.config.adapterHealthUrl
  } else {
    error.value = gatewayResult.reason instanceof Error ? gatewayResult.reason.message : String(gatewayResult.reason)
  }
  if (legacyResult.status === 'fulfilled') {
    legacy.value = legacyResult.value
  } else {
    legacy.value = null
    legacyError.value = legacyResult.reason instanceof Error ? legacyResult.reason.message : String(legacyResult.reason)
  }
  if (routesResult.status === 'fulfilled') {
    defaultAgentId.value = routesResult.value.defaultAgentId ?? ''
    defaultWorkspaceKey.value = routesResult.value.defaultWorkspaceKey ?? ''
    routes.value = routesResult.value.routes.map(routeFromView)
  } else {
    routesError.value = routesResult.reason instanceof Error ? routesResult.reason.message : String(routesResult.reason)
  }
  agentRegistry.value = agentsResult.status === 'fulfilled' ? agentsResult.value : []
  connectors.value = connectorsResult.status === 'fulfilled' ? connectorsResult.value.connectors : []
  editableConnectors.value = connectors.value.map(connector => ({
    id: connector.id,
    channel: connector.channel,
    label: connector.label,
    statusEndpoint: connector.statusEndpoint ?? '',
    processMode: connector.processMode ?? '',
    envFile: connector.envFile ?? '',
    restartPolicy: connector.restartPolicy ?? '',
    restartDelayMs: connector.restartDelayMs === undefined ? '' : String(connector.restartDelayMs),
    capabilities: connector.capabilities.join(', '),
    enabled: connector.enabled,
  }))
  connectorStatuses.value = connectorStatusesResult.status === 'fulfilled' ? connectorStatusesResult.value.connectors : []
  feishu4dshConnector.value = feishu4dshConnectorResult.status === 'fulfilled' ? feishu4dshConnectorResult.value : null
  loading.value = false
  routesLoading.value = false
}

async function save(): Promise<void> {
  if (saving.value) return
  saving.value = true
  error.value = ''
  message.value = ''
  try {
    status.value = await saveGatewayConfig({
      enabled: enabled.value,
      adapterHealthUrl: adapterHealthUrl.value.trim(),
    })
    message.value = '连接器探测配置已保存；SHE 不读取 connector secret，也不会启动或停止外部 connector。'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    saving.value = false
  }
}

async function saveRoutes(): Promise<void> {
  if (routesSaving.value) return
  routesSaving.value = true
  routesError.value = ''
  routesMessage.value = ''
  try {
    const next = await saveSecretaryRoutes({
      schema: 1,
      ...(defaultAgentId.value.trim() === '' ? {} : { defaultAgentId: defaultAgentId.value.trim() }),
      ...(defaultWorkspaceKey.value.trim() === '' ? {} : { defaultWorkspaceKey: defaultWorkspaceKey.value.trim() }),
      routes: routes.value.map(compactRoute),
    })
    defaultAgentId.value = next.defaultAgentId ?? ''
    defaultWorkspaceKey.value = next.defaultWorkspaceKey ?? ''
    routes.value = next.routes.map(routeFromView)
    routesMessage.value = 'Secretary 路由已保存，新消息会立即使用新路由。'
  } catch (cause) {
    routesError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    routesSaving.value = false
  }
}

async function installFeishu4dshConnectorFromPage(): Promise<void> {
  if (feishu4dshInstalling.value) return
  feishu4dshInstalling.value = true
  feishu4dshInstallError.value = ''
  feishu4dshInstallEvents.value = []
  try {
    const job = await installFeishu4dshConnector()
    for await (const event of streamJobEvents(job.id)) {
      feishu4dshInstallEvents.value = [...feishu4dshInstallEvents.value, event]
      if (event.type === 'done') break
    }
    await refresh()
  } catch (cause) {
    feishu4dshInstallError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    feishu4dshInstalling.value = false
  }
}

function feishu4dshInstallLog(): string {
  return feishu4dshInstallEvents.value.map(event => {
    if (event.type === 'log') return `[${event.stream}] ${event.text}`
    if (event.type === 'system') return event.text
    if (event.type === 'done') return `done: ${event.status} exit=${event.exitCode}`
    if (event.type === 'status') return `status: ${event.status}`
    return ''
  }).filter(Boolean).join('\n')
}

function addConnector(): void {
  editableConnectors.value = [...editableConnectors.value, {
    id: '',
    channel: 'feishu',
    label: '',
    statusEndpoint: '',
    processMode: 'external',
    envFile: '',
    restartPolicy: 'never',
    restartDelayMs: '2000',
    capabilities: 'text.inbound, text.outbound',
    enabled: true,
  }]
}

function removeConnector(index: number): void {
  editableConnectors.value = editableConnectors.value.filter((_connector, current) => current !== index)
}

async function saveConnectorRegistry(): Promise<void> {
  if (connectorsSaving.value) return
  connectorsSaving.value = true
  connectorsError.value = ''
  connectorsMessage.value = ''
  try {
    const registry: ConnectorRegistryView = {
      schema: 1,
      connectors: editableConnectors.value.map(connector => ({
        id: connector.id.trim(),
        channel: connector.channel.trim(),
        label: connector.label.trim() || connector.id.trim(),
        ...(connector.statusEndpoint.trim() === '' ? {} : { statusEndpoint: connector.statusEndpoint.trim() }),
        ...(connector.processMode === '' ? {} : { processMode: connector.processMode }),
        ...(connector.envFile.trim() === '' ? {} : { envFile: connector.envFile.trim() }),
        ...(connector.restartPolicy === '' ? {} : { restartPolicy: connector.restartPolicy }),
        ...(connector.restartDelayMs.trim() === '' ? {} : { restartDelayMs: Number(connector.restartDelayMs) }),
        capabilities: connector.capabilities.split(',').map(item => item.trim()).filter(Boolean),
        enabled: connector.enabled,
        updatedAt: Date.now(),
      })),
    }
    const saved = await saveConnectors(registry)
    connectors.value = saved.connectors
    connectorsMessage.value = 'Connector registry 已保存。'
    await refresh()
  } catch (cause) {
    connectorsError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    connectorsSaving.value = false
  }
}

async function startConnectorProcess(id: string): Promise<void> {
  connectorsError.value = ''
  connectorsMessage.value = ''
  try {
    await startConnector(id)
    connectorsMessage.value = `Connector ${id} 已启动。`
    await refresh()
  } catch (cause) {
    connectorsError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function restartConnectorProcess(id: string): Promise<void> {
  connectorsError.value = ''
  connectorsMessage.value = ''
  try {
    await restartConnector(id)
    connectorsMessage.value = `Connector ${id} 已重启。`
    await refresh()
  } catch (cause) {
    connectorsError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function stopConnectorProcess(id: string): Promise<void> {
  connectorsError.value = ''
  connectorsMessage.value = ''
  try {
    await stopConnector(id)
    connectorsMessage.value = `Connector ${id} 已停止。`
    await refresh()
  } catch (cause) {
    connectorsError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function stopLegacy(): Promise<void> {
  if (legacyBusy.value !== '') return
  legacyBusy.value = 'stop'
  legacyError.value = ''
  message.value = ''
  try {
    legacy.value = await controlFeishuGateway('stop')
    message.value = 'legacy 内置 Feishu gateway 已停止。请迁移到外部 feishu4dsh connector。'
  } catch (cause) {
    legacyError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    legacyBusy.value = ''
  }
}

onMounted(refresh)
</script>

<template>
  <section class="gateway-page">
    <div class="card gateway-hero">
      <div class="section-head">
        <div>
          <p class="eyebrow">GATEWAY / CONNECTIONS</p>
          <h2>飞书连接与 Secretary 路由</h2>
          <p class="muted">
            正式链路是外部 feishu4dsh standalone connector → gateway.v1 → SHE → secretary。
            Feishu App Secret 由 connector 持有；SHE 和 agent 都不读取原始 secret。
          </p>
        </div>
        <button class="secondary" :disabled="loading" @click="refresh">{{ loading ? '刷新中…' : '刷新状态' }}</button>
      </div>
      <div class="status-strip">
        <span :class="['pill', status?.controlPlane.reachable ? 'succeeded' : 'failed']">
          control plane {{ status?.controlPlane.reachable ? 'reachable' : 'offline' }}
        </span>
        <span :class="['pill', (status?.adapter.ready ?? status?.adapter.reachable) ? 'succeeded' : status?.config.enabled ? 'warn' : 'pill-muted']">
          connector {{ (status?.adapter.ready ?? status?.adapter.reachable) ? 'ready' : status?.config.enabled ? 'not ready' : 'not configured' }}
        </span>
        <span class="pill pill-muted">{{ controlCapabilities.length }} gateway capabilities</span>
        <span class="pill pill-muted">{{ routes.length }} secretary routes</span>
      </div>
      <p v-if="error" class="error-text">{{ error }}</p>
      <p v-if="message" class="success-text">{{ message }}</p>
    </div>

    <div class="grid">
      <article class="card">
        <div class="section-head">
          <div>
            <h2>外部 feishu4dsh connector</h2>
            <p class="muted">
              connector 由 companion/systemd/用户在 SHE 外部启动。SHE 只通过 loopback 探测 status 端点，不读取 connector secret。
            </p>
          </div>
        </div>
        <div class="gateway-form">
          <label class="check-row"><input v-model="enabled" type="checkbox" /> 启用 connector 状态探测</label>
          <label>
            Connector status URL
            <input v-model="adapterHealthUrl" placeholder="http://127.0.0.1:9090/status" />
          </label>
        </div>
        <div class="job-actions">
          <button class="primary" :disabled="saving" @click="save">{{ saving ? '保存中…' : '保存并探测' }}</button>
          <button class="secondary" :disabled="loading" @click="refresh">重新探测</button>
        </div>
        <div v-if="status" class="health-grid">
          <div><span>configured</span><b>{{ status.adapter.configured ? 'yes' : 'no' }}</b></div>
          <div><span>status endpoint</span><b>{{ status.adapter.reachable ? 'reachable' : 'no' }}</b></div>
          <div><span>connector ready</span><b>{{ (status.adapter.ready ?? status.adapter.reachable) ? 'yes' : 'no' }}</b></div>
          <div><span>HTTP</span><b>{{ status.adapter.httpStatus ?? '-' }}</b></div>
          <div v-if="status.adapter.detail"><span>detail</span><b class="error-text">{{ status.adapter.detail }}</b></div>
        </div>
        <p class="muted small-note">
          推荐使用 <code>/status</code>：HTTP 200 只说明状态端点可达，body.ok 才表示飞书已连接且 SHE 已就绪。
        </p>
      </article>

      <article class="card">
        <div class="section-head">
          <div>
            <h2>Connector 实例</h2>
            <p class="muted">SHE 只保存 connector 身份/能力/loopback status；平台协议与 secret 由 connector 自己持有。</p>
          </div>
          <div class="job-actions">
            <span class="pill pill-muted">{{ connectors.length }} registered</span>
            <button class="secondary" :disabled="connectorsSaving" @click="addConnector">添加 Connector</button>
            <button class="primary" :disabled="connectorsSaving" @click="saveConnectorRegistry">{{ connectorsSaving ? '保存中…' : '保存 Registry' }}</button>
          </div>
        </div>
        <p v-if="connectorsError" class="error-text">{{ connectorsError }}</p>
        <p v-if="connectorsMessage" class="success-text">{{ connectorsMessage }}</p>
        <div class="connector-installer">
          <div class="health-grid">
            <div><span>feishu4dsh-gateway</span><b>{{ feishu4dshConnector?.installed ? `installed ${feishu4dshConnector.version ?? ''}` : 'not installed' }}</b></div>
            <div><span>install root</span><b><code>{{ feishu4dshConnector?.installRoot ?? '-' }}</code></b></div>
            <div v-if="feishu4dshConnector?.detail"><span>detail</span><b class="error-text">{{ feishu4dshConnector.detail }}</b></div>
          </div>
          <div class="job-actions">
            <button class="primary" :disabled="feishu4dshInstalling" @click="installFeishu4dshConnectorFromPage">
              {{ feishu4dshInstalling ? '安装中…' : feishu4dshConnector?.installed ? '更新 feishu4dsh Connector' : '安装 feishu4dsh Connector' }}
            </button>
            <span class="muted small-note">固定版本 npm 包，安装到用户目录并写入 PATH 包装器；不读取或写入 Feishu secret env。</span>
          </div>
          <p v-if="feishu4dshInstallError" class="error-text">{{ feishu4dshInstallError }}</p>
          <pre v-if="feishu4dshInstallLog()" class="job-log">{{ feishu4dshInstallLog() }}</pre>
        </div>
        <div v-if="connectors.length === 0" class="muted small-note">
          还没有注册 connector。可通过 <code>/v1/connectors</code> 注册；未注册时仍兼容旧的单 connector 状态探测。
        </div>
        <div v-for="connector in connectors" :key="connector.id" class="health-grid">
          <div><span>id</span><b>{{ connector.id }}</b></div>
          <div><span>channel</span><b>{{ connector.channel }}</b></div>
          <div><span>label</span><b>{{ connector.label }}</b></div>
          <div><span>ready registration</span><b>{{ connector.enabled ? 'enabled' : 'disabled' }}</b></div>
          <div><span>capabilities</span><b>{{ connector.capabilities.length }}</b></div>
          <div><span>version</span><b>{{ connector.version ?? '-' }}</b></div>
          <div><span>ready</span><b>{{ connectorStatuses.find(item => item.id === connector.id)?.ready ? 'yes' : 'no' }}</b></div>
          <div><span>platform</span><b>{{ connectorStatuses.find(item => item.id === connector.id)?.platformConnected ? 'connected' : '-' }}</b></div>
          <div><span>SHE</span><b>{{ connectorStatuses.find(item => item.id === connector.id)?.sheConnected ? 'connected' : '-' }}</b></div>
        </div>
        <details v-if="editableConnectors.length > 0" class="muted small-note">
          <summary>管理 Connector Registry</summary>
          <div v-for="(connector, index) in editableConnectors" :key="`${connector.id}-${index}`" class="route-row">
            <div class="route-row-head">
              <label class="check-row"><input v-model="connector.enabled" type="checkbox" /> 启用</label>
              <code>{{ connector.id || 'new connector' }}</code>
              <button class="danger small-button" type="button" @click="removeConnector(index)">删除</button>
            </div>
            <div class="route-grid">
              <label>Connector ID<input v-model="connector.id" placeholder="feishu-owner" /></label>
              <label>Channel<input v-model="connector.channel" placeholder="feishu / dingtalk" /></label>
              <label>Label<input v-model="connector.label" placeholder="Owner Feishu Bot" /></label>
              <label>Status endpoint<input v-model="connector.statusEndpoint" placeholder="http://127.0.0.1:9090/status" /></label>
              <label>Process mode
                <select v-model="connector.processMode">
                  <option value="">未声明</option>
                  <option value="external">external</option>
                  <option value="companion-managed">companion-managed</option>
                </select>
              </label>
              <label>Env file<input v-model="connector.envFile" placeholder="/home/user/.config/feishu4dsh/feishu4dsh.env" /></label>
              <label>Restart policy
                <select v-model="connector.restartPolicy">
                  <option value="">未声明</option>
                  <option value="never">never</option>
                  <option value="on-failure">on-failure</option>
                </select>
              </label>
              <label>Restart delay ms<input v-model="connector.restartDelayMs" placeholder="2000" /></label>
              <label>Capabilities<input v-model="connector.capabilities" placeholder="text.inbound, text.outbound" /></label>
            </div>
            <div v-if="connector.processMode === 'companion-managed'" class="job-actions">
              <button class="secondary" type="button" @click="startConnectorProcess(connector.id)">启动进程</button>
              <button class="secondary" type="button" @click="restartConnectorProcess(connector.id)">重启进程</button>
              <button class="secondary" type="button" @click="stopConnectorProcess(connector.id)">停止进程</button>
              <span class="muted small-note">
                {{ connectorStatuses.find(item => item.id === connector.id)?.process?.running ? `running pid=${connectorStatuses.find(item => item.id === connector.id)?.process?.pid}` : 'stopped' }}
              </span>
            </div>
          </div>
        </details>
      </article>

      <article class="card">
        <div class="section-head">
          <div>
            <h2>Control plane gateway.v1</h2>
            <p class="muted">connector 通过 Unix socket 向 control plane 提交消息和命令。</p>
          </div>
          <span :class="['pill', status?.controlPlane.reachable ? 'succeeded' : 'failed']">
            {{ status?.controlPlane.reachable ? 'reachable' : 'offline' }}
          </span>
        </div>
        <div v-if="status" class="health-grid">
          <div><span>HTTP</span><b>{{ status.controlPlane.httpStatus ?? '-' }}</b></div>
          <div><span>protocol</span><b>{{ (status.controlPlane.response as any)?.protocolVersion ?? '-' }}</b></div>
          <div><span>capabilities</span><b>{{ controlCapabilities.length }}</b></div>
          <div v-if="status.controlPlane.error"><span>error</span><b class="error-text">{{ status.controlPlane.error }}</b></div>
        </div>
        <p v-if="!status?.controlPlane.reachable" class="warn-text">
          请先启动 companion/core。Gateway 页面不会启动 control plane。
        </p>
      </article>
    </div>

    <article class="card wide route-card">
      <div class="section-head">
        <div>
          <h2>Secretary 路由</h2>
          <p class="muted">
            按 Feishu 用户或会话绑定 secretary agent。路由只依据 connector 提供的身份/会话元数据，不从 prompt 文本推断。
          </p>
        </div>
        <div class="job-actions route-actions">
          <button class="secondary" :disabled="routesLoading" @click="refresh">刷新</button>
          <button class="secondary" :disabled="routesSaving" @click="addRoute">添加路由</button>
          <button class="primary" :disabled="routesSaving || routesLoading" @click="saveRoutes">
            {{ routesSaving ? '保存中…' : '保存路由' }}
          </button>
        </div>
      </div>
      <p v-if="routesError" class="error-text">{{ routesError }}</p>
      <p v-if="routesMessage" class="success-text">{{ routesMessage }}</p>

      <datalist id="gateway-agent-options">
        <option v-for="agent in healthyAgents" :key="agent.id" :value="agent.id">
          {{ agent.displayName }} · {{ agent.agentRole ?? 'legacy' }} · {{ agent.runtime }} · {{ agent.health }}
        </option>
      </datalist>

      <div class="route-defaults">
        <label>
          默认 Agent
          <input v-model="defaultAgentId" list="gateway-agent-options" placeholder="host:opencode-default" />
        </label>
        <label>
          默认 Workspace
          <input v-model="defaultWorkspaceKey" placeholder="default" />
        </label>
      </div>

      <div v-if="routes.length === 0" class="empty-routes">
        还没有显式路由。未匹配时会使用默认 Agent。
      </div>
      <div v-for="(route, index) in routes" :key="route.id" class="route-row">
        <div class="route-row-head">
          <label class="check-row"><input v-model="route.enabled" type="checkbox" /> 启用</label>
          <code>{{ route.id }}</code>
          <button class="danger small-button" type="button" @click="removeRoute(index)">删除</button>
        </div>
        <div class="route-grid">
          <label>
            Connector ID
            <input v-model="route.connectorId" placeholder="feishu-owner（可选，多 App 时必填）" />
          </label>
          <label>
            Channel
            <select v-model="route.channel">
              <option value="feishu">Feishu（当前已接入）</option>
              <option value="dingtalk" disabled>DingTalk（connector 未接入，不可用）</option>
              <option value="wechat-work" disabled>WeChat Work（未实现，不可用）</option>
            </select>
          </label>
          <label>
            External user ID
            <input v-model="route.externalUserId" placeholder="ou_xxx" />
          </label>
          <label>
            Conversation key
            <input v-model="route.conversationKey" placeholder="oc_xxx 或 chat:thread" />
          </label>
          <label>
            Secretary Agent
            <select v-model="route.agentId">
              <option value="" disabled>选择已注册 Agent</option>
              <option
                v-for="agent in secretaryAgentOptions"
                :key="agent.id"
                :value="agent.id"
                :disabled="agentUsedByAnotherRoute(agent.id, index)"
              >
                {{ agent.displayName }} · {{ agent.agentRole ?? 'legacy' }} · {{ agent.runtime }} · {{ agent.health }}
                {{ agentUsedByAnotherRoute(agent.id, index) ? '（已被其他 App 使用）' : '' }}
              </option>
            </select>
          </label>
          <label>
            Workspace key
            <input v-model="route.workspaceKey" placeholder="tenant-a" />
          </label>
        </div>
        <p class="muted small-note">external user ID 和 conversation key 至少填写一个；同时填写时优先按用户匹配。</p>
      </div>
    </article>

    <details v-if="hasLegacy" class="card legacy-card">
      <summary>检测到 legacy 内置 Feishu gateway（仅迁移用）</summary>
      <div class="section-head">
        <div>
          <h3>Legacy Feishu gateway</h3>
          <p class="muted">
            内置 gateway 已进入退役路线，不再作为新连接入口。这里只保留状态和停止能力，避免同时存在两个飞书连接。
          </p>
        </div>
        <span :class="['pill', legacy?.runtime.running ? 'warn' : 'pill-muted']">
          {{ legacy?.runtime.running ? 'running' : 'stopped' }}
        </span>
      </div>
      <p v-if="legacyError" class="error-text">{{ legacyError }}</p>
      <div v-if="legacy" class="health-grid">
        <div><span>env file</span><b><code>{{ legacy.envFile.path }}</code></b></div>
        <div><span>app id</span><b>{{ legacy.envFile.appIdConfigured ? 'configured' : 'missing' }}</b></div>
        <div><span>app secret</span><b>{{ legacy.envFile.appSecretConfigured ? 'saved，值不回显' : 'missing' }}</b></div>
        <div><span>process</span><b>{{ legacy.runtime.running ? `running pid=${legacy.runtime.pid}` : 'stopped' }}</b></div>
      </div>
      <div class="job-actions">
        <button v-if="legacy?.runtime.running" class="danger" :disabled="legacyBusy !== ''" @click="stopLegacy">
          {{ legacyBusy === 'stop' ? '停止中…' : '停止 legacy gateway' }}
        </button>
      </div>
      <p class="muted small-note">
        迁移步骤：停止 legacy → 配置外部 feishu4dsh standalone connector → 探测 <code>/status</code> → 在 Feishu 发送测试消息。
      </p>
    </details>

    <article class="card">
      <h2>Secret boundary</h2>
      <ul class="gateway-boundary-list">
        <li>Feishu App Secret 由外部 connector 进程持有；</li>
        <li>SHE 不读取、不返回、不把 secret 传给 agent；</li>
        <li>PWA 只保存 connector 状态探测 URL 和 secretary 路由；</li>
        <li>secretary/worker agent 只接收会话和任务上下文；</li>
        <li>多个 connector 应各自使用自己的 0600 env 文件。</li>
      </ul>
    </article>
  </section>
</template>

<style scoped>
.gateway-page { display: grid; gap: 16px; }
.gateway-hero { background: linear-gradient(135deg, #0c4a6e33, #0f172acc); }
.status-strip { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.pill-muted { opacity: 0.7; }
.gateway-form { display: grid; gap: 12px; margin: 14px 0; }
.gateway-form label { display: grid; gap: 6px; }
.gateway-boundary-list { color: #94a3b8; line-height: 1.8; }
.legacy-card summary { cursor: pointer; color: #fbbf24; font-weight: 600; }
.small-note { font-size: 0.88rem; }
.route-card { border-color: #1d4ed8; }
.route-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.route-defaults { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin: 12px 0; }
.route-defaults label, .route-grid label { display: grid; gap: 6px; }
.route-row { margin-top: 12px; padding: 12px; border: 1px solid #334155; border-radius: 10px; background: #0f172a66; }
.route-row-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.route-row-head code { flex: 1; overflow: auto; }
.route-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-top: 12px; }
.small-button { padding: 4px 10px; font-size: 0.85rem; }
.empty-routes { padding: 16px; border: 1px dashed #475569; border-radius: 10px; color: #94a3b8; }
@media (max-width: 900px) {
  .route-grid, .route-defaults { grid-template-columns: 1fr; }
}
</style>
