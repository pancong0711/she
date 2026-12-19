<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type {
  CompanionHealth,
  PackageInfo,
  PlatformStatus,
  SandboxImageSource,
  SandboxPreferences,
  SandboxPreferencesResponse,
} from '../api'
import {
  COMPANION_MIN_VERSION,
  installFeishu4dshConnector,
  loadCompanionHealth,
  loadPackages,
  loadPlatformStatus,
  loadSandboxPreferences,
  saveSandboxPreferences,
  streamJobEvents,
  type JobEvent,
} from '../api'
import { displayInstallSteps, dockerInstallSources, packageInstall, packageStateClass, selectedPlatformDockerSteps } from '../package-helpers'

const props = defineProps<{
  readonly coreInstalled: boolean
  readonly jobRunning: boolean
}>()

const emit = defineEmits<{
  openSetup: []
  installCore: []
  runBootstrap: []
}>()

const packages = ref<readonly PackageInfo[]>([])
const packageError = ref('')
const loading = ref(false)
const platformStatus = ref<PlatformStatus | null>(null)
const platformError = ref('')
const companion = ref<CompanionHealth | null>(null)
const selectedDockerSource = ref('official')
const copiedPackageId = ref('')
const copiedDockerGuide = ref(false)
const copiedInstallAlternative = ref('')
const sandboxPreferences = ref<SandboxPreferencesResponse | null>(null)
const sandboxPreferenceForm = ref<SandboxPreferences | null>(null)
const sandboxPreferenceError = ref('')
const sandboxPreferenceMessage = ref('')
const sandboxPreferenceSaving = ref(false)
const sandboxPreferencesDirty = ref(false)
const feishu4dshInstalling = ref(false)
const feishu4dshError = ref('')
const feishu4dshMessage = ref('')
const feishu4dshInstallEvents = ref<JobEvent[]>([])

const companionOutdated = computed(() => companion.value !== null
  && companion.value.version !== COMPANION_MIN_VERSION
  && companion.value.version.localeCompare(COMPANION_MIN_VERSION, undefined, { numeric: true }) < 0)

const feishu4dshInstallLog = computed(() => feishu4dshInstallEvents.value
  .map(event => {
    if (event.type === 'log') return `[${event.stream}] ${event.text}`
    if (event.type === 'system') return event.text
    if (event.type === 'check') return `${event.status}: ${event.label} — ${event.detail}`
    if (event.type === 'status') return `status: ${event.status}`
    if (event.type === 'done') return `done: ${event.status} exit=${event.exitCode}`
    return ''
  })
  .filter(Boolean)
  .join('\n'))

const sandboxImageSources = computed<readonly SandboxImageSource[]>(() => sandboxPreferences.value?.imageSources ?? [
  { id: 'daocloud', label: 'DaoCloud 镜像代理（docker.m.daocloud.io）', registryPrefix: 'docker.m.daocloud.io', description: '默认镜像源。' },
  { id: '1ms', label: '1ms.run 镜像代理（docker.1ms.run）', registryPrefix: 'docker.1ms.run', description: '第三方 Docker Hub 镜像代理。' },
  { id: '1panel', label: '1Panel 镜像代理（docker.1panel.live）', registryPrefix: 'docker.1panel.live', description: '第三方 Docker Hub 镜像代理。' },
  { id: 'official', label: 'Docker Hub 官方源', registryPrefix: null, description: '直接使用原始镜像引用。' },
])
const selectedPreferenceImageSource = computed(() => sandboxImageSources.value.find(source => source.id === sandboxPreferenceForm.value?.imageSource))
const selectedPreferenceImagePreset = computed(() => sandboxPreferences.value?.catalog.find(preset => preset.image === sandboxPreferenceForm.value?.defaultImage))
const resolvedPreferenceImage = computed(() => {
  const image = sandboxPreferenceForm.value?.defaultImage ?? ''
  const source = selectedPreferenceImageSource.value
  if (image.trim() === '' || selectedPreferenceImagePreset.value?.localOnly === true) return image
  const prefix = source?.registryPrefix?.trim().replace(/\/+$/, '') ?? ''
  if (prefix === '') return image
  const dockerHubReference = image.replace(/^(?:docker\.io|index\.docker\.io)\//, '')
  const stripped = dockerHubReference !== image
  const [first = '', ...rest] = dockerHubReference.split('/')
  const firstLooksLikeRegistry = rest.length > 0 && (first.includes('.') || first.includes(':') || first === 'localhost')
  if (!stripped && firstLooksLikeRegistry) return image
  return `${prefix}/${rest.length === 0 ? `library/${first}` : [first, ...rest].join('/')}`
})

function install(item: PackageInfo) {
  return packageInstall(item, companion.value?.version, COMPANION_MIN_VERSION)
}

function installSteps(item: PackageInfo) {
  return displayInstallSteps(item, selectedDockerSource.value, companion.value?.version, COMPANION_MIN_VERSION)
}

function platformDockerSteps() {
  return selectedPlatformDockerSteps(platformStatus.value, selectedDockerSource.value)
}

async function refresh(): Promise<void> {
  loading.value = true
  const [packageResult, platformResult, companionResult, preferenceResult] = await Promise.allSettled([
    loadPackages(),
    loadPlatformStatus(),
    loadCompanionHealth(),
    loadSandboxPreferences(),
  ])
  if (packageResult.status === 'fulfilled') {
    packages.value = packageResult.value
    packageError.value = ''
  } else {
    packages.value = []
    packageError.value = packageResult.reason instanceof Error ? packageResult.reason.message : String(packageResult.reason)
  }
  if (platformResult.status === 'fulfilled') {
    platformStatus.value = platformResult.value
    platformError.value = ''
  } else {
    platformStatus.value = null
    platformError.value = platformResult.reason instanceof Error ? platformResult.reason.message : String(platformResult.reason)
  }
  if (companionResult.status === 'fulfilled') companion.value = companionResult.value
  if (preferenceResult.status === 'fulfilled') {
    sandboxPreferences.value = preferenceResult.value
    if (!sandboxPreferencesDirty.value) {
      sandboxPreferenceForm.value = { ...preferenceResult.value.config, resources: { ...preferenceResult.value.config.resources } }
    }
    sandboxPreferenceError.value = ''
  } else {
    sandboxPreferences.value = null
    sandboxPreferenceError.value = preferenceResult.reason instanceof Error ? preferenceResult.reason.message : String(preferenceResult.reason)
  }
  loading.value = false
}

async function installFeishu4dshConnectorFromPage(): Promise<void> {
  if (feishu4dshInstalling.value || props.jobRunning) return
  const confirmed = window.confirm(
    '这将安装/更新固定版本的 feishu4dsh standalone connector（飞书 + 钉钉 gateway），写入当前用户目录和 PATH 包装器。'
    + '安装不会读取或写入平台 secret。继续吗？',
  )
  if (!confirmed) return
  feishu4dshInstalling.value = true
  feishu4dshError.value = ''
  feishu4dshMessage.value = ''
  feishu4dshInstallEvents.value = []
  try {
    const job = await installFeishu4dshConnector()
    let finalStatus: string | null = null
    for await (const event of streamJobEvents(job.id)) {
      feishu4dshInstallEvents.value = [...feishu4dshInstallEvents.value, event]
      if (event.type === 'done') {
        finalStatus = event.status
        break
      }
    }
    await refresh()
    if (finalStatus === 'succeeded') {
      feishu4dshMessage.value = 'feishu4dsh Connector 安装任务已完成，Packages 状态已刷新。接下来可在 Gateway 页面注册/启动飞书或钉钉 connector 并配置其 0600 env 文件。'
    } else {
      feishu4dshError.value = `feishu4dsh Connector 安装任务${finalStatus === null ? '未返回最终状态' : `失败（${finalStatus}）`}，请查看下方日志。`
    }
  } catch (cause) {
    feishu4dshError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    feishu4dshInstalling.value = false
  }
}

async function copyPackageCommands(item: PackageInfo): Promise<void> {
  try {
    const steps = installSteps(item)
    await navigator.clipboard.writeText((steps.length > 0 ? steps.map(step => step.command) : install(item).commands).join('\n'))
    copiedPackageId.value = item.id
    setTimeout(() => { if (copiedPackageId.value === item.id) copiedPackageId.value = '' }, 1500)
  } catch {
    copiedPackageId.value = ''
  }
}

async function copyInstallAlternative(key: string, alternative: { readonly steps: readonly { readonly command: string }[] }): Promise<void> {
  try {
    await navigator.clipboard.writeText(alternative.steps.map(step => step.command).join('\n'))
    copiedInstallAlternative.value = key
    setTimeout(() => { if (copiedInstallAlternative.value === key) copiedInstallAlternative.value = '' }, 1500)
  } catch {
    copiedInstallAlternative.value = ''
  }
}

async function copyDockerGuideCommands(): Promise<void> {
  const steps = platformDockerSteps()
  const commands = steps.length > 0 ? steps.map(step => step.command) : (platformStatus.value?.docker.install?.commands ?? [])
  if (commands.length === 0) return
  try {
    await navigator.clipboard.writeText(commands.join('\n'))
    copiedDockerGuide.value = true
    setTimeout(() => { copiedDockerGuide.value = false }, 1500)
  } catch {
    copiedDockerGuide.value = false
  }
}

function markDirty(): void {
  sandboxPreferencesDirty.value = true
  sandboxPreferenceMessage.value = ''
}

async function savePreferences(): Promise<void> {
  if (sandboxPreferenceForm.value === null || sandboxPreferenceSaving.value) return
  sandboxPreferenceSaving.value = true
  sandboxPreferenceError.value = ''
  try {
    sandboxPreferences.value = await saveSandboxPreferences(sandboxPreferenceForm.value)
    sandboxPreferenceForm.value = { ...sandboxPreferences.value.config, resources: { ...sandboxPreferences.value.config.resources } }
    sandboxPreferencesDirty.value = false
    sandboxPreferenceMessage.value = 'Sandbox 默认镜像与资源配置已保存；Agent Migration 新计划会使用这些默认值。'
  } catch (cause) {
    sandboxPreferenceError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    sandboxPreferenceSaving.value = false
  }
}

onMounted(() => { void refresh() })
</script>

<template>
  <section class="packages-page">
    <div v-if="companionOutdated" class="alert companion-outdated-alert">
      <strong>Packages 数据来自旧 companion，安装方法不可用</strong>
      <p>当前本地 companion：<b>{{ companion?.version ?? 'unknown' }}</b>，PWA 期望至少：<b>{{ COMPANION_MIN_VERSION }}</b>。</p>
      <div class="package-actions">
        <button class="primary" @click="emit('openSetup')">打开更新中心</button>
        <button class="secondary" :disabled="loading" @click="refresh">重新连接并刷新</button>
      </div>
    </div>
    <div v-if="packageError" class="alert"><strong>Package catalog 不可用</strong><p>{{ packageError }}</p></div>
    <div class="card">
      <div class="section-head">
        <div>
          <h2>软件包、运行时与依赖</h2>
          <p class="muted">依赖分为 SHE 托管组件、基础运行时、sandbox/agent 运行时。SHE 不执行 sudo，不请求 root。</p>
        </div>
        <button class="secondary" :disabled="loading" @click="refresh">{{ loading ? '刷新中…' : '刷新' }}</button>
      </div>
      <p v-if="feishu4dshError" class="error-text">{{ feishu4dshError }}</p>
      <p v-if="feishu4dshMessage" class="success-text">{{ feishu4dshMessage }}</p>
      <pre v-if="feishu4dshInstallLog" class="job-log">{{ feishu4dshInstallLog }}</pre>
      <div class="package-grid">
        <article v-for="item in packages" :key="item.id" :class="['package-card', { 'package-missing': ['missing', 'unsupported', 'not-installed'].includes(item.state) }]">
          <div class="sandbox-head">
            <div><strong>{{ item.name }}</strong><small>{{ item.kind }} · {{ item.requirement }} · {{ item.management }}</small></div>
            <span :class="['pill', packageStateClass(item)]">{{ item.state }}</span>
          </div>
          <div class="sandbox-meta">
            <span>installed <b>{{ item.installedVersion ?? 'not detected' }}</b></span>
            <span v-if="item.previousVersion">previous <b>{{ item.previousVersion }}</b></span>
          </div>
          <p class="muted small-note">用于：{{ (item.requiredFor ?? []).join(' · ') || '—' }}</p>
          <p class="muted small-note">{{ item.note }}</p>
          <div class="package-install">
            <div class="package-install-head"><strong>{{ install(item).title }}</strong><span class="pill">{{ install(item).mode }}</span></div>
            <p class="muted small-note">{{ install(item).note }}</p>
            <label v-if="item.id === 'docker-runtime' && install(item).alternatives?.length" class="install-source-select">
              Docker 安装源
              <select v-model="selectedDockerSource">
                <option v-for="source in dockerInstallSources(install(item))" :key="source.id" :value="source.id">{{ source.label }}</option>
              </select>
            </label>
            <div v-if="installSteps(item).length" class="package-install-steps">
              <div v-for="(step, index) in installSteps(item)" :key="`${item.id}-${index}`" class="package-install-step">
                <div class="package-install-step-head"><span class="step-number">{{ index + 1 }}</span><code>{{ step.command }}</code></div>
                <p>{{ step.explanation }}</p>
                <div class="install-step-badges">
                  <span v-if="step.requiresRoot" class="pill warn">需要管理员权限</span>
                  <span v-if="step.optional" class="pill">可选</span>
                </div>
                <p v-if="step.note" class="muted small-note">{{ step.note }}</p>
              </div>
            </div>
            <pre v-else-if="install(item).commands.length > 0" class="package-commands"><code>{{ install(item).commands.join('\n') }}</code></pre>
            <div class="package-actions">
              <button v-if="install(item).commands.length > 0" class="secondary" @click="copyPackageCommands(item)">{{ copiedPackageId === item.id ? '已复制' : '复制安装命令' }}</button>
              <a v-if="install(item).url" class="secondary" :href="install(item).url" target="_blank" rel="noreferrer">官方文档 ↗</a>
              <template v-if="item.management === 'launcher'">
                <a class="secondary" href="./start.bat" download>Windows launcher</a>
                <a class="secondary" href="./start.command" download>macOS launcher</a>
                <a class="secondary" href="./start.sh" download>Linux launcher</a>
              </template>
              <button v-else-if="item.management === 'core-update' && !props.coreInstalled" class="primary" :disabled="props.jobRunning" @click="emit('installCore')">{{ props.jobRunning ? '安装中…' : '安装 Core' }}</button>
              <button v-else-if="item.management === 'core-update'" class="primary" @click="emit('openSetup')">打开 Core 更新</button>
              <button v-else-if="item.management === 'bootstrap'" class="primary" :disabled="props.jobRunning" @click="emit('runBootstrap')">用户级准备 pnpm</button>
              <button v-else-if="item.id === 'feishu4dsh-connector'" class="primary" :disabled="props.jobRunning || feishu4dshInstalling" @click="installFeishu4dshConnectorFromPage">
                {{ feishu4dshInstalling ? '安装中…' : item.state === 'installed' ? '更新 feishu4dsh Connector' : '安装 feishu4dsh Connector' }}
              </button>
            </div>
          </div>
        </article>
      </div>
    </div>

    <div class="card sandbox-preferences-card">
      <div class="section-head">
        <div><h2>Sandbox 镜像与默认资源</h2><p class="muted">Agent Migration 新计划会使用这里的默认镜像、网络和资源配置。</p></div>
        <span class="pill">{{ sandboxPreferences?.localImages.length ?? 0 }} local images</span>
      </div>
      <p v-if="sandboxPreferenceError" class="error-text">{{ sandboxPreferenceError }}</p>
      <p v-if="sandboxPreferenceMessage" class="success-text">{{ sandboxPreferenceMessage }}</p>
      <div v-if="sandboxPreferenceForm && sandboxPreferences" class="sandbox-preferences-form" @input="markDirty" @change="markDirty">
        <label>默认镜像预设
          <select v-model="sandboxPreferenceForm.defaultImage">
            <option v-for="preset in sandboxPreferences.catalog" :key="preset.id" :value="preset.image">{{ preset.label }} — {{ preset.image }}</option>
            <option v-if="!sandboxPreferences.catalog.some(preset => preset.image === sandboxPreferenceForm?.defaultImage)" :value="sandboxPreferenceForm.defaultImage">{{ sandboxPreferenceForm.defaultImage }}</option>
          </select>
        </label>
        <label>自定义镜像<input v-model="sandboxPreferenceForm.defaultImage" placeholder="node:24-bookworm" /></label>
        <label>默认镜像源<select v-model="sandboxPreferenceForm.imageSource"><option v-for="source in sandboxImageSources" :key="source.id" :value="source.id">{{ source.label }}</option></select></label>
        <label>默认网络<select v-model="sandboxPreferenceForm.networkMode"><option value="egress">egress</option><option value="model-proxy">model-proxy</option><option value="none">none</option></select></label>
        <label>CPUs<input v-model.number="sandboxPreferenceForm.resources.cpus" type="number" min="0.1" max="64" step="0.1" /></label>
        <label>Memory MB<input v-model.number="sandboxPreferenceForm.resources.memoryMb" type="number" min="128" /></label>
        <label>PIDs<input v-model.number="sandboxPreferenceForm.resources.pids" type="number" min="16" /></label>
      </div>
      <p v-if="sandboxPreferences && sandboxPreferenceForm" class="muted small-note">
        实际镜像：<code>{{ resolvedPreferenceImage }}</code>。当前镜像{{ sandboxPreferences.localImages.includes(resolvedPreferenceImage) ? '已存在于本机' : '尚未在本机检测到' }}。
      </p>
      <div class="job-actions">
        <p v-if="sandboxPreferencesDirty" class="warn-text">有未保存的 Sandbox 默认配置；页面自动刷新不会覆盖。</p>
        <button class="primary" :disabled="sandboxPreferenceSaving || sandboxPreferenceForm === null" @click="savePreferences">{{ sandboxPreferenceSaving ? '保存中…' : '保存 Sandbox 默认配置' }}</button>
        <button class="secondary" :disabled="loading" @click="refresh">刷新镜像列表</button>
      </div>
    </div>

    <div v-if="platformStatus" class="card">
      <h2>Docker 安装与持久化说明</h2>
      <p class="muted">{{ platformStatus.runtime.platform }} / {{ platformStatus.runtime.arch }} · {{ platformStatus.runtime.distro ?? 'unknown' }}</p>
      <p v-if="platformError" class="error-text">{{ platformError }}</p>
      <label v-if="platformStatus.docker.install" class="install-source-select">
        Docker 安装源
        <select v-model="selectedDockerSource">
          <option v-for="source in dockerInstallSources(platformStatus.docker.install)" :key="source.id" :value="source.id">{{ source.label }}</option>
        </select>
      </label>
      <div v-if="platformDockerSteps().length" class="package-install-steps">
        <div v-for="(step, index) in platformDockerSteps()" :key="`docker-${index}`" class="package-install-step">
          <div class="package-install-step-head"><span class="step-number">{{ index + 1 }}</span><code>{{ step.command }}</code></div>
          <p>{{ step.explanation }}</p>
        </div>
      </div>
      <div class="job-actions">
        <button class="secondary" @click="copyDockerGuideCommands">{{ copiedDockerGuide ? '已复制' : '复制 Docker 安装命令' }}</button>
        <button class="secondary" @click="emit('openSetup')">查看 rootless Docker 持久化步骤</button>
      </div>
      <div v-if="platformStatus.docker.install?.alternatives?.length">
        <button v-for="alternative in platformStatus.docker.install.alternatives" :key="alternative.label" class="secondary" @click="copyInstallAlternative(alternative.label, alternative)">
          {{ copiedInstallAlternative === alternative.label ? '已复制' : alternative.label }}
        </button>
      </div>
    </div>
  </section>
</template>
