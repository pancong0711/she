<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  authorizeWorkspace,
  loadSandboxes,
  loadWorkspaces,
  removeWorkspace,
  type SandboxView,
  type WorkspaceAuthorization,
  type WorkspaceListResponse,
} from '../api'

const registry = ref<WorkspaceListResponse | null>(null)
const sandboxes = ref<readonly SandboxView[]>([])
const loading = ref(false)
const error = ref('')
const message = ref('')
const label = ref('')
const path = ref('')
const mode = ref<'read-only' | 'read-write'>('read-write')
const removing = ref('')

const writableCount = computed(() => (registry.value?.workspaces ?? []).filter(item => item.mode === 'read-write').length)

async function refresh(): Promise<void> {
  loading.value = true
  error.value = ''
  const [workspaceResult, sandboxResult] = await Promise.allSettled([loadWorkspaces(), loadSandboxes()])
  if (workspaceResult.status === 'fulfilled') {
    registry.value = workspaceResult.value
    error.value = ''
  } else {
    error.value = workspaceResult.reason instanceof Error ? workspaceResult.reason.message : String(workspaceResult.reason)
  }
  if (sandboxResult.status === 'fulfilled') {
    sandboxes.value = sandboxResult.value.sandboxes
  } else {
    sandboxes.value = []
  }
  loading.value = false
}

async function add(): Promise<void> {
  if (loading.value) return
  error.value = ''
  message.value = ''
  try {
    registry.value = await authorizeWorkspace({
      label: label.value.trim(),
      path: path.value.trim(),
      mode: mode.value,
    })
    message.value = 'Workspace 授权已保存。'
    label.value = ''
    path.value = ''
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

function usedBy(item: WorkspaceAuthorization): readonly SandboxView[] {
  return sandboxes.value.filter(sandbox =>
    sandbox.workspaceMount?.authorizationId === item.id
    || sandbox.workspaceMount?.source === item.realPath
    || sandbox.workspaceMount?.source === item.path,
  )
}

async function remove(item: WorkspaceAuthorization): Promise<void> {
  if (removing.value !== '') return
  const usage = usedBy(item)
  const warning = usage.length === 0
    ? `删除 workspace 授权？\n\n${item.path}`
    : `删除 workspace 授权？\n\n${item.path}\n\n仍被 ${usage.length} 个 sandbox 挂载：\n${usage.map(sandbox => `- ${sandbox.name}`).join('\n')}\n\n删除只阻止未来创建时选择；不会卸载运行中容器。需要重建这些 sandbox 才会解除挂载。`
  if (!window.confirm(warning)) return
  removing.value = item.id
  error.value = ''
  message.value = ''
  try {
    registry.value = await removeWorkspace(item.id)
    message.value = 'Workspace 授权已删除。'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    removing.value = ''
  }
}

function permissionText(item: WorkspaceAuthorization): string {
  return `${item.readable ? 'r' : '-'}${item.writable ? 'w' : '-'}`
}

onMounted(refresh)
</script>

<template>
  <section class="workspace-page">
    <div class="card workspace-intro">
      <div class="section-head">
        <div>
          <p class="eyebrow">WORKSPACE AUTHORIZATION</p>
          <h2>Workspace Grants · 可被 Sandbox 选用的目录</h2>
          <p class="muted">
            这里是安全目录白名单和权限意图，不会自动授予所有 sandbox agent。
            每次创建 Sandbox 时选择一个授权目录；不选择时使用 sandbox 本地 scratch。
            实际挂载由 broker 再次 realpath 校验后执行。
          </p>
        </div>
        <button class="secondary" :disabled="loading" @click="refresh">{{ loading ? '刷新中…' : '刷新' }}</button>
      </div>
      <div class="workspace-stats">
        <span class="pill">{{ registry?.workspaces.length ?? 0 }} authorized</span>
        <span class="pill">{{ writableCount }} read-write</span>
        <span class="pill">{{ (registry?.workspaces.length ?? 0) - writableCount }} read-only</span>
      </div>
      <p v-if="registry?.path" class="muted small-note">registry: <code>{{ registry.path }}</code></p>
      <p v-if="error" class="error-text">{{ error }}</p>
      <p v-if="message" class="success-text">{{ message }}</p>
    </div>

    <div class="card">
      <h2>新增授权</h2>
      <div class="workspace-form">
        <label>标签<input v-model="label" placeholder="例如：my-web-project" maxlength="100" /></label>
        <label>绝对目录路径<input v-model="path" placeholder="/home/user/projects/my-web-project" /></label>
        <label>
          权限意图
          <select v-model="mode">
            <option value="read-write">read-write（可写挂载）</option>
            <option value="read-only">read-only（只读挂载）</option>
          </select>
        </label>
        <button class="primary" :disabled="loading || path.trim() === ''" @click="add">授权目录</button>
      </div>
      <p class="muted small-note">
        授权记录只影响未来创建 Sandbox 时可选择的目录；read-only/read-write 在创建时转换为
        broker host mount 权限。删除授权不会自动卸载已有容器，也不会删除外部目录。
      </p>
    </div>

    <div class="card">
      <h2>已授权目录</h2>
      <p v-if="(registry?.workspaces.length ?? 0) === 0" class="muted">还没有 workspace 授权。</p>
      <div class="workspace-list">
        <article v-for="item in registry?.workspaces" :key="item.id" class="workspace-card">
          <div class="workspace-card-head">
            <div>
              <strong>{{ item.label }}</strong>
              <small>{{ item.id }} · {{ item.mode }}</small>
            </div>
            <span :class="['pill', item.leafAuthorized && item.exists ? 'succeeded' : 'failed']">
              {{ item.leafAuthorized && item.exists ? 'authorized' : 'needs attention' }}
            </span>
          </div>
          <div class="workspace-meta">
            <span>path <b><code>{{ item.path }}</code></b></span>
            <span>realpath <b><code>{{ item.realPath }}</code></b></span>
            <span>permissions <b>{{ permissionText(item) }}</b></span>
            <span>leaf <b>{{ item.leafAuthorized ? 'yes' : 'no' }}</b></span>
          </div>
          <p v-for="warning in item.warnings" :key="warning" class="warn-text">! {{ warning }}</p>
          <p v-if="usedBy(item).length > 0" class="muted small-note">
            used by:
            <span v-for="sandbox in usedBy(item)" :key="sandbox.name" class="pill">{{ sandbox.name }} · {{ sandbox.workspaceMount?.readOnly ? 'ro' : 'rw' }}</span>
          </p>
          <p v-else class="muted small-note">当前没有 Sandbox 挂载此授权。</p>
          <button class="secondary danger" :disabled="removing !== ''" @click="remove(item)">
            {{ removing === item.id ? '删除中…' : '删除授权' }}
          </button>
        </article>
      </div>
    </div>
  </section>
</template>

<style scoped>
.workspace-page { display: grid; gap: 16px; }
.workspace-intro { background: linear-gradient(135deg, #0c4a6e33, #0f172acc); }
.workspace-stats { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.workspace-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; align-items: end; margin-top: 14px; }
.workspace-form label { display: grid; gap: 6px; }
.workspace-list { display: grid; gap: 10px; margin-top: 14px; }
.workspace-card { min-width: 0; border: 1px solid #1e293b; border-radius: 12px; padding: 14px; background: #02061788; }
.workspace-card-head { display: flex; justify-content: space-between; gap: 12px; min-width: 0; }
.workspace-card-head > div { min-width: 0; }
.workspace-card-head strong { display: block; overflow-wrap: anywhere; }
.workspace-card-head small { color: #64748b; overflow-wrap: anywhere; }
.workspace-meta { display: grid; gap: 6px; margin: 12px 0; font-size: 12px; color: #64748b; min-width: 0; }
.workspace-meta > span { min-width: 0; overflow-wrap: anywhere; }
.workspace-meta code { overflow-wrap: anywhere; }
.workspace-meta b { color: #cbd5e1; font-weight: 500; overflow-wrap: anywhere; }
.danger { border-color: #7f1d1d; color: #fca5a5; }
</style>
