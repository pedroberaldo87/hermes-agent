/**
 * App text size (Appearance › Typography): one percentage that scales every word of the app — menus,
 * settings, the sidebar, dialogs and the chat — without touching icons, spacing or pane geometry
 * (that is the window zoom's job). 100 is the design as drawn.
 *
 * The painter (store/a11y-paint.ts) multiplies the type tokens by `--ui-text-scale`; the chat's own
 * size (store/chat-text-scale.ts) then applies on top, relative to this one, so the conversation
 * keeps its proportion to the rest of the app at every size.
 *
 * A machine-level UI preference (lib/ui-preferences/keys.ts): the Desktop and every Webapp tab of
 * this machine read the same value.
 */

import { persistentAtom } from '@/lib/persisted'

export const UI_TEXT_SCALE_KEY = 'hermes.desktop.ui-text-scale.v1'
export const UI_TEXT_SCALE_MIN = 50
export const UI_TEXT_SCALE_MAX = 300
export const UI_TEXT_SCALE_DEFAULT = 100

/** A whole percentage inside the range. */
export function isValidUiTextScale(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isInteger(value) && value >= UI_TEXT_SCALE_MIN && value <= UI_TEXT_SCALE_MAX
  )
}

function normalizeUiTextScale(value: unknown): number {
  const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value) : value

  if (typeof parsed !== 'number' || !Number.isFinite(parsed)) {
    return UI_TEXT_SCALE_DEFAULT
  }

  const rounded = Math.round(parsed)

  return isValidUiTextScale(rounded) ? rounded : UI_TEXT_SCALE_DEFAULT
}

export const $uiTextScale = persistentAtom<number>(UI_TEXT_SCALE_KEY, UI_TEXT_SCALE_DEFAULT, {
  decode: raw => normalizeUiTextScale(raw),
  // The default is stored as nothing, so "back to default" reaches other windows as a removal.
  encode: value => (value === UI_TEXT_SCALE_DEFAULT ? null : String(value))
})

export function setUiTextScale(value: number): void {
  const next = normalizeUiTextScale(value)

  if ($uiTextScale.get() !== next) {
    $uiTextScale.set(next)
  }
}
