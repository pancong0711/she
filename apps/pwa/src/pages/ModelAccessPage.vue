<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type {
  HostCredentialMetadata,
  HostCredentialStoreResponse,
  ModelProxyCapabilityView,
  ModelProxyStatusView,
  SandboxModelProxyAuditEventView,
  SandboxView,
} from '../api'
import {
  assignSandboxModelProxyCredential,
  deleteHostCredential,
  detachSandboxModelProxyCredential,
  loadHostCredentials,
  loadModelProxyAudit,
  loadModelProxyCapabilities,
  loadModelProxyStatus,
  loadSandboxes,
  saveHostCredential,
} from '../api'

const emit = defineEmits<{
  openSandboxes: []
}>()

const credentials = ref<HostCredentialStoreResponse | null>(null)
const capabilities = ref<readonly ModelProxyCapabilityView[]>([])
const sandboxes = ref<readonly SandboxView[]>([])
const proxyStatus = ref<ModelProxyStatusView | null>(null)
const auditEvents = ref<readonly SandboxModelProxyAuditEventView[]>([])
const auditLoading = ref(false)
const auditError = ref('')
const loading = ref(false)
const error = ref('')
const message = ref('')
const assigning = ref('')
const saving = ref('')
const rotatingId = ref('')
const rotateSecret = ref('')
const draft = ref({ id: '', provider: 'openai', label: '', secret: '' })

const proxySandboxes = computed(() => sandboxes.value.filter(sandbox => sandbox.modelProxy !== undefined))
const capabilityBySandbox = computed(() => new Map(capabilities.value.map(capability => [capability.sandboxName, capability])))
const assignedCount = computed(() => new Map(
  credentials.value?.credentials.map(credential => [
    credential.id,
    capabilities.value.filter(capability => capability.credentialId === credential.id).length,
  ]) ?? [],
))

function capabilityFor(sandbox: SandboxView): ModelProxyCapabilityView | undefined {
  return capabilityBySandbox.value.get(sandbox.name)
}

function isAssigned(credential: HostCredentialMetadata, sandbox: SandboxView): boolean {
  return capabilityFor(sandbox)?.credentialId === credential.id
}

function sandboxAssignmentLabel(sandbox: SandboxView): string {
  return `${sandbox.name} · ${sandbox.agentId} · ${sandbox.role}`
}

function capabilityUsage(capability: ModelProxyCapabilityView | undefined): string {
  if (capability === undefined) return 'capability 不可用'
  return `${String(capability.requestCount)} requests · ${String(capability.totalTokens)} tokens · $${(capability.estimatedCostUsd ?? 0).toFixed(6)}`
}

function auditLabel(type: string): string {
  switch (type) {
    case 'sandbox.created': return '创建并签发 capability'
    case 'sandbox.model_proxy_rotated': return '轮换 capability token'
    case 'sandbox.model_proxy_rotate_failed': return '轮换失败'
    case 'sandbox.model_proxy_credential_assigned': return '切换宿主 credential'
    case 'sandbox.model_proxy_token_repaired': return '修复 sidecar token'
    default: return type
  }
}

async function refreshAudit(): Promise<void> {
  if (auditLoading.value) return
  auditLoading.value = true
  auditError.value = ''
  try {
    auditEvents.value = await loadModelProxyAudit(100)
  } catch (cause) {
    auditEvents.value = []
    auditError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    auditLoading.value = false
  }
}

async function refresh(): Promise<void> {
  if (loading.value) return
  loading.value = true
  error.value = ''
  const [credentialResult, capabilityResult, sandboxResult, statusResult] = await Promise.allSettled([
    loadHostCredentials(),
    loadModelProxyCapabilities(),
    loadSandboxes(),
    loadModelProxyStatus(),
  ])
  if (credentialResult.status === 'fulfilled') credentials.value = credentialResult.value
  else {
    credentials.value = null
    error.value = `无法读取宿主 credential store：${credentialResult.reason instanceof Error ? credentialResult.reason.message : String(credentialResult.reason)}`
  }
  if (capabilityResult.status === 'fulfilled') capabilities.value = capabilityResult.value
  else {
    capabilities.value = []
    error.value = `无法读取 model proxy capability：${capabilityResult.reason instanceof Error ? capabilityResult.reason.message : String(capabilityResult.reason)}`
  }
  if (sandboxResult.status === 'fulfilled') sandboxes.value = sandboxResult.value.sandboxes
  else {
    sandboxes.value = []
    if (error.value === '') error.value = `无法读取 sandbox 列表：${sandboxResult.reason instanceof Error ? sandboxResult.reason.message : String(sandboxResult.reason)}`
  }
  if (statusResult.status === 'fulfilled') proxyStatus.value = statusResult.value
  else proxyStatus.value = null
  loading.value = false
}

async function createCredential(): Promise<void> {
  if (saving.value !== '') return
  const id = draft.value.id.trim()
  const provider = draft.value.provider.trim()
  if (id === '' || provider === '' || draft.value.secret === '') {
    error.value = 'Credential ID、Provider 和 API key 都不能为空。'
    return
  }
  saving.value = 'create'
  error.value = ''
  message.value = ''
  try {
    credentials.value = await saveHostCredential({
      id,
      provider,
      ...(draft.value.label.trim() === '' ? {} : { label: draft.value.label.trim() }),
      secret: draft.value.secret,
    })
    draft.value = { id: '', provider, label: '', secret: '' }
    message.value = `API key “${id}” 已保存到宿主 credential store；secret 不会返回 PWA，也不会进入 sandbox。`
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    saving.value = ''
  }
}

async function rotateCredential(credential: HostCredentialMetadata): Promise<void> {
  if (saving.value !== '' || rotateSecret.value === '') return
  saving.value = `rotate:${credential.id}`
  error.value = ''
  message.value = ''
  try {
    credentials.value = await saveHostCredential({
      id: credential.id,
      provider: credential.provider,
      ...(credential.label === undefined ? {} : { label: credential.label }),
      secret: rotateSecret.value,
    })
    rotateSecret.value = ''
    rotatingId.value = ''
    message.value = `API key “${credential.id}” 的 secret 已原子替换；下一次模型请求会使用新 secret，sandbox 和 capability 不需要重启。`
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    saving.value = ''
  }
}

async function removeCredential(credential: HostCredentialMetadata): Promise<void> {
  if (saving.value !== '') return
  const assignedCapabilities = capabilities.value.filter(capability => capability.credentialId === credential.id)
  const assignedNames = new Set(assignedCapabilities.map(capability => capability.sandboxName))
  const assignedSandboxes = sandboxes.value.filter(sandbox => assignedNames.has(sandbox.name))
  const running = assignedSandboxes.filter(sandbox => sandbox.status === 'running')
  if (running.length > 0) {
    error.value = `API key “${credential.id}” 仍分配给运行中的 sandbox：${running.map(sandbox => sandbox.name).join(', ')}。请先停止它们或改用其他 key。`
    return
  }
  if (assignedSandboxes.length > 0
    && !window.confirm(`删除前会先解绑 ${String(assignedSandboxes.length)} 个停止的 sandbox（${assignedSandboxes.map(sandbox => sandbox.name).join(', ')}），这些 sandbox 在重新分配 key 前无法使用模型。继续删除 API key？`)) return
  saving.value = `delete:${credential.id}`
  error.value = ''
  message.value = ''
  try {
    for (const sandbox of assignedSandboxes) {
      await detachSandboxModelProxyCredential(sandbox.name)
    }
    credentials.value = await deleteHostCredential(credential.id)
    message.value = assignedSandboxes.length === 0
      ? `API key “${credential.id}” 已删除。`
      : `API key “${credential.id}” 已删除，并从 ${String(assignedSandboxes.length)} 个停止的 sandbox 解绑。`
    await refresh()
    await refreshAudit()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    saving.value = ''
  }
}

async function changeAssignment(credential: HostCredentialMetadata, sandbox: SandboxView, event: Event): Promise<void> {
  if (assigning.value !== '') return
  const checked = (event.target as HTMLInputElement).checked
  const capability = capabilityFor(sandbox)
  if (!checked) {
    if (capability === undefined || capability.credentialId !== credential.id) {
      await refresh()
      return
    }
    if (!window.confirm(`从 ${sandbox.name} 解绑 API key “${credential.id}”？capability 会被撤销，sandbox 在重新分配 key 前无法使用模型。`)) {
      await refresh()
      return
    }
    assigning.value = `${credential.id}:${sandbox.name}:detach`
    error.value = ''
    message.value = ''
    try {
      await detachSandboxModelProxyCredential(sandbox.name)
      message.value = `已从 ${sandbox.name} 解绑 API key “${credential.id}”。sandbox 现在处于 model proxy detached 状态。`
      await refresh()
      await refreshAudit()
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : String(cause)
      await refresh()
    } finally {
      assigning.value = ''
    }
    return
  }
  if (capability === undefined && sandbox.modelProxy?.detached !== true) {
    error.value = `sandbox ${sandbox.name} 没有可用的 model proxy capability，无法分配 API key。`
    await refresh()
    return
  }
  if (capability?.credentialId === credential.id) return
  assigning.value = `${credential.id}:${sandbox.name}`
  error.value = ''
  message.value = ''
  try {
    await assignSandboxModelProxyCredential(sandbox.name, capability === undefined
      ? { provider: credential.provider, credentialId: credential.id }
      : {
          provider: credential.provider,
          credentialId: credential.id,
          upstreamBaseUrl: capability.upstreamBaseUrl,
          ...(capability.allowedModels === undefined ? {} : { allowedModels: capability.allowedModels }),
          ...(capability.upstreamHeaders === undefined ? {} : { upstreamHeaders: capability.upstreamHeaders }),
          ...(capability.maxRequests === undefined ? {} : { maxRequests: capability.maxRequests }),
          ...(capability.maxRequestBytes === undefined ? {} : { maxRequestBytes: capability.maxRequestBytes }),
          ...(capability.maxTotalTokens === undefined ? {} : { maxTotalTokens: capability.maxTotalTokens }),
          ...(capability.maxEstimatedCostUsd === undefined ? {} : { maxEstimatedCostUsd: capability.maxEstimatedCostUsd }),
        })
    message.value = `API key “${credential.id}” 已分配给 ${sandbox.name}（${sandbox.agentId}）。opaque capability 与 sidecar token 保持不变。`
    await refresh()
    await refreshAudit()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
    await refresh()
  } finally {
    assigning.value = ''
  }
}

onMounted(() => {
  void refresh()
  void refreshAudit()
})
</script>

<template>
  <div class="model-access-page">
    <section class="card">
      <div class="section-heading">
        <div>
          <h2>宿主 API Keys</h2>
          <p class="muted">
            真实 provider API key 只保存在宿主用户目录（0700/0600）。sandbox 只拿到 per-sandbox opaque capability，
            sidecar 再把它替换成真实 key。一个 key 可以分配给多个 sandbox；每个 model-proxy sandbox 始终只使用一个 key。
          </p>
        </div>
        <div class="job-actions">
          <button class="secondary" :disabled="loading" @click="refresh">{{ loading ? '刷新中…' : '刷新' }}</button>
          <button class="secondary" @click="emit('openSandboxes')">创建 Sandbox</button>
        </div>
      </div>
      <p v-if="proxyStatus" class="muted small-note">
        model proxy: <b>{{ proxyStatus.state }}</b>
        · active capabilities: <b>{{ proxyStatus.activeCapabilities }}</b>
        <template v-if="proxyStatus.endpoint"> · host endpoint: <code>{{ proxyStatus.endpoint }}</code></template>
        · credential store: <code>{{ credentials?.path ?? 'unavailable' }}</code>
      </p>
      <p v-if="error" class="error-text">{{ error }}</p>
      <p v-if="message" class="success-text">{{ message }}</p>
    </section>

    <section class="card">
      <h2>新增 API Key</h2>
      <div class="settings-grid">
        <label>Credential ID<input v-model="draft.id" placeholder="openai-main" autocomplete="off" /></label>
        <label>Provider
          <input v-model="draft.provider" list="model-provider-options" placeholder="openai" autocomplete="off" />
          <datalist id="model-provider-options">
            <option value="openai" />
            <option value="anthropic" />
            <option value="openrouter" />
            <option value="openai-compatible" />
          </datalist>
        </label>
        <label>标签（可选）<input v-model="draft.label" placeholder="Main OpenAI key" autocomplete="off" /></label>
        <label>API key（只写入宿主，不回显）
          <input v-model="draft.secret" type="password" autocomplete="new-password" placeholder="粘贴 provider secret" />
        </label>
      </div>
      <div class="job-actions">
        <button class="primary" :disabled="saving !== ''" @click="createCredential">{{ saving === 'create' ? '保存中…' : '保存 API Key' }}</button>
      </div>
      <p class="muted small-note">
        创建后可在下方卡片的运行实例列表中勾选分配。Provider secret 不会进入 browser localStorage、task、event、artifact、sandbox 或 proxy audit。
      </p>
    </section>

    <section class="card">
      <h2>已保存的 API Keys</h2>
      <p v-if="(credentials?.credentials.length ?? 0) === 0" class="muted">
        还没有宿主 API key。先在上方创建；然后为 model-proxy sandbox 勾选分配。
      </p>
      <div v-else class="credential-grid">
        <article v-for="credential in credentials?.credentials" :key="credential.id" class="credential-card">
          <header>
            <div>
              <h3><code>{{ credential.id }}</code></h3>
              <p class="muted small-note">{{ credential.provider }}<template v-if="credential.label"> · {{ credential.label }}</template></p>
            </div>
            <span class="key-badge">{{ assignedCount.get(credential.id) ?? 0 }} 个 sandbox</span>
          </header>
          <p class="muted small-note">secret: <b>stored host-only</b> · updated {{ new Date(credential.updatedAt).toLocaleString() }}</p>

          <div class="assignment-list">
            <strong>分配给运行实例</strong>
            <p v-if="proxySandboxes.length === 0" class="muted small-note">
              暂无 model-proxy sandbox。请先在 Sandboxes 创建 internal network + sidecar 的 sandbox。
            </p>
            <label v-for="sandbox in proxySandboxes" :key="sandbox.name" class="assignment-row">
              <input
                type="checkbox"
                :checked="isAssigned(credential, sandbox)"
                :disabled="assigning !== '' || (capabilityFor(sandbox) === undefined && sandbox.modelProxy?.detached !== true)"
                @change="changeAssignment(credential, sandbox, $event)"
              />
              <span>
                <b>{{ sandboxAssignmentLabel(sandbox) }}</b>
                <small>{{ capabilityUsage(capabilityFor(sandbox)) }}<template v-if="sandbox.modelProxy?.detached"> · detached；勾选一条 key 可重新签发 capability</template></small>
              </span>
            </label>
          </div>

          <div class="credential-actions">
            <template v-if="rotatingId === credential.id">
              <input v-model="rotateSecret" type="password" autocomplete="new-password" placeholder="输入新的 provider secret" />
              <button class="primary" :disabled="saving !== '' || rotateSecret === ''" @click="rotateCredential(credential)">确认替换</button>
              <button class="secondary" :disabled="saving !== ''" @click="rotatingId = ''; rotateSecret = ''">取消</button>
            </template>
            <template v-else>
              <button class="secondary" :disabled="saving !== ''" @click="rotatingId = credential.id; rotateSecret = ''">更新 Secret</button>
              <button class="secondary danger" :disabled="saving !== '' || (assignedCount.get(credential.id) ?? 0) > 0" @click="removeCredential(credential)">删除</button>
            </template>
          </div>
        </article>
      </div>
    </section>

    <section class="card">
      <div class="section-heading">
        <div>
          <h2>最近 Proxy 活动</h2>
          <p class="muted">跨 model-proxy sandbox 的 metadata-only 生命周期记录；不包含 provider key、capability token、prompt 或响应正文。</p>
        </div>
        <button class="secondary" :disabled="auditLoading" @click="refreshAudit">{{ auditLoading ? '刷新中…' : '刷新活动' }}</button>
      </div>
      <p v-if="auditError" class="error-text">{{ auditError }}</p>
      <p v-else-if="auditEvents.length === 0" class="muted">还没有 lifecycle 记录。</p>
      <div v-else class="support-table-wrap">
        <table class="support-table">
          <thead><tr><th>时间</th><th>Sandbox</th><th>事件</th><th>Provider / Credential</th><th>Detail</th></tr></thead>
          <tbody>
            <tr v-for="event in [...auditEvents].reverse()" :key="`${event.at}:${event.type}:${event.sandboxName}:${event.capabilityId ?? ''}`">
              <td>{{ new Date(event.at).toLocaleString() }}</td>
              <td><code>{{ event.sandboxName }}</code></td>
              <td><b>{{ auditLabel(event.type) }}</b><template v-if="event.capabilityId"><br /><code>{{ event.capabilityId.slice(0, 8) }}…</code></template></td>
              <td>{{ event.provider ?? '-' }}<template v-if="event.credentialId"><br /><code>{{ event.credentialId }}</code></template></td>
              <td>{{ event.detail ?? '-' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="card proxy-performance-note">
      <h2>Proxy 会影响 agent 连续执行吗？</h2>
      <p>
        不会改变 agent 的 tool-use 循环。bash、编辑文件、执行测试等工具调用都在 sandbox 内直接运行，不经过 model proxy。
        只有每次向大模型发送新的推理请求时，才会多走一次
        <code>sandbox → local sidecar → host UDS proxy → provider</code> 的本地流式转发。
        相对 provider 推理耗时通常只有亚毫秒到几毫秒的额外延迟，SSE token/chunk 仍会边到边转发，不会等完整响应。
      </p>
      <p class="muted small-note">
        真正的多轮效率取决于 provider 延迟、agent 的并行策略和模型使用方式；proxy 不会串行化不同 sandbox 的请求，也不会介入工具执行。
      </p>
    </section>
  </div>
</template>

<style scoped>
.model-access-page { display: grid; gap: 1rem; }
.section-heading { display: flex; justify-content: space-between; gap: 1rem; align-items: flex-start; }
.credential-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 0.9rem; }
.credential-card { border: 1px solid var(--border, #2b3340); border-radius: 12px; padding: 1rem; background: color-mix(in srgb, var(--card, #151a22) 88%, transparent); }
.credential-card header { display: flex; justify-content: space-between; gap: 0.8rem; align-items: flex-start; }
.credential-card h3 { margin: 0; }
.key-badge { border: 1px solid var(--border, #2b3340); border-radius: 999px; padding: 0.15rem 0.55rem; white-space: nowrap; font-size: 0.78rem; }
.assignment-list { display: grid; gap: 0.45rem; margin: 0.8rem 0; }
.assignment-row { display: flex; gap: 0.55rem; align-items: flex-start; padding: 0.45rem; border-radius: 8px; background: color-mix(in srgb, var(--bg, #0c1016) 55%, transparent); }
.assignment-row span { display: grid; gap: 0.15rem; }
.assignment-row small { opacity: 0.72; }
.credential-actions { display: flex; flex-wrap: wrap; gap: 0.45rem; align-items: center; }
.credential-actions input { flex: 1 1 180px; }
.proxy-performance-note p { line-height: 1.65; }
@media (max-width: 720px) { .section-heading { flex-direction: column; } }
</style>
