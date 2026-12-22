import { useStore } from '@nanostores/react'
import { type ComponentProps, type DragEvent, type ReactNode, useRef, useState } from 'react'

import { cn } from '@/lib/utils'
import { $lastRoster } from '@/plugins/hermes-bots/data'
import { useBots } from '@/plugins/hermes-bots/i18n'
import {
  $botSections,
  $draggingSection,
  moveBotSection,
  pinBotSection,
  renameBotSection,
  reorderBotSection,
  sameSectionGroup,
  sectionMoveBounds
} from '@/plugins/hermes-bots/user-sections'
import { removeBotSectionWithUndo, SectionNameDialog, UserSectionMenu } from '@/plugins/hermes-bots/user-sections-ui'

import { agentSectionRoster } from './agent-sections'
import { type SimplifiedAgent, useSimplifiedOwner } from './use-simplified-agents'

/** A private type, so a heading in flight is never taken for an agent, machine or chat drag. */
const SECTION_DRAG_TYPE = 'application/x-hermes-bot-section'

/** A drag that ends this close to its press is the click that folds the section. */
const CLICK_SLOP = 4

const DROP_EDGE = [
  'data-[drop-edge=before]:shadow-[0_-2px_0_0_var(--color-sidebar-ring)]',
  'data-[drop-edge=after]:shadow-[0_2px_0_0_var(--color-sidebar-ring)]'
].join(' ')

type SectionHandleProps = Pick<ComponentProps<'div'>, 'draggable' | 'onDragEnd' | 'onDragStart' | 'onPointerDownCapture'>

interface DraggableSectionProps extends Omit<ComponentProps<'div'>, 'children' | 'id' | 'onToggle'> {
  /** null for Unassigned: it neither drags nor takes a drop. */
  id: null | string
  /** The heading's click, for a press the browser turned into a drag that went nowhere. */
  onToggle?: () => void
  /** Draws the block; `handle` goes on the heading, the only part that starts the drag. */
  children: (handle: SectionHandleProps) => ReactNode
}

/** A redesigned list's section block: dragged by its heading, dropped onto another section of the
 *  same pinned group, with a line on the edge it will land on. */
export function DraggableSection({
  children,
  className,
  id,
  onDragLeave,
  onDragOver,
  onDrop,
  onToggle,
  ...props
}: DraggableSectionProps) {
  const [edge, setEdge] = useState<'after' | 'before' | null>(null)
  const press = useRef<null | { target: Element; x: number; y: number }>(null)

  const sectionDrag = (event: DragEvent) => event.dataTransfer.types.includes(SECTION_DRAG_TYPE)

  /** The dragged section, when this block can take it. */
  const incoming = () => {
    const from = $draggingSection.get()

    return id && from && from !== id && sameSectionGroup($botSections.get(), from, id) ? from : null
  }

  const handle: SectionHandleProps = id
    ? {
        draggable: true,
        onDragEnd: event => {
          const origin = press.current
          press.current = null
          $draggingSection.set(null)

          if (origin && Math.hypot(event.clientX - origin.x, event.clientY - origin.y) <= CLICK_SLOP) {
            onToggle?.()
          }
        },
        onDragStart: event => {
          // The ⋯ button opens the menu; it is not a handle.
          if (press.current?.target.closest('[aria-haspopup]')) {
            event.preventDefault()

            return
          }

          event.stopPropagation()
          event.dataTransfer.effectAllowed = 'move'
          event.dataTransfer.setData(SECTION_DRAG_TYPE, id)
          $draggingSection.set(id)
        },
        onPointerDownCapture: event => {
          press.current = { target: event.target as Element, x: event.clientX, y: event.clientY }
        }
      }
    : {}

  return (
    <div
      {...props}
      className={cn(DROP_EDGE, className)}
      data-drop-edge={edge ?? undefined}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setEdge(null)
        }

        onDragLeave?.(event)
      }}
      onDragOver={event => {
        if (!sectionDrag(event)) {
          onDragOver?.(event)

          return
        }

        const from = incoming()

        if (!from) {
          return
        }

        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = 'move'
        const order = $botSections.get().map(section => section.id)
        setEdge(order.indexOf(from) < order.indexOf(id!) ? 'after' : 'before')
      }}
      onDrop={event => {
        setEdge(null)

        if (!sectionDrag(event)) {
          onDrop?.(event)

          return
        }

        const from = incoming()

        if (from) {
          event.preventDefault()
          event.stopPropagation()
          reorderBotSection(from, id!)
        }

        $draggingSection.set(null)
      }}
    >
      {children(handle)}
    </div>
  )
}

interface AgentSectionMenuProps {
  /** Every agent the list holds, not only this section's or this machine's: a delete or rename
   *  reaches each member wherever it is listed. */
  agents: readonly SimplifiedAgent[]
  children: (action: ReactNode) => ReactNode
  /** null for Unassigned, which has no record and therefore no menu. */
  id: null | string
  name: string
}

/** A redesigned agent list's section heading with the classic Bots pane's options: Pin, Move up,
 *  Move down, Rename and Delete (no confirm, the toast's Undo puts the section and its members back). Same
 *  actions, same strings, same store as the classic pane; nothing of its own outlives the dialog. */
export function AgentSectionMenu({ agents, children, id, name }: AgentSectionMenuProps) {
  const b = useBots()
  const sections = useStore($botSections)
  const roster = useStore($lastRoster)
  const owner = useSimplifiedOwner()
  const [renaming, setRenaming] = useState(false)

  if (!id) {
    return <>{children(null)}</>
  }

  const bounds = sectionMoveBounds(sections, id)
  const pinned = Boolean(sections.find(section => section.id === id)?.pinned)
  const members = () => agentSectionRoster(agents, roster, owner)

  return (
    <>
      <UserSectionMenu
        canMoveDown={bounds.canMoveDown}
        canMoveUp={bounds.canMoveUp}
        id={id}
        name={name}
        onDelete={() => removeBotSectionWithUndo(id, members(), b)}
        onMove={delta => moveBotSection(id, delta)}
        onPin={() => pinBotSection(id, !pinned)}
        onRename={() => setRenaming(true)}
        pinned={pinned}
      >
        {children}
      </UserSectionMenu>
      <SectionNameDialog
        initialName={name}
        mode="rename"
        onOpenChange={setRenaming}
        onSubmit={next => renameBotSection(id, next, members())}
        open={renaming}
      />
    </>
  )
}
