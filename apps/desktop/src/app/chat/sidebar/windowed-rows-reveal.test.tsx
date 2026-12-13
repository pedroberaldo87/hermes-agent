// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { WindowedRows } from './windowed-rows'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('paints a long list mounted before its content-sized scroller becomes visible without a user toggle', () => {
  // In the Portal the scroller has a maximum height, not a fixed height. A hidden parent initially
  // produces zero-sized observations. When shown, the scroller can grow only if it has content.
  let shown = false
  const callbacks = new Set<ResizeObserverCallback>()
  const scroller = document.createElement('div')
  scroller.style.overflowY = 'auto'
  const host = scroller.appendChild(document.createElement('div'))
  document.body.appendChild(scroller)
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(el: Element) { if (el === scroller) {callbacks.add(this.callback)} }
    unobserve() { callbacks.delete(this.callback) }
    disconnect() { callbacks.delete(this.callback) }
  })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(240)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    if (!shown) {return 0}
    if (this !== scroller) {return 36}
    const list = host.querySelector<HTMLElement>('[data-slot="windowed-rows"]')!
    const rows = list.querySelectorAll('[data-index]').length
    return Math.min(250, rows * 36 + (parseFloat(list.style.paddingBottom) || 0) + (parseFloat(list.style.paddingTop) || 0))
  })
  try {
    const keys = Array.from({ length: 69 }, (_, i) => `chat-${i}`)
    render(<WindowedRows keys={keys} renderRow={i => <button>{keys[i]}</button>} />, { container: host })
    expect(callbacks.size).toBeGreaterThan(0)
    shown = true
    const height = scroller.offsetHeight
    if (height > 0) {
      act(() => {
        for (const notify of [...callbacks]) {
          notify([{ target: scroller, borderBoxSize: [{ inlineSize: 240, blockSize: height }] } as unknown as ResizeObserverEntry], {} as ResizeObserver)
        }
      })
    }
    expect(host.querySelector('button')?.textContent).toBe('chat-0')
    expect(host.querySelectorAll('button').length).toBeLessThan(keys.length)
    expect(scroller.scrollTop).toBe(0)
  } finally {
    scroller.remove()
  }
})
