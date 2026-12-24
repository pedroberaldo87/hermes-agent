import './status-stack.css'

import { type MouseEvent, type ReactNode, useRef, useState } from 'react'

import { DisclosureCaret } from '@/components/ui/disclosure-caret'

/** Pointer travel (px) that counts as aiming again after a group expands. */
const REAIM_DISTANCE_PX = 4

interface StatusSectionProps {
  /** Optional right-aligned actions (text links / micro buttons). Pass
   *  `Button` with `size="micro"` + `variant="text"` or `"link"`. */
  accessory?: ReactNode
  children: ReactNode
  /** Optional inline status next to the label (running spinner, etc). */
  collapsedIndicator?: ReactNode
  defaultCollapsed?: boolean
  /** Compact live content stays visible while the full roster is collapsed. */
  preview?: ReactNode
  /** Optional glyph between the caret and the label (e.g. a `Codicon`). */
  icon?: ReactNode
  label: ReactNode
}

/**
 * One collapsible group inside the composer status stack. Pure chrome — header
 * (caret + label) + body — styled to match the queue exactly so every status
 * (queue, subagents, background) reads as one piece. The stack supplies the
 * outer card and the dividers between groups; this owns only its own collapse.
 */
export function StatusSection({
  accessory,
  children,
  collapsedIndicator,
  defaultCollapsed = true,
  icon,
  label,
  preview
}: StatusSectionProps) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed)
  // Where the pointer expanded the group. The stack grows upward, so revealed
  // row controls (including Stop) land under a pointer that has not moved.
  const expandedAt = useRef<{ x: number; y: number } | null>(null)

  const atExpandPoint = ({ clientX, clientY }: MouseEvent) =>
    expandedAt.current !== null &&
    Math.hypot(clientX - expandedAt.current.x, clientY - expandedAt.current.y) <= REAIM_DISTANCE_PX

  return (
    <div
      data-slot="status-section"
      onMouseMove={event => {
        if (!atExpandPoint(event)) {
          expandedAt.current = null
        }
      }}
    >
      <div className="status-section-header flex items-center gap-1 pr-1">
        <button
          aria-expanded={!collapsed}
          className="status-section-trigger flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1 text-left text-xs font-normal text-muted-foreground/92 transition-colors hover:text-foreground/90"
          onClick={event => {
            // Keyboard activation (detail 0) has no pointer to protect.
            expandedAt.current = collapsed && event.detail > 0 ? { x: event.clientX, y: event.clientY } : null
            setCollapsed(open => !open)
          }}
          type="button"
        >
          <DisclosureCaret className="shrink-0" open={!collapsed} size="1em" />
          {icon && <span className="status-section-icon flex shrink-0 items-center">{icon}</span>}
          <span className="min-w-0 truncate">{label}</span>
          {collapsedIndicator && <span className="flex shrink-0 items-center">{collapsedIndicator}</span>}
        </button>
        {accessory && <div className="flex shrink-0 items-center gap-1">{accessory}</div>}
      </div>
      {(!collapsed || preview) && (
        <div
          className="status-section-body"
          onClickCapture={event => {
            if (event.detail > 0 && atExpandPoint(event)) {
              event.preventDefault()
              event.stopPropagation()
            }
          }}
        >
          {collapsed ? preview : children}
        </div>
      )}
    </div>
  )
}
