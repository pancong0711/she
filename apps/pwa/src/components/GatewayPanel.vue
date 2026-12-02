<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  controlFeishuGateway,
  loadFeishuGatewayStatus,
  loadGatewayStatus,
  saveGatewayConfig,
  type FeishuGatewayStatus,
  type GatewayStatus,
} from '../api'

const status = ref<GatewayStatus | null>(null)
const legacy = ref<FeishuGatewayStatus | null>(null)
const enabled = ref(false)
const adapterHealthUrl = ref('')
const loading = ref(false)
const saving = ref(false)
const legacyBusy = ref<'' | 'stop'>('')
const error = ref('')
const message = ref('')
const legacyError = ref('')

const controlCapabilities = computed(() => {
  const response = status.value?.controlPlane.response as { capabilities?: { values?: string[] } } | undefined
  return response?.capabilities?.values ?? []
})

const hasLegacy = computed(() => legacy.value !== null && (
  legacy.value.runtime.running
  || legacy.value.envFile.appSecretConfigured
  || legacy.value.envFile.exists
))

async function refresh(): Promise<void> {
  loading.value = true
  error.value = ''
  legacyError.value = ''
  const [gatewayResult, legacyResult] = await Promise.allSettled([
    loadGatewayStatus(),
    loadFeishuGatewayStatus(),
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
  loading.value = false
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
          <h2>飞书连接</h2>
          <p class="muted">
            正式链路是外部 feishu4dsh standalone connector → gateway.v1 → SHE。
            飞书 App Secret 由 connector 持有；SHE 和 agent 都不读取原始 secret。
            PWA 只展示状态、探测配置和迁移提示。
          </p>
        </div>
        <button class="secondary" :disabled="loading" @click="refresh">{{ loading ? '刷新中…' : '刷新状态' }}</button>
      </div>
      <div class="status-strip">
        <span :class="['pill', status?.controlPlane.reachable ? 'succeeded' : 'failed']">
          control plane {{ status?.controlPlane.reachable ? 'reachable' : 'offline' }}
        </span>
        <span :class="['pill', (status?.adapter.ready ?? status?.adapter.reachable) ? 'succeeded' : status?.config.enabled ? 'warn' : 'pill-muted']">
          connector {{ (status?.adapter.ready ?? status?.adapter.reachable) ? 'ready' : status?.config.enabled ? 'unreachable / not ready' : 'not configured' }}
        </span>
        <span class="pill pill-muted">{{ controlCapabilities.length }} gateway capabilities</span>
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
              connector 必须由 companion/systemd/用户在 SHE 外部启动。SHE 只做 loopback health/status 探测。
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
          推荐使用 <code>/status</code> 而不是 <code>/health</code>：<code>/status</code> 的 body.ok 才表示飞书已连接且 SHE 已就绪。
          如果 connector 未启用状态端点，这里应显示“not configured”，而不是“connected”。
        </p>
      </article>

      <article class="card">
        <div class="section-head">
          <div>
            <h2>Secretary 路由</h2>
            <p class="muted">
              每个 Feishu 用户/会话由 SHE 路由到一个 secretary agent。路由由控制面配置，不由 connector 或 agent 自行选择。
            </p>
          </div>
        </div>
        <div class="gateway-boundary-list">
          <p>控制面配置文件：</p>
          <pre class="route-example"><code>$SHE_CONFIG_HOME/secretary-routes.json</code></pre>
          <p>覆盖路径：</p>
          <pre class="route-example"><code>SHE_SECRETARY_ROUTES_FILE=/path/to/secretary-routes.json</code></pre>
          <p>
            路由优先级：<code>channel + externalUserId</code> → <code>conversationKey</code> → <code>defaultAgentId</code>。
            普通消息会通过 TaskSubmissionService 复用该 secretary 的 AgentSession。
          </p>
          <p class="muted small-note">
            当前版本尚未在 PWA 中提供路由编辑。请通过 CLI/SSH 写入路由文件；后续会接入 Connections API。
          </p>
        </div>
      </article>
    </div>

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
        <li>PWA 只保存 connector 状态探测 URL；</li>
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
.gateway-boundary-list pre.route-example { margin: 4px 0 12px; padding: 10px; border: 1px solid #334155; border-radius: 8px; overflow: auto; }
.legacy-card summary { cursor: pointer; color: #fbbf24; font-weight: 600; }
.small-note { font-size: 0.88rem; }
</style>
