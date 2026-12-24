import { describe, expect, it } from 'vitest'
import { computeVirtualWindow } from '../src/virtual-window.js'

describe('computeVirtualWindow', () => {
  it('renders only the visible slice plus overscan', () => {
    const window = computeVirtualWindow({
      itemCount: 1_000,
      itemHeight: 100,
      scrollTop: 2_500,
      viewportHeight: 400,
      overscan: 2,
    })
    expect(window).toEqual({
      startIndex: 23,
      endIndex: 31,
      offsetY: 2_300,
      totalHeight: 100_000,
      visibleCount: 8,
    })
  })

  it('clamps negative/overflow scroll and empty item sets', () => {
    expect(computeVirtualWindow({
      itemCount: 5,
      itemHeight: 80,
      scrollTop: -100,
      viewportHeight: 200,
      overscan: 1,
    })).toMatchObject({ startIndex: 0, endIndex: 4, offsetY: 0, totalHeight: 400 })
    expect(computeVirtualWindow({
      itemCount: 5,
      itemHeight: 80,
      scrollTop: 10_000,
      viewportHeight: 200,
      overscan: 1,
    })).toMatchObject({ startIndex: 1, endIndex: 5, offsetY: 80, totalHeight: 400 })
    expect(computeVirtualWindow({
      itemCount: 0,
      itemHeight: 80,
      scrollTop: 100,
      viewportHeight: 200,
    })).toEqual({ startIndex: 0, endIndex: 0, offsetY: 0, totalHeight: 0, visibleCount: 0 })
  })

  it('includes a partially visible trailing row when scroll is unaligned', () => {
    expect(computeVirtualWindow({
      itemCount: 10,
      itemHeight: 100,
      scrollTop: 50,
      viewportHeight: 400,
      overscan: 0,
    })).toEqual({
      startIndex: 0,
      endIndex: 5,
      offsetY: 0,
      totalHeight: 1_000,
      visibleCount: 5,
    })
    expect(computeVirtualWindow({
      itemCount: 10,
      itemHeight: 100,
      scrollTop: 399,
      viewportHeight: 400,
      overscan: 0,
    })).toMatchObject({ startIndex: 3, endIndex: 8, visibleCount: 5 })
  })

  it('never returns a partial or overlong slice', () => {
    for (let scrollTop = 0; scrollTop <= 1_000; scrollTop += 37) {
      const window = computeVirtualWindow({
        itemCount: 12,
        itemHeight: 64,
        scrollTop,
        viewportHeight: 200,
        overscan: 3,
      })
      expect(window.startIndex).toBeGreaterThanOrEqual(0)
      expect(window.endIndex).toBeLessThanOrEqual(12)
      expect(window.endIndex).toBeGreaterThanOrEqual(window.startIndex)
      expect(window.visibleCount).toBe(window.endIndex - window.startIndex)
    }
  })
})
