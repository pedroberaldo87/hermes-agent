/**
 * Legibility preferences (Appearance › Typography).
 *
 * Each value is a closed choice, never free text, so a Look can carry it and the painter
 * (store/a11y-paint.ts) maps it to CSS variables and root attributes. `system` follows the
 * matching macOS accessibility switch through its media query (Increase contrast, Reduce motion,
 * Reduce transparency).
 */

import { persistentAtom } from '@/lib/persisted'

export const TEXT_WEIGHTS = ['regular', 'medium', 'bold'] as const
export const LINE_SPACINGS = ['default', 'relaxed', 'loose'] as const
export const LETTER_SPACINGS = ['default', 'wide', 'wider'] as const
export const SMALL_TEXT_FLOORS = ['default', '13', '14', '16'] as const
export const FOCUS_RINGS = ['default', 'strong'] as const
export const SYSTEM_TOGGLES = ['system', 'on', 'off'] as const

export type TextWeight = (typeof TEXT_WEIGHTS)[number]
export type LineSpacing = (typeof LINE_SPACINGS)[number]
export type LetterSpacing = (typeof LETTER_SPACINGS)[number]
export type SmallTextFloor = (typeof SMALL_TEXT_FLOORS)[number]
export type FocusRing = (typeof FOCUS_RINGS)[number]
export type SystemToggle = (typeof SYSTEM_TOGGLES)[number]

export interface Legibility {
  textWeight: TextWeight
  lineSpacing: LineSpacing
  letterSpacing: LetterSpacing
  smallText: SmallTextFloor
  highContrast: SystemToggle
  focusRing: FocusRing
  reduceMotion: SystemToggle
  reduceTransparency: SystemToggle
}

export const LEGIBILITY_DEFAULTS: Legibility = {
  textWeight: 'regular',
  lineSpacing: 'default',
  letterSpacing: 'default',
  smallText: 'default',
  highContrast: 'system',
  focusRing: 'default',
  reduceMotion: 'system',
  reduceTransparency: 'system'
}

const CHOICES: { [K in keyof Legibility]: readonly Legibility[K][] } = {
  textWeight: TEXT_WEIGHTS,
  lineSpacing: LINE_SPACINGS,
  letterSpacing: LETTER_SPACINGS,
  smallText: SMALL_TEXT_FLOORS,
  highContrast: SYSTEM_TOGGLES,
  focusRing: FOCUS_RINGS,
  reduceMotion: SYSTEM_TOGGLES,
  reduceTransparency: SYSTEM_TOGGLES
}

export type LegibilityKey = keyof Legibility

export const LEGIBILITY_KEYS = Object.keys(LEGIBILITY_DEFAULTS) as LegibilityKey[]

/** Any stored or imported shape → a complete, valid preference set (unknown values fall back). */
export function sanitizeLegibility(value: unknown): Legibility {
  const record = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  const out = { ...LEGIBILITY_DEFAULTS } as Record<keyof Legibility, string>

  for (const key of LEGIBILITY_KEYS) {
    const candidate = record[key]

    if (typeof candidate === 'string' && (CHOICES[key] as readonly string[]).includes(candidate)) {
      out[key] = candidate
    }
  }

  return out as Legibility
}

const isDefault = (value: Legibility) => LEGIBILITY_KEYS.every(key => value[key] === LEGIBILITY_DEFAULTS[key])

export const LEGIBILITY_KEY = 'hermes.desktop.legibility.v1'

export const $legibility = persistentAtom<Legibility>(LEGIBILITY_KEY, LEGIBILITY_DEFAULTS, {
  decode: raw => sanitizeLegibility(JSON.parse(raw)),
  encode: value => (isDefault(value) ? null : JSON.stringify(value))
})

export function setLegibility<K extends keyof Legibility>(key: K, value: Legibility[K]): void {
  if (!(CHOICES[key] as readonly string[]).includes(value)) {
    return
  }

  if ($legibility.get()[key] !== value) {
    $legibility.set({ ...$legibility.get(), [key]: value })
  }
}

/** Back to the defaults: every option, or only the ones named. */
export function resetLegibility(keys: readonly LegibilityKey[] = LEGIBILITY_KEYS): void {
  const next = { ...$legibility.get() }

  for (const key of keys) {
    Object.assign(next, { [key]: LEGIBILITY_DEFAULTS[key] })
  }

  $legibility.set(next)
}
