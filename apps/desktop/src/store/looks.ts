/**
 * Looks: named snapshots of how the app looks and reads (Appearance › Theme, after the colors).
 *
 * A Look carries every person-facing appearance choice: interface scale, text size, chat font,
 * theme and light/dark, the redesign's accent colour, the HEX colour overrides and the legibility
 * set. Saving reads the live stores; applying writes them back through the same doors the
 * settings rows use, so a Look changes nothing the rows could not. "Hermes default" is not stored:
 * it is the built-in values below and cannot be renamed or deleted.
 *
 * Kept in the machine's shared preferences (lib/ui-preferences/keys.ts) like the theme, so the
 * Desktop and every Webapp of this machine list the same Looks.
 */

import {
  INTERFACE_SCALE_DEFAULT,
  INTERFACE_SCALE_MAX,
  INTERFACE_SCALE_MIN
} from '@/app/settings/accessibility/scale-control'
import { saveHermesConfig } from '@/hermes'
import { persistentAtom } from '@/lib/persisted'
import { $pendingSkinApply } from '@/themes/backend-sync'
import { $chatFontFamily, normalizeChatFontFamily, setChatFontFamilyFromConfig } from '@/themes/chat-font'
import { defaultSkinName } from '@/themes/presets'
import { $pendingModeApply } from '@/themes/request'

import { $chatTextScale, CHAT_TEXT_SCALE_DEFAULT, isValidChatTextScale, setChatTextScale } from './chat-text-scale'
import { $colorOverrides, type ColorOverrides, emptyColorOverrides, sanitizeColorOverrides } from './color-overrides'
import { $legibility, type Legibility, LEGIBILITY_DEFAULTS, sanitizeLegibility } from './legibility'
import { $portalAccent, isCustomAccent, PORTAL_ACCENTS, type PortalAccent } from './portal-accent'
import { $portalDensity, PORTAL_DENSITIES, type PortalDensity, setPortalDensity } from './portal-density'
import { $portalShell } from './shell-variant'
import { $uiTextScale, isValidUiTextScale, setUiTextScale, UI_TEXT_SCALE_DEFAULT } from './text-scale'
import { $zoomPercent, setZoomPercent } from './zoom'

export type LookMode = 'dark' | 'light' | 'system'

export interface LookValues {
  interfaceScale: number
  /** App text size (store/text-scale.ts): every word of the app. */
  appTextScale: number
  /** Chat text size (store/chat-text-scale.ts), on top of the app text size. */
  textScale: number
  /** Row spacing in lists and the sidebar (store/portal-density.ts). */
  density: PortalDensity
  chatFont: string
  /** The skin name; null = the shell's default skin. */
  skin: null | string
  mode: LookMode
  accent: PortalAccent
  colors: ColorOverrides
  legibility: Legibility
}

export interface Look {
  id: string
  name: string
  createdAt: number
  updatedAt: number
  values: LookValues
}

export const HERMES_DEFAULT_LOOK_ID = 'hermes-default'
export const LOOKS_KEY = 'hermes.desktop.looks.v1'
export const ACTIVE_LOOK_KEY = 'hermes.desktop.looks.active.v1'
export const LOOKS_FORMAT = 'hermes-looks/1'
const NAME_MAX = 60

export const HERMES_DEFAULT_VALUES: LookValues = {
  interfaceScale: INTERFACE_SCALE_DEFAULT,
  appTextScale: UI_TEXT_SCALE_DEFAULT,
  textScale: CHAT_TEXT_SCALE_DEFAULT,
  density: 'comfortable',
  chatFont: '',
  skin: null,
  mode: 'system',
  accent: 'blue',
  colors: emptyColorOverrides(),
  legibility: { ...LEGIBILITY_DEFAULTS }
}

const isInterfaceScale = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= INTERFACE_SCALE_MIN && value <= INTERFACE_SCALE_MAX

const isDensity = (value: unknown): value is PortalDensity =>
  typeof value === 'string' && (PORTAL_DENSITIES as readonly string[]).includes(value)

const isMode = (value: unknown): value is LookMode => value === 'dark' || value === 'light' || value === 'system'

const isAccent = (value: unknown): value is PortalAccent =>
  typeof value === 'string' && (isCustomAccent(value) || (PORTAL_ACCENTS as readonly string[]).includes(value))

/** Any stored or imported shape → complete values; anything missing or invalid takes the default. */
export function sanitizeLookValues(value: unknown): LookValues {
  const record = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  const d = HERMES_DEFAULT_VALUES

  return {
    interfaceScale: isInterfaceScale(record.interfaceScale) ? record.interfaceScale : d.interfaceScale,
    appTextScale: isValidUiTextScale(record.appTextScale) ? record.appTextScale : d.appTextScale,
    density: isDensity(record.density) ? record.density : d.density,
    textScale: isValidChatTextScale(record.textScale) ? record.textScale : d.textScale,
    chatFont: normalizeChatFontFamily(record.chatFont).slice(0, 200),
    skin: typeof record.skin === 'string' && record.skin.trim() ? record.skin.trim().slice(0, 120) : null,
    mode: isMode(record.mode) ? record.mode : d.mode,
    accent: isAccent(record.accent) ? record.accent : d.accent,
    colors: sanitizeColorOverrides(record.colors),
    legibility: sanitizeLegibility(record.legibility)
  }
}

export const cleanLookName = (name: unknown): string =>
  typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) : ''

function sanitizeLook(value: unknown): Look | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }

  const record = value as Record<string, unknown>
  const name = cleanLookName(record.name)
  const id = typeof record.id === 'string' && /^[\w-]{1,64}$/.test(record.id) ? record.id : null

  if (!name || !id || id === HERMES_DEFAULT_LOOK_ID) {
    return null
  }

  const time = (raw: unknown) => (typeof raw === 'number' && Number.isFinite(raw) ? raw : Date.now())

  return {
    id,
    name,
    createdAt: time(record.createdAt),
    updatedAt: time(record.updatedAt),
    values: sanitizeLookValues(record.values)
  }
}

function sanitizeLooks(value: unknown): Look[] {
  if (!Array.isArray(value)) {
    return []
  }

  const seen = new Set<string>()
  const out: Look[] = []

  for (const item of value) {
    const look = sanitizeLook(item)

    if (look && !seen.has(look.id)) {
      seen.add(look.id)
      out.push(look)
    }
  }

  return out
}

export const $looks = persistentAtom<Look[]>(LOOKS_KEY, [], {
  decode: raw => sanitizeLooks(JSON.parse(raw)),
  encode: value => (value.length ? JSON.stringify(value) : null)
})

/** The Look applied last (its id, or HERMES_DEFAULT_LOOK_ID); null once anything changed by hand is unknown. */
export const $activeLookId = persistentAtom<null | string>(ACTIVE_LOOK_KEY, null, {
  decode: raw => raw || null,
  encode: value => value
})

const newId = () =>
  `look-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

/** A name not yet taken: "Night", then "Night (2)", "Night (3)"… */
export function uniqueLookName(name: string, looks: readonly Look[] = $looks.get()): string {
  const base = cleanLookName(name) || 'Look'
  const taken = new Set(looks.map(look => look.name.toLowerCase()))

  if (!taken.has(base.toLowerCase()) && base.toLowerCase() !== 'hermes default') {
    return base
  }

  for (let n = 2; ; n += 1) {
    const candidate = cleanLookName(`${base} (${n})`)

    if (!taken.has(candidate.toLowerCase())) {
      return candidate
    }
  }
}

/** The live values, read from the same stores the settings rows write. */
export function captureLookValues(theme: { skin: null | string; mode: LookMode }): LookValues {
  return sanitizeLookValues({
    interfaceScale: $zoomPercent.get(),
    appTextScale: $uiTextScale.get(),
    textScale: $chatTextScale.get(),
    density: $portalDensity.get(),
    chatFont: $chatFontFamily.get(),
    skin: theme.skin,
    mode: theme.mode,
    accent: $portalAccent.get(),
    colors: $colorOverrides.get(),
    legibility: $legibility.get()
  })
}

export function createLook(name: string, values: LookValues): Look {
  const now = Date.now()

  const look: Look = {
    id: newId(),
    name: uniqueLookName(name),
    createdAt: now,
    updatedAt: now,
    values: sanitizeLookValues(values)
  }

  $looks.set([...$looks.get(), look])
  $activeLookId.set(look.id)

  return look
}

function editLook(id: string, edit: (look: Look) => Look): Look | null {
  let updated: Look | null = null

  $looks.set(
    $looks.get().map(look => {
      if (look.id !== id) {
        return look
      }

      updated = edit(look)

      return updated
    })
  )

  return updated
}

export function renameLook(id: string, name: string): Look | null {
  const clean = cleanLookName(name)

  if (!clean) {
    return null
  }

  const others = $looks.get().filter(look => look.id !== id)

  return editLook(id, look => ({ ...look, name: uniqueLookName(clean, others), updatedAt: Date.now() }))
}

/** Overwrite a Look with the live values. */
export function updateLook(id: string, values: LookValues): Look | null {
  const updated = editLook(id, look => ({ ...look, values: sanitizeLookValues(values), updatedAt: Date.now() }))

  if (updated) {
    $activeLookId.set(id)
  }

  return updated
}

export function duplicateLook(id: string): Look | null {
  const source = $looks.get().find(look => look.id === id)

  if (!source) {
    return null
  }

  const now = Date.now()
  const name = uniqueLookName(`${source.name} copy`)
  const copy: Look = { ...source, id: newId(), name, createdAt: now, updatedAt: now }
  const list = [...$looks.get()]
  list.splice(list.indexOf(source) + 1, 0, copy)
  $looks.set(list)

  return copy
}

export interface DeletedLook {
  look: Look
  index: number
  wasActive: boolean
}

/** Remove a Look; the returned record puts it back with `restoreLook` (the row's Undo). */
export function deleteLook(id: string): DeletedLook | null {
  const list = $looks.get()
  const index = list.findIndex(look => look.id === id)

  if (index < 0) {
    return null
  }

  const wasActive = $activeLookId.get() === id
  $looks.set(list.filter(look => look.id !== id))

  if (wasActive) {
    $activeLookId.set(null)
  }

  return { look: list[index]!, index, wasActive }
}

export function restoreLook(deleted: DeletedLook): void {
  const list = $looks.get().filter(look => look.id !== deleted.look.id)
  list.splice(Math.min(deleted.index, list.length), 0, deleted.look)
  $looks.set(list)

  if (deleted.wasActive) {
    $activeLookId.set(deleted.look.id)
  }
}

/** The chat font lives in the active profile's config (`desktop.font_family`), like the settings row writes it. */
function saveChatFontToConfig(family: string): void {
  // Sparse patch: PUT /api/config deep-merges, so only this key changes.
  void saveHermesConfig({ desktop: { font_family: family } }).catch(() => {
    // The live paint already changed; the row's own autosave reports config failures.
  })
}

export interface ApplyLookOptions {
  /** Writes the chat font to the profile's config; defaults to the active profile's config. */
  saveChatFont?: (family: string) => void
}

/**
 * Write a Look's values to the live stores. Theme and light/dark go through the ThemeProvider's
 * pending-apply doors (it persists them per profile like a manual pick); a Look without a skin
 * takes the shell's default skin.
 */
export function applyLookValues(
  values: LookValues,
  { saveChatFont = saveChatFontToConfig }: ApplyLookOptions = {}
): void {
  const v = sanitizeLookValues(values)

  setZoomPercent(v.interfaceScale)
  setUiTextScale(v.appTextScale)
  setChatTextScale(v.textScale)
  setPortalDensity(v.density)
  $portalAccent.set(v.accent)
  $colorOverrides.set(v.colors)
  $legibility.set(v.legibility)
  $pendingSkinApply.set(v.skin ?? defaultSkinName($portalShell.get()))
  $pendingModeApply.set(v.mode)

  if ($chatFontFamily.get() !== v.chatFont) {
    setChatFontFamilyFromConfig(v.chatFont)
    saveChatFont(v.chatFont)
  }
}

export function applyLook(id: string, options: ApplyLookOptions = {}): boolean {
  if (id === HERMES_DEFAULT_LOOK_ID) {
    applyLookValues(HERMES_DEFAULT_VALUES, options)
    $activeLookId.set(HERMES_DEFAULT_LOOK_ID)

    return true
  }

  const look = $looks.get().find(candidate => candidate.id === id)

  if (!look) {
    return false
  }

  applyLookValues(look.values, options)
  $activeLookId.set(look.id)

  return true
}

/** The id after the active one, Hermes default first, wrapping around (the "next look" shortcut). */
export function nextLookId(): string {
  const ids = [HERMES_DEFAULT_LOOK_ID, ...$looks.get().map(look => look.id)]
  const index = ids.indexOf($activeLookId.get() ?? '')

  return ids[(index + 1) % ids.length]!
}

export function exportLooks(looks: readonly Look[] = $looks.get()): string {
  return `${JSON.stringify({ format: LOOKS_FORMAT, looks }, null, 2)}\n`
}

/** Read an exported file into fresh Looks (new ids, names made unique). Throws with a short reason. */
export function importLooks(text: string): Look[] {
  let parsed: unknown

  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('Not a JSON file.')
  }

  if (!parsed || typeof parsed !== 'object' || (parsed as { format?: unknown }).format !== LOOKS_FORMAT) {
    throw new Error('Not a Hermes Looks file.')
  }

  const incoming = sanitizeLooks(
    (Array.isArray((parsed as { looks?: unknown }).looks) ? (parsed as { looks: unknown[] }).looks : []).map(item =>
      item && typeof item === 'object' ? { ...item, id: newId() } : item
    )
  )

  if (!incoming.length) {
    throw new Error('The file has no Looks.')
  }

  const list = [...$looks.get()]
  const added: Look[] = []
  const now = Date.now()

  for (const look of incoming) {
    const fresh = { ...look, id: newId(), name: uniqueLookName(look.name, list), createdAt: now, updatedAt: now }
    list.push(fresh)
    added.push(fresh)
  }

  $looks.set(list)

  return added
}
