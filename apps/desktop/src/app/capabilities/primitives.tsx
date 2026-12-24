import { type ReactNode, useCallback, useRef, useState } from 'react'

import { Tip } from '@/components/ui/tooltip'
import { useResizeObserver } from '@/hooks/use-resize-observer'
import { useI18n } from '@/i18n'

import { ListStripButton } from '../master-detail'
import { PanelEmpty } from '../overlays/panel'

// The chrome the Skills and Tools tabs share: one inspector header, one empty
// state and one sort control, so switching between them never jumps.

// Shared inspector header — mirrors Messaging's PlatformDetail so Skills and
// Tools share one title/description block and tab switches don't jump.
export function DetailHeader({
  description,
  pills,
  title
}: {
  description: ReactNode
  pills?: ReactNode
  title: string
}) {
  const headingRef = useRef<HTMLHeadingElement>(null)
  const titleRef = useRef<HTMLSpanElement>(null)
  const [overflowing, setOverflowing] = useState(false)

  const measureOverflow = useCallback(() => {
    const element = titleRef.current

    setOverflowing(Boolean(title && element && element.scrollWidth - element.clientWidth > 1))
  }, [title])

  // Observe the stable heading: Tip remounts its child when the label toggles.
  // A title change re-subscribes, so equal-width replacement text is measured too.
  useResizeObserver(measureOverflow, headingRef)

  return (
    <header>
      <div className="flex min-h-6 flex-wrap items-center gap-2">
        <h3 className="min-w-0 max-w-full text-[0.9375rem] font-semibold tracking-tight" ref={headingRef}>
          <Tip label={overflowing ? title : undefined}>
            <span
              className="block truncate rounded-xs focus-visible:bg-(--chrome-action-hover)"
              ref={titleRef}
              tabIndex={overflowing ? 0 : undefined}
            >
              {title}
            </span>
          </Tip>
        </h3>
        {pills}
      </div>
      <p className="mt-1 text-[length:var(--conversation-caption-font-size)] leading-(--conversation-caption-line-height) text-(--ui-text-tertiary)">
        {description}
      </p>
    </header>
  )
}

// Full-bleed empty state, matching the MCP tab (spans both columns, not a
// cramped note in the left rail). Query-aware, and says "tools" not the
// internal "toolsets".
export function CapabilityEmpty({ noun, query }: { noun: string; query: string }) {
  const { t } = useI18n()
  const q = query.trim()

  return (
    <div className="flex h-full min-h-0 flex-1">
      <PanelEmpty
        description={q ? t.skills.emptyNothingMatches(q) : t.skills.emptyNoneAvailable(noun)}
        icon="search"
        title={t.skills.emptyNoneFound(noun)}
      />
    </div>
  )
}

/** Most-used / least-used flip for a list strip. */
export function SortButton({ desc, onFlip }: { desc: boolean; onFlip: () => void }) {
  const { t } = useI18n()

  return (
    <ListStripButton onClick={onFlip}>{desc ? t.skills.sortMostUsedDesc : t.skills.sortLeastUsedAsc}</ListStripButton>
  )
}
