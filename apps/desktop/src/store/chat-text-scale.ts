import { atom } from 'nanostores'

import { persistString, storedString } from '@/lib/storage'

const KEY = 'hermes.desktop.chat-text-scale.v1'
const DEFAULT_CHAT_TEXT_SCALE = 110

/** The free range the slider and the % field accept (Appearance › Typography). */
export const CHAT_TEXT_SCALE_MIN = 50
export const CHAT_TEXT_SCALE_MAX = 300
export const CHAT_TEXT_SCALE_DEFAULT = DEFAULT_CHAT_TEXT_SCALE

/** The steps the classic row used to offer. Any whole percentage in range is valid now. */
export const CHAT_TEXT_SCALE_PRESETS = [90, 100, 110, 125, 150, 175] as const
export type ChatTextScale = number

/** A whole percentage inside the range. Off-range or fractional input is not a scale. */
export function isValidChatTextScale(value: unknown): value is ChatTextScale {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= CHAT_TEXT_SCALE_MIN &&
    value <= CHAT_TEXT_SCALE_MAX
  )
}

function normalizeChatTextScale(value: unknown): ChatTextScale {
  const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value) : value

  if (typeof parsed !== 'number' || !Number.isFinite(parsed)) {
    return DEFAULT_CHAT_TEXT_SCALE
  }

  const rounded = Math.round(parsed)

  return isValidChatTextScale(rounded) ? rounded : DEFAULT_CHAT_TEXT_SCALE
}

export const $chatTextScale = atom<ChatTextScale>(normalizeChatTextScale(storedString(KEY)))

export function setChatTextScale(value: number): void {
  $chatTextScale.set(normalizeChatTextScale(value))
}

// Desktop-local presentation, independent of the window zoom and active profile.
if (typeof window !== 'undefined') {
  $chatTextScale.subscribe(value => {
    document.documentElement.style.setProperty('--chat-text-scale', String(value / 100))
    // Relative to the Default preset: the redesign draws its Figma sizes at Default.
    document.documentElement.style.setProperty('--chat-text-scale-relative', String(value / DEFAULT_CHAT_TEXT_SCALE))
    persistString(KEY, value === DEFAULT_CHAT_TEXT_SCALE ? null : String(value))
  })
}
