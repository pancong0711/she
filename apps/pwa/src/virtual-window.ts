/** Pure windowing math shared by the PWA virtual list component. */

export interface VirtualWindowInput {
  readonly itemCount: number
  readonly itemHeight: number
  readonly scrollTop: number
  readonly viewportHeight: number
  readonly overscan?: number
}

export interface VirtualWindow {
  /** Inclusive first rendered index. */
  readonly startIndex: number
  /** Exclusive last rendered index. */
  readonly endIndex: number
  readonly offsetY: number
  readonly totalHeight: number
  readonly visibleCount: number
}

export function computeVirtualWindow(input: VirtualWindowInput): VirtualWindow {
  const itemHeight = Number.isFinite(input.itemHeight) && input.itemHeight > 0 ? input.itemHeight : 1
  const itemCount = Number.isFinite(input.itemCount) ? Math.max(0, Math.trunc(input.itemCount)) : 0
  const viewportHeight = Number.isFinite(input.viewportHeight) && input.viewportHeight > 0
    ? input.viewportHeight
    : 1
  const overscan = Number.isFinite(input.overscan) && (input.overscan ?? 0) > 0
    ? Math.trunc(input.overscan as number)
    : 0
  const totalHeight = itemCount * itemHeight
  const maxScroll = Math.max(0, totalHeight - viewportHeight)
  const scrollTop = Number.isFinite(input.scrollTop)
    ? Math.min(Math.max(0, input.scrollTop), maxScroll)
    : 0
  const firstVisible = Math.floor(scrollTop / itemHeight)
  const visibleCount = Math.ceil(viewportHeight / itemHeight)
  const startIndex = Math.min(itemCount, Math.max(0, firstVisible - overscan))
  const endIndex = Math.min(itemCount, firstVisible + visibleCount + overscan)
  return {
    startIndex,
    endIndex,
    offsetY: startIndex * itemHeight,
    totalHeight,
    visibleCount: Math.max(0, endIndex - startIndex),
  }
}
