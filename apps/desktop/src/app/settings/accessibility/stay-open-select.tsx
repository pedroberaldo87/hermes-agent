import { type ReactNode, useId, useRef, useState } from 'react'

import { Codicon } from '@/components/ui/codicon'
import { Command, CommandItem, CommandItemCheck, CommandList } from '@/components/ui/command'
import { controlVariants } from '@/components/ui/control'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { triggerHaptic } from '@/lib/haptics'
import { cn } from '@/lib/utils'

export interface StayOpenOption<T extends string> {
  id: T
  label: string
  /** Row content when the label alone is not the preview (a font set in its own face). */
  render?: ReactNode
}

interface StayOpenSelectProps<T extends string> {
  'aria-label': string
  className?: string
  disabled?: boolean
  onChange: (id: T) => void
  options: readonly StayOpenOption<T>[]
  value: T
}

/**
 * A closed list that stays open after a pick: the choice applies at once and stays marked, so the
 * next option is one click (or one arrow key) away. Arrow keys move and apply; Enter, Escape, Tab
 * or a click outside close it.
 */
export function StayOpenSelect<T extends string>({
  'aria-label': ariaLabel,
  className,
  disabled,
  onChange,
  options,
  value
}: StayOpenSelectProps<T>) {
  const [open, setOpen] = useState(false)
  const listId = useId()
  const commandRef = useRef<HTMLDivElement>(null)
  const current = options.find(option => option.id === value)

  const pick = (id: T) => {
    if (id !== value) {
      triggerHaptic('selection')
      onChange(id)
    }
  }

  return (
    <Popover onOpenChange={setOpen} open={open && !disabled}>
      <PopoverTrigger asChild>
        <button
          aria-controls={open ? listId : undefined}
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-label={`${ariaLabel}: ${current?.label ?? value}`}
          className={cn(
            // The shared control chrome: the same field in light, dark and high contrast as every input.
            controlVariants({ size: 'sm' }),
            'inline-flex w-auto min-w-36 items-center justify-between gap-2 text-left',
            className
          )}
          disabled={disabled}
          onKeyDown={event => {
            if (!open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
              event.preventDefault()
              setOpen(true)
            }
          }}
          type="button"
        >
          <span className="min-w-0 truncate">{current?.render ?? current?.label ?? value}</span>
          <Codicon aria-hidden name={open ? 'chevron-up' : 'chevron-down'} size="1rem" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="min-w-(--radix-popover-trigger-width)"
        // Keys go to the list (cmdk listens on its root), not to the popover frame.
        onOpenAutoFocus={event => {
          event.preventDefault()
          commandRef.current?.focus()
        }}
        variant="menu"
      >
        <Command
          // Hover only highlights for the eye; a pick is a click or an arrow key.
          disablePointerSelection
          loop
          onKeyDown={event => {
            if (event.key === 'Enter' || event.key === 'Tab') {
              setOpen(false)
            }
          }}
          onValueChange={next => {
            // Arrow keys move the highlight: apply it, so the page previews the option under the cursor.
            const option = options.find(candidate => candidate.id === next)

            if (option) {
              pick(option.id)
            }
          }}
          ref={commandRef}
          shouldFilter={false}
          tabIndex={-1}
          value={value}
          variant="menu"
        >
          <CommandList aria-label={ariaLabel} id={listId}>
            {options.map(option => (
              <CommandItem key={option.id} onSelect={() => pick(option.id)} value={option.id}>
                <span className="min-w-0 truncate">{option.render ?? option.label}</span>
                <CommandItemCheck checked={option.id === value} />
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
