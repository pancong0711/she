<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { AgentGroupView, WorkerGrantView } from '@she/protocol'
import { createWorkerGrant, loadAgentGroups, loadWorkerGrants, revokeWorkerGrant } from '../api'

const groups = ref<readonly AgentGroupView[]>([])
const grants = ref<readonly WorkerGrantView[]>([])
const groupId = ref('')
const principalId = ref('')
const tenantId = ref('owner')
const allowedCapabilities = ref('')
const maxConcurrentTasks = ref('2')
const maxQueuedTasks = ref('10')
const priority = ref<'normal' | 'high'>('normal')
const expiresHours = ref('24')
const includeRevoked = ref(false)
const loading = ref(false)
const busy = ref('')
const error = ref('')
const notice = ref('')

const workerGroups = computed(() => groups.value.filter(group => group.kind === 'worker' && group.scope.kind === 'shared'))

async function refresh(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const [groupRows, grantRows] = await Promise.all([loadAgentGroups(), loadWorkerGrants()])
    groups.value = groupRows
    grants.value = grantRows
    if (groupId.value === '' || !workerGroups.value.some(group => group.id === groupId.value)) {
      groupId.value = workerGroups.value[0]?.id ?? ''
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loading.value = false
  }
}

async function create(): Promise<void> {
  busy.value = 'create'
  error.value = ''
  notice.value = ''
  try {
    if (groupId.value === '') throw new Error('请选择 shared WorkerGroup')
    if (principalId.value.trim() === '') throw new Error('principalId 不能为空')
    if (tenantId.value.trim() === '') throw new Error('tenantId 不能为空')
    const concurrent = Number(maxConcurrentTasks.value)
    const queued = Number(maxQueuedTasks.value)
    const hours = Number(expiresHours.value)
    if (!Number.isInteger(concurrent) || concurrent < 1) throw new Error('maxConcurrentTasks 必须是正整数')
    if (!Number.isInteger(queued) || queued < 0) throw new Error('maxQueuedTasks 必须是非负整数')
    if (!Number.isFinite(hours) || hours <= 0) throw new Error('有效期必须是正数小时')
    await createWorkerGrant({
      groupId: groupId.value,
      principalId: principalId.value.trim(),
      tenantId: tenantId.value.trim(),
      allowedCapabilities: allowedCapabilities.value.split(',').map(item => item.trim()).filter(Boolean),
      maxConcurrentTasks: concurrent,
      maxQueuedTasks: queued,
      priority: priority.value,
      expiresAt: Date.now() + Math.round(hours * 60 * 60_000),
    })
    notice.value = 'WorkerGrant 已创建。'
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function revoke(grant: WorkerGrantView): Promise<void> {
  if (!window.confirm(`撤销 ${grant.principalId} 的 WorkerGrant？`)) return
  busy.value = `revoke:${grant.id}`
  error.value = ''
  try {
    await revokeWorkerGrant(grant.id)
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

function groupLabel(id: string): string {
  return groups.value.find(group => group.id === id)?.name ?? id
}

onMounted(() => { void refresh() })
</script>

<template>
  <section class="worker-grants-page">
    <article class="card">
      <div class="section-head">
        <div>
          <h2>共享执行池授权</h2>
          <p class="muted">WorkerGrant 允许 principal/tenant 显式使用 shared public WorkerGroup；它不替代 Team 的 ApprovalGrant 或 TaskExecutionGrant。</p>
        </div>
        <button class="secondary" :disabled="loading" @click="refresh">{{ loading ? '加载中…' : '刷新' }}</button>
      </div>
      <p v-if="error" class="error-text">{{ error }}</p>
      <p v-if="notice" class="success-text">{{ notice }}</p>
      <div class="grant-form">
        <label>
          WorkerGroup
          <select v-model="groupId">
            <option value="">选择 shared WorkerGroup</option>
            <option v-for="group in workerGroups" :key="group.id" :value="group.id">{{ group.name }} · {{ group.id }}</option>
          </select>
        </label>
        <label>
          Principal ID
          <input v-model="principalId" placeholder="principal / user / tenant owner" />
        </label>
        <label>
          Tenant ID
          <input v-model="tenantId" placeholder="tenantId 或 owner" />
        </label>
        <label>
          Allowed capabilities
          <input v-model="allowedCapabilities" placeholder="留空表示继承 Group capabilities" />
        </label>
        <label>
          Max concurrent
          <input v-model="maxConcurrentTasks" inputmode="numeric" />
        </label>
        <label>
          Max queued
          <input v-model="maxQueuedTasks" inputmode="numeric" />
        </label>
        <label>
          Priority
          <select v-model="priority">
            <option value="normal">normal</option>
            <option value="high">high</option>
          </select>
        </label>
        <label>
          有效期（小时）
          <input v-model="expiresHours" inputmode="numeric" />
        </label>
        <button class="primary" :disabled="busy !== '' || groupId === ''" @click="create">
          {{ busy === 'create' ? '创建中…' : '创建 WorkerGrant' }}
        </button>
      </div>
    </article>

    <article class="card">
      <div class="section-head">
        <div>
          <h2>WorkerGrant 列表 · {{ grants.length }}</h2>
          <p class="muted">WorkerGrant 属于 WorkerGroup，不属于 TeamGroup；Team 卡只展示与本团队成员相关的 WorkerGroup 摘要。</p>
        </div>
        <label class="inline-check">
          <input v-model="includeRevoked" type="checkbox" />
          显示已撤销
        </label>
      </div>
      <div v-if="grants.length === 0" class="muted">还没有 WorkerGrant。</div>
      <div v-else class="support-table-wrap">
        <table class="support-table">
          <thead><tr><th>WorkerGroup</th><th>Principal</th><th>Tenant</th><th>Capabilities</th><th>Capacity</th><th>Priority</th><th>Expires</th><th>Actions</th></tr></thead>
          <tbody>
            <tr v-for="grant in grants.filter(item => includeRevoked || item.enabled)" :key="grant.id">
              <td>{{ groupLabel(grant.groupId) }}<br /><small><code>{{ grant.groupId }}</code></small></td>
              <td><code>{{ grant.principalId }}</code></td>
              <td>{{ grant.tenantId }}</td>
              <td>{{ grant.allowedCapabilities.join(', ') || 'inherited' }}</td>
              <td>{{ grant.maxConcurrentTasks }} / queue {{ grant.maxQueuedTasks }}</td>
              <td>{{ grant.priority }}</td>
              <td>{{ grant.expiresAt === undefined ? '-' : new Date(grant.expiresAt).toLocaleString() }}</td>
              <td><button v-if="grant.enabled" class="danger small" :disabled="busy !== ''" @click="revoke(grant)">撤销</button><span v-else class="pill failed">revoked</span></td>
            </tr>
          </tbody>
        </table>
      </div>
    </article>
  </section>
</template>

<style scoped>
.worker-grants-page { display: grid; gap: 16px; }
.grant-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; align-items: end; margin-top: 14px; }
.grant-form label { display: flex; flex-direction: column; gap: 5px; font-size: 12px; }
.inline-check { display: flex; align-items: center; gap: 8px; }
</style>
