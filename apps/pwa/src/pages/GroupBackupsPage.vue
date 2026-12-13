<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { AgentGroupView, GroupBackupConnectionView, GroupBackupJobView, GroupBackupPreviewView, GroupRestoreView } from '@she/protocol'
import { loadAgentGroups } from '../api/core'
import {
  approveGroupRestore,
  completeGroupBackupAuthorization,
  disconnectGroupBackup,
  loadGroupRestore,
  loadGroupRestores,
  rejectGroupRestore,
  requestGroupRestore,
  loadGroupBackupConnection,
  loadGroupBackupJobs,
  loadGroupBackupJob,
  previewGroupBackup,
  startGroupBackup,
  startGroupBackupAuthorization,
  updateGroupBackupConnection,
} from '../api/group-backups'
import { formatBytes, relativeTime } from '../format'

const groups = ref<readonly AgentGroupView[]>([])
const selectedGroupId = ref('')
const connection = ref<GroupBackupConnectionView | null>(null)
const jobs = ref<readonly GroupBackupJobView[]>([])
const restores = ref<readonly GroupRestoreView[]>([])
const preview = ref<GroupBackupPreviewView | null>(null)
const activeJob = ref<GroupBackupJobView | null>(null)
const busy = ref(false)
const error = ref('')
const status = ref('')
const remoteRoot = ref('/apps/RemoteSync')
const authUrl = ref('')
const authState = ref('')
const authCode = ref('')
let pollTimer: ReturnType<typeof setTimeout> | undefined

const selectedGroup = computed(() => groups.value.find(group => group.id === selectedGroupId.value))
const teamGroups = computed(() => groups.value.filter(group => group.kind === 'team'))
const isConnected = computed(() => connection.value?.status === 'connected')
const isTerminal = computed(() => activeJob.value !== null && ['succeeded', 'failed', 'cancelled'].includes(activeJob.value.state))

function clearPoll(): void {
  if (pollTimer !== undefined) {
    clearTimeout(pollTimer)
    pollTimer = undefined
  }
}

async function loadGroups(): Promise<void> {
  error.value = ''
  try {
    groups.value = await loadAgentGroups()
    if (selectedGroupId.value === '' && teamGroups.value[0] !== undefined) selectedGroupId.value = teamGroups.value[0].id
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function loadGroupData(): Promise<void> {
  if (selectedGroupId.value === '') {
    connection.value = null
    jobs.value = []
    restores.value = []
    preview.value = null
    return
  }
  error.value = ''
  try {
    const [nextConnection, nextJobs, nextRestores] = await Promise.all([
      loadGroupBackupConnection(selectedGroupId.value),
      loadGroupBackupJobs(selectedGroupId.value),
      loadGroupRestores(selectedGroupId.value),
    ])
    connection.value = nextConnection ?? null
    remoteRoot.value = nextConnection?.remoteRoot ?? `/apps/RemoteSync/${selectedGroupId.value}`
    jobs.value = nextJobs
    restores.value = nextRestores
    activeJob.value = nextJobs.find(job => !['succeeded', 'failed', 'cancelled'].includes(job.state)) ?? nextJobs[0] ?? null
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function connect(): Promise<void> {
  if (selectedGroupId.value === '') return
  busy.value = true
  error.value = ''
  status.value = ''
  try {
    const result = await startGroupBackupAuthorization(selectedGroupId.value, { remoteRoot: remoteRoot.value.trim() })
    authUrl.value = result.authorizationUrl
    authState.value = result.state
    status.value = '请在浏览器打开授权链接或使用百度网盘扫码；授权后把 code 填到下面。'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}

async function completeConnect(): Promise<void> {
  if (selectedGroupId.value === '' || authState.value === '' || authCode.value.trim() === '') return
  busy.value = true
  error.value = ''
  try {
    connection.value = await completeGroupBackupAuthorization(selectedGroupId.value, {
      state: authState.value,
      code: authCode.value.trim(),
    })
    status.value = '百度网盘已连接。'
    authCode.value = ''
    await loadGroupData()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}

async function saveRoot(): Promise<void> {
  if (selectedGroupId.value === '') return
  busy.value = true
  error.value = ''
  try {
    connection.value = await updateGroupBackupConnection(selectedGroupId.value, { remoteRoot: remoteRoot.value.trim() })
    status.value = '远端 root 已更新。'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}

async function disconnect(): Promise<void> {
  if (selectedGroupId.value === '' || !window.confirm('断开该 Group 的百度网盘连接？云端已有备份不会自动删除。')) return
  busy.value = true
  error.value = ''
  try {
    await disconnectGroupBackup(selectedGroupId.value)
    connection.value = null
    status.value = '百度网盘连接已断开。'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}

async function runPreview(): Promise<void> {
  if (selectedGroupId.value === '') return
  busy.value = true
  error.value = ''
  preview.value = null
  try {
    preview.value = await previewGroupBackup(selectedGroupId.value)
    status.value = '已生成备份范围预览。确认后点击“开始备份”。'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}

async function runBackup(): Promise<void> {
  if (selectedGroupId.value === '' || preview.value === null) return
  busy.value = true
  error.value = ''
  try {
    activeJob.value = await startGroupBackup(selectedGroupId.value, {
      previewId: preview.value.previewId,
      scopeDigest: preview.value.scopeDigest,
    })
    status.value = `备份任务已启动：${activeJob.value.id}`
    await pollJob(activeJob.value.id)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}

async function pollJob(jobId: string): Promise<void> {
  clearPoll()
  if (selectedGroupId.value === '') return
  try {
    const next = await loadGroupBackupJob(selectedGroupId.value, jobId)
    if (next !== undefined) activeJob.value = next
    jobs.value = await loadGroupBackupJobs(selectedGroupId.value)
    if (next !== undefined && !['succeeded', 'failed', 'cancelled'].includes(next.state)) {
      pollTimer = setTimeout(() => { void pollJob(jobId) }, 2000)
    } else if (next?.state === 'succeeded') {
      status.value = `备份完成：${next.snapshotId ?? next.id}`
    } else if (next?.state === 'failed') {
      error.value = next.error ?? '备份失败'
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function requestRestore(jobId: string): Promise<void> {
  if (selectedGroupId.value === '') return
  const job = jobs.value.find(item => item.id === jobId)
  if (job?.snapshotId === undefined) return
  busy.value = true
  error.value = ''
  try {
    const restore = await requestGroupRestore(selectedGroupId.value, {
      snapshotId: job.snapshotId,
      mode: 'restore-to-new-path',
    })
    restores.value = [restore, ...restores.value]
    status.value = `恢复请求已创建，等待用户批准：${restore.id}`
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}

async function approveRestore(restoreId: string): Promise<void> {
  if (selectedGroupId.value === '') return
  busy.value = true
  error.value = ''
  try {
    const approved = await approveGroupRestore(selectedGroupId.value, restoreId)
    restores.value = restores.value.map(item => item.id === restoreId ? approved : item)
    status.value = '恢复已批准，正在下载、解密并恢复到隔离目录。'
    setTimeout(() => { void refreshRestore(restoreId) }, 1500)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}

async function rejectRestore(restoreId: string): Promise<void> {
  if (selectedGroupId.value === '') return
  busy.value = true
  error.value = ''
  try {
    const rejected = await rejectGroupRestore(selectedGroupId.value, restoreId)
    restores.value = restores.value.map(item => item.id === restoreId ? rejected : item)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}

async function refreshRestore(restoreId: string): Promise<void> {
  if (selectedGroupId.value === '') return
  try {
    const restore = await loadGroupRestore(selectedGroupId.value, restoreId)
    if (restore !== undefined) {
      restores.value = restores.value.map(item => item.id === restoreId ? restore : item)
      if (['approved', 'downloading', 'verified'].includes(restore.state)) {
        setTimeout(() => { void refreshRestore(restoreId) }, 2000)
      }
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

function openAuthUrl(): void {
  if (authUrl.value !== '') window.open(authUrl.value, '_blank', 'noopener,noreferrer')
}

watch(selectedGroupId, () => {
  clearPoll()
  preview.value = null
  activeJob.value = null
  authUrl.value = ''
  authState.value = ''
  void loadGroupData()
})

onMounted(() => { void loadGroups() })
onBeforeUnmount(clearPoll)
</script>

<template>
  <section class="card">
    <div class="section-head">
      <div>
        <h2>Group 备份</h2>
        <p class="muted">按 TeamGroup 备份其关联 Agent/Sandbox 的全部工作区到百度网盘。不创建 Group Workspace。</p>
      </div>
      <button class="secondary" :disabled="busy" @click="loadGroups">刷新 Group</button>
    </div>

    <div v-if="error" class="error-text">{{ error }}</div>
    <div v-if="status" class="success-text">{{ status }}</div>

    <label class="field">
      <span>TeamGroup</span>
      <select v-model="selectedGroupId">
        <option value="">选择 TeamGroup</option>
        <option v-for="group in teamGroups" :key="group.id" :value="group.id">{{ group.name }} · {{ group.id }}</option>
      </select>
    </label>
    <div v-if="selectedGroup !== undefined" class="muted small-note">
      {{ selectedGroup.description ?? '该 Group 当前可备份其关联工作区。' }}
    </div>
  </section>

  <section v-if="selectedGroupId !== ''" class="card">
    <div class="section-head">
      <h3>百度网盘连接</h3>
      <span class="status-pill">{{ connection?.status ?? '未连接' }}</span>
    </div>
    <div v-if="connection?.displayAccount" class="muted">账号：{{ connection.displayAccount }}</div>
    <div v-if="connection?.lastVerifiedAt" class="muted">上次验证：{{ relativeTime(connection.lastVerifiedAt) }}</div>
    <label class="field">
      <span>云端 root（必须位于 /apps/RemoteSync 下）</span>
      <input v-model="remoteRoot" placeholder="/apps/RemoteSync/team-a" />
    </label>
    <div class="job-actions">
      <button v-if="!isConnected" class="primary" :disabled="busy" @click="connect">连接百度网盘</button>
      <button v-if="isConnected" class="secondary" :disabled="busy" @click="saveRoot">保存 root</button>
      <button v-if="isConnected" class="danger" :disabled="busy" @click="disconnect">断开连接</button>
    </div>
    <div v-if="authUrl !== ''" class="status-box">
      <div class="muted">打开授权链接并完成授权，然后把 code 填入下面。</div>
      <button class="secondary" @click="openAuthUrl">打开百度授权页</button>
      <code class="long-code">{{ authUrl }}</code>
      <label class="field">
        <span>授权 code</span>
        <input v-model="authCode" placeholder="粘贴百度授权返回的 code" />
      </label>
      <button class="primary" :disabled="busy || authCode.trim() === ''" @click="completeConnect">完成连接</button>
    </div>
  </section>

  <section v-if="selectedGroupId !== '' && isConnected" class="card">
    <div class="section-head">
      <h3>备份范围与执行</h3>
      <button class="secondary" :disabled="busy" @click="runPreview">预览范围</button>
    </div>
    <div v-if="preview !== null" class="status-box">
      <div class="health-grid">
        <div><span class="muted">来源</span><strong>{{ preview.sources.length }}</strong></div>
        <div><span class="muted">文件</span><strong>{{ preview.fileCount }}</strong></div>
        <div><span class="muted">大小</span><strong>{{ formatBytes(preview.totalBytes) }}</strong></div>
      </div>
      <div v-if="preview.warnings.length > 0" class="warn-text">
        <div v-for="warning in preview.warnings" :key="warning">{{ warning }}</div>
      </div>
      <ul class="backup-source-list">
        <li v-for="source in preview.sources" :key="source.sourceId">
          <strong>{{ source.kind }}</strong>
          <span>{{ source.logicalRoot }}</span>
          <span class="muted">{{ source.status }}</span>
        </li>
      </ul>
      <button class="primary" :disabled="busy" @click="runBackup">开始备份</button>
    </div>

    <div v-if="activeJob !== null" class="status-box">
      <div class="section-head">
        <h3>当前任务</h3>
        <span class="status-pill">{{ activeJob.state }}</span>
      </div>
      <div class="health-grid">
        <div><span class="muted">文件</span><strong>{{ activeJob.progress.filesDone }} / {{ activeJob.progress.filesTotal }}</strong></div>
        <div><span class="muted">上传</span><strong>{{ formatBytes(activeJob.progress.bytesUploaded) }} / {{ formatBytes(activeJob.progress.bytesTotal) }}</strong></div>
        <div><span class="muted">快照</span><strong>{{ activeJob.snapshotId ?? '—' }}</strong></div>
      </div>
      <div v-if="activeJob.error" class="error-text">{{ activeJob.error }}</div>
    </div>

    <div class="section-head"><h3>历史任务</h3></div>
    <div v-if="jobs.length === 0" class="muted">尚无备份任务。</div>
    <div v-else class="support-table-wrap">
      <table class="support-table">
      <thead><tr><th>时间</th><th>状态</th><th>文件</th><th>快照</th><th></th></tr></thead>
      <tbody>
        <tr v-for="job in jobs" :key="job.id">
          <td>{{ relativeTime(job.createdAt) }}</td>
          <td>{{ job.state }}</td>
          <td>{{ job.progress.filesDone }} / {{ job.progress.filesTotal }}</td>
          <td class="mono">{{ job.snapshotId ?? '—' }}</td>
          <td><button class="secondary" @click="pollJob(job.id)">刷新</button></td>
        </tr>
      </tbody>
      </table>
    </div>

    <div class="section-head"><h3>恢复请求</h3></div>
    <div v-if="restores.length === 0" class="muted">尚无恢复请求。恢复只会进入隔离 staging 目录，不会覆盖原 workspace。</div>
    <div v-else class="support-table-wrap">
      <table class="support-table">
      <thead><tr><th>时间</th><th>状态</th><th>快照</th><th>staging</th><th></th></tr></thead>
      <tbody>
        <tr v-for="restore in restores" :key="restore.id">
          <td>{{ relativeTime(restore.createdAt) }}</td>
          <td>{{ restore.state }}</td>
          <td class="mono">{{ restore.snapshotId }}</td>
          <td class="mono">{{ restore.stagingPath ?? restore.targetPath ?? '—' }}</td>
          <td class="job-actions">
            <button v-if="restore.state === 'pending_approval'" class="primary" :disabled="busy" @click="approveRestore(restore.id)">批准恢复</button>
            <button v-if="restore.state === 'pending_approval'" class="secondary" :disabled="busy" @click="rejectRestore(restore.id)">拒绝</button>
            <button v-else class="secondary" @click="refreshRestore(restore.id)">刷新</button>
          </td>
        </tr>
      </tbody>
      </table>
    </div>

    <div class="section-head"><h3>可恢复快照</h3></div>
    <div class="job-actions">
      <button v-for="job in jobs.filter(item => item.state === 'succeeded' && item.snapshotId)" :key="job.id" class="secondary" :disabled="busy" @click="requestRestore(job.id)">
        请求恢复 {{ job.snapshotId }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.backup-source-list {
  list-style: none;
  margin: 12px 0;
  padding: 0;
  display: grid;
  gap: 6px;
}
.backup-source-list li {
  display: grid;
  grid-template-columns: minmax(120px, 180px) 1fr auto;
  gap: 8px;
  align-items: center;
  font-size: 0.9rem;
}
@media (max-width: 640px) {
  .backup-source-list li { grid-template-columns: minmax(0, 1fr); gap: 4px; }
}
.long-code {
  display: block;
  overflow-wrap: anywhere;
  font-size: 0.75rem;
  margin: 8px 0;
}
</style>
