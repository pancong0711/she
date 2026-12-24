<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type {
  CompanionHealth,
  GatewayHealth,
  HomeMigrationReport,
  HomeRelocationReport,
  HomeStatus,
  AutostartStatus,
  StoreIntegrityReportView,
  StoreTransactionStatsView,
  WorkerConfig,
  CoreStatus,
  HostCredentialStoreResponse,
  ModelProxyCapabilityView,
  ModelProxyStatusView,
} from '../api'
import {
  assignSandboxModelProxyCredential,
  backupStore,
  COMPANION_MIN_VERSION,
  PWA_BUILD_VERSION,
  coreAction,
  loadCoreStatus,
  getCompanionUrl,
  getPairingToken,
  isLocalOrigin,
  loadAutostart,
  loadPairingToken,
  setPairingToken,
  loadCompanionHealth,
  loadHomeStatus,
  loadHostCredentials,
  loadModelProxyCapabilities,
  loadModelProxyStatus,
  loadStoreIntegrity,
  loadStoreStats,
  loadWorkerConfig,
  migrateHome,
  relocateHome,
  restartCompanion,
  saveHostCredential,
  deleteHostCredential,
  saveWorkerConfig,
  setAutostart,
  setCompanionUrl,
  shutdownCompanion,
} from '../api'
import { relativeTime } from '../format'

const props = defineProps<{
  readonly health: GatewayHealth | null
  readonly companion: CompanionHealth | null
  readonly companionError: string
  readonly online: boolean
  readonly brokerOnline: boolean
  readonly loading: boolean
}>()

const emit = defineEmits<{
  refresh: []
  companionUrlChanged: [url: string]
  openSetup: []
  openChatPrompt: [prompt: string]
  openModelAccess: []
}>()

const companionUrl = ref(getCompanionUrl())
const pairingToken = ref(getPairingToken() ?? '')
const pairingMessage = ref('')
const pairingError = ref('')
const connectMessage = ref('')
const connectError = ref('')
const companionActionRunning = ref('')
const companionMessage = ref('')
const companionUpdateError = ref('')

const homeStatus = ref<HomeStatus | null>(null)
const homeMigrationReport = ref<HomeMigrationReport | null>(null)
const homeRelocationReport = ref<HomeRelocationReport | null>(null)
const homeRelocationTarget = ref('')
const homeRelocationBusy = ref(false)
const homeMigrationBusy = ref(false)
const homeMigrationError = ref('')

const autostart = ref<AutostartStatus | null>(null)
const autostartError = ref('')
const autostartBusy = ref(false)

const workerConfigResponse = ref<Awaited<ReturnType<typeof loadWorkerConfig>> | null>(null)
const workerConfig = ref<WorkerConfig | null>(null)
const workerConfigError = ref('')
const workerConfigMessage = ref('')
const workerConfigSaving = ref(false)
const workerConfigDirty = ref(false)
const detectedModelKey = ref('')

const storeIntegrity = ref<StoreIntegrityReportView | null>(null)
const storeStats = ref<StoreTransactionStatsView | null>(null)
const storeBusy = ref('')
const storeError = ref('')
const storeMessage = ref('')
const credentialStore = ref<HostCredentialStoreResponse | null>(null)
const credentialLoading = ref(false)
const credentialSaving = ref(false)
const credentialError = ref('')
const credentialMessage = ref('')
const credentialDraft = ref({ id: '', provider: '', label: '', secret: '' })
const modelProxyStatus = ref<ModelProxyStatusView | null>(null)
const modelProxyCapabilities = ref<readonly ModelProxyCapabilityView[]>([])
const modelProxyLoading = ref(false)
const capabilityRepairing = ref('')
const modelProxyRepairError = ref('')


const coreStatus = ref<CoreStatus | null>(null)
const companionOnline = computed(() => props.companion !== null)

async function connect(): Promise<void> {
  companionUrl.value = companionUrl.value.trim() || 'http://127.0.0.1:8787'
  setCompanionUrl(companionUrl.value)
  connectMessage.value = '已保存 companion URL，正在刷新连接…'
  connectError.value = ''
  emit('companionUrlChanged', companionUrl.value)
  emit('refresh')
}

function savePairingTokenFromPage(): void {
  pairingMessage.value = ''
  pairingError.value = ''
  const value = pairingToken.value.trim()
  setPairingToken(value)
  pairingMessage.value = value === '' ? '已清除本机配对令牌。' : '配对令牌已保存在当前浏览器。'
}

async function loadLocalPairingToken(): Promise<void> {
  if (!isLocalOrigin() || pairingToken.value.trim() !== '') return
  try {
    const token = await loadPairingToken()
    if (token === undefined) return
    pairingToken.value = token
    setPairingToken(token)
    pairingMessage.value = '已从本机 companion 获取配对令牌。'
  } catch (cause) {
    pairingError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function waitForCompanion(timeoutMs = 30_000): Promise<CompanionHealth> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      return await loadCompanionHealth()
    } catch {
      await new Promise(resolvePromise => setTimeout(resolvePromise, 500))
    }
  }
  throw new Error('companion did not become reachable; run start.sh/start.command/start.bat to restart it')
}

async function restartCompanionFromPage(): Promise<void> {
  if (companionActionRunning.value !== '') return
  companionActionRunning.value = 'restart'
  companionMessage.value = ''
  companionUpdateError.value = ''
  try {
    await restartCompanion()
    const next = await waitForCompanion()
    companionMessage.value = `Companion 已重启，当前版本 ${next.version}。`
    emit('refresh')
  } catch (cause) {
    companionUpdateError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    companionActionRunning.value = ''
  }
}

async function shutdownCompanionFromPage(): Promise<void> {
  if (companionActionRunning.value !== '') return
  if (!window.confirm('停止 companion 后，本页面将无法再访问本地 API。可通过已安装的 she-companion 启动器恢复；尚未安装启动器时才需要重新运行一次 start.sh。继续吗？')) return
  companionActionRunning.value = 'shutdown'
  companionMessage.value = ''
  companionUpdateError.value = ''
  try {
    await shutdownCompanion()
    companionMessage.value = 'Companion 已停止。可运行已安装的 she-companion/launcher 恢复；尚未安装时再运行一次 start.sh/start.command/start.bat。'
    emit('refresh')
  } catch (cause) {
    companionUpdateError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    companionActionRunning.value = ''
  }
}

async function refreshHomeStatus(): Promise<void> {
  try {
    homeStatus.value = await loadHomeStatus()
    homeMigrationError.value = ''
  } catch (cause) {
    homeMigrationError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function relocateHomeLayout(): Promise<void> {
  if (homeRelocationBusy.value) return
  const target = homeRelocationTarget.value.trim()
  if (target === '') {
    homeMigrationError.value = '请输入新的 SHE_HOME 绝对路径。'
    return
  }
  if (!window.confirm(`将 SHE_HOME 从当前目录复制到 ${target} 并重启？旧目录不会自动删除。继续吗？`)) return
  homeRelocationBusy.value = true
  homeMigrationError.value = ''
  companionMessage.value = ''
  try {
    homeRelocationReport.value = await relocateHome(target)
    await waitForCompanion(90_000)
    await refreshHomeStatus()
    companionMessage.value = `SHE_HOME 已迁移到 ${homeRelocationReport.value.to}，旧目录仍保留。`
    emit('refresh')
  } catch (cause) {
    homeMigrationError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    homeRelocationBusy.value = false
  }
}

async function migrateHomeLayout(): Promise<void> {
  if (homeMigrationBusy.value) return
  if (!window.confirm('将旧 companion/config/state 目录复制到 SHE_HOME？不会删除旧目录，完成后需要重启 SHE。继续吗？')) return
  homeMigrationBusy.value = true
  homeMigrationError.value = ''
  try {
    homeMigrationReport.value = await migrateHome()
    await refreshHomeStatus()
    companionMessage.value = '旧目录已复制到 SHE_HOME；请重启 SHE 后使用新布局。'
  } catch (cause) {
    homeMigrationError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    homeMigrationBusy.value = false
  }
}

async function reloadAutostart(): Promise<void> {
  try {
    autostart.value = await loadAutostart()
    autostartError.value = ''
  } catch (cause) {
    autostart.value = null
    autostartError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function toggleAutostart(enabled: boolean): Promise<void> {
  if (autostartBusy.value) return
  autostartBusy.value = true
  autostartError.value = ''
  companionMessage.value = ''
  try {
    autostart.value = await setAutostart(enabled)
    companionMessage.value = enabled ? '已启用登录自启动。' : '已关闭登录自启动。'
  } catch (cause) {
    autostartError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    autostartBusy.value = false
  }
}

function markWorkerDirty(): void {
  workerConfigDirty.value = true
  workerConfigMessage.value = ''
}

async function reloadWorkerConfig(): Promise<void> {
  try {
    workerConfigResponse.value = await loadWorkerConfig()
    if (!workerConfigDirty.value) {
      workerConfig.value = {
        ...workerConfigResponse.value.config,
        model: workerConfigResponse.value.config.model ?? { providerId: '', modelId: '' },
      }
    }
    workerConfigError.value = ''
  } catch (cause) {
    workerConfigError.value = cause instanceof Error ? cause.message : String(cause)
  }
  try {
    coreStatus.value = await loadCoreStatus()
  } catch {
    coreStatus.value = null
  }
}

async function saveWorker(restart: boolean): Promise<void> {
  if (workerConfig.value === null || workerConfigSaving.value) return
  workerConfigSaving.value = true
  workerConfigError.value = ''
  workerConfigMessage.value = ''
  try {
    const { model, ...rest } = workerConfig.value
    const payload: WorkerConfig = {
      ...rest,
      ...(model !== undefined && model.providerId.trim() !== '' && model.modelId.trim() !== ''
        ? {
            model: {
              providerId: model.providerId.trim(),
              modelId: model.modelId.trim(),
              ...(model.variant === undefined || model.variant.trim() === '' ? {} : { variant: model.variant.trim() }),
              ...(model.effort === undefined || model.effort.trim() === '' ? {} : { effort: model.effort.trim() }),
            },
          }
        : {}),
    }
    workerConfigResponse.value = await saveWorkerConfig(payload)
    workerConfig.value = workerConfigResponse.value.config
    workerConfigDirty.value = false
    if (restart) {
      await coreAction('restart')
      emit('refresh')
      workerConfigMessage.value = '已保存并重启 core；worker 将使用新配置。'
    } else {
      workerConfigMessage.value = '已保存。需要重启 core 后生效。'
    }
  } catch (cause) {
    workerConfigError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    workerConfigSaving.value = false
  }
}

function useDetectedOpenCode(): void {
  const detected = workerConfigResponse.value?.detectedOpenCode
  if (workerConfig.value === null || detected === undefined || detected.detected !== true) return
  workerConfig.value = {
    ...workerConfig.value,
    opencodeUrl: detected.url,
    opencodeUsername: detected.username,
    opencodePasswordFile: detected.credentialFile,
  }
  workerConfigError.value = ''
  workerConfigMessage.value = '已填入检测到的 OpenCode 服务；点击“保存并重启 core”应用。'
}

function useDetectedModel(): void {
  if (workerConfig.value === null || detectedModelKey.value === '') return
  const detected = workerConfigResponse.value?.detectedOpenCode
  const model = detected?.models.find(item => `${item.providerID}/${item.modelID}` === detectedModelKey.value)
  if (model === undefined) return
  workerConfig.value = {
    ...workerConfig.value,
    model: { providerId: model.providerID, modelId: model.modelID },
  }
  workerConfigError.value = ''
  workerConfigMessage.value = `已选择 ${model.name ?? model.modelID}；保存并重启 core 后用于任务。`
}

async function redetectOpenCode(): Promise<void> {
  workerConfigError.value = ''
  workerConfigMessage.value = '正在重新检测 OpenCode 服务…'
  try {
    const response = await loadWorkerConfig()
    workerConfigResponse.value = response
    const detected = response.detectedOpenCode
    if (detected?.detected) {
      workerConfigMessage.value = `已重新检测：${detected.url} · health ${detected.health.ok ? (detected.health.version ?? 'ok') : (detected.health.detail ?? 'unavailable')} · ${detected.models.length} 个模型`
    } else {
      workerConfigMessage.value = `未检测到 OpenCode 服务：${detected?.health.detail ?? 'service.json not found'}`
    }
  } catch (cause) {
    workerConfigError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

function openWorkerVerification(): void {
  emit('openChatPrompt', '请只输出当前工作目录和 worker-ok；不要修改任何文件。')
}

async function refreshStoreDiagnostics(): Promise<void> {
  if (storeBusy.value !== '') return
  storeBusy.value = 'inspect'
  storeError.value = ''
  const [integrity, stats] = await Promise.allSettled([loadStoreIntegrity(), loadStoreStats()])
  if (integrity.status === 'fulfilled') storeIntegrity.value = integrity.value
  else storeError.value = integrity.reason instanceof Error ? integrity.reason.message : String(integrity.reason)
  if (stats.status === 'fulfilled') storeStats.value = stats.value
  else if (storeError.value === '') storeError.value = stats.reason instanceof Error ? stats.reason.message : String(stats.reason)
  storeBusy.value = ''
}

async function createStoreBackup(): Promise<void> {
  if (storeBusy.value !== '') return
  storeBusy.value = 'backup'
  storeError.value = ''
  storeMessage.value = ''
  try {
    const result = await backupStore()
    storeMessage.value = `一致性备份已创建：${result.path}（${result.bytes ?? '?'} bytes）`
    storeBusy.value = ''
    await refreshStoreDiagnostics()
    storeBusy.value = 'backup'
  } catch (cause) {
    storeError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    storeBusy.value = ''
  }
}

async function loadCredentialStore(): Promise<void> {
  if (credentialLoading.value) return
  credentialLoading.value = true
  credentialError.value = ''
  try {
    credentialStore.value = await loadHostCredentials()
  } catch (cause) {
    credentialError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    credentialLoading.value = false
  }
}

async function clearCapabilityQuota(capability: ModelProxyCapabilityView): Promise<void> {
  if (capabilityRepairing.value !== '') return
  capabilityRepairing.value = capability.id
  modelProxyRepairError.value = ''
  try {
    // Broker normalizes 0 to unlimited and rebinds the existing capability in
    // place (same id/token) so an exhausted legacy 1000-request cap clears
    // without deleting or recreating the sandbox.
    await assignSandboxModelProxyCredential(capability.sandboxName, {
      provider: capability.provider,
      credentialId: capability.credentialId,
      upstreamBaseUrl: capability.upstreamBaseUrl,
      maxRequests: 0,
      maxTotalTokens: 0,
      maxEstimatedCostUsd: 0,
    })
    await loadProxyStatus()
  } catch (cause) {
    modelProxyRepairError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    capabilityRepairing.value = ''
  }
}

async function loadProxyStatus(): Promise<void> {
  if (modelProxyLoading.value) return
  modelProxyLoading.value = true
  try {
    const [status, capabilities] = await Promise.all([loadModelProxyStatus(), loadModelProxyCapabilities()])
    modelProxyStatus.value = status
    modelProxyCapabilities.value = capabilities
  } catch (cause) {
    modelProxyStatus.value = {
      enabled: false,
      state: 'error',
      activeCapabilities: 0,
      lastError: cause instanceof Error ? cause.message : String(cause),
      updatedAt: Date.now(),
    }
    modelProxyCapabilities.value = []
  } finally {
    modelProxyLoading.value = false
  }
}

async function addHostCredential(): Promise<void> {
  if (credentialSaving.value) return
  const draft = credentialDraft.value
  const id = draft.id.trim()
  const provider = draft.provider.trim()
  if (id === '' || provider === '' || draft.secret === '') {
    credentialError.value = 'credential id、provider 和 secret 都不能为空。'
    return
  }
  if (credentialStore.value?.credentials.some(item => item.id === id)) {
    credentialError.value = `credential id “${id}” 已存在；为避免覆盖已有 Provider Route / 模型目录，请到 Model Access 更新 secret，或换一个 credential id。`
    return
  }
  credentialSaving.value = true
  credentialError.value = ''
  credentialMessage.value = ''
  try {
    credentialStore.value = await saveHostCredential({
      id,
      provider,
      ...(draft.label.trim() === '' ? {} : { label: draft.label.trim() }),
      secret: draft.secret,
    })
    credentialDraft.value = { id: '', provider: '', label: '', secret: '' }
    credentialMessage.value = '凭据已保存到宿主 credential store；secret 不会返回 PWA，也不会发送给 sandbox。'
  } catch (cause) {
    credentialError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    credentialSaving.value = false
  }
}

async function removeHostCredential(id: string): Promise<void> {
  if (credentialSaving.value) return
  if (!window.confirm(`删除宿主凭据 ${id}？sandbox 不会收到任何 secret。`)) return
  credentialSaving.value = true
  credentialError.value = ''
  credentialMessage.value = ''
  try {
    credentialStore.value = await deleteHostCredential(id)
    credentialMessage.value = `宿主凭据 ${id} 已删除。`
  } catch (cause) {
    credentialError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    credentialSaving.value = false
  }
}

onMounted(() => {
  void loadLocalPairingToken()
  void refreshHomeStatus()
  void reloadAutostart()
  void reloadWorkerConfig()
  void loadCredentialStore()
  void loadProxyStatus()
})
</script>

<template>
      <section class="card settings-card">
        <h2>本地 companion</h2>
        <p class="muted">当前页面通过 companion 访问本机 SHE control plane 和 sandbox broker。</p>
        <label for="companion">Companion URL</label>
        <div class="connect-row">
          <input id="companion" v-model="companionUrl" placeholder="http://127.0.0.1:8787" />
          <button class="primary" :disabled="loading" @click="connect">保存并测试</button>
        </div>
        <label for="pairing-token">安装配对令牌（GitHub Pages 变更请求需要）</label>
        <div class="connect-row">
          <input id="pairing-token" v-model="pairingToken" type="password" autocomplete="off" placeholder="从本机 companion pairing-token 文件或本机 PWA 获取" />
          <button class="secondary" @click="savePairingTokenFromPage">保存令牌</button>
        </div>
        <p v-if="pairingMessage" class="muted small-note">{{ pairingMessage }}</p>
        <p v-if="pairingError" class="error-text">{{ pairingError }}</p>
        <div class="status-box">
          <span :class="['dot', companionOnline ? 'ok' : 'bad']"></span>
          <span>companion {{ companionOnline ? '已连接' : '未连接' }}</span>
          <span :class="['dot', online ? 'ok' : 'bad']"></span>
          <span>control {{ online ? '已连接' : '未连接' }}</span>
          <span :class="['dot', brokerOnline ? 'ok' : 'bad']"></span>
          <span>broker {{ brokerOnline ? '已连接' : '未连接' }}</span>
        </div>
        <p v-if="companionError" class="error-text">{{ companionError }}</p>
        <div class="companion-lifecycle">
          <div class="section-head">
            <div>
              <h2>Companion 版本与生命周期</h2>
              <p class="muted">关闭、重启和更新由本地 supervisor 管理；PWA 不会直接杀死或覆盖运行中的进程。</p>
            </div>
            <span :class="['pill', companion?.supervised ? 'succeeded' : 'warn']">
              {{ companion?.supervised ? 'supervised' : 'direct/dev mode' }}
            </span>
          </div>
          <div class="health-grid">
            <div><span>PWA build</span><b>{{ PWA_BUILD_VERSION }}</b></div>
            <div><span>companion current</span><b>{{ companion?.version ?? 'offline' }}</b></div>
            <div><span>minimum</span><b>{{ COMPANION_MIN_VERSION }}</b></div>
            <div><span>install root</span><b><code>{{ companion?.installRoot ?? '-' }}</code></b></div>
            <div><span>supervised</span><b>{{ companion?.supervised ? 'yes' : 'no' }}</b></div>
            <div><span>source checkout</span><b>{{ companion?.sourceCheckout === true ? 'yes' : companion?.sourceCheckout === false ? 'no (installed bundle)' : 'unknown' }}</b></div>
            <div><span>launcher</span><b>{{ companion?.launcherVersion ?? '-' }} · {{ companion?.launcherInstalled ? 'installed' : 'legacy supervisor' }}</b></div>
          </div>
          <p v-if="!companion?.supervised" class="warn-text">
            当前 companion 不是由稳定 launcher/supervisor 启动，页面内重启和更新不可用。
            运行一次最新启动脚本安装 stable launcher，之后即可在页面内更新；日常升级不需要重新下载启动脚本。
          </p>
          <div class="job-actions">
            <button class="secondary" :disabled="companionActionRunning !== '' || !companion?.supervised" @click="restartCompanionFromPage">
              {{ companionActionRunning === 'restart' ? '重启中…' : '重启 companion' }}
            </button>
            <button class="secondary" :disabled="companionActionRunning !== '' || !companion?.supervised" @click="shutdownCompanionFromPage">
              {{ companionActionRunning === 'shutdown' ? '停止中…' : '停止 companion' }}
            </button>
            <button class="secondary" @click="$emit('openSetup')">打开更新中心</button>
          </div>

          <div class="autostart-block">
            <div class="section-head">
              <div>
                <h3>SHE_HOME 布局</h3>
                <p class="muted small-note">新安装统一使用 SHE_HOME；旧 companion/config/state 可安全复制迁移，旧目录不会被删除。</p>
              </div>
            </div>
            <div class="job-actions">
              <button class="secondary" :disabled="homeMigrationBusy || homeRelocationBusy" @click="refreshHomeStatus">刷新 SHE_HOME 状态</button>
              <button
                v-if="homeStatus?.migration.some(item => item.needed)"
                class="primary"
                :disabled="homeMigrationBusy || homeRelocationBusy"
                @click="migrateHomeLayout"
              >{{ homeMigrationBusy ? '迁移中…' : '复制旧目录到 SHE_HOME' }}</button>
            </div>
            <div class="gateway-form">
              <label>
                新的 SHE_HOME（绝对路径；目标必须不存在或为空）
                <input v-model="homeRelocationTarget" placeholder="/home/me/Applications/SHE" />
              </label>
            </div>
            <div class="job-actions">
              <button class="primary" :disabled="homeRelocationBusy" @click="relocateHomeLayout">
                {{ homeRelocationBusy ? '复制并重启中…' : '更改 SHE_HOME 并自动迁移' }}
              </button>
            </div>
            <p class="muted small-note">迁移会先停止 Core，复制 app/core/config/state/workspaces/sandboxes 等持久数据，不复制 run/staging；旧目录不会自动删除。</p>
            <p v-if="homeMigrationError" class="error-text">{{ homeMigrationError }}</p>
            <div v-if="homeStatus" class="health-grid">
              <div><span>SHE_HOME</span><b><code>{{ homeStatus.sheHome }}</code></b></div>
              <div v-for="item in homeStatus.migration" :key="item.name">
                <span>{{ item.name }}</span>
                <b>{{ item.needed ? `${item.from} → ${item.to}` : item.targetExists ? 'unified target exists' : 'no legacy source' }}</b>
              </div>
            </div>
            <div v-if="homeMigrationReport" class="health-grid">
              <div><span>copied</span><b>{{ homeMigrationReport.copied.map(item => item.name).join(', ') || '-' }}</b></div>
              <div><span>skipped</span><b>{{ homeMigrationReport.skipped.map(item => item.name).join(', ') || '-' }}</b></div>
            </div>
            <div v-if="homeRelocationReport" class="health-grid">
              <div><span>relocated</span><b><code>{{ homeRelocationReport.from }} → {{ homeRelocationReport.to }}</code></b></div>
              <div><span>pointer</span><b><code>{{ homeRelocationReport.pointerPath }}</code></b></div>
            </div>
          </div>

          <div class="autostart-block">
            <div class="section-head">
              <div>
                <h3>登录自启动</h3>
                <p class="muted small-note">用户级自启动，不安装系统服务，不请求 root。Linux 使用 systemd --user 或 XDG autostart；macOS 使用 LaunchAgent；Windows 使用 Startup 文件夹。</p>
              </div>
              <span :class="['pill', autostart?.enabled ? 'succeeded' : 'warn']">{{ autostart?.enabled ? 'enabled' : 'disabled' }}</span>
            </div>
            <div v-if="autostart" class="health-grid">
              <div><span>mode</span><b>{{ autostart.mode }}</b></div>
              <div><span>path</span><b><code>{{ autostart.path ?? '-' }}</code></b></div>
              <div><span>note</span><b>{{ autostart.note }}</b></div>
            </div>
            <p v-if="autostartError" class="error-text">{{ autostartError }}</p>
            <div class="job-actions">
              <button v-if="!autostart?.enabled" class="primary" :disabled="autostartBusy || !companion?.supervised" @click="toggleAutostart(true)">{{ autostartBusy ? '启用中…' : '启用登录自启动' }}</button>
              <button v-else class="secondary" :disabled="autostartBusy || !companion?.supervised" @click="toggleAutostart(false)">{{ autostartBusy ? '关闭中…' : '关闭登录自启动' }}</button>
              <button class="secondary" :disabled="loading" @click="$emit('refresh')">刷新状态</button>
            </div>
            <p class="muted small-note">Linux 的 systemd --user 通常随桌面登录启动；如果需要在未登录时启动，需要管理员配置 linger，SHE 不会代你执行。</p>
          </div>
        </div>
        <p class="muted">
          普通用户应优先直接打开 <code>http://127.0.0.1:8787</code>，同源模式无需额外配置 CORS。
        </p>

        <div class="worker-settings">
          <h2>Agent Worker（core 任务执行循环）</h2>
          <p class="muted">
            worker 是 core 内的任务执行循环：从 Topic 队列 claim 任务，再按任务选择的 Agent 执行。
            sandbox Agent（包括 Team Coordinator / Worker）使用各自的 sandbox runtime；只有
            <code>host:opencode-default</code> 才调用这里配置的宿主 OpenCode HTTP 服务。
            这里只保存 OpenCode 凭据文件路径，不保存密码内容；修改后需要重启 core。
          </p>
          <div class="container-setting-explain">
            <p><b>启用 core 任务 worker 意味着什么</b>：该开关默认开启；关闭时所有任务（包括 sandbox Agent 和 Team Coordinator）都会保持 queued，不会执行；开启后 core 启动 worker loop，按 poll interval 拉取 queued 任务。</p>
            <p><b>sandbox 与宿主 OpenCode 的边界</b>：SHE 推荐在本机不安装 AI Agent，而是在 sandbox 内运行 Agent。sandbox Agent 使用自己的容器内 runtime 与模型配置，不需要宿主 OpenCode；宿主 OpenCode 只用于可选的 <code>host:opencode-default</code> 兼容路径。</p>
            <p><b>快速验证</b>：保存并重启 core 后，打开 Chat 发一个只读验证任务（例如输出 cwd 和 `worker-ok`），观察 agent 事件与最终 report。</p>
            <p><b>状态</b>：当前 worker {{ health?.worker?.enabled ? health.worker.state : 'disabled' }}<span v-if="health?.worker?.lastError">；last error: {{ health.worker.lastError }}</span></p>
          </div>
          <details v-if="workerConfigResponse?.detectedOpenCode" class="opencode-detection">
            <summary>可选：宿主 OpenCode 服务（{{ workerConfigResponse.detectedOpenCode.detected ? '已检测到' : '未检测到；sandbox Agent 不需要' }}）</summary>
            <div class="section-head">
              <div>
                <h3>宿主 OpenCode 服务</h3>
                <p class="muted small-note">
                  读取 OpenCode `--service` 写出的 state 文件；只显示 URL、路径和 health，不显示密码。
                </p>
              </div>
              <span :class="['pill', workerConfigResponse.detectedOpenCode.health.ok ? 'succeeded' : workerConfigResponse.detectedOpenCode.detected ? 'warn' : 'failed']">
                {{ workerConfigResponse.detectedOpenCode.health.ok ? 'healthy' : workerConfigResponse.detectedOpenCode.detected ? 'detected / unhealthy' : 'not found' }}
              </span>
            </div>
            <div class="health-grid">
              <div><span>url</span><b>{{ workerConfigResponse.detectedOpenCode.url }}</b></div>
              <div><span>source</span><b>{{ workerConfigResponse.detectedOpenCode.source }}</b></div>
              <div><span>state file</span><b><code>{{ workerConfigResponse.detectedOpenCode.stateFile }}</code></b></div>
              <div><span>credential file</span><b><code>{{ workerConfigResponse.detectedOpenCode.credentialFile }}</code>（只显示路径）</b></div>
              <div><span>health</span><b :class="workerConfigResponse.detectedOpenCode.health.ok ? 'success-text' : 'error-text'">{{ workerConfigResponse.detectedOpenCode.health.ok ? (workerConfigResponse.detectedOpenCode.health.version ?? 'ok') : (workerConfigResponse.detectedOpenCode.health.detail ?? 'unavailable') }}</b></div>
            </div>
            <div class="settings-grid" v-if="workerConfigResponse.detectedOpenCode.models.length > 0">
              <label>
                检测到的模型（可直接用于快速验证）
                <select v-model="detectedModelKey">
                  <option value="">选择模型…</option>
                  <option v-for="model in workerConfigResponse.detectedOpenCode.models" :key="`${model.providerID}/${model.modelID}`" :value="`${model.providerID}/${model.modelID}`">
                    {{ model.name ?? model.modelID }} — {{ model.providerID }}/{{ model.modelID }}{{ model.name?.toLowerCase().includes('free') ? '（免费）' : '' }}
                  </option>
                </select>
              </label>
              <div class="job-actions">
                <button class="secondary" :disabled="detectedModelKey === '' || workerConfig === null" @click="useDetectedModel">使用此模型</button>
              </div>
            </div>
            <div class="job-actions">
              <button class="secondary" :disabled="!workerConfigResponse.detectedOpenCode.detected || workerConfig === null" @click="useDetectedOpenCode">使用检测到的服务</button>
              <button class="secondary" :disabled="loading" @click="redetectOpenCode">重新检测</button>
            </div>
            <p class="muted small-note">检测时间：{{ relativeTime(workerConfigResponse.detectedOpenCode.checkedAt) }}；检测到 {{ workerConfigResponse.detectedOpenCode.models.length }} 个模型。</p>
            <p class="muted small-note">
              如果这里显示 `49374`，而当前配置仍是 `49375`，宿主 OpenCode 任务会送到错误端口或错误认证。
              使用检测值后点击“保存并重启 core”。
            </p>
          </details>
          <p v-if="workerConfigError" class="error-text">{{ workerConfigError }}</p>
          <p v-if="workerConfigMessage" class="success-text">{{ workerConfigMessage }}</p>
          <p v-if="workerConfigDirty" class="warn-text">有未保存的 worker 配置；页面自动刷新不会覆盖正在编辑的内容。</p>
          <div v-if="workerConfig" @input="markWorkerDirty" @change="markWorkerDirty">
            <div class="settings-grid">
              <label class="check-row"><input v-model="workerConfig.enabled" type="checkbox" /> 启用 core 任务 worker（默认开启）</label>
              <label>Workspace path<input v-model="workerConfig.workspacePath" placeholder="/home/user/projects/my-workspace" /></label>
              <label>Poll interval (ms)<input v-model.number="workerConfig.pollIntervalMs" type="number" min="100" /></label>
              <label>Lease TTL (ms)<input v-model.number="workerConfig.leaseTtlMs" type="number" min="1000" /></label>
              <label>Worker concurrency<input v-model.number="workerConfig.concurrency" type="number" min="1" max="32" /></label>
            </div>
            <details class="opencode-detection">
              <summary>可选：宿主 OpenCode 配置（仅 <code>host:opencode-default</code> 使用）</summary>
              <p class="muted small-note">
                SHE 推荐在 sandbox 内运行 Agent；只有在使用旧的宿主 OpenCode Agent 时才需要填写以下字段。
                凭据只保存路径，不保存密码内容。
              </p>
              <div class="settings-grid">
                <label>OpenCode URL<input v-model="workerConfig.opencodeUrl" placeholder="http://127.0.0.1:49375" /></label>
                <label>OpenCode username<input v-model="workerConfig.opencodeUsername" /></label>
                <label>Password file（只保存路径）<input v-model="workerConfig.opencodePasswordFile" placeholder="/home/user/.config/opencode/service.json" /></label>
                <label>Model provider<input v-model="workerConfig.model!.providerId" placeholder="opencode-go" /></label>
                <label>Model ID<input v-model="workerConfig.model!.modelId" placeholder="deepseek-v4.1-flash" /></label>
                <label>Thinking effort<input v-model="workerConfig.model!.variant" placeholder="high（可选）" /></label>
              </div>
            </details>
          </div>
          <p class="muted small-note">concurrency 是并行 claim loop 数量；同一 AgentSession 仍被 lane 强制串行，不同 session 可按 Topic 的 per-session 策略并行。</p>
          <p v-if="workerConfigResponse?.path" class="muted small-note">config file: {{ workerConfigResponse.path }}</p>
          <div class="job-actions">
            <button class="secondary" :disabled="workerConfigSaving || workerConfig === null" @click="saveWorker(false)">保存</button>
            <button class="primary" :disabled="workerConfigSaving || workerConfig === null || coreStatus?.installed.current === null" @click="saveWorker(true)">保存并重启 core</button>
            <button class="secondary" :disabled="health?.worker?.enabled !== true" @click="openWorkerVerification">打开 Chat 快速验证</button>
          </div>
        </div>
        <div class="worker-settings">
          <h2>宿主模型凭据</h2>
          <p class="muted">
            凭据只保存到宿主用户的 credential store（目录 0700、文件 0600），不进入 sandbox、task、artifact 或 event。
            PWA 不会回显 secret，也不需要把 sandbox 配置成读取这个目录。
          </p>
          <div class="job-actions">
            <button class="secondary" @click="emit('openModelAccess')">打开 Model Access（分配 API key）</button>
          </div>
          <div class="settings-grid">
            <label>Credential ID<input v-model="credentialDraft.id" placeholder="openai-main" autocomplete="off" /></label>
            <label>Provider<input v-model="credentialDraft.provider" placeholder="openai / anthropic / openrouter" autocomplete="off" /></label>
            <label>标签（可选）<input v-model="credentialDraft.label" placeholder="Main OpenAI key" autocomplete="off" /></label>
            <label>Secret（只写入本机，不回显）<input v-model="credentialDraft.secret" type="password" autocomplete="new-password" placeholder="粘贴 API key" /></label>
          </div>
          <div class="job-actions">
            <button class="primary" :disabled="credentialSaving" @click="addHostCredential">{{ credentialSaving ? '保存中…' : '保存宿主凭据' }}</button>
            <button class="secondary" :disabled="credentialLoading" @click="loadCredentialStore">{{ credentialLoading ? '刷新中…' : '刷新凭据列表' }}</button>
          </div>
          <p v-if="credentialError" class="error-text">{{ credentialError }}</p>
          <p v-if="credentialMessage" class="success-text">{{ credentialMessage }}</p>
          <p v-if="credentialStore?.path" class="muted small-note">store: <code>{{ credentialStore.path }}</code></p>
          <p v-if="(credentialStore?.credentials.length ?? 0) === 0" class="muted">还没有宿主凭据。保存后 metadata 会显示在这里，secret 不会显示。</p>
          <div v-else class="support-table-wrap">
            <table class="support-table">
              <thead><tr><th>ID</th><th>Provider</th><th>Label</th><th>Updated</th><th>Actions</th></tr></thead>
              <tbody>
                <tr v-for="credential in credentialStore?.credentials" :key="credential.id">
                  <td><code>{{ credential.id }}</code></td>
                  <td>{{ credential.provider }}</td>
                  <td>{{ credential.label ?? '-' }}</td>
                  <td>{{ relativeTime(credential.updatedAt) }}</td>
                  <td><button class="secondary danger" :disabled="credentialSaving" @click="removeHostCredential(credential.id)">删除</button></td>
                </tr>
              </tbody>
            </table>
          </div>
          <p class="muted small-note">
            sandbox 通过 model-proxy sidecar 自动使用这里保存的 key。请在 Model Access 页面把同一个 key 勾选分配给一个或多个
            model-proxy sandbox；真实 key 不会进入 sandbox，sidecar 只持有可撤销的 opaque capability。
          </p>
          <h3>Model proxy 状态</h3>
          <div class="job-actions">
            <button class="secondary" :disabled="modelProxyLoading" @click="loadProxyStatus">{{ modelProxyLoading ? '刷新中…' : '刷新 proxy 状态' }}</button>
          </div>
          <p v-if="modelProxyStatus" class="muted small-note">
            state: <b>{{ modelProxyStatus.state }}</b>
            · active capabilities: <b>{{ modelProxyStatus.activeCapabilities }}</b>
            <template v-if="modelProxyStatus.endpoint"> · endpoint: <code>{{ modelProxyStatus.endpoint }}</code></template>
            <template v-if="modelProxyStatus.priceTablePath"> · prices: <code>{{ modelProxyStatus.priceTablePath }}</code> ({{ modelProxyStatus.priceTableEntries ?? 0 }} entries)</template>
          </p>
          <p v-if="modelProxyStatus?.priceTableError" class="warn-text small-note">price table: {{ modelProxyStatus.priceTableError }}</p>
          <p v-if="modelProxyStatus?.lastError" class="error-text">{{ modelProxyStatus.lastError }}</p>
          <p v-if="modelProxyRepairError" class="error-text">{{ modelProxyRepairError }}</p>
          <div v-if="modelProxyCapabilities.length > 0" class="support-table-wrap">
            <table class="support-table">
              <thead><tr><th>Capability</th><th>Sandbox</th><th>Provider</th><th>Requests</th><th>Tokens</th><th>Expires</th><th>Actions</th></tr></thead>
              <tbody>
                <tr v-for="capability in modelProxyCapabilities" :key="capability.id">
                  <td><code>{{ capability.id.slice(0, 8) }}…</code></td>
                  <td>{{ capability.sandboxName }}</td>
                  <td>{{ capability.provider }}</td>
                  <td>{{ capability.requestCount }}<template v-if="capability.maxRequests !== undefined"> / {{ capability.maxRequests }}</template></td>
                  <td>{{ capability.totalTokens }}<template v-if="capability.maxTotalTokens !== undefined"> / {{ capability.maxTotalTokens }}</template></td>
                  <td>{{ relativeTime(capability.expiresAt) }}</td>
                  <td>
                    <button
                      v-if="capability.maxRequests !== undefined || capability.maxTotalTokens !== undefined || capability.maxEstimatedCostUsd !== undefined"
                      class="secondary"
                      :disabled="capabilityRepairing !== ''"
                      @click="clearCapabilityQuota(capability)"
                    >{{ capabilityRepairing === capability.id ? '清除中…' : '设为无限' }}</button>
                    <span v-else class="muted small-note">无限</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="muted">还没有 model proxy capability。capability token 只在签发时返回一次，不会出现在此列表中。</p>
        </div>
        <div class="worker-settings">
          <h2>Store 一致性 / 事务 / 备份</h2>
          <p class="muted">
            只读诊断 SQLite relationship invariants、事务统计，并创建 VACUUM INTO 一致性备份。
            备份不会导出到浏览器；路径只在本机 companion 可访问的目录。
          </p>
          <div class="job-actions">
            <button class="secondary" :disabled="storeBusy !== ''" @click="refreshStoreDiagnostics">{{ storeBusy === 'inspect' ? '检查中…' : '检查 store 健康' }}</button>
            <button class="primary" :disabled="storeBusy !== ''" @click="createStoreBackup">{{ storeBusy === 'backup' ? '备份中…' : '创建一致性备份' }}</button>
          </div>
          <p v-if="storeError" class="error-text">{{ storeError }}</p>
          <p v-if="storeMessage" class="success-text">{{ storeMessage }}</p>
          <div v-if="storeStats" class="health-grid">
            <div><span>transactions</span><b>{{ storeStats.total }}</b></div>
            <div><span>committed</span><b>{{ storeStats.committed }}</b></div>
            <div><span>rolled back</span><b>{{ storeStats.rolledBack }}</b></div>
            <div><span>slow</span><b>{{ storeStats.slow }}</b></div>
            <div><span>max duration</span><b>{{ storeStats.maxDurationMs }} ms</b></div>
            <div><span>last slow</span><b>{{ storeStats.lastSlowAt ? relativeTime(storeStats.lastSlowAt) : '-' }}</b></div>
          </div>
          <div v-if="storeIntegrity" class="health-grid">
            <div><span>integrity</span><b>{{ storeIntegrity.ok ? 'ok' : 'issues found' }}</b></div>
            <div><span>issues</span><b>{{ storeIntegrity.issues.length }}</b></div>
          </div>
          <ul v-if="storeIntegrity && storeIntegrity.issues.length > 0">
            <li v-for="issue in storeIntegrity.issues" :key="`${issue.check}:${issue.count}`">
              <code>{{ issue.check }}</code> · {{ issue.count }} row(s) · {{ issue.detail }}
            </li>
          </ul>
        </div>
      </section>

</template>
