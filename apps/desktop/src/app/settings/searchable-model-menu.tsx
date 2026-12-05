import { type Ref, useEffect, useId, useMemo, useRef, useState } from 'react'

import { Codicon } from '@/components/ui/codicon'
import { Command, CommandInput, CommandItem, CommandItemCheck, CommandList } from '@/components/ui/command'
import { controlVariants } from '@/components/ui/control'
import { menuItemClass, menuItemFocusClass } from '@/components/ui/menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useI18n } from '@/i18n'
import { Plus } from '@/lib/icons'
import { isSubmitEnter } from '@/lib/ime'
import { cn } from '@/lib/utils'

import { CONTROL_TEXT } from './constants'

const SEARCH_DELAY_MS = 150

export type ModelCatalogStatus = 'loading' | 'refreshing' | 'ready' | 'paused' | 'error'

interface SearchableModelMenuProps {
  'aria-invalid'?: boolean
  'aria-label'?: string
  catalogStatus?: ModelCatalogStatus
  className?: string
  disabled?: boolean
  models: readonly string[]
  onCustom: () => void
  onOpenChange?: (open: boolean) => void
  onRefresh?: () => Promise<void>
  onRetry?: () => void
  onValueChange: (model: string) => void
  providerSlug: string
  triggerRef: Ref<HTMLButtonElement>
  value: string
}

export function SearchableModelMenu({
  'aria-invalid': ariaInvalid,
  'aria-label': ariaLabel,
  catalogStatus = 'ready',
  className,
  disabled,
  models,
  onCustom,
  onOpenChange,
  onRefresh,
  onRetry,
  onValueChange,
  providerSlug,
  triggerRef,
  value
}: SearchableModelMenuProps) {
  const { t } = useI18n()
  const m = t.settings.model
  const copy = t.shell.modelMenu
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const valueId = useId()

  function clearSearch() {
    setText('')
    setQuery('')
  }

  function changeOpen(next: boolean) {
    if (next === open) {
      return
    }

    if (!next) {
      clearSearch()
    }

    setOpen(next)
    onOpenChange?.(next)
  }

  async function refresh() {
    searchRef.current?.focus()
    setRefreshing(true)
    await onRefresh?.()
    setRefreshing(false)
  }

  useEffect(clearSearch, [providerSlug])

  useEffect(() => {
    if (disabled && open) {
      setOpen(false)
      clearSearch()
      onOpenChange?.(false)
    }
  }, [disabled, onOpenChange, open])

  useEffect(() => {
    const normalized = text.trim().toLowerCase()

    if (!normalized) {
      return
    }

    const timer = window.setTimeout(() => setQuery(normalized), SEARCH_DELAY_MS)

    return () => window.clearTimeout(timer)
  }, [text])

  // cmdk owns highlight and keyboard navigation, not filtering. Reapply the
  // same settled query to new catalog rows without remounting the search box.
  const visible = useMemo(
    () => (query ? models.filter(model => model.toLowerCase().includes(query)) : models),
    [models, query]
  )
  const searchPending = text.trim().toLowerCase() !== query
  let status = ''

  if (catalogStatus === 'loading') {
    status = t.settings.toolsets.loadingModels
  } else if (catalogStatus === 'refreshing') {
    status = copy.updatingModels
  } else if (catalogStatus === 'error') {
    status = t.modelPicker.loadFailed
  } else if (!searchPending && !visible.length) {
    status = copy.noModels
  }

  return (
    <Popover onOpenChange={changeOpen} open={open}>
      <PopoverTrigger asChild>
        <button
          aria-describedby={value ? valueId : undefined}
          aria-invalid={ariaInvalid}
          aria-label={ariaLabel ?? m.model}
          className={cn(
            controlVariants(),
            'flex items-center justify-between gap-2',
            !value && 'text-muted-foreground',
            className,
            CONTROL_TEXT
          )}
          disabled={disabled}
          onKeyDown={event => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              changeOpen(true)
            }
          }}
          ref={triggerRef}
          role="combobox"
          type="button"
        >
          <span className="min-w-0 truncate" id={valueId} title={value || undefined}>
            {value || m.model}
          </span>
          <Codicon className="shrink-0 opacity-60" name={open ? 'chevron-up' : 'chevron-down'} size="1rem" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={ariaLabel ?? m.model}
        className="flex max-h-(--radix-popover-content-available-height) w-[min(max(16rem,var(--radix-popover-trigger-width)),var(--radix-popover-content-available-width))] flex-col"
        onOpenAutoFocus={event => {
          event.preventDefault()
          searchRef.current?.focus()
        }}
        variant="menu"
      >
        <Command
          className="h-auto min-h-0"
          label={copy.search}
          onKeyDown={event => {
            // Enter must not accept the highlighted row for the previous query.
            if (searchPending && isSubmitEnter(event)) {
              event.preventDefault()
            }
          }}
          shouldFilter={false}
          variant="menu"
        >
          <CommandInput
            aria-label={copy.search}
            autoComplete="off"
            onValueChange={next => {
              setText(next)

              if (!next.trim()) {
                setQuery('')
              }
            }}
            placeholder={copy.search}
            ref={searchRef}
            value={text}
          />
          <CommandList
            aria-busy={catalogStatus === 'loading' || catalogStatus === 'refreshing'}
            // cmdk highlights on pointermove; direct presses must also hit a
            // row when the user has not yet moved over this popup.
            className="pointer-events-auto"
            label={m.model}
          >
            {visible.map(model => (
              <CommandItem
                aria-current={model === value || undefined}
                key={model}
                onSelect={() => {
                  onValueChange(model)
                  changeOpen(false)
                }}
                value={model}
              >
                <span className="min-w-0 flex-1 truncate" title={model}>
                  {model}
                </span>
                <CommandItemCheck checked={model === value} />
              </CommandItem>
            ))}
          </CommandList>
        </Command>
        <div className="flex shrink-0 items-center justify-between gap-2 px-2">
          <div className="text-xs text-muted-foreground not-empty:py-2" role="status">
            {status}
          </div>
          {(catalogStatus === 'error' || catalogStatus === 'paused') && onRetry && (
            <button
              className={cn(menuItemClass, menuItemFocusClass, 'shrink-0 cursor-pointer underline underline-offset-2')}
              onClick={() => {
                searchRef.current?.focus()
                onRetry()
              }}
              type="button"
            >
              {catalogStatus === 'error' ? t.catalog.retry : copy.refreshModels}
            </button>
          )}
        </div>
        <div className="mt-1 shrink-0 border-t border-(--ui-stroke-tertiary) pt-1">
          <button
            className={cn(
              menuItemClass,
              menuItemFocusClass,
              'w-full cursor-pointer text-muted-foreground hover:bg-(--ui-control-active-background) hover:text-foreground'
            )}
            onClick={() => {
              changeOpen(false)
              onCustom()
            }}
            type="button"
          >
            <Plus className="size-3" />
            {m.customModel}
          </button>
          {onRefresh && catalogStatus !== 'paused' && (
            <button
              className={cn(
                menuItemClass,
                menuItemFocusClass,
                'w-full cursor-pointer text-muted-foreground hover:bg-(--ui-control-active-background) hover:text-foreground'
              )}
              disabled={refreshing}
              onClick={() => void refresh()}
              type="button"
            >
              <Codicon name="sync" size="0.75rem" spinning={refreshing} />
              {copy.refreshModels}
            </button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
