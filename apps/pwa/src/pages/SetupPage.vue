<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type {
  CompanionHealth,
  CompanionUpdateCheck,
  CoreStatus,
  CoreUpdateCheck,
  JobEvent,
  JobSummary,
  PlatformStatus,
  PreflightResult,
  UpdatesStatus,
} from '../api'
import {
  BROKER_COMMANDS,
  COMPANION_BUNDLE_URL,
  COMPANION_INSTALLER_URL,
  COMPANION_MANIFEST_URL,
  COMPANION_MIN_VERSION,
  DEV_COMPANION_MANIFEST_URL,
  DEV_CORE_MANIFEST_URL,
  STABLE_COMPANION_MANIFEST_URL,
  STABLE_CORE_MANIFEST_URL,
  COMPANION_RELEASE_URL,
  COMPANION_RELEASE_VERSION,
  INSTALL_COMMANDS,
  PWA_BUILD_VERSION,
  REPO_URL,
  applyCompanionUpdate,
  checkCompanionUpdate,
  checkCoreUpdate,
  coreAction,
  getCompanionUrl,
  isVersionOlder,
  loadCompanionHealth,
  loadCoreStatus,
  loadPlatformStatus,
  loadPreflight,
  loadUpdatesStatus,
  setCompanionUrl,
  startJob,
  streamJobEvents,
  type UpdateChannel,
} from '../api'
import { dockerInstallSources, selectedDockerInstallSource, selectedPlatformDockerSteps } from '../package-helpers'

const emit = defineEmits<{
  refresh: []
  openSettings: []
  openPackages: []
}>()

const companion = ref<CompanionHealth | null>(null)
const companionError = ref('')
const companionUrl = ref(getCompanionUrl())
const companionActionRunning = ref('')
const companionUpdateCheck = ref<CompanionUpdateCheck | null>(null)
const companionUpdateError = ref('')
const companionMessage = ref('')
const coreStatus = ref<CoreStatus | null>(null)
const coreError = ref('')
const coreActionRunning = ref('')
const coreActionMessage = ref('')
const updateChannel = ref<UpdateChannel>(localStorage.getItem('she.updateChannel') === 'dev' ? 'dev' : 'stable')
const companionManifestUrl = ref(updateChannel.value === 'dev' ? DEV_COMPANION_MANIFEST_URL : STABLE_COMPANION_MANIFEST_URL)
const coreManifestUrl = ref(updateChannel.value === 'dev' ? DEV_CORE_MANIFEST_URL : STABLE_CORE_MANIFEST_URL)
const coreUpdateCheck = ref<CoreUpdateCheck | null>(null)
const coreUpdateError = ref('')
const updatesStatus = ref<UpdatesStatus | null>(null)
const updatesStatusLoading = ref(false)
const preflight = ref<PreflightResult | null>(null)
const preflightError = ref('')
const environmentChecking = ref(false)
const platformStatus = ref<PlatformStatus | null>(null)
const platformError = ref('')
const copied = ref(false)
const copiedDockerGuide = ref(false)
const selectedDockerSource = ref('official')
const loading = ref(false)
const job = ref<JobSummary | null>(null)
const jobEvents = ref<JobEvent[]>([])
const jobRunning = ref(false)
const jobError = ref('')
const jobKind = ref('')

const jobWarnings = computed(() => jobEvents.value.filter((event): event is Extract<JobEvent, { type: 'check' }> => event.type === 'check' && event.status === 'warn'))
const companionOutdated = computed(() => companion.value !== null && isVersionOlder(companion.value.version, COMPANION_MIN_VERSION))
const companionOnline = computed(() => companion.value !== null)
const companionUpdateBlocked = computed(() =>
  companionUpdateCheck.value?.needsUpdate === true && companion.value?.supervised !== true)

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

async function refreshCompanion(): Promise<void> {
  try {
    companion.value = await loadCompanionHealth()
    companionError.value = ''
  } catch (cause) {
    companion.value = null
    companionError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function refreshCore(): Promise<void> {
  try {
    coreStatus.value = await loadCoreStatus()
    coreError.value = ''
  } catch (cause) {
    coreStatus.value = null
    coreError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function refreshPreflight(): Promise<void> {
  try {
    preflight.value = await loadPreflight()
    preflightError.value = ''
  } catch (cause) {
    preflight.value = null
    preflightError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function refreshPlatform(): Promise<void> {
  try {
    platformStatus.value = await loadPlatformStatus()
    platformError.value = ''
  } catch (cause) {
    platformStatus.value = null
    platformError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function refreshAll(): Promise<void> {
  loading.value = true
  await Promise.allSettled([refreshCompanion(), refreshCore(), refreshPreflight(), refreshPlatform()])
  loading.value = false
  emit('refresh')
}

async function connectCompanion(): Promise<void> {
  companionUrl.value = companionUrl.value.trim() || 'http://127.0.0.1:8787'
  setCompanionUrl(companionUrl.value)
  await refreshAll()
  emit('refresh')
}

function scrollToUpdateCenter(): void {
  document.querySelector('.update-center-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

async function copyInstallCommands(): Promise<void> {
  try {
    await navigator.clipboard.writeText(INSTALL_COMMANDS.join('\n'))
    copied.value = true
    setTimeout(() => { copied.value = false }, 1500)
  } catch {
    copied.value = false
  }
}

async function forceReloadLocalPwa(): Promise<void> {
  try {
    if ('serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations()
      await Promise.all(registrations.map(registration => registration.unregister()))
    }
    if ('caches' in window) {
      const keys = await caches.keys()
      await Promise.all(keys.map(key => caches.delete(key)))
    }
  } catch {
    // Reload still helps even if cleanup APIs are unavailable.
  }
  window.location.replace(`${window.location.pathname}?refresh=${Date.now()}`)
}

async function checkCompanionUpdateFromPage(): Promise<void> {
  if (companionActionRunning.value !== '') return
  companionActionRunning.value = 'check-update'
  companionUpdateError.value = ''
  companionMessage.value = ''
  companionUpdateCheck.value = null
  try {
    companionUpdateCheck.value = await checkCompanionUpdate(companionManifestUrl.value)
    if (!companionUpdateCheck.value.needsUpdate) companionMessage.value = `Companion 已是 ${companionUpdateCheck.value.current}。`
  } catch (cause) {
    companionUpdateError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    companionActionRunning.value = ''
  }
}

async function installCompanionUpdateFromPage(): Promise<void> {
  if (companionActionRunning.value !== '' || companionUpdateCheck.value === null) return
  if (companion.value?.supervised !== true) {
    companionUpdateError.value = '当前 Companion 不是由安装版 launcher/supervisor 启动，页面内无法自更新。请停止当前进程并从 launcher 启动，或手动安装 dev Companion bundle。'
    return
  }
  const target = companionUpdateCheck.value.available
  if (!window.confirm(`安装 companion ${target} 并重启？安装使用 checksum 校验；新进程启动失败时 supervisor 会尝试回滚。`)) return
  companionActionRunning.value = 'apply-update'
  companionUpdateError.value = ''
  companionMessage.value = `正在安装 companion ${target}…`
  try {
    const result = await applyCompanionUpdate(companionManifestUrl.value)
    companion.value = null
    const next = await waitForCompanion(45_000)
    companion.value = next
    await refreshAll()
    companionMessage.value = `Companion 已更新到 ${next.version}。`
    companionUpdateCheck.value = null
    if (result.from === next.version) companionUpdateError.value = '版本未变化，更新可能未生效。'
  } catch (cause) {
    companionUpdateError.value = cause instanceof Error ? cause.message : String(cause)
    companionMessage.value = '更新未确认成功。请检查是否仍运行旧进程；必要时重新运行 launcher。'
  } finally {
    companionActionRunning.value = ''
  }
}

function changeUpdateChannel(): void {
  localStorage.setItem('she.updateChannel', updateChannel.value)
  companionManifestUrl.value = updateChannel.value === 'dev' ? DEV_COMPANION_MANIFEST_URL : STABLE_COMPANION_MANIFEST_URL
  coreManifestUrl.value = updateChannel.value === 'dev' ? DEV_CORE_MANIFEST_URL : STABLE_CORE_MANIFEST_URL
  companionUpdateCheck.value = null
  coreUpdateCheck.value = null
  updatesStatus.value = null
  companionMessage.value = updateChannel.value === 'dev'
    ? '已切换到 dev 更新通道。仅测试机使用；稳定用户不要切换。'
    : '已切换到 stable 更新通道。'
}

function syncUpdateChecksFromStatus(status: UpdatesStatus): void {
  if (status.app.available !== null && status.app.current !== null) {
    companionUpdateCheck.value = {
      current: status.app.current,
      available: status.app.available,
      needsUpdate: status.app.needsUpdate,
      manifest: null,
      ...(status.app.channel === undefined ? {} : { channel: status.app.channel }),
      ...(status.app.buildId === undefined ? {} : { buildId: status.app.buildId }),
      ...(status.app.commit === undefined ? {} : { commit: status.app.commit }),
    }
  }
  if (status.core.available !== null) {
    coreUpdateCheck.value = {
      current: status.core.current,
      available: status.core.available,
      needsUpdate: status.core.needsUpdate,
      manifest: null,
      ...(status.core.channel === undefined ? {} : { channel: status.core.channel }),
      ...(status.core.buildId === undefined ? {} : { buildId: status.core.buildId }),
      ...(status.core.commit === undefined ? {} : { commit: status.core.commit }),
    }
  }
}

async function checkAllUpdatesFromPage(): Promise<void> {
  if (updatesStatusLoading.value) return
  updatesStatusLoading.value = true
  companionUpdateError.value = ''
  try {
    const status = await loadUpdatesStatus(updateChannel.value)
    updatesStatus.value = status
    syncUpdateChecksFromStatus(status)
  } catch (cause) {
    companionUpdateError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    updatesStatusLoading.value = false
  }
}

async function runCoreUpdateCheck(): Promise<void> {
  coreUpdateError.value = ''
  coreUpdateCheck.value = null
  try {
    coreUpdateCheck.value = await checkCoreUpdate(coreManifestUrl.value)
  } catch (cause) {
    coreUpdateError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function runJob(kind: string, options: Readonly<Record<string, unknown>> = {}): Promise<void> {
  if (jobRunning.value) return
  jobRunning.value = true
  jobKind.value = kind
  jobError.value = ''
  jobEvents.value = []
  try {
    const started = await startJob(kind, options)
    job.value = started
    for await (const event of streamJobEvents(started.id)) {
      jobEvents.value.push(event)
      if (event.type === 'done') break
    }
    await refreshAll()
  } catch (cause) {
    jobError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    jobRunning.value = false
  }
}

async function applyCoreUpdate(): Promise<void> {
  coreUpdateError.value = ''
  await runJob('core-update', { manifestUrl: coreManifestUrl.value })
  await refreshAll()
}

async function recheckEnvironment(): Promise<void> {
  if (environmentChecking.value) return
  environmentChecking.value = true
  preflightError.value = ''
  try {
    await runJob('doctor')
    await refreshPreflight()
    if (preflight.value?.at === null) preflightError.value = jobError.value || 'companion 返回了空的环境检查结果。'
  } catch (cause) {
    preflightError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    environmentChecking.value = false
  }
}

async function refreshPreflightOnly(): Promise<void> {
  await refreshPreflight()
  if (preflight.value?.at === null) preflightError.value = '还没有可用的环境检查结果，请先重新检查环境。'
}

async function runCoreAction(action: 'start' | 'stop' | 'restart'): Promise<void> {
  if (coreActionRunning.value !== '') return
  coreActionRunning.value = action
  coreError.value = ''
  coreActionMessage.value = action === 'start'
    ? '正在启动 core，通常需要 2–20 秒；请等待 health check 完成…'
    : action === 'stop'
      ? '正在停止 core…'
      : '正在重启 core…'
  try {
    const result = await coreAction(action)
    coreStatus.value = result.status
    if (action !== 'stop') {
      const deadline = Date.now() + 12_000
      while (Date.now() < deadline) {
        await new Promise(resolvePromise => setTimeout(resolvePromise, 500))
        const next = await loadCoreStatus().catch(() => null)
        if (next !== null) coreStatus.value = next
        if (next?.controlPlane.reachable === true && next.broker.reachable === true) break
      }
    }
    await refreshAll()
    coreActionMessage.value = action === 'stop' ? 'Core 已停止。' : 'Core 已执行生命周期操作；请检查 control/broker health。'
  } catch (cause) {
    coreError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    coreActionRunning.value = ''
  }
}

function jobEventText(event: JobEvent): string {
  if (event.type === 'log') return event.text
  if (event.type === 'system') return event.text
  if (event.type === 'check') return `[${event.status}] ${event.label}: ${event.detail}${event.remediation === undefined ? '' : `\n  → 修复：${event.remediation}`}`
  if (event.type === 'status') return `status: ${event.status}`
  return `done: ${event.status} (exit ${String(event.exitCode)})`
}

function platformDockerSteps() {
  return selectedPlatformDockerSteps(platformStatus.value, selectedDockerSource.value)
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

onMounted(refreshAll)
</script>

<template>
      <section class="setup-page">
        <div v-if="!companion" class="onboarding">
          <div class="hero card">
            <div class="hero-icon">S</div>
            <div>
              <p class="eyebrow">LOCAL-FIRST AGENT CONTROL PLANE</p>
              <h2>先把 SHE companion 跑起来</h2>
              <p class="muted">
                GitHub Pages 上的是静态 PWA。安装、sandbox、agent、软件包和本地控制面都在你的电脑上运行；
                浏览器通过 <code>127.0.0.1</code> 连接本机 companion。
              </p>
              <div class="hero-actions">
                <a class="primary" :href="REPO_URL" target="_blank" rel="noreferrer">打开 GitHub 仓库</a>
                <a class="secondary" href="https://github.com/pancong0711/she#readme" target="_blank" rel="noreferrer">查看安装说明</a>
              </div>
            </div>
          </div>

          <div class="steps">
            <article class="card step">
              <span class="step-no">01</span>
              <h3>获取 SHE</h3>
              <p>克隆仓库或下载 GitHub Release。</p>
            </article>
            <article class="card step">
              <span class="step-no">02</span>
              <h3>启动本地 companion</h3>
              <p>运行 PWA host，它会把控制面和 broker API 暴露给这个页面。</p>
            </article>
            <article class="card step">
              <span class="step-no">03</span>
              <h3>连接并开始使用</h3>
              <p>保持 companion 运行，然后点击环境检查、安装依赖、构建 PWA。</p>
            </article>
          </div>

          <div class="card download-card">
            <h3>下载安装包</h3>
            <p class="muted">首次使用需要在电脑上运行一次启动脚本，它会安装稳定的 launcher。之后的 companion 升级可在 Install & Doctor → 版本与更新中完成，也可以关闭后重新运行 she-companion / 登录自启动：launcher 默认会检查发布 manifest 并更新到新版本。不需要重新下载启动脚本。所有下载均校验 SHA-256，且不请求 root。</p>
            <div class="hero-actions">
              <a class="primary" href="./start.bat" download>Windows 一键启动 start.bat</a>
              <a class="primary" href="./start.command" download>macOS 一键启动 start.command</a>
              <a class="secondary" href="./start.sh" download>macOS/Linux start.sh</a>
              <a class="secondary" :href="COMPANION_INSTALLER_URL" target="_blank" rel="noreferrer">高级：install-companion.sh</a>
            </div>
            <p class="muted small-note">
              <a :href="COMPANION_BUNDLE_URL" target="_blank" rel="noreferrer">bundle</a> ·
              <a :href="COMPANION_MANIFEST_URL" target="_blank" rel="noreferrer">SHA/manifest</a> ·
              <a :href="COMPANION_RELEASE_URL" target="_blank" rel="noreferrer">Release</a>
            </p>
            <p class="muted small-note">
              安装命令（示例，具体 SHA 以 manifest 为准）：<br />
              <code>bash install-companion.sh she-companion-${COMPANION_RELEASE_VERSION}.tar.gz --sha256 &lt;hash&gt;</code>
            </p>
            <a class="repo-link" :href="COMPANION_RELEASE_URL" target="_blank" rel="noreferrer">Release 页面 ↗</a>
          </div>

          <div class="card install-card">
            <div class="install-head">
              <div>
                <h3>本机启动命令</h3>
                <p class="muted">需要 Node.js 22.19+ 与 pnpm 11.22+。首次启动仍需要一次本机操作。</p>
              </div>
              <button class="secondary" @click="copyInstallCommands">{{ copied ? '已复制' : '复制命令' }}</button>
            </div>
            <pre><code>{{ INSTALL_COMMANDS.join('\n') }}</code></pre>
          </div>

          <div class="card connect-card">
            <h3>连接本地 companion</h3>
            <div class="connect-row">
              <input v-model="companionUrl" placeholder="http://127.0.0.1:8787" />
              <button class="primary" :disabled="loading" @click="connectCompanion">连接</button>
            </div>
            <p v-if="companionError" class="error-text">连接失败：{{ companionError }}</p>
          </div>
        </div>

        <div v-else class="setup-grid">
          <div class="card wide-card update-center-card">
            <div class="section-head">
              <div>
                <p class="eyebrow">UPDATE CENTER</p>
                <h2>版本与更新</h2>
                <p class="muted">App Shell、Core、PWA 和 launcher 的版本检查与更新操作集中在这里。Settings 只保留运行配置和生命周期操作。</p>
              </div>
              <span class="pill">SHA-256 verified</span>
            </div>
            <div class="connect-row update-channel-row">
              <label for="update-channel">更新通道</label>
              <select id="update-channel" v-model="updateChannel" @change="changeUpdateChannel">
                <option value="stable">stable</option>
                <option value="dev">dev / preview</option>
              </select>
              <span :class="['pill', updateChannel === 'dev' ? 'warn' : '']">{{ updateChannel }}</span>
            </div>
            <p v-if="updateChannel === 'dev'" class="warn-text small-note">
              dev 通道用于测试分支和预发布构建，可能包含未完成功能。普通用户请保持 stable。
            </p>
            <label for="update-companion-manifest">App Shell manifest URL（SHE Pages 通道或 GitHub Release；默认值可手动覆盖）</label>
            <div class="connect-row">
              <input id="update-companion-manifest" v-model="companionManifestUrl" placeholder="https://…/companion-release-manifest.json" />
            </div>
            <div class="health-grid">
              <div><span>更新通道</span><b>{{ updatesStatus?.channel ?? updateChannel }}</b></div>
              <div><span>PWA build</span><b>{{ PWA_BUILD_VERSION }}</b></div>
              <div><span>App Shell</span><b>{{ companion?.version ?? 'offline' }}</b></div>
              <div><span>App available</span><b>{{ updatesStatus?.app.available ?? companionUpdateCheck?.available ?? '-' }}</b></div>
              <div><span>Core current</span><b>{{ coreStatus?.installed.current ?? 'not installed' }}</b></div>
              <div><span>Core available</span><b>{{ updatesStatus?.core.available ?? coreUpdateCheck?.available ?? '-' }}</b></div>
              <div><span>launcher</span><b>{{ companion?.launcherVersion ?? '-' }} · {{ companion?.launcherInstalled ? 'installed' : 'legacy' }}</b></div>
            </div>
            <p v-if="updatesStatus" class="muted small-note">
              App：{{ updatesStatus.app.current ?? '-' }} → {{ updatesStatus.app.available ?? '-' }}
              · Core：{{ updatesStatus.core.current ?? 'not installed' }} → {{ updatesStatus.core.available ?? '-' }}
            </p>
            <p v-if="updatesStatus?.app.commit || updatesStatus?.core.commit" class="muted small-note">
              App commit：{{ updatesStatus.app.commit?.slice(0, 12) ?? '-' }}
              · Core commit：{{ updatesStatus.core.commit?.slice(0, 12) ?? '-' }}
              · buildId：{{ updatesStatus.app.buildId ?? '-' }} / {{ updatesStatus.core.buildId ?? '-' }}
            </p>
            <p v-if="updatesStatus?.app.error" class="warn-text small-note">App check: {{ updatesStatus.app.error }}</p>
            <p v-if="updatesStatus?.core.error" class="warn-text small-note">Core check: {{ updatesStatus.core.error }}</p>
            <div class="job-actions">
              <button class="secondary" :disabled="updatesStatusLoading" @click="checkAllUpdatesFromPage">
                {{ updatesStatusLoading ? '检查中…' : '检查全部更新' }}
              </button>
              <button class="secondary" :disabled="companionActionRunning !== ''" @click="checkCompanionUpdateFromPage">
                {{ companionActionRunning === 'check-update' ? '检查中…' : '检查 App Shell 更新' }}
              </button>
              <button
                v-if="companionUpdateCheck?.needsUpdate"
                class="primary"
                :disabled="companionActionRunning !== '' || companion?.supervised !== true"
                @click="installCompanionUpdateFromPage"
              >{{ companionActionRunning === 'apply-update' ? '安装并重启中…' : `安装 App Shell ${companionUpdateCheck.available} 并重启` }}</button>
              <button class="secondary" :disabled="jobRunning" @click="runCoreUpdateCheck">
                {{ jobRunning && jobKind === 'core-update' ? '检查中…' : '检查 Core 更新' }}
              </button>
              <button v-if="coreUpdateCheck?.needsUpdate" class="primary" :disabled="jobRunning" @click="applyCoreUpdate">
                {{ coreUpdateCheck.current === null ? '安装 Core' : `更新 Core ${coreUpdateCheck.available}` }}
              </button>
              <button class="secondary" @click="forceReloadLocalPwa">强制刷新 PWA</button>
            </div>
            <p v-if="companionMessage" class="success-text">{{ companionMessage }}</p>
            <p v-if="companionUpdateBlocked" class="warn-text small-note">
              检测到 App Shell {{ companionUpdateCheck?.available }}，但当前 Companion 不是由 launcher/supervisor 启动（supervised=false），因此不能从页面内自更新。请停止当前进程并使用安装版 launcher 启动；或手动安装 dev Companion bundle。
            </p>
            <p v-if="companionUpdateError" class="error-text">{{ companionUpdateError }}</p>
            <p v-if="coreUpdateError" class="error-text">{{ coreUpdateError }}</p>
            <label for="update-core-manifest">Core Release manifest URL（SHE Pages 通道或 GitHub Release；默认值可手动覆盖）</label>
            <div class="connect-row">
              <input id="update-core-manifest" v-model="coreManifestUrl" placeholder="https://…/release-manifest.json" />
            </div>
            <div class="container-setting-explain">
              <p><b>App Shell / Companion</b>：安装在 <code>{{ companion?.installRoot ?? 'SHE_HOME/app' }}</code>，由 launcher/supervisor 重启和回滚。更新入口只在这里。</p>
              <p><b>Core</b>：control-plane + broker bundle，版本目录在 <code>SHE_HOME/core/versions</code>，当前 {{ coreStatus?.installed.current ?? '未安装' }}。</p>
              <p><b>PWA</b>：当前页面来自 {{ companion?.sourceCheckout ? '源码/本地构建' : 'companion bundle 或 Pages' }}。PWA 静态文件更新由 companion/PWA release 一起发布；强制刷新用于清理旧 service worker。</p>
              <p><b>Launcher / start 脚本</b>：稳定 launcher 位于 <code>SHE_HOME/app/launcher.mjs</code>，通常不需要手动更新。只有 launcher 损坏或从旧安装迁移时，才重新运行或下载 start 脚本。</p>
            </div>
            <div class="hero-actions">
              <a class="secondary" href="./start.bat" download>Windows start.bat</a>
              <a class="secondary" href="./start.command" download>macOS start.command</a>
              <a class="secondary" href="./start.sh" download>macOS/Linux start.sh</a>
            </div>
          </div>
          <div class="card companion-card">
            <p class="eyebrow">COMPANION ONLINE</p>
            <h2>安装、调试与环境检查</h2>
            <div v-if="companionOutdated" class="alert companion-outdated-alert">
              <strong>Companion 版本过低</strong>
              <p>
                当前 PWA 构建：<b>{{ PWA_BUILD_VERSION }}</b> ·
                当前 companion API：<b>{{ companion.version }}</b> ·
                最低要求：<b>{{ COMPANION_MIN_VERSION }}</b>。
              </p>
              <p>
                这里是 127.0.0.1 本地 companion 提供的页面/API；GitHub Pages 更新不会自动替换本机正在运行的 companion。
                请在 Install & Doctor → 版本与更新中安装新 App Shell。稳定 launcher 会处理重启和失败回滚；
                start.sh / start.command / start.bat 只用于首次安装或启动器缺失时的恢复。
              </p>
              <div class="hero-actions">
                <button class="primary" @click="scrollToUpdateCenter">打开更新中心</button>
                <button class="secondary" @click="forceReloadLocalPwa">强制刷新本地 PWA</button>
              </div>
            </div>
            <div class="health-grid">
              <div><span>PID</span><b>{{ companion.pid }}</b></div>
              <div><span>版本</span><b>{{ companion.version }}</b></div>
              <div><span>repo</span><b>{{ companion.repoRoot }}</b></div>
              <div><span>control socket</span><b>{{ companion.controlSocketPath }}</b></div>
              <div><span>broker socket</span><b>{{ companion.brokerSocketPath }}</b></div>
            </div>
            <div class="job-actions">
              <button class="primary" :disabled="jobRunning" @click="runJob('doctor')">环境检查</button>
              <button class="secondary" :disabled="jobRunning" @click="runJob('bootstrap')">用户级环境准备（不请求 root）</button>
            </div>
            <details v-if="companion?.sourceCheckout !== false" class="developer-tools">
              <summary>开发者工具（仅源码仓库使用）</summary>
              <p class="muted small-note">
                这些按钮执行 pnpm 脚本，只用于 SHE 源码开发/调试。正常安装用户不需要点击；
                安装版 companion 不包含完整源码目录。
              </p>
              <div class="job-actions">
                <button class="secondary" :disabled="jobRunning" @click="runJob('install')">安装源码依赖</button>
                <button class="secondary" :disabled="jobRunning" @click="runJob('build')">构建 PWA 前端</button>
                <button class="secondary" :disabled="jobRunning" @click="runJob('build-all')">构建 TypeScript 包</button>
                <button class="secondary" :disabled="jobRunning" @click="runJob('test')">运行测试</button>
              </div>
            </details>
            <p v-else class="muted small-note">当前运行的是安装版 companion bundle，不包含 pnpm workspace；源码构建/测试工具已隐藏。Core 运行时请使用 Core 安装/更新。</p>
            <p v-if="jobError" class="error-text">{{ jobError }}</p>
            <p v-if="job" class="muted">last job: {{ job.kind }} · {{ job.status }} · {{ job.id }}</p>
            <p v-if="jobWarnings.length > 0" class="warn-text">
              任务已完成，但有 {{ jobWarnings.length }} 个环境能力 warning；job 成功只代表该动作执行成功，不代表 Docker 等可选能力已就绪。
            </p>
          </div>

          <div class="card wide-card environment-card">
            <div class="section-head">
              <div>
                <h2>环境能力摘要</h2>
                <p class="muted">基础工具链与容器能力分开判断；Docker 缺失不会阻止 companion/core 启动，但会使 Sandbox、Agent Migration 和 broker 容器不可用。</p>
              </div>
              <span v-if="preflight?.at" :class="['pill', preflight.ok ? (preflight.sandboxReady ? 'succeeded' : 'warn') : 'failed']">
                {{ preflight.ok ? (preflight.sandboxReady ? 'full' : 'partial') : 'blocked' }}
              </span>
              <span v-else class="pill">not checked</span>
            </div>
            <p v-if="preflight?.at" class="muted small-note">last checked: {{ new Date(preflight.at).toLocaleString() }}</p>
            <div v-if="!preflight?.at && !preflightError" class="alert">
              <strong>还没有环境检查结果</strong>
              <p>点击“重新检查环境”获取 Node/pnpm/Docker/socket 的逐项能力判断。</p>
              <button class="primary" :disabled="environmentChecking || jobRunning" @click="recheckEnvironment">{{ environmentChecking ? '检查中…' : '重新检查环境' }}</button>
              <button class="secondary" :disabled="jobRunning" @click="refreshPreflightOnly">仅刷新结果</button>
            </div>
            <p v-if="preflightError" class="error-text">环境检查接口不可用：{{ preflightError }}</p>
            <template v-if="preflight?.at">
              <div class="health-grid">
                <div><span>基础工具链</span><b>{{ preflight.ok ? 'ready' : 'blocked' }}</b></div>
                <div><span>Sandbox / Docker</span><b>{{ preflight.sandboxReady ? 'ready' : 'unavailable' }}</b></div>
                <div><span>headless persistence</span><b>{{ preflight.persistenceReady ? 'ready' : 'needs attention' }}</b></div>
                <div><span>warnings</span><b>{{ preflight.summary?.warnings ?? preflight.warnings?.length ?? 0 }}</b></div>
                <div><span>failures</span><b>{{ preflight.summary?.failures ?? 0 }}</b></div>
              </div>
              <div class="job-actions environment-actions">
                <button class="secondary" :disabled="environmentChecking || jobRunning || !companionOnline" @click="recheckEnvironment">{{ environmentChecking ? '检查中…' : '重新检查环境' }}</button>
                <button class="secondary" :disabled="jobRunning" @click="refreshPreflightOnly">仅刷新结果</button>
              </div>
              <div v-if="preflight.persistenceReady === false" class="alert environment-warning">
                <strong>后台常驻/无登录运行未完全就绪</strong>
                <p>
                  rootless Docker、companion、OpenCode 和 feishu4dsh 若在部署机上长期运行，应使用用户级 systemd service，并启用 linger。
                  仅手工运行 start.sh 或退出 SSH 后，用户服务可能停止。
                </p>
                <ul>
                  <li v-for="warning in (preflight.warnings ?? []).filter(item => item.feature === 'persistence')" :key="warning.label">
                    <b>{{ warning.label }}</b>：{{ warning.detail }}
                    <span v-if="warning.remediation"><br />修复：{{ warning.remediation }}</span>
                  </li>
                </ul>
                <div class="package-actions">
                  <button class="primary" @click="$emit('openSettings')">打开 Companion 自启动设置</button>
                  <button class="secondary" @click="$emit('openPackages')">查看 rootless Docker 持久化步骤</button>
                </div>
              </div>
              <div v-if="preflight.sandboxReady === false" class="alert environment-warning">
                <strong>未检测到可用的 Docker sandbox runtime</strong>
                <p>
                  这不影响 companion、core、Tasks 和普通 Chat；但 Sandboxes、Agent Migration 以及 broker 容器能力暂时不可用。
                  用户级环境准备只安装 pnpm，不会安装 Docker，也不会执行 sudo。
                </p>
                <p v-for="warning in (preflight.warnings ?? []).filter(item => item.feature === 'sandbox')" :key="warning.label">
                  {{ warning.detail }}<br />
                  <span v-if="warning.remediation">修复：{{ warning.remediation }}</span>
                </p>
                <div class="package-actions">
                  <button class="primary" @click="$emit('openPackages')">打开 Packages 查看安装命令</button>
                  <a class="secondary" href="https://docs.docker.com/engine/install/" target="_blank" rel="noreferrer">Docker 官方安装文档 ↗</a>
                </div>
              </div>
              <details v-if="(preflight.warnings?.length ?? 0) > 0" class="preflight-details">
                <summary>查看全部 {{ preflight.warnings?.length }} 个 warning</summary>
                <ul>
                  <li v-for="warning in preflight.warnings" :key="warning.label">
                    <b>{{ warning.label }}</b>：{{ warning.detail }}
                    <span v-if="warning.remediation"><br />修复：{{ warning.remediation }}</span>
                  </li>
                </ul>
              </details>
            </template>
          </div>

          <div class="card wide-card platform-card">
            <div class="section-head">
              <div>
                <h2>平台能力与支持矩阵</h2>
                <p class="muted">明确当前平台、Docker 模式和已验证/未验证能力，不把未验收平台伪装成 production-ready。</p>
              </div>
              <span v-if="platformStatus" class="pill">{{ platformStatus.runtime.platform }} / {{ platformStatus.runtime.arch }}</span>
              <span v-else class="pill">unavailable</span>
            </div>
            <p v-if="platformError" class="error-text">{{ platformError }}（旧 companion 可能未提供 `/api/platform`，升级 companion 后会显示。）</p>
            <template v-if="platformStatus">
              <div class="health-grid">
                <div><span>distro</span><b>{{ platformStatus.runtime.distro ?? 'unknown' }}</b></div>
                <div><span>Node</span><b>{{ platformStatus.runtime.node }}</b></div>
                <div><span>shell</span><b>{{ platformStatus.runtime.shell }}</b></div>
                <div><span>uid</span><b>{{ platformStatus.runtime.uid ?? 'n/a' }}</b></div>
                <div><span>WSL</span><b>{{ platformStatus.runtime.wsl ? 'yes' : 'no' }}</b></div>
                <div><span>Docker</span><b>{{ platformStatus.docker.available ? platformStatus.docker.mode : 'unavailable' }}{{ platformStatus.docker.version ? ` · ${platformStatus.docker.version}` : '' }}</b></div>
                <div><span>unix socket</span><b>{{ platformStatus.capabilities.unixSocket ? 'supported' : 'not supported' }}</b></div>
              </div>
              <details v-if="!platformStatus.docker.available && platformStatus.docker.install" class="docker-install-guide">
                <summary>{{ platformStatus.docker.install.title }}</summary>
                <p class="muted small-note">{{ platformStatus.docker.install.note }}</p>
                <label v-if="platformStatus.docker.install.alternatives?.length" class="install-source-select">
                  Docker 安装源
                  <select v-model="selectedDockerSource">
                    <option v-for="source in dockerInstallSources(platformStatus.docker.install)" :key="source.id" :value="source.id">{{ source.label }}</option>
                  </select>
                </label>
                <div v-if="platformDockerSteps().length" class="package-install-steps">
                  <div v-for="(step, index) in platformDockerSteps()" :key="`docker-${index}`" class="package-install-step">
                    <div class="package-install-step-head">
                      <span class="step-number">{{ index + 1 }}</span>
                      <code>{{ step.command }}</code>
                    </div>
                    <p>{{ step.explanation }}</p>
                    <div class="install-step-badges">
                      <span v-if="step.requiresRoot" class="pill warn">需要管理员权限</span>
                      <span v-if="step.optional" class="pill">可选</span>
                    </div>
                    <p v-if="step.note" class="muted small-note">{{ step.note }}</p>
                  </div>
                </div>
                <pre v-else class="package-commands"><code>{{ platformStatus.docker.install.commands.join('\n') }}</code></pre>
                <div class="package-actions">
                  <button class="secondary" @click="copyDockerGuideCommands">{{ copiedDockerGuide ? '已复制' : '复制 Docker 安装命令' }}</button>
                  <a class="secondary" :href="platformStatus.docker.install.url" target="_blank" rel="noreferrer">Docker 官方文档 ↗</a>
                  <button class="primary" @click="$emit('openPackages')">打开 Packages</button>
                </div>
              </details>
              <div class="support-table-wrap">
                <table class="support-table">
                  <thead><tr><th>能力</th><th>Linux</th><th>macOS</th><th>Windows</th></tr></thead>
                  <tbody>
                    <tr v-for="row in platformStatus.supportMatrix" :key="row.feature">
                      <td>{{ row.feature }}</td>
                      <td><span :class="['pill', row.linux === 'verified' ? 'succeeded' : row.linux === 'unsupported' ? 'failed' : 'warn']">{{ row.linux }}</span></td>
                      <td><span :class="['pill', row.macos === 'verified' ? 'succeeded' : row.macos === 'unsupported' ? 'failed' : 'warn']">{{ row.macos }}</span></td>
                      <td><span :class="['pill', row.windows === 'verified' ? 'succeeded' : row.windows === 'unsupported' ? 'failed' : 'warn']">{{ row.windows }}</span></td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <ul class="platform-notes">
                <li v-for="note in platformStatus.notes" :key="note">{{ note }}</li>
              </ul>
              <p class="muted small-note">
                支持矩阵与平台探测文档：<a href="https://github.com/pancong0711/she/blob/main/docs/PLATFORM-SUPPORT.md" target="_blank" rel="noreferrer">docs/PLATFORM-SUPPORT.md ↗</a>
              </p>
            </template>
          </div>

          <div class="card core-card">
            <p class="eyebrow">CORE RUNTIME</p>
            <h2>Core 安装、版本与更新</h2>
            <p v-if="coreError" class="error-text">{{ coreError }}</p>
            <p v-if="coreActionMessage" class="success-text">{{ coreActionMessage }}</p>
            <div v-if="coreStatus?.supervisor.external" class="alert environment-warning">
              <strong>检测到外部运行的 Core</strong>
              <p>当前 control socket 可达，但 core 不是由这个 companion 进程作为子进程启动的。停止/重启会先调用受认证的 admin shutdown；旧 core 不支持该接口时，会回退到 Linux /proc socket-owner 检测并发送 SIGTERM，然后由当前 companion 重新接管。</p>
            </div>
            <div v-if="coreStatus && coreStatus.installed.current === null" class="alert core-install-alert">
              <strong>Core 尚未安装</strong>
              <p>Companion 只是本地宿主。Tasks、Chat、control-plane 和 broker 需要 Core bundle；请使用本页顶部“版本与更新”安装。</p>
            </div>
            <div class="health-grid">
              <div><span>supervisor</span><b>{{ coreStatus?.supervisor.state ?? 'unknown' }}</b></div>
              <div><span>pid</span><b>{{ coreStatus?.supervisor.pid ?? '-' }}</b></div>
              <div><span>current</span><b>{{ coreStatus?.installed.current ?? 'not installed' }}</b></div>
              <div><span>previous</span><b>{{ coreStatus?.installed.previous ?? '-' }}</b></div>
              <div><span>control</span><b>{{ coreStatus?.controlPlane.reachable ? 'reachable' : 'offline' }}</b></div>
              <div><span>broker</span><b>{{ coreStatus?.broker.reachable ? 'reachable' : 'offline' }}</b></div>
              <div><span>last update</span><b>{{ coreStatus?.lastUpdate?.status ?? '-' }}</b></div>
            </div>
            <div class="job-actions">
              <button class="secondary" :disabled="coreActionRunning !== '' || coreStatus?.installed.current === null" @click="runCoreAction('start')">{{ coreActionRunning === 'start' ? 'Starting…' : '启动 core' }}</button>
              <button class="secondary" :disabled="coreActionRunning !== '' || coreStatus?.installed.current === null" @click="runCoreAction('stop')">{{ coreActionRunning === 'stop' ? 'Stopping…' : '停止 core' }}</button>
              <button class="secondary" :disabled="coreActionRunning !== '' || coreStatus?.installed.current === null" @click="runCoreAction('restart')">{{ coreActionRunning === 'restart' ? 'Restarting…' : '重启 core' }}</button>
            </div>
            <p class="muted small-note">Core 的版本检查、安装、更新和回滚按钮已统一到本页顶部“版本与更新”区域；这里只显示运行状态和生命周期操作。</p>
            <p class="muted small-note">
              更新流程会下载并校验 bundle，停止旧 core，切换 current，启动新 core，并做 health check；
              失败时自动尝试回滚到 previous。全过程日志显示在右侧面板。
              companion 自身不会由 core 更新替换；companion 升级必须使用新的 checksum-verified 安装器和 release。
            </p>
          </div>

          <div class="card console-card">
            <div class="console-head">
              <h2>实时安装/调试日志</h2>
              <span :class="['pill', jobRunning ? 'running' : jobWarnings.length > 0 ? 'warn' : job?.status ?? 'stopped']">
                {{ jobRunning ? `${jobKind} running` : jobWarnings.length > 0 ? `${job?.status ?? 'done'} · ${jobWarnings.length} warnings` : job?.status ?? 'idle' }}
              </span>
            </div>
            <p v-if="jobEvents.length === 0" class="muted">点击左侧按钮后，命令输出会实时显示在这里。</p>
            <pre v-else class="job-console"><code><div v-for="(event, index) in jobEvents" :key="index" :class="['job-line', event.type, event.type === 'check' ? event.status : '']">{{ jobEventText(event) }}</div></code></pre>
          </div>

          <div class="card wide-card policy-note">
            <h3>Root / sudo 策略</h3>
            <p>
              SHE companion 不执行 sudo，不申请 root，也不会自动安装需要特权的系统组件。
              “用户级环境准备”只会在当前用户目录安装 pnpm 等无需管理员权限的组件。
              如果环境检查提示 Docker/rootless Docker/系统依赖需要管理员权限，请由用户自己按官方说明完成；
              完成后再回到这里点击“环境检查”。
            </p>
            <p class="muted">
              SHE 自身、control plane、broker、agent 和 sandbox 数据都应在当前普通用户下运行。
              Docker 访问若依赖 docker 组，可能是 root-equivalent，SHE 会显示 warning，不把它伪装成 rootless 安全边界。
            </p>
          </div>

          <div class="card wide-card">
            <h3>当前限制</h3>
            <p class="muted">
              当前 PWA 可以触发已白名单化的本地检查、依赖安装、构建和测试，并实时显示日志。
              软件包目录、系统级安装/更新、启动/停止 systemd 服务与回滚将在 T6.4 继续接入。
            </p>
            <pre><code>{{ BROKER_COMMANDS.join('\n') }}</code></pre>
          </div>
        </div>
      </section>

</template>
