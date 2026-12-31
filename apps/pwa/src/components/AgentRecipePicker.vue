<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { SandboxAgentRecipe } from '../api/broker'
import { agentRecipeDisplayName, splitAgentRecipes } from '../agent-recipe-picker'

const props = withDefaults(defineProps<{
  readonly modelValue: string
  readonly recipes: readonly SandboxAgentRecipe[]
  readonly allowSystem?: boolean
  readonly systemLabel?: string
}>(), {
  allowSystem: false,
  systemLabel: '系统镜像（不预装 Agent）',
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
  change: [value: string]
}>()

const open = ref(false)
const shell = ref<HTMLElement | null>(null)
const groups = computed(() => splitAgentRecipes(props.recipes))
const selectedSecondary = computed(() =>
  groups.value.secondary.find(recipe => recipe.id === props.modelValue))
const selectedPrimary = computed(() =>
  groups.value.primary.find(option => option.recipe.id === props.modelValue))
const selectedLabel = computed(() => {
  if (props.modelValue === '') return props.allowSystem ? props.systemLabel : ''
  if (selectedPrimary.value !== undefined) return selectedPrimary.value.displayName
  if (selectedSecondary.value !== undefined) return agentRecipeDisplayName(selectedSecondary.value)
  return props.modelValue
})

function select(id: string): void {
  open.value = false
  if (props.modelValue === id) return
  emit('update:modelValue', id)
  emit('change', id)
}

function onDocumentPointerDown(event: PointerEvent): void {
  if (!open.value) return
  if (shell.value?.contains(event.target as Node) === true) return
  open.value = false
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') open.value = false
}

watch(() => props.recipes, recipes => {
  if (open.value && !recipes.some(recipe => recipe.id === props.modelValue)) open.value = false
})

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown)
  document.addEventListener('keydown', onDocumentKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  document.removeEventListener('keydown', onDocumentKeydown)
})
</script>

<template>
  <div class="agent-recipe-picker">
    <div class="agent-recipe-primary" role="group" aria-label="常用 Agent 镜像">
      <button
        v-for="option in groups.primary"
        :key="option.recipe.id"
        type="button"
        class="agent-recipe-option"
        :class="{ selected: modelValue === option.recipe.id }"
        :aria-pressed="modelValue === option.recipe.id"
        :title="`${option.recipe.label} · ${option.recipe.packageName}@${option.recipe.version}`"
        @click="select(option.recipe.id)"
      >
        <strong>{{ option.displayName }}</strong>
        <span>{{ option.hint }}</span>
      </button>
    </div>

    <div class="agent-recipe-secondary-row">
      <button
        v-if="allowSystem"
        type="button"
        class="agent-recipe-system"
        :class="{ selected: modelValue === '' }"
        :aria-pressed="modelValue === ''"
        @click="select('')"
      >
        {{ systemLabel }}
      </button>

      <div v-if="groups.secondary.length > 0" ref="shell" class="agent-recipe-more">
        <button
          type="button"
          class="secondary agent-recipe-more-trigger"
          :aria-expanded="open"
          aria-haspopup="listbox"
          @click="open = !open"
        >
          更多 Agent 镜像（{{ groups.secondary.length }}）
          <span v-if="selectedSecondary !== undefined && modelValue !== ''"> · 已选 {{ selectedLabel }}</span>
          <span aria-hidden="true"> ▾</span>
        </button>
        <div v-if="open" class="agent-recipe-more-menu" role="listbox" aria-label="更多 Agent 镜像">
          <button
            v-for="recipe in groups.secondary"
            :key="recipe.id"
            type="button"
            class="agent-recipe-secondary-option"
            :class="{ selected: modelValue === recipe.id }"
            role="option"
            :aria-selected="modelValue === recipe.id"
            @click="select(recipe.id)"
          >
            <strong>{{ agentRecipeDisplayName(recipe) }}</strong>
            <small>{{ recipe.id }} · {{ recipe.packageName }}@{{ recipe.version }}</small>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.agent-recipe-picker { display: grid; gap: 10px; min-width: 0; }
.agent-recipe-primary { display: flex; flex-wrap: wrap; gap: 8px; }
.agent-recipe-option {
  display: grid;
  gap: 2px;
  min-width: 142px;
  padding: 9px 12px;
  text-align: left;
  border: 1px solid #334155;
  border-radius: 10px;
  background: #0f172a;
  color: #e2e8f0;
  cursor: pointer;
}
.agent-recipe-option strong { font-size: 13px; }
.agent-recipe-option span { color: #94a3b8; font-size: 11px; line-height: 1.35; }
.agent-recipe-option:hover { border-color: #64748b; }
.agent-recipe-option.selected { border-color: #38bdf8; background: #082f49; box-shadow: 0 0 0 1px #38bdf8 inset; }
.agent-recipe-secondary-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.agent-recipe-system {
  padding: 7px 11px;
  border: 1px solid #334155;
  border-radius: 9px;
  background: #0f172a;
  color: #cbd5e1;
  font-size: 12px;
  cursor: pointer;
}
.agent-recipe-system.selected { border-color: #38bdf8; background: #082f49; color: #e0f2fe; }
.agent-recipe-more { position: relative; min-width: 220px; max-width: 560px; }
.agent-recipe-more-trigger { font-size: 12px; }
.agent-recipe-more-menu {
  position: absolute;
  z-index: 30;
  top: calc(100% + 6px);
  left: 0;
  width: min(560px, calc(100vw - 48px));
  max-height: 220px;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: grid;
  gap: 2px;
  padding: 6px;
  border: 1px solid #475569;
  border-radius: 11px;
  background: #020617;
  box-shadow: 0 16px 40px rgba(2, 6, 23, 0.72);
}
.agent-recipe-secondary-option {
  display: grid;
  gap: 2px;
  width: 100%;
  padding: 8px 10px;
  text-align: left;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: #e2e8f0;
  cursor: pointer;
}
.agent-recipe-secondary-option strong { font-size: 13px; }
.agent-recipe-secondary-option small { color: #94a3b8; font-size: 11px; overflow-wrap: anywhere; }
.agent-recipe-secondary-option:hover { background: #1e293b; }
.agent-recipe-secondary-option.selected { background: #082f49; color: #e0f2fe; }
</style>
