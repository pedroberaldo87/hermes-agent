// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'

import { projectTreeRowHeight, projectTreeViewportSize } from './tree'

describe('projectTreeRowHeight', () => {
  it('tightens the redesign rows under Compact spacing and leaves the classic pitch alone', () => {
    expect(projectTreeRowHeight(true, 'compact')).toBeLessThan(projectTreeRowHeight(true, 'comfortable'))
    expect(projectTreeRowHeight(false, 'compact')).toBe(projectTreeRowHeight(false, 'comfortable'))
  })
})

describe('projectTreeViewportSize', () => {
  it('uses ResizeObserver contentRect without forcing another layout read', () => {
    const element = document.createElement('div')
    const getBoundingClientRect = vi.spyOn(element, 'getBoundingClientRect')
    const contentRect = { height: 480, width: 320 } as DOMRectReadOnly

    expect(
      projectTreeViewportSize([{ contentRect, target: element } as unknown as ResizeObserverEntry], element)
    ).toEqual({
      height: 480,
      width: 320
    })
    expect(getBoundingClientRect).not.toHaveBeenCalled()
  })

  it('measures the live box when the delivered one is 0x0', () => {
    const element = document.createElement('div')
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({ height: 600, width: 300 } as DOMRect)
    const contentRect = { height: 0, width: 0 } as DOMRectReadOnly

    expect(
      projectTreeViewportSize([{ contentRect, target: element } as unknown as ResizeObserverEntry], element)
    ).toEqual({ height: 600, width: 300 })
  })
})
