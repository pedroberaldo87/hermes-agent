import { useStore } from '@nanostores/react'
import { type ChangeEvent, type KeyboardEvent, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { downloadTextFile } from '@/lib/download-text'
import { triggerHaptic } from '@/lib/haptics'
import { cn } from '@/lib/utils'
import {
  $activeLookId,
  $looks,
  applyLook,
  captureLookValues,
  createLook,
  type DeletedLook,
  deleteLook,
  duplicateLook,
  exportLooks,
  HERMES_DEFAULT_LOOK_ID,
  importLooks,
  type Look,
  renameLook,
  restoreLook,
  updateLook
} from '@/store/looks'
import { notify, notifyError } from '@/store/notifications'
import { useTheme } from '@/themes/context'

import { ListRow } from '../primitives'

import { a11yCopy } from './copy'
import { datedFilename, pickJsonFile } from './file-io'

const UNDO_MS = 8000
const JSON_TYPE = 'application/json'

function NameField({
  initial,
  onCancel,
  onSubmit,
  placeholder,
  submitLabel
}: {
  initial: string
  onCancel?: () => void
  onSubmit: (name: string) => void
  placeholder: string
  submitLabel: string
}) {
  const [name, setName] = useState(initial)
  const submit = () => name.trim() && onSubmit(name)

  return (
    <form
      className="flex items-center gap-2"
      onSubmit={event => {
        event.preventDefault()
        submit()
      }}
    >
      <Input
        aria-label={placeholder}
        autoFocus={Boolean(onCancel)}
        containerClassName="w-56"
        maxLength={60}
        onChange={(event: ChangeEvent<HTMLInputElement>) => setName(event.target.value)}
        onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
          if (event.key === 'Escape' && onCancel) {
            event.preventDefault()
            onCancel()
          }
        }}
        placeholder={placeholder}
        value={name}
      />
      <Button disabled={!name.trim()} size="sm" type="submit" variant="secondary">
        {submitLabel}
      </Button>
      {onCancel && (
        <Button onClick={onCancel} size="inline" type="button" variant="text">
          {a11yCopy.cancel}
        </Button>
      )}
    </form>
  )
}

interface LookRowProps {
  active: boolean
  description: string
  look?: Look
  name: string
  onApply: () => void
  onDelete?: () => void
}

function LookRow({ active, description, look, name, onApply, onDelete }: LookRowProps) {
  const { themeName, mode } = useTheme()
  const [renaming, setRenaming] = useState(false)

  return (
    <ListRow
      action={
        <div className="flex items-center gap-2">
          <Button
            aria-pressed={active}
            onClick={() => {
              triggerHaptic('selection')
              onApply()
            }}
            size="sm"
            variant={active ? 'secondary' : 'outline'}
          >
            {active ? a11yCopy.applied : a11yCopy.apply}
          </Button>
          {look && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button aria-label={a11yCopy.more(name)} size="icon-sm" variant="ghost">
                  <Codicon aria-hidden name="ellipsis" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onSelect={() => updateLook(look.id, captureLookValues({ skin: themeName, mode }))}
                  title={a11yCopy.updateTitle}
                >
                  {a11yCopy.update}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setRenaming(true)}>{a11yCopy.rename}</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => duplicateLook(look.id)}>{a11yCopy.duplicate}</DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() =>
                    downloadTextFile(datedFilename(`hermes-look-${look.name}`), exportLooks([look]), JSON_TYPE)
                  }
                >
                  {a11yCopy.export}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={onDelete} variant="destructive">
                  {a11yCopy.delete}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      }
      below={
        renaming && look ? (
          <div className="mt-2">
            <NameField
              initial={look.name}
              onCancel={() => setRenaming(false)}
              onSubmit={next => {
                renameLook(look.id, next)
                setRenaming(false)
              }}
              placeholder={a11yCopy.rename}
              submitLabel={a11yCopy.save}
            />
          </div>
        ) : undefined
      }
      description={description}
      title={<span className={cn(active && 'font-semibold')}>{name}</span>}
    />
  )
}

/** Appearance › Theme, Looks: save, apply, rename, update, duplicate, delete (with undo), export, import. */
export function LooksSection() {
  const looks = useStore($looks)
  const activeId = useStore($activeLookId)
  const { mode, themeName } = useTheme()
  const [deleted, setDeleted] = useState<DeletedLook | null>(null)
  const [saveKey, setSaveKey] = useState(0)

  useEffect(() => {
    if (!deleted) {
      return
    }

    const timer = window.setTimeout(() => setDeleted(null), UNDO_MS)

    return () => window.clearTimeout(timer)
  }, [deleted])

  const importFile = async () => {
    const text = await pickJsonFile()

    if (text === null) {
      return
    }

    try {
      notify({ kind: 'success', message: a11yCopy.imported(importLooks(text).length) })
    } catch (error) {
      notifyError(error, a11yCopy.importFailed(error instanceof Error ? error.message : String(error)))
    }
  }

  const formatDate = (time: number) =>
    new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

  return (
    <div className="grid" data-slot="appearance-looks">
      <ListRow
        action={
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={() => void importFile()} size="inline" variant="text">
              {a11yCopy.import}
            </Button>
            <Button
              disabled={!looks.length}
              onClick={() => downloadTextFile(datedFilename('hermes-looks'), exportLooks(), JSON_TYPE)}
              size="inline"
              variant="text"
            >
              {a11yCopy.exportAll}
            </Button>
          </div>
        }
        below={
          <div className="mt-3">
            <NameField
              initial=""
              key={saveKey}
              onSubmit={name => {
                createLook(name, captureLookValues({ skin: themeName, mode }))
                setSaveKey(key => key + 1)
              }}
              placeholder={a11yCopy.saveLookPlaceholder}
              submitLabel={a11yCopy.saveLook}
            />
          </div>
        }
        description={`${a11yCopy.looksDesc} ${a11yCopy.shortcutHint}`}
        title={a11yCopy.saveCurrentLook}
      />
      <LookRow
        active={activeId === HERMES_DEFAULT_LOOK_ID}
        description={a11yCopy.hermesDefaultDesc}
        name={a11yCopy.hermesDefault}
        onApply={() => applyLook(HERMES_DEFAULT_LOOK_ID)}
      />
      {looks.map(look => (
        <LookRow
          active={activeId === look.id}
          description={formatDate(look.updatedAt)}
          key={look.id}
          look={look}
          name={look.name}
          onApply={() => applyLook(look.id)}
          onDelete={() => setDeleted(deleteLook(look.id))}
        />
      ))}
      {deleted && (
        <div
          className={cn(
            'flex items-center gap-3 py-2',
            'text-[length:var(--conversation-caption-font-size)] text-(--ui-text-secondary)'
          )}
          role="status"
        >
          <span>{a11yCopy.deleted(deleted.look.name)}</span>
          <Button
            onClick={() => {
              restoreLook(deleted)
              setDeleted(null)
            }}
            size="inline"
            variant="textStrong"
          >
            {a11yCopy.undo}
          </Button>
        </div>
      )}
    </div>
  )
}
