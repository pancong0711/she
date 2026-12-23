<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  bindSharedWorkspace,
  createSharedWorkspace,
  deleteSharedWorkspace,
  loadSharedWorkspaces,
  sharePersonalSharedWorkspace,
  syncTeamSharedFolders,
  unbindSharedWorkspace,
  uploadSharedWorkspaceFile,
  type SharedWorkspaceBindingView,
  type SharedWorkspaceMountMode,
  type SharedWorkspaceView,
} from '../api/shared-workspaces.js'
import { loadAgentGroups, loadAgentRegistry } from '../api/core.js'
import type { AgentGroupView, AgentInstanceView, TeamSharedFolderSyncView } from '@she/protocol'

const workspaces = ref<readonly SharedWorkspaceView[]>([])
const agents = ref<readonly AgentInstanceView[]>([])
const teams = ref<readonly AgentGroupView[]>([])
const loading = ref(false)
const busy = ref('')
const error = ref('')
const message = ref('')
const teamSyncId = ref('')
const teamSyncRebind = ref(true)
const syncBusy = ref(false)
const syncError = ref('')
const syncMessage = ref('')
const syncResult = ref<TeamSharedFolderSyncView | null>(null)

const newId = ref('')
const newName = ref('')
const newOwnerAgentId = ref('')
const newTtlHours = ref('')

const bindAgent = ref<Record<string, string>>({})
const bindMode = ref<Record<string, SharedWorkspaceMountMode>>({})
const rebind = ref<Record<string, boolean>>({})
const uploadPath = ref<Record<string, string>>({})
const uploadFile = ref<Record<string, File | undefined>>({})

const mountedCount = computed(() => workspaces.value.reduce((sum, item) => sum + item.bindings.length, 0))
const rwCount = computed(() => workspaces.value.reduce(
  (sum, item) => sum + item.bindings.filter(binding => binding.mode === 'rw').length,
  0,
))
const personalFolderCount = computed(() => workspaces.value.filter(item => isPersonalFolder(item)).length)

async function refresh(): Promise<void> {
  if (loading.value) return
  loading.value = true
  error.value = ''
  const [workspaceResult, agentResult, teamResult] = await Promise.allSettled([
    loadSharedWorkspaces(),
    loadAgentRegistry(),
    loadAgentGroups(),
  ])
  if (workspaceResult.status === 'fulfilled') {
    workspaces.value = workspaceResult.value
  } else {
    workspaces.value = []
    error.value = workspaceResult.reason instanceof Error ? workspaceResult.reason.message : String(workspaceResult.reason)
  }
  if (agentResult.status === 'fulfilled') {
    agents.value = agentResult.value
  } else {
    agents.value = []
  }
  if (teamResult.status === 'fulfilled') {
    teams.value = teamResult.value.filter(group => group.kind === 'team' && group.enabled)
    if (teamSyncId.value !== '' && !teams.value.some(group => group.id === teamSyncId.value)) {
      teamSyncId.value = ''
    }
  } else {
    teams.value = []
  }
  loading.value = false
}

async function create(): Promise<void> {
  if (busy.value !== '') return
  busy.value = 'create'
  error.value = ''
  message.value = ''
  try {
    const ttlHours = newTtlHours.value.trim() === '' ? 0 : Number(newTtlHours.value)
    if (!Number.isFinite(ttlHours) || ttlHours < 0) {
      error.value = 'TTL 必须是大于等于 0 的小时数。'
      return
    }
    const created = await createSharedWorkspace({
      ...(newId.value.trim() === '' ? {} : { id: newId.value.trim() }),
      ...(newName.value.trim() === '' ? {} : { name: newName.value.trim() }),
      ...(newOwnerAgentId.value === '' ? {} : { ownerAgentId: newOwnerAgentId.value }),
      ...(ttlHours > 0 ? { expiresAt: Date.now() + Math.round(ttlHours * 3_600_000) } : {}),
    })
    message.value = `共享工作区 ${created.id} 已创建，挂载路径 ${created.mountPath}。`
    newId.value = ''
    newName.value = ''
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function runTeamSync(): Promise<void> {
  if (syncBusy.value || busy.value !== '') return
  const teamGroupId = teamSyncId.value.trim()
  if (teamGroupId === '') {
    syncError.value = '请选择要同步的 Team。'
    return
  }
  syncBusy.value = true
  syncError.value = ''
  syncMessage.value = ''
  syncResult.value = null
  try {
    const result = await syncTeamSharedFolders({ teamGroupId, rebind: teamSyncRebind.value })
    syncResult.value = result
    const ok = result.results.filter(item => item.status === 'ok').length
    const skipped = result.results.filter(item => item.status === 'skipped').length
    const failed = result.results.filter(item => item.status === 'failed').length
    syncMessage.value = `Team ${teamGroupId} 同步完成：${String(ok)} ok · ${String(skipped)} skipped · ${String(failed)} failed（成员 ${String(result.memberCount)}）。`
    await refresh()
  } catch (cause) {
    syncError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    syncBusy.value = false
  }
}

function isPersonalFolder(workspace: SharedWorkspaceView): boolean {
  return workspace.ownerAgentId !== undefined && /^agent-[0-9a-f]{16}-shared$/.test(workspace.id)
}

function availableAgents(workspace: SharedWorkspaceView): readonly AgentInstanceView[] {
  const bound = new Set(workspace.bindings.map(binding => binding.agentId))
  return agents.value.filter(agent =>
    !bound.has(agent.id)
    && agent.sandboxName !== undefined
    && !(isPersonalFolder(workspace) && agent.id === workspace.ownerAgentId))
}

function agentName(agentId: string): string {
  const agent = agents.value.find(item => item.id === agentId)
  return agent === undefined ? agentId : `${agent.displayName} · ${agentId}`
}

function expiryText(workspace: SharedWorkspaceView): string {
  if (workspace.expiresAt === undefined) return '不过期'
  return `到期 ${new Date(workspace.expiresAt).toLocaleString()}`
}

function selectedAgent(workspace: SharedWorkspaceView): string {
  const current = bindAgent.value[workspace.id] ?? ''
  if (current !== '' && availableAgents(workspace).some(agent => agent.id === current)) return current
  return availableAgents(workspace)[0]?.id ?? ''
}

function selectedMode(workspace: SharedWorkspaceView): SharedWorkspaceMountMode {
  return bindMode.value[workspace.id] ?? 'ro'
}

function shouldRebind(workspace: SharedWorkspaceView): boolean {
  return rebind.value[workspace.id] ?? true
}

function setAgent(workspaceId: string, event: Event): void {
  const value = (event.target as HTMLSelectElement).value
  bindAgent.value = { ...bindAgent.value, [workspaceId]: value }
}

function setMode(workspaceId: string, event: Event): void {
  bindMode.value = {
    ...bindMode.value,
    [workspaceId]: (event.target as HTMLSelectElement).value === 'rw' ? 'rw' : 'ro',
  }
}

function setRebind(workspaceId: string, event: Event): void {
  rebind.value = { ...rebind.value, [workspaceId]: (event.target as HTMLInputElement).checked }
}

function choosePath(workspaceId: string, event: Event): void {
  uploadPath.value = { ...uploadPath.value, [workspaceId]: (event.target as HTMLInputElement).value }
}

function chooseFile(workspaceId: string, event: Event): void {
  const file = (event.target as HTMLInputElement).files?.[0]
  uploadFile.value = { ...uploadFile.value, [workspaceId]: file }
  if (file !== undefined && (uploadPath.value[workspaceId] ?? '').trim() === '') {
    uploadPath.value = { ...uploadPath.value, [workspaceId]: file.name }
  }
}

async function bind(workspace: SharedWorkspaceView): Promise<void> {
  if (busy.value !== '') return
  const agentId = selectedAgent(workspace)
  if (agentId === '') {
    error.value = '没有可绑定的 sandbox Agent。'
    return
  }
  busy.value = workspace.id
  error.value = ''
  message.value = ''
  try {
    const mode = selectedMode(workspace)
    const updated = await bindSharedWorkspace(workspace.id, agentId, {
      mode,
      rebind: shouldRebind(workspace),
    })
    message.value = `已将 ${workspace.id} 以 ${mode} 绑定给 ${agentName(agentId)}。`
    workspaces.value = workspaces.value.map(item => item.id === updated.id ? updated : item)
    bindAgent.value = { ...bindAgent.value, [workspace.id]: '' }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function sharePersonal(workspace: SharedWorkspaceView): Promise<void> {
  if (busy.value !== '' || !isPersonalFolder(workspace)) return
  const agentId = selectedAgent(workspace)
  if (agentId === '') {
    error.value = '没有可共享的 sandbox Agent。'
    return
  }
  busy.value = workspace.id
  error.value = ''
  message.value = ''
  try {
    const updated = await sharePersonalSharedWorkspace(workspace.id, {
      targetAgentId: agentId,
      rebind: shouldRebind(workspace),
    })
    workspaces.value = workspaces.value.map(item => item.id === updated.id ? updated : item)
    bindAgent.value = { ...bindAgent.value, [workspace.id]: '' }
    message.value = `已将 ${workspace.id} 以只读方式共享给 ${agentName(agentId)}（share2x）。`
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function unbind(workspace: SharedWorkspaceView, binding: SharedWorkspaceBindingView): Promise<void> {
  if (busy.value !== '') return
  const rebindRunning = shouldRebind(workspace)
  const warning = binding.sandboxStatus === 'running'
    ? `解除 ${workspace.id} 对 ${binding.agentId} 的挂载？\n\n该 sandbox 正在运行，需要 ${rebindRunning ? '停止后重建容器' : '先手动停止；否则请求会被拒绝'}。`
    : `解除 ${workspace.id} 对 ${binding.agentId} 的挂载？`
  if (!window.confirm(warning)) return
  busy.value = workspace.id
  error.value = ''
  message.value = ''
  try {
    const updated = await unbindSharedWorkspace(workspace.id, binding.agentId, rebindRunning)
    workspaces.value = workspaces.value.map(item => item.id === updated.id ? updated : item)
    message.value = `已解除 ${binding.agentId} 对 ${workspace.id} 的挂载。`
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function upload(workspace: SharedWorkspaceView): Promise<void> {
  if (busy.value !== '') return
  const file = uploadFile.value[workspace.id]
  if (file === undefined) {
    error.value = '请先选择要上传的文件。'
    return
  }
  const relativePath = (uploadPath.value[workspace.id] ?? file.name).trim()
  if (relativePath === '') {
    error.value = '请填写资源内相对路径。'
    return
  }
  busy.value = workspace.id
  error.value = ''
  message.value = ''
  try {
    const receipt = await uploadSharedWorkspaceFile(workspace.id, relativePath, file)
    message.value = `已上传 ${receipt.relativePath}（${String(receipt.bytes)} bytes）。所有挂载该资源的 Agent 可直接从 ${workspace.mountPath}/${receipt.relativePath} 读取。`
    uploadPath.value = { ...uploadPath.value, [workspace.id]: '' }
    uploadFile.value = { ...uploadFile.value, [workspace.id]: undefined }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function remove(workspace: SharedWorkspaceView, purge: boolean): Promise<void> {
  if (busy.value !== '') return
  const warning = purge
    ? `删除共享工作区 ${workspace.id} 并清空其目录？\n\n此操作不可恢复。`
    : `移除共享工作区 ${workspace.id} 的记录？\n\n保留宿主目录；后续可用同一 id 重新登记。`
  if (!window.confirm(warning)) return
  busy.value = workspace.id
  error.value = ''
  message.value = ''
  try {
    await deleteSharedWorkspace(workspace.id, purge)
    message.value = purge ? `已删除 ${workspace.id} 并清空目录。` : `已移除 ${workspace.id} 记录。`
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

onMounted(refresh)
</script>

<template>
  <div class="card shared-intro">
    <div class="section-head">
      <div>
        <p class="eyebrow">TEAM SHARED WORKSPACES</p>
        <h2>共享工作区 · 一写多读</h2>
        <p class="muted">
          由 broker 管理的共享目录，挂载到 sandbox 的 <code>/shared/&lt;id&gt;</code>。
          同一资源最多一个 Agent 以 rw 挂载，其他 Agent 可按授权只读挂载；
          读写权限变化会要求停止并重建目标容器，忙碌的 Agent 会被拒绝。
        </p>
      </div>
      <button class="secondary" :disabled="loading" @click="refresh">{{ loading ? '刷新中…' : '刷新' }}</button>
    </div>
    <div class="workspace-stats">
      <span class="pill">{{ workspaces.length }} resources</span>
      <span class="pill">{{ personalFolderCount }} personal folder</span>
      <span class="pill">{{ mountedCount }} bindings</span>
      <span class="pill">{{ rwCount }} read-write</span>
    </div>
    <p v-if="error" class="error-text">{{ error }}</p>
    <p v-if="message" class="success-text">{{ message }}</p>
  </div>

  <div class="card">
    <h2>Team shared-folder 自动同步</h2>
    <p class="muted small-note">
      成员新增/移除会自动展开 per-Agent shared folder 挂载；忙碌 sandbox 会跳过并写
      <code>agent_group.shared_folders_pending_rebind</code> 审计。可在这里显式重试。
      每 sandbox 最多 16 个 shared mount，超限 fail-closed。
    </p>
    <div class="shared-controls">
      <label>
        Team
        <select v-model="teamSyncId" :disabled="syncBusy || busy !== ''">
          <option value="">选择 Team</option>
          <option v-for="team in teams" :key="team.id" :value="team.id">{{ team.name }} · {{ team.id }}</option>
        </select>
      </label>
      <label class="inline-check">
        <input v-model="teamSyncRebind" type="checkbox" :disabled="syncBusy || busy !== ''" />
        允许对空闲运行中 sandbox stop/recreate/start
      </label>
      <button class="primary" :disabled="syncBusy || busy !== '' || teamSyncId === ''" @click="runTeamSync">
        {{ syncBusy ? '同步中…' : '同步 Team 挂载' }}
      </button>
    </div>
    <p v-if="syncError" class="error-text">{{ syncError }}</p>
    <p v-if="syncMessage" class="success-text">{{ syncMessage }}</p>
    <div v-if="syncResult" class="wide-label">
      <ul class="muted small-note sync-result-list">
        <li v-for="item in syncResult.results" :key="item.agentId">
          <span :class="['pill', item.status === 'ok' ? 'running' : '']">{{ item.status }}</span>
          <code>{{ item.agentId }}</code> · {{ item.mountPath }}
          <template v-if="item.sandboxName"> · {{ item.sandboxName }}</template>
          <template v-if="item.changed"> · changed</template>
          <template v-if="item.folderCreated"> · folder created</template>
          <template v-if="item.reason"> · {{ item.reason }}</template>
        </li>
      </ul>
    </div>
  </div>

  <div class="card">
    <h2>新建共享工作区</h2>
    <div class="shared-form">
      <label>资源 ID（可选）<input v-model="newId" placeholder="例如：team-shared" maxlength="64" /></label>
      <label>显示名称（可选）<input v-model="newName" placeholder="Team Shared" maxlength="120" /></label>
      <label>
        Owner Agent（可选，仅 owner 可写）
        <select v-model="newOwnerAgentId">
          <option value="">不指定 owner</option>
          <option v-for="agent in agents.filter(item => item.sandboxName !== undefined)" :key="agent.id" :value="agent.id">
            {{ agent.displayName }} · {{ agent.id }}
          </option>
        </select>
      </label>
      <label>TTL 小时（可选，0 或留空=不过期）<input v-model="newTtlHours" type="number" min="0" step="1" placeholder="例如：24" /></label>
      <button class="primary" :disabled="busy !== ''" @click="create">创建共享区</button>
    </div>
    <p class="muted small-note">
      创建空资源 ID 时会自动生成。创建资源本身不会修改任何运行中的 sandbox；绑定/上传/删除操作遵循控制面安全检查。
    </p>
  </div>

  <div class="card">
    <h2>共享区与绑定</h2>
    <p v-if="workspaces.length === 0" class="muted">还没有共享工作区。</p>
    <div class="shared-list">
      <article v-for="workspace in workspaces" :key="workspace.id" class="shared-card">
        <div class="shared-card-head">
          <div>
            <strong>{{ workspace.name }}</strong>
            <small>{{ workspace.id }} · {{ workspace.mountPath }}</small>
          </div>
          <span class="pill">
            <template v-if="isPersonalFolder(workspace)">personal · </template>{{ workspace.bindings.length }} mounted · {{ expiryText(workspace) }}
          </span>
        </div>
        <p class="muted small-note">
          owner: <strong>{{ workspace.ownerAgentId === undefined ? '未指定（单 writer 由 broker 保证）' : agentName(workspace.ownerAgentId) }}</strong>
        </p>

        <div class="binding-list">
          <p v-if="workspace.bindings.length === 0" class="muted small-note">当前没有 Agent 挂载。</p>
          <div v-for="binding in workspace.bindings" :key="binding.agentId" class="binding-row">
            <span>
              <strong>{{ agentName(binding.agentId) }}</strong>
              <small>{{ binding.sandboxName }} · {{ binding.mode }} · {{ binding.sandboxStatus }}</small>
            </span>
            <span :class="['pill', binding.mode === 'rw' ? 'running' : '']">{{ binding.mode }}</span>
            <button class="secondary small" :disabled="busy === workspace.id" @click="unbind(workspace, binding)">解除</button>
          </div>
        </div>

        <div class="shared-controls">
          <label>
            {{ isPersonalFolder(workspace) ? '共享给 Agent（share2x · 只读）' : '绑定 Agent' }}
            <select
              :value="selectedAgent(workspace)"
              :disabled="availableAgents(workspace).length === 0 || busy === workspace.id"
              @change="setAgent(workspace.id, $event)"
            >
              <option v-if="availableAgents(workspace).length === 0" value="">无可用 sandbox Agent</option>
              <option v-for="agent in availableAgents(workspace)" :key="agent.id" :value="agent.id">
                {{ agent.displayName }} · {{ agent.id }}
              </option>
            </select>
          </label>
          <label v-if="!isPersonalFolder(workspace)">
            权限
            <select :value="selectedMode(workspace)" :disabled="busy === workspace.id" @change="setMode(workspace.id, $event)">
              <option value="ro">ro（只读）</option>
              <option value="rw">rw（读写，仅 owner）</option>
            </select>
          </label>
          <label class="inline-check">
            <input type="checkbox" :checked="shouldRebind(workspace)" :disabled="busy === workspace.id" @change="setRebind(workspace.id, $event)" />
            空闲时自动停止/重建目标容器
          </label>
          <button
            class="primary"
            :disabled="busy === workspace.id || availableAgents(workspace).length === 0"
            @click="isPersonalFolder(workspace) ? sharePersonal(workspace) : bind(workspace)"
          >
            {{ busy === workspace.id ? '处理中…' : isPersonalFolder(workspace) ? '共享（只读）' : '绑定' }}
          </button>
        </div>
        <p v-if="isPersonalFolder(workspace)" class="muted small-note">
          个人共享目录：owner 在自己的 sandbox 中 rw，其他 Agent 通过同 Team 自动 ro 或本入口显式 share2x 只读直读。
          任务目录：<code>/shared/&lt;id&gt;/projects/&lt;workspaceId&gt;/tasks/&lt;taskId&gt;/</code>（无 Workspace 时 <code>/shared/&lt;id&gt;/tasks/&lt;taskId&gt;/</code>）。
          跨 Team 同 broker 由控制面 owner/admin 授权；跨主机/federation 不挂载，需由控制面内部走 broker transfer/export fallback，不向模型暴露文件传输工具。
        </p>

        <div class="shared-controls upload-controls">
          <label>
            资源内相对路径
            <input
              :value="uploadPath[workspace.id] ?? ''"
              placeholder="例如：downloads/spec.pdf"
              :disabled="busy === workspace.id"
              @input="choosePath(workspace.id, $event)"
            />
          </label>
          <label>
            选择文件
            <input type="file" :disabled="busy === workspace.id" @change="chooseFile(workspace.id, $event)" />
          </label>
          <button class="secondary" :disabled="busy === workspace.id || uploadFile[workspace.id] === undefined" @click="upload(workspace)">
            {{ busy === workspace.id ? '处理中…' : '上传到共享区' }}
          </button>
        </div>

        <div class="shared-actions">
          <button class="secondary danger" :disabled="busy === workspace.id" @click="remove(workspace, false)">移除记录（保留目录）</button>
          <button class="secondary danger" :disabled="busy === workspace.id" @click="remove(workspace, true)">删除并清空目录</button>
        </div>
      </article>
    </div>
  </div>
</template>

<style scoped>
.shared-intro { background: linear-gradient(135deg, #164e6333, #0f172acc); margin-top: 16px; }
.shared-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 12px; align-items: end; margin-top: 14px; }
.shared-form label, .shared-controls label { display: grid; gap: 6px; min-width: 0; }
.shared-list { display: grid; gap: 12px; margin-top: 14px; }
.shared-card { min-width: 0; border: 1px solid #1e293b; border-radius: 14px; padding: 16px; background: #02061788; display: grid; gap: 12px; }
.shared-card-head { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; min-width: 0; }
.shared-card-head > div { min-width: 0; }
.shared-card-head strong { display: block; overflow-wrap: anywhere; }
.shared-card-head small { color: #64748b; overflow-wrap: anywhere; }
.binding-list { display: grid; gap: 6px; }
.binding-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 8px 10px; border: 1px solid #1e293b; border-radius: 10px; }
.binding-row > span:first-child { min-width: 0; flex: 1 1 220px; display: grid; gap: 2px; }
.binding-row small { color: #64748b; overflow-wrap: anywhere; }
.shared-controls { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; align-items: end; padding-top: 10px; border-top: 1px dashed #1e293b; }
.upload-controls { border-top-color: #334155; }
.inline-check { display: flex !important; align-items: center; gap: 8px; font-size: 12px; color: #94a3b8; }
.inline-check input { width: auto; }
.shared-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.sync-result-list { display: grid; gap: 6px; margin: 10px 0 0; padding-left: 18px; }
.sync-result-list li { overflow-wrap: anywhere; }
.small { padding: 5px 9px; font-size: 12px; }
.danger { border-color: #7f1d1d; color: #fca5a5; }
.success-text { color: #86efac; }
.error-text { color: #fca5a5; }
</style>
