// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { $portalPinnedSectionOpen } from '@/store/agent-sidebar-preferences'

import { SimplifiedPinnedSessions } from './simplified-pinned-sessions'

vi.mock('./simplified-session-list', () => ({ SimplifiedSessionList: () => <ul data-testid="pinned-rows" /> }))

type Props = ComponentProps<typeof SimplifiedPinnedSessions>

const SIDEBAR_CSS = readFileSync(resolve(process.cwd(), 'src/app/chat/sidebar/portal/portal-sidebar.css'), 'utf8')
const COMPACT_KEY = 'hermes.desktop.portalSidebar.compact.global.v1'
const HEIGHT_KEY = 'hermes.desktop.portalSidebar.pinnedHeight.global.v1'

/** Pinned inside the sidebar column the compaction is written onto. */
const renderPinned = () => {
  const view = render(
    <div className="portal-sidebar-content">
      <div className="portal-sidebar-sections">
        <SimplifiedPinnedSessions {...({ sessions: [] } as unknown as Props)} />
      </div>
    </div>
  )

  return view.container.querySelector('.portal-sidebar-content') as HTMLElement
}

const strip = () => screen.getByTestId('portal-sidebar-compact')
const sash = () => screen.getByTestId('portal-pinned-resize')

describe('compaction strip under the Pinned caption', () => {
  beforeEach(() => {
    $portalPinnedSectionOpen.set(true)
  })

  afterEach(() => {
    // The atom outlives the DOM: a double-click on the strip returns it to the stock sidebar.
    const leftover = screen.queryByTestId('portal-sidebar-compact')

    if (leftover) {
      fireEvent.doubleClick(leftover)
    }

    cleanup()
    $portalPinnedSectionOpen.set(true)
    localStorage.clear()
  })

  it('sits between the Pinned caption and the first pinned row, apart from the Agents divider', () => {
    renderPinned()

    expect(strip().getAttribute('role')).toBe('separator')
    expect(strip().previousElementSibling?.getAttribute('data-slot')).toBe('sidebar-section-label')
    expect(strip().compareDocumentPosition(screen.getByTestId('pinned-rows')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(strip()).not.toBe(sash())
  })

  it('packs the column on ArrowUp, persists it and resets on double-click', () => {
    const content = renderPinned()

    fireEvent.keyDown(strip(), { key: 'ArrowUp' })
    expect(content.hasAttribute('data-sidebar-compact')).toBe(true)
    expect(Number(content.style.getPropertyValue('--sidebar-compact'))).toBeGreaterThan(0)
    expect(Number(localStorage.getItem(COMPACT_KEY))).toBeGreaterThan(0)

    fireEvent.doubleClick(strip())
    expect(content.hasAttribute('data-sidebar-compact')).toBe(false)
    expect(content.style.getPropertyValue('--sidebar-compact')).toBe('')
  })

  it('never changes Pinned’s height, and the Agents divider never compacts', () => {
    const content = renderPinned()
    const section = screen.getByRole('region', { name: 'Pinned' })
    section.getBoundingClientRect = () => ({ height: 200, top: 0 } as DOMRect)

    fireEvent.keyDown(strip(), { key: 'ArrowUp' })
    expect(localStorage.getItem(HEIGHT_KEY)).toBeNull()
    expect(section.style.maxHeight).toBe('')

    fireEvent.doubleClick(strip())
    fireEvent.keyDown(sash(), { key: 'ArrowDown' })
    expect(content.hasAttribute('data-sidebar-compact')).toBe(false)
  })

  it('packs only the chrome above Pinned: section captions and rows keep their size', () => {
    const rules = SIDEBAR_CSS.split('}').filter(rule => rule.includes('[data-sidebar-compact]'))

    expect(rules.length).toBeGreaterThan(0)

    for (const rule of rules) {
      const selector = rule.slice(0, rule.lastIndexOf('{'))
      expect(selector).not.toMatch(/pinned-section|agent-section|portal-section-header|portal-session/)
    }
  })

  it('stays under the caption while Pinned is collapsed', () => {
    $portalPinnedSectionOpen.set(false)
    renderPinned()

    expect(strip().previousElementSibling?.getAttribute('data-slot')).toBe('sidebar-section-label')
  })
})
