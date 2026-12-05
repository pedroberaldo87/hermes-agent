// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { $pendingSkinApply } from '@/themes/backend-sync'
import { $chatFontFamily } from '@/themes/chat-font'
import { $pendingModeApply } from '@/themes/request'

import { $chatTextScale } from './chat-text-scale'
import { $colorOverrides, emptyColorOverrides } from './color-overrides'
import { $legibility, LEGIBILITY_DEFAULTS } from './legibility'
import {
  $activeLookId,
  $looks,
  applyLook,
  captureLookValues,
  createLook,
  deleteLook,
  duplicateLook,
  exportLooks,
  HERMES_DEFAULT_LOOK_ID,
  HERMES_DEFAULT_VALUES,
  importLooks,
  LOOKS_FORMAT,
  nextLookId,
  renameLook,
  restoreLook,
  sanitizeLookValues,
  updateLook
} from './looks'
import { $portalAccent, pickPortalAccent } from './portal-accent'
import { $portalDensity } from './portal-density'
import { $uiTextScale } from './text-scale'

const theme = { skin: 'nous', mode: 'dark' as const }

const reset = () => {
  $looks.set([])
  $activeLookId.set(null)
  $chatTextScale.set(110)
  $uiTextScale.set(100)
  $portalDensity.set('comfortable')
  $colorOverrides.set(emptyColorOverrides())
  $legibility.set({ ...LEGIBILITY_DEFAULTS })
  $portalAccent.set('blue')
  $chatFontFamily.set('')
  $pendingSkinApply.set(null)
  $pendingModeApply.set(null)
}

beforeEach(reset)
afterEach(reset)

describe('Looks', () => {
  it('captures every live choice and applies it back through the owning stores', () => {
    $chatTextScale.set(140)
    $uiTextScale.set(125)
    $portalDensity.set('compact')
    $portalAccent.set('green')
    $colorOverrides.set({ dark: { '--ui-base': '#ffffff' }, light: {} })
    $legibility.set({ ...LEGIBILITY_DEFAULTS, lineSpacing: 'loose', focusRing: 'strong' })
    $chatFontFamily.set('Atkinson Hyperlegible')

    const look = createLook('Night reading', captureLookValues(theme))
    expect($activeLookId.get()).toBe(look.id)
    expect(look.values).toMatchObject({
      appTextScale: 125,
      density: 'compact',
      textScale: 140,
      accent: 'green',
      chatFont: 'Atkinson Hyperlegible',
      skin: 'nous',
      mode: 'dark',
      colors: { dark: { '--ui-base': '#ffffff' }, light: {} }
    })

    reset()
    $looks.set([look])
    const saveChatFont = vi.fn()
    expect(applyLook(look.id, { saveChatFont })).toBe(true)

    expect($chatTextScale.get()).toBe(140)
    expect($uiTextScale.get()).toBe(125)
    expect($portalDensity.get()).toBe('compact')
    expect($portalAccent.get()).toBe('green')
    expect($colorOverrides.get().dark['--ui-base']).toBe('#ffffff')
    expect($legibility.get()).toMatchObject({ lineSpacing: 'loose', focusRing: 'strong' })
    expect($chatFontFamily.get()).toBe('Atkinson Hyperlegible')
    expect(saveChatFont).toHaveBeenCalledWith('Atkinson Hyperlegible')
    expect($pendingSkinApply.get()).toBe('nous')
    expect($pendingModeApply.get()).toBe('dark')
    expect($activeLookId.get()).toBe(look.id)
  })

  it('saves and reapplies a native custom accent', () => {
    pickPortalAccent('#123456')

    const captured = captureLookValues(theme)
    expect(captured.accent).toBe('#123456')
    const look = createLook('Custom accent', captured)
    expect(look.values.accent).toBe('#123456')

    $portalAccent.set('blue')
    expect(applyLook(look.id, { saveChatFont: vi.fn() })).toBe(true)
    expect($portalAccent.get()).toBe('#123456')
  })

  it('renames, updates, duplicates, deletes with undo, and keeps names unique', () => {
    const a = createLook('Day', captureLookValues(theme))
    const b = createLook('Day', captureLookValues(theme))
    expect(b.name).toBe('Day (2)')
    expect(createLook('Hermes default', captureLookValues(theme)).name).toBe('Hermes default (2)')

    expect(renameLook(a.id, '  Morning  ')?.name).toBe('Morning')
    expect(renameLook(a.id, '   ')).toBeNull()

    $chatTextScale.set(175)
    expect(updateLook(a.id, captureLookValues(theme))?.values.textScale).toBe(175)

    const copy = duplicateLook(a.id)!
    expect(copy.name).toBe('Morning copy')
    expect($looks.get().map(look => look.id).indexOf(copy.id)).toBe(1)

    $activeLookId.set(a.id)
    const deleted = deleteLook(a.id)!
    expect($looks.get().some(look => look.id === a.id)).toBe(false)
    expect($activeLookId.get()).toBeNull()

    restoreLook(deleted)
    expect($looks.get()[0]!.id).toBe(a.id)
    expect($activeLookId.get()).toBe(a.id)
  })

  it('applies Hermes default, which cannot be deleted, and cycles through every look', () => {
    const a = createLook('A', captureLookValues(theme))
    const b = createLook('B', captureLookValues(theme))
    $chatTextScale.set(200)

    expect(deleteLook(HERMES_DEFAULT_LOOK_ID)).toBeNull()
    expect(applyLook(HERMES_DEFAULT_LOOK_ID, { saveChatFont: () => {} })).toBe(true)
    expect($chatTextScale.get()).toBe(HERMES_DEFAULT_VALUES.textScale)
    expect($pendingModeApply.get()).toBe('system')

    expect(nextLookId()).toBe(a.id)
    $activeLookId.set(a.id)
    expect(nextLookId()).toBe(b.id)
    $activeLookId.set(b.id)
    expect(nextLookId()).toBe(HERMES_DEFAULT_LOOK_ID)
  })

  it('exports and imports a file as fresh looks, refusing anything that is not one', () => {
    const look = createLook('Contrast', captureLookValues(theme))
    const text = exportLooks()
    expect(JSON.parse(text).format).toBe(LOOKS_FORMAT)

    const added = importLooks(text)
    expect(added).toHaveLength(1)
    expect(added[0]!.id).not.toBe(look.id)
    expect(added[0]!.name).toBe('Contrast (2)')

    expect(() => importLooks('{')).toThrow('Not a JSON file.')
    expect(() => importLooks('{"format":"other"}')).toThrow('Not a Hermes Looks file.')
    expect(() => importLooks(`{"format":"${LOOKS_FORMAT}","looks":[]}`)).toThrow('The file has no Looks.')
  })

  it('fills anything missing or invalid in stored values with the defaults', () => {
    expect(
      sanitizeLookValues({ interfaceScale: 999, textScale: 12.5, mode: 'sepia', accent: 'beige', colors: 'x' })
    ).toEqual(HERMES_DEFAULT_VALUES)
    for (const accent of ['#123', '#12345g', '#12345678']) {
      expect(sanitizeLookValues({ accent }).accent).toBe(HERMES_DEFAULT_VALUES.accent)
    }
  })
})
