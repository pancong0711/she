<script setup lang="ts" generic="T">
import { computed, ref, watch } from 'vue'
import { computeVirtualWindow } from '../virtual-window'

const props = withDefaults(defineProps<{
  readonly items: readonly T[]
  readonly itemHeight: number
  readonly height?: number
  readonly overscan?: number
  readonly itemKey?: (item: T, index: number) => string | number
  /** Changing this value scrolls the viewport back to the top. */
  readonly resetKey?: string | number
  readonly ariaLabel?: string
}>(), {
  height: 420,
  overscan: 4,
  ariaLabel: '虚拟列表',
})

const viewport = ref<HTMLElement | null>(null)
const scrollTop = ref(0)
const windowState = computed(() => computeVirtualWindow({
  itemCount: props.items.length,
  itemHeight: props.itemHeight,
  scrollTop: scrollTop.value,
  viewportHeight: props.height,
  overscan: props.overscan,
}))
const visible = computed(() => props.items
  .slice(windowState.value.startIndex, windowState.value.endIndex)
  .map((item, offset) => ({
    item,
    index: windowState.value.startIndex + offset,
  })))

function rowKey(entry: { readonly item: T; readonly index: number }): string | number {
  return props.itemKey?.(entry.item, entry.index) ?? entry.index
}

function onScroll(event: Event): void {
  scrollTop.value = (event.target as HTMLElement).scrollTop
}

function scrollToTop(): void {
  scrollTop.value = 0
  if (viewport.value !== null) viewport.value.scrollTop = 0
}

function clampScrollPosition(): void {
  if (viewport.value === null) return
  const maxScroll = Math.max(0, props.items.length * props.itemHeight - props.height)
  if (viewport.value.scrollTop > maxScroll) viewport.value.scrollTop = maxScroll
  scrollTop.value = Math.min(viewport.value.scrollTop, maxScroll)
}

watch(() => props.resetKey, scrollToTop)
watch(() => [props.height, props.itemHeight, props.items.length], clampScrollPosition)

defineExpose({ scrollToTop })
</script>

<template>
  <div
    ref="viewport"
    class="virtual-list"
    :style="{ height: `${height}px` }"
    role="list"
    :aria-label="ariaLabel"
    @scroll.passive="onScroll"
  >
    <div class="virtual-list-spacer" :style="{ height: `${windowState.totalHeight}px` }">
      <div class="virtual-list-window" :style="{ transform: `translateY(${windowState.offsetY}px)` }">
        <div
          v-for="entry in visible"
          :key="rowKey(entry)"
          class="virtual-list-row"
          :style="{ height: `${itemHeight}px` }"
          role="listitem"
        >
          <slot :item="entry.item" :index="entry.index" />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.virtual-list {
  position: relative;
  overflow: auto;
  overscroll-behavior: contain;
  border: 1px solid var(--border, #334155);
  border-radius: 10px;
  background: var(--surface, #0f172a);
}
.virtual-list-spacer { position: relative; width: 100%; }
.virtual-list-window { position: absolute; top: 0; left: 0; right: 0; will-change: transform; }
.virtual-list-row { box-sizing: border-box; overflow: hidden; min-width: 0; }
</style>
