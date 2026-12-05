import { type ChangeEvent, type KeyboardEvent, useEffect, useId, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Slider } from '@/components/ui/slider'
import { triggerHaptic } from '@/lib/haptics'

import { ListRow } from '../primitives'

import { a11yCopy } from './copy'

/** UI Scale's slider range (the window zoom, store/zoom.ts); electron/zoom.ts clamps wider. */
export const INTERFACE_SCALE_MIN = 50
export const INTERFACE_SCALE_MAX = 300
export const INTERFACE_SCALE_DEFAULT = 100

interface ScaleControlProps {
  label: string
  value: number
  min: number
  max: number
  defaultValue: number
  onChange: (value: number) => void
  /**
   * Hold the slider's value until the pointer or key is released. The window zoom re-lays the
   * page under the pointer, so a live drag would chase itself; text size can follow live.
   */
  commitOnRelease?: boolean
}

/** Parse what was typed into the % field: a whole number in range, or null. */
export function parseScaleInput(raw: string, min: number, max: number): null | number {
  const text = raw.replace('%', '').trim()

  if (!/^\d{1,3}$/.test(text)) {
    return null
  }

  const value = Number(text)

  return value >= min && value <= max ? value : null
}

/** Slider + % field + Default: the one control for a percentage scale. */
export function ScaleControl({
  commitOnRelease = false,
  defaultValue,
  label,
  max,
  min,
  onChange,
  value
}: ScaleControlProps) {
  const [sliderDraft, setSliderDraft] = useState<null | number>(null)
  const [fieldDraft, setFieldDraft] = useState(String(value))
  const [invalid, setInvalid] = useState(false)
  const errorId = useId()

  // Follow changes made elsewhere (Cmd +/−, a Look, another window) unless the person is mid-edit.
  useEffect(() => {
    setFieldDraft(String(value))
    setInvalid(false)
  }, [value])

  const commit = (next: number) => {
    setSliderDraft(null)

    if (next !== value) {
      triggerHaptic('selection')
      onChange(next)
    }
  }

  const commitField = () => {
    const parsed = parseScaleInput(fieldDraft, min, max)

    if (parsed === null) {
      setInvalid(true)

      return
    }

    setInvalid(false)
    setFieldDraft(String(parsed))
    commit(parsed)
  }

  const shown = sliderDraft ?? value

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        <Slider
          aria-label={a11yCopy.slider(label)}
          aria-valuetext={`${shown}%`}
          className="w-36"
          max={max}
          min={min}
          onBlur={() => sliderDraft !== null && commit(sliderDraft)}
          onChange={event => {
            const next = Number(event.target.value)

            setFieldDraft(String(next))

            if (commitOnRelease) {
              setSliderDraft(next)
            } else {
              commit(next)
            }
          }}
          onKeyUp={() => sliderDraft !== null && commit(sliderDraft)}
          onPointerUp={() => sliderDraft !== null && commit(sliderDraft)}
          step={1}
          value={shown}
        />
        <Input
          aria-describedby={invalid ? errorId : undefined}
          aria-invalid={invalid || undefined}
          aria-label={a11yCopy.percentField(label)}
          className="text-right tabular-nums"
          containerClassName="w-20"
          inputMode="numeric"
          onBlur={commitField}
          onChange={(event: ChangeEvent<HTMLInputElement>) => {
            setFieldDraft(event.target.value)
            setInvalid(false)
          }}
          onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              commitField()
            } else if (event.key === 'Escape') {
              setFieldDraft(String(value))
              setInvalid(false)
            } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              event.preventDefault()
              const step = event.shiftKey ? 10 : 1
              const next = Math.min(max, Math.max(min, value + (event.key === 'ArrowUp' ? step : -step)))
              setFieldDraft(String(next))
              commit(next)
            }
          }}
          suffix="%"
          value={fieldDraft}
        />
        <Button
          disabled={value === defaultValue}
          onClick={() => {
            setFieldDraft(String(defaultValue))
            setInvalid(false)
            commit(defaultValue)
          }}
          size="inline"
          variant="text"
        >
          {a11yCopy.reset}
        </Button>
      </div>
      {invalid && (
        <span
          className="text-[length:var(--conversation-caption-font-size)] text-destructive"
          id={errorId}
          role="alert"
        >
          {a11yCopy.outOfRange(min, max)}
        </span>
      )}
    </div>
  )
}

interface ScaleRowProps extends ScaleControlProps {
  description: string
  id?: string
}

export function ScaleRow({ description, id, ...control }: ScaleRowProps) {
  return <ListRow action={<ScaleControl {...control} />} description={description} id={id} title={control.label} />
}
