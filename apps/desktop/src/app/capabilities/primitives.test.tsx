import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DetailHeader } from './primitives'

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: {} }) }))
vi.mock('@/lib/keybinds/use-keybind-hint', () => ({ useKeybindHint: () => null }))
vi.mock('../master-detail', () => ({ ListStripButton: () => null }))
vi.mock('../overlays/panel', () => ({ PanelEmpty: () => null }))

// jsdom has no layout: these dimensions stand in for real clipping.
let width = 120
const targets = new Set<Element>()
let deliver: ResizeObserverCallback | undefined

class MeasuredObserver {
  constructor(callback: ResizeObserverCallback) {
    deliver = callback
  }
  observe(element: Element) {
    targets.add(element)
  }
  unobserve(element: Element) {
    targets.delete(element)
  }
  disconnect() {
    targets.clear()
  }
}

function resize() {
  act(() => deliver?.([...targets].map(target => ({ target })) as ResizeObserverEntry[], {} as ResizeObserver))
}

beforeEach(() => {
  width = 120
  vi.stubGlobal('ResizeObserver', MeasuredObserver)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return (this.textContent?.length ?? 0) * 12
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('DetailHeader title disclosure', () => {
  it('adds a focusable tooltip trigger only while the title is clipped', () => {
    const title = 'Long toolset title with a readable ending'
    render(<DetailHeader description="Description" title={title} />)
    const heading = screen.getByRole('heading', { level: 3, name: title })
    resize()
    expect(heading.querySelector('[tabindex="0"][data-slot="tooltip-trigger"]')).not.toBeNull()

    width = 900
    resize()
    expect(heading.querySelector('[tabindex]')).toBeNull()
    expect(heading.querySelector('[data-slot="tooltip-trigger"]')).toBeNull()
  })
})
