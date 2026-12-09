import { useStore } from '@nanostores/react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { useCallback, useLayoutEffect, useRef } from 'react'

import { $portalSidebarCompact, clampSidebarCompact } from '@/store/agent-sidebar-preferences'

const KEY_STEP = 0.125
const FALLBACK_TRAVEL_PX = 112
const MIN_TRAVEL_PX = 8

function sidebarContent(handle: HTMLElement | null): HTMLElement | null {
  return handle?.closest<HTMLElement>('.portal-sidebar-content') ?? null
}

/** Writes the compaction onto the sidebar column: the attribute gates the CSS, the variable scales it. */
function paint(content: HTMLElement | null, compact: number) {
  if (!content) {
    return
  }

  if (compact > 0) {
    content.setAttribute('data-sidebar-compact', '')
    content.style.setProperty('--sidebar-compact', String(compact))
  } else {
    content.removeAttribute('data-sidebar-compact')
    content.style.removeProperty('--sidebar-compact')
  }
}

/** How far the handle travels between no compaction and full compaction, measured on screen, so
 *  the strip stays under the pointer while everything above it shrinks. */
function measureTravel(handle: HTMLElement, content: HTMLElement | null, current: number) {
  paint(content, 1)
  const packed = handle.getBoundingClientRect().top
  paint(content, 0)
  const loose = handle.getBoundingClientRect().top
  paint(content, current)
  const travel = loose - packed

  return { loose, travel: travel >= MIN_TRAVEL_PX ? travel : FALLBACK_TRAVEL_PX }
}

/** The strip right under Pinned's caption. Dragging it up packs everything above it (the sidebar
 *  head, New chat, search, filters and Pinned's own caption) with smaller type and spacing; down
 *  loosens it again, arrows nudge, double-click restores the stock sidebar. It never changes
 *  Pinned's height: that is the Agents divider's job. */
export function PinnedCompactHandle({ label }: { label: string }) {
  const compact = useStore($portalSidebarCompact)
  const ref = useRef<HTMLDivElement | null>(null)

  useLayoutEffect(() => {
    const content = sidebarContent(ref.current)
    paint(content, compact)

    return () => paint(content, 0)
  }, [compact])

  const start = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return
    }

    event.preventDefault()

    const handle = event.currentTarget
    const pointerId = event.pointerId
    const content = sidebarContent(handle)
    const startCompact = $portalSidebarCompact.get()
    const startTop = handle.getBoundingClientRect().top
    const { loose, travel } = measureTravel(handle, content, startCompact)
    const startY = event.clientY
    const previousCursor = document.body.style.cursor
    const previousUserSelect = document.body.style.userSelect

    handle.setPointerCapture?.(pointerId)
    document.body.style.cursor = 'row-resize'
    document.body.style.userSelect = 'none'

    const move = (moveEvent: PointerEvent) => {
      const target = startTop + moveEvent.clientY - startY
      $portalSidebarCompact.set(clampSidebarCompact((loose - target) / travel))
    }

    const finish = () => {
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', finish, true)
      window.removeEventListener('pointercancel', finish, true)
      document.body.style.cursor = previousCursor
      document.body.style.userSelect = previousUserSelect
      handle.releasePointerCapture?.(pointerId)
    }

    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', finish, true)
    window.addEventListener('pointercancel', finish, true)
  }, [])

  const nudge = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    const delta = event.key === 'ArrowUp' ? KEY_STEP : event.key === 'ArrowDown' ? -KEY_STEP : 0

    if (!delta) {
      return
    }

    event.preventDefault()
    event.stopPropagation()
    $portalSidebarCompact.set(clampSidebarCompact($portalSidebarCompact.get() + delta))
  }, [])

  return (
    <div
      aria-label={label}
      aria-orientation="horizontal"
      aria-valuemax={1}
      aria-valuemin={0}
      aria-valuenow={compact}
      className="portal-pinned-compact"
      data-testid="portal-sidebar-compact"
      onDoubleClick={() => $portalSidebarCompact.set(0)}
      onKeyDown={nudge}
      onPointerDown={start}
      ref={ref}
      role="separator"
      tabIndex={0}
      title={label}
    />
  )
}
