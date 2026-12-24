<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { SandboxAgentImagePin, SandboxSpec } from '@she/protocol'
import {
  checkSandboxAgentImage,
  createTeamAgent,
  loadHostCredentials,
  loadSandboxAgentRecipes,
  loadSandboxPreferences,
  resolveSandboxAgentVersion,
  resolveSandboxImage,
  startJob,
  streamJobEvents,
  type HostCredentialMetadata,
  type SandboxAgentRecipe,
  type SandboxPreferencesResponse,
} from '../api'
import { buildCreateModelProxySpec } from '../sandbox-model-proxy'
import { credentialSupportsRecipeConstraint, type ModelProxyRecipeConstraint } from '../model-proxy-protocols'
import {
  buildTeamAgentSandboxSpec,
  curatedTeamAgentRecipes,
  defaultTeamAgentCapability,
  planTeamAgentImage,
  teamAgentSandboxName,
  type TeamAgentCapabilityPolicy,
} from '../team-agent'

const props = defineProps<{
  readonly groupId: string
  readonly isFirstAgent: boolean
  readonly hasCoordinator: boolean
}>()

const emit = defineEmits<{
  created: [payload: { readonly agentId: string; readonly coordinatorAgentId?: string }]
}>()

const recipes = ref<readonly SandboxAgentRecipe[]>([])
const recipeId = ref('')
const displayName = ref('')
const capability = ref<TeamAgentCapabilityPolicy>('coordinator')
const setAsCoordinator = ref(true)
const credentialId = ref('')
const credentials = ref<readonly HostCredentialMetadata[]>([])
const preferences = ref<SandboxPreferencesResponse | null>(null)
const loadingContext = ref(true)
const contextError = ref('')
const busy = ref(false)
const progress = ref('')
const logLines = ref<string[]>([])
const error = ref('')
const notice = ref('')

const selectedRecipe = computed(() => recipes.value.find(item => item.id === recipeId.value))
const recipeConstraint = computed<ModelProxyRecipeConstraint | undefined>(() => {
  const recipe = selectedRecipe.value
  if (recipe === undefined || recipe.modelProxySupport.mode === 'unsupported') return undefined
  const protocols = recipe.modelProxySupport.protocols
  const maxRoutes = recipe.modelProxySupport.maxRoutes
  if ((protocols === undefined || protocols.length === 0) && maxRoutes === undefined) return undefined
  return {
    agentId: recipe.id,
    ...(protocols === undefined ? {} : { protocols }),
    ...(maxRoutes === undefined ? {} : { maxRoutes }),
  }
})
const usableCredentials = computed(() => credentials.value.filter(credential => {
  const route = credential.modelRoute
  if (route?.baseUrl === undefined || route.baseUrl.trim() === '') return false
  if ((route.allowedModels?.length ?? 0) === 0 && (route.models?.length ?? 0) === 0) return false
  return credentialSupportsRecipeConstraint(credential, recipeConstraint.value)
}))
const selectedCredential = computed(() => usableCredentials.value.find(item => item.id === credentialId.value))
const useModelProxy = computed(() => selectedRecipe.value !== undefined
  && selectedRecipe.value.modelProxySupport.mode !== 'unsupported'
  && selectedCredential.value !== undefined)
const showCoordinatorToggle = computed(() => capability.value === 'coordinator' && !props.hasCoordinator)
const submitLabel = computed(() => {
  if (busy.value) return progress.value || '创建中…'
  if (capability.value === 'coordinator' && setAsCoordinator.value) return '创建并设为 Coordinator'
  return '创建并加入 Team'
})

watch([() => props.isFirstAgent, () => props.hasCoordinator], () => {
  capability.value = defaultTeamAgentCapability(props.isFirstAgent)
  setAsCoordinator.value = capability.value === 'coordinator' && !props.hasCoordinator
}, { immediate: true })

watch(capability, value => {
  if (value !== 'coordinator') setAsCoordinator.value = false
  else if (!props.hasCoordinator) setAsCoordinator.value = true
})

watch([recipeId, usableCredentials], () => {
  if (credentialId.value !== '' && usableCredentials.value.some(item => item.id === credentialId.value)) return
  credentialId.value = usableCredentials.value[0]?.id ?? ''
})

function pushLog(text: string): void {
  logLines.value = [...logLines.value.slice(-19), text]
}

async function loadContext(): Promise<void> {
  loadingContext.value = true
  contextError.value = ''
  try {
    const [recipeResult, preferencesResult, credentialResult] = await Promise.allSettled([
      loadSandboxAgentRecipes(),
      loadSandboxPreferences(),
      loadHostCredentials(),
    ])
    if (recipeResult.status === 'rejected') throw recipeResult.reason
    recipes.value = curatedTeamAgentRecipes(recipeResult.value)
    if (recipeId.value === '' || !recipes.value.some(item => item.id === recipeId.value)) {
      recipeId.value = recipes.value.find(item => item.id === 'dsh-acp-minimal')?.id
        ?? recipes.value.find(item => item.id === 'dsh-acp')?.id
        ?? recipes.value[0]?.id
        ?? ''
    }
    preferences.value = preferencesResult.status === 'fulfilled' ? preferencesResult.value : null
    credentials.value = credentialResult.status === 'fulfilled' ? credentialResult.value.credentials : []
    if (credentialId.value === '' || !usableCredentials.value.some(item => item.id === credentialId.value)) {
      credentialId.value = usableCredentials.value[0]?.id ?? ''
    }
  } catch (cause) {
    contextError.value = cause instanceof Error ? cause.message : String(cause)
    recipes.value = []
  } finally {
    loadingContext.value = false
  }
}

function imageSourceForBuild(): SandboxPreferencesResponse['imageSources'][number] | undefined {
  const sourceId = preferences.value?.config.imageSource ?? 'official'
  return preferences.value?.imageSources.find(item => item.id === sourceId)
}

async function runImageBuild(agentId: string, version: string, tag: string, baseImage: string, noCache = false): Promise<void> {
  const resolvedBase = resolveSandboxImage(baseImage, imageSourceForBuild(), false)
  progress.value = noCache ? `无缓存重建预装镜像 ${tag}…` : `构建预装镜像 ${tag}…`
  const job = await startJob('agent-image-build', {
    agentId,
    version,
    baseImage: resolvedBase,
    tag,
    ...(noCache ? { noCache: true } : {}),
  })
  let exitCode = 1
  for await (const event of streamJobEvents(job.id)) {
    const line = event.type === 'log'
      ? event.text
      : event.type === 'system'
        ? event.text
        : event.type === 'check'
          ? `${event.status}: ${event.label}`
          : event.type === 'done'
            ? `done: ${event.status} (exit ${event.exitCode})`
            : `status: ${event.status}`
    pushLog(line)
    progress.value = event.type === 'done'
      ? (event.exitCode === 0 ? `镜像 ${tag} 已就绪` : `镜像构建失败（exit ${event.exitCode}）`)
      : line
    if (event.type === 'done') {
      exitCode = event.exitCode
      break
    }
  }
  if (exitCode !== 0) throw new Error(`预装镜像 ${tag} 构建失败，请查看日志后重试。`)
}

async function verifyPreinstalledImage(
  recipe: SandboxAgentRecipe,
  version: string,
  image: string,
): Promise<SandboxAgentImagePin | undefined> {
  progress.value = `校验镜像中的 ${recipe.binary}@${version}…`
  const check = await checkSandboxAgentImage({
    image,
    binary: recipe.binary,
    expectedAgentId: recipe.id,
    expectedVersion: version,
    ...(recipe.expectedAssetRevision === undefined
      ? {}
      : { expectedAssetRevision: recipe.expectedAssetRevision }),
  })
  if (!check.available) {
    throw new Error(`镜像 ${image} 中未找到 ${recipe.binary}：${check.detail ?? 'binary check failed'}`)
  }
  if (check.compatible === false && check.issues.length > 0) {
    throw new Error(`镜像 ${image} 的 Agent 身份校验失败：${check.issues.join('；')}`)
  }
  const metadata = check.metadata
  if (metadata?.imageId === undefined) return undefined
  return {
    expectedImageId: metadata.imageId,
    ...(metadata.imageDigest === undefined ? {} : { expectedImageDigest: metadata.imageDigest }),
    ...(metadata.agentId === undefined ? {} : { expectedAgentId: metadata.agentId }),
    ...(metadata.agentVersion === undefined ? {} : { expectedVersion: metadata.agentVersion }),
    ...(metadata.assetRevision === undefined ? {} : { expectedAssetRevision: metadata.assetRevision }),
    ...(metadata.agentId === undefined || metadata.agentVersion === undefined ? {} : { requireMetadata: true }),
  }
}

async function submit(): Promise<void> {
  const baseRecipe = selectedRecipe.value
  if (baseRecipe === undefined || busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  progress.value = '解析 Agent 版本…'
  logLines.value = []
  try {
    const resolution = await resolveSandboxAgentVersion(baseRecipe.id, baseRecipe.version)
    const recipe = resolution.recipe
    const version = resolution.resolved

    let modelProxy: NonNullable<SandboxSpec['modelProxy']> | undefined
    if (useModelProxy.value && selectedCredential.value !== undefined) {
      modelProxy = buildCreateModelProxySpec({
        credentials: [selectedCredential.value],
        legacyCredentialId: '',
        hostCredentials: credentials.value,
        maxRequests: 1000,
        maxTotalTokens: 0,
        maxEstimatedCostUsd: 0,
        autoConfigureAgent: true,
        ...(recipeConstraint.value === undefined ? {} : { compatibility: recipeConstraint.value }),
      })
    }
    const networkMode: 'egress' | 'model-proxy' = modelProxy === undefined ? 'egress' : 'model-proxy'
    const plan = planTeamAgentImage(recipe, version, preferences.value?.localImages ?? [], networkMode === 'model-proxy')

    let image = plan.image
    let preinstalled = plan.preinstalled
    if (plan.build !== undefined) {
      await runImageBuild(recipe.id, version, plan.build.tag, plan.build.baseImage)
      image = plan.build.tag
      preinstalled = true
    }
    let agentImage: SandboxAgentImagePin | undefined
    if (preinstalled) {
      try {
        agentImage = await verifyPreinstalledImage(recipe, version, image)
      } catch (cause) {
        // A fixed runtime-worker tag must not silently reuse an image built
        // from stale sidecar/overlay/launcher assets. Rebuild once without
        // cache when the tag belongs to the current recipe.
        const managedTag = image.startsWith(`she-agent-${recipe.id}:`)
          && recipe.expectedAssetRevision !== undefined
        if (!managedTag) throw cause
        progress.value = `本地镜像 ${image} 与当前 runtime 资产不一致，正在无缓存重建…`
        const buildBaseImage = recipe.imageBuildMode === 'runtime-worker'
          ? (recipe.imageBuildBaseImage ?? 'node:24-bookworm')
          : recipe.image
        await runImageBuild(recipe.id, version, image, buildBaseImage, true)
        agentImage = await verifyPreinstalledImage(recipe, version, image)
      }
    }

    progress.value = '创建 sandbox 并等待 Agent 健康…'
    const spec = buildTeamAgentSandboxSpec({
      groupId: props.groupId,
      sandboxName: teamAgentSandboxName(crypto.randomUUID()),
      recipe,
      image,
      preinstalled,
      networkMode,
      teamToolsPolicy: capability.value,
      ...(modelProxy === undefined ? {} : { modelProxy }),
      ...(agentImage === undefined ? {} : { agentImage }),
    })
    const makeCoordinator = capability.value === 'coordinator' && setAsCoordinator.value
    const result = await createTeamAgent(props.groupId, {
      sandbox: spec,
      ...(makeCoordinator ? { makeCoordinator: true } : {}),
      ...(displayName.value.trim() === '' ? {} : { displayName: displayName.value.trim() }),
    })
    progress.value = result.coordinatorAgentId === undefined
      ? 'Agent 已加入 Team'
      : 'Agent 已创建并设为 Coordinator'
    notice.value = result.coordinatorAgentId === undefined
      ? `${result.agent.displayName} 已创建并加入 Team。`
      : `${result.agent.displayName} 已创建并设为当前 Coordinator。`
    displayName.value = ''
    emit('created', {
      agentId: result.agent.id,
      ...(result.coordinatorAgentId === undefined ? {} : { coordinatorAgentId: result.coordinatorAgentId }),
    })
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}

onMounted(() => { void loadContext() })
</script>

<template>
  <section class="team-agent-create">
    <div class="team-agent-create-head">
      <div>
        <h3>快速创建 Sandbox Agent</h3>
        <p class="muted small-note">
          使用受控 Agent recipe 创建独立 sandbox，并直接加入当前 Team。镜像、启动命令和网络模式由 SHE 自动选择。
        </p>
      </div>
      <span class="pill pill-muted">Team 快捷方式</span>
    </div>

    <p v-if="contextError" class="error-text">{{ contextError }} <button class="secondary small" @click="loadContext">重试</button></p>
    <p v-else-if="loadingContext" class="muted">加载 Agent recipe 与 Model Access 凭据…</p>

    <template v-else>
      <div class="team-agent-form">
        <label>
          displayName（用户给 worker agent 起的名字）
          <input v-model="displayName" :disabled="busy" placeholder="例如 Researcher / 研究员 / Coder" />
          <small class="muted small-note">用于人类识别与展示，可中文、可随时在 Agents 页修改；不改变稳定 Agent ID。</small>
        </label>
        <label>
          Runtime 模板
          <select v-model="recipeId" :disabled="busy || recipes.length === 0">
            <option v-for="recipe in recipes" :key="recipe.id" :value="recipe.id">
              {{ recipe.label }} · {{ recipe.id }}@{{ recipe.version }}
            </option>
          </select>
        </label>
        <label>
          能力上限
          <select v-model="capability" :disabled="busy">
            <option value="coordinator">Team coordinator-capable（可协调全队）</option>
            <option value="worker">Team worker（只回复 Coordinator）</option>
          </select>
        </label>
        <label>
          模型 Provider Route
          <select v-model="credentialId" :disabled="busy || usableCredentials.length === 0 || selectedRecipe?.modelProxySupport.mode === 'unsupported'">
            <option value="">不使用 model-proxy（egress）</option>
            <option v-for="credential in usableCredentials" :key="credential.id" :value="credential.id">
              {{ credential.label ?? credential.id }} · {{ credential.provider }} · {{ credential.id }}
            </option>
          </select>
        </label>
      </div>

      <label v-if="showCoordinatorToggle" class="check-row team-agent-check">
        <input v-model="setAsCoordinator" type="checkbox" :disabled="busy" />
        创建成功后设为当前 Team Coordinator
      </label>

      <p v-if="selectedRecipe" class="muted small-note">
        <b>{{ selectedRecipe.label }}</b> · {{ selectedRecipe.description }}
      </p>
      <p v-if="selectedRecipe && selectedRecipe.modelProxySupport.mode === 'unsupported'" class="warn-text small-note">
        该 recipe 不支持 model-proxy，将使用 egress；Provider 凭据需要在 sandbox 内自行配置。
      </p>
      <p v-else-if="usableCredentials.length === 0" class="warn-text small-note">
        未发现可用的 Model Access Provider Route（需 Base URL 与模型列表）。当前将使用 egress；建议先到 Model Access 配置后再创建团队 Agent。
      </p>
      <p v-else-if="useModelProxy" class="muted small-note">
        模型请求将通过宿主 model-proxy 转发，Provider key 不会写入 sandbox；镜像缺失时会先构建预装镜像。
      </p>
      <p v-if="capability === 'worker'" class="muted small-note">
        Team worker Agent 不会成为 Coordinator；若 Team 尚无 Coordinator，创建后页面会提示继续创建或指定一个 Team coordinator-capable Agent。
      </p>

      <p v-if="error" class="error-text">{{ error }}</p>
      <p v-if="notice" class="success-text">{{ notice }}</p>
      <div v-if="busy || logLines.length > 0" class="team-agent-progress">
        <strong>{{ progress }}</strong>
        <pre v-if="logLines.length > 0"><code>{{ logLines.slice(-8).join('\n') }}</code></pre>
      </div>

      <div class="team-agent-actions">
        <button class="primary" :disabled="busy || selectedRecipe === undefined" @click="submit">
          {{ submitLabel }}
        </button>
        <button class="secondary" :disabled="busy" @click="loadContext">刷新模板/凭据</button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.team-agent-create { display: flex; flex-direction: column; gap: 10px; margin: 12px 0; padding: 14px; border: 1px solid #334155; border-radius: 12px; background: #0b1220; }
.team-agent-create-head { display: flex; gap: 10px; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; }
.team-agent-form { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.team-agent-form label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: #cbd5e1; }
.team-agent-form select, .team-agent-form input { width: 100%; min-width: 0; box-sizing: border-box; }
.team-agent-check { display: flex; gap: 8px; align-items: center; }
.team-agent-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.team-agent-progress { display: flex; flex-direction: column; gap: 6px; padding: 10px; border: 1px solid #334155; border-radius: 8px; background: #020617; }
.team-agent-progress pre { margin: 0; max-height: 150px; overflow: auto; white-space: pre-wrap; }
@media (max-width: 760px) { .team-agent-form { grid-template-columns: minmax(0, 1fr); } }
</style>
