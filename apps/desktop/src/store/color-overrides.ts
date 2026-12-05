/**
 * The person's own colours (Appearance › Colors): a HEX per CSS colour token, kept apart for the
 * light and the dark appearance because one value cannot read well on both. The painter
 * (store/a11y-paint.ts) lays the set for the rendered mode inline on `<html>`, after the theme and
 * after the legibility choices, so an explicit colour always wins.
 */

import { normalizeHexInput } from '@/lib/color-hex'
import { persistentAtom } from '@/lib/persisted'

export type ColorMode = 'dark' | 'light'

export interface ColorOverrides {
  dark: Record<string, string>
  light: Record<string, string>
}

export const COLOR_OVERRIDES_KEY = 'hermes.desktop.colorOverrides.v1'
export const COLOR_OVERRIDES_FORMAT = 'hermes-colors/1'

const TOKEN_RE = /^--[a-z][a-z0-9-]{0,80}$/

export const isColorToken = (name: string): boolean => TOKEN_RE.test(name)

export const emptyColorOverrides = (): ColorOverrides => ({ dark: {}, light: {} })

function sanitizeSide(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {}
  }

  const out: Record<string, string> = {}

  for (const [name, raw] of Object.entries(value)) {
    const hex = typeof raw === 'string' ? normalizeHexInput(raw) : null

    if (isColorToken(name) && hex) {
      out[name] = hex
    }
  }

  return out
}

/** Any stored or imported shape → only valid token names with canonical HEX values. */
export function sanitizeColorOverrides(value: unknown): ColorOverrides {
  const record = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

  return { dark: sanitizeSide(record.dark), light: sanitizeSide(record.light) }
}

const isEmpty = (value: ColorOverrides) => !Object.keys(value.dark).length && !Object.keys(value.light).length

export const $colorOverrides = persistentAtom<ColorOverrides>(COLOR_OVERRIDES_KEY, emptyColorOverrides(), {
  decode: raw => sanitizeColorOverrides(JSON.parse(raw)),
  encode: value => (isEmpty(value) ? null : JSON.stringify(value))
})

/** Set (a HEX) or clear (null) one token for one appearance. Returns false for a value that is not HEX. */
export function setColorOverride(mode: ColorMode, name: string, hex: null | string): boolean {
  if (!isColorToken(name)) {
    return false
  }

  const current = $colorOverrides.get()
  const side = { ...current[mode] }

  if (hex === null) {
    if (!(name in side)) {
      return true
    }

    delete side[name]
  } else {
    const normalized = normalizeHexInput(hex)

    if (!normalized) {
      return false
    }

    if (side[name] === normalized) {
      return true
    }

    side[name] = normalized
  }

  $colorOverrides.set({ ...current, [mode]: side })

  return true
}

/** Clear one appearance, or both when no mode is named. */
export function resetColorOverrides(mode?: ColorMode): void {
  const current = $colorOverrides.get()

  $colorOverrides.set(mode ? { ...current, [mode]: {} } : emptyColorOverrides())
}

export function replaceColorOverrides(value: unknown): void {
  $colorOverrides.set(sanitizeColorOverrides(value))
}

/** A self-describing file another machine (or Import) can read back. */
export function exportColorOverrides(value: ColorOverrides = $colorOverrides.get()): string {
  return `${JSON.stringify({ format: COLOR_OVERRIDES_FORMAT, ...value }, null, 2)}\n`
}

/** Parse an exported file. Throws with a short reason when it is not one. */
export function parseColorOverridesFile(text: string): ColorOverrides {
  let parsed: unknown

  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('Not a JSON file.')
  }

  if (!parsed || typeof parsed !== 'object' || (parsed as { format?: unknown }).format !== COLOR_OVERRIDES_FORMAT) {
    throw new Error('Not a Hermes colors file.')
  }

  return sanitizeColorOverrides(parsed)
}
