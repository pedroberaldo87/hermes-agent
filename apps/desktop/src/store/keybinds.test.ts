// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const STORAGE_KEY = 'hermes.desktop.keybinds'

function storedDiff(): Record<string, string[]> {
  return JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}')
}

const DEMO_CONTRIBUTION = {
  data: { id: 'demo.late', label: 'Demo', run: () => undefined },
  id: 'demo:late',
  plugin: 'demo'
}

// #116331: the writer (`persistBindings`) diffs over the action universe at
// call time, while the reader keeps unknown ids verbatim for plugins that
// register late. A persist that runs while a contributed action is not (yet /
// any more) registered must not wipe its stored override.
describe('keybinds store persist vs late-registered contributed actions', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.resetModules()
  })

  it('keeps stored overrides for plugin actions that register after boot', async () => {
    // A plugin-action rebind saved by an earlier session. The plugin has not
    // registered yet at boot, so the id is unknown to `keybindActionCatalog()`.
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ 'demo.late': ['mod+alt+l'] }))

    const { bindingsFor } = await import('./keybinds')

    // The boot-time subscribe persist must carry the unknown id forward
    // instead of overwriting storage with only the registered actions.
    expect(storedDiff()).toEqual({ 'demo.late': ['mod+alt+l'] })

    // Once the plugin registers, the saved rebind resolves for its action.
    const { registry } = await import('@/contrib/registry')
    const { KEYBINDS_AREA } = await import('@/lib/keybinds/actions')
    registry.register({ area: KEYBINDS_AREA, ...DEMO_CONTRIBUTION })
    expect(bindingsFor('demo.late')).toEqual(['mod+alt+l'])
  })

  it('keeps an override written after boot when the plugin unloads and another action is rebound', async () => {
    const { bindingsFor, setBinding } = await import('./keybinds')
    const { registry } = await import('@/contrib/registry')
    const { KEYBINDS_AREA } = await import('@/lib/keybinds/actions')

    const unload = registry.register({ area: KEYBINDS_AREA, ...DEMO_CONTRIBUTION })
    setBinding('demo.late', ['mod+alt+l'])
    expect(storedDiff()).toEqual({ 'demo.late': ['mod+alt+l'] })

    unload()
    setBinding('session.new', ['mod+shift+n'])

    expect(storedDiff()).toEqual({
      'demo.late': ['mod+alt+l'],
      'session.new': ['mod+shift+n']
    })
    expect(bindingsFor('demo.late')).toEqual(['mod+alt+l'])
  })

  it('keeps an explicitly cleared sidebar binding empty so mod+b can be unbound', async () => {
    const { $comboIndex, bindingsFor, setBinding } = await import('./keybinds')

    setBinding('view.toggleSidebar', [])

    expect(bindingsFor('view.toggleSidebar')).toEqual([])
    expect($comboIndex.get().get('mod+b')).toBeUndefined()
    expect(storedDiff()['view.toggleSidebar']).toEqual([])

    vi.resetModules()
    const reloaded = await import('./keybinds')

    expect(reloaded.bindingsFor('view.toggleSidebar')).toEqual([])
    expect(reloaded.$comboIndex.get().get('mod+b')).toBeUndefined()
  })

  it('indexes every action on a shared chord in order, tab slot ahead of profile switch', async () => {
    const { $comboIndex, conflictsFor, setBinding } = await import('./keybinds')

    const chord = (combo: string) => $comboIndex.get().get(combo) ?? []

    // Off macOS `ctrl+2` (session.slot.2) folds onto the same canonical chord;
    // the contract is the tab slot leads and the profile switch follows it.
    expect(chord('mod+2').slice(0, 2)).toEqual(['view.tabSlot.2', 'profile.switch.2'])

    // The layered pair is by design — neither side reports the other.
    expect(conflictsFor('view.tabSlot.2', 'mod+2')).not.toContain('profile.switch.2')
    expect(conflictsFor('profile.switch.2', 'mod+2')).not.toContain('view.tabSlot.2')

    // Rebinding either one changes only that one.
    setBinding('view.tabSlot.2', ['mod+alt+2'])
    expect(chord('mod+2')[0]).toBe('profile.switch.2')
    expect(chord('mod+alt+2').slice(0, 2)).toEqual(['view.tabSlot.2', 'profile.switch.11'])

    // A non-passthrough action landing on someone else's chord still conflicts.
    setBinding('session.new', ['mod+2'])
    expect(conflictsFor('session.new', 'mod+2')).toContain('profile.switch.2')
    expect(conflictsFor('profile.switch.2', 'mod+2')).toContain('session.new')
  })

  // F2 shipped as Rename's default after users could bind F2 themselves.
  describe("Rename's default F2 next to a user's own F2", () => {
    const chord = async (combo: string) => (await import('@/lib/keybinds/combo')).canonicalizeCombo(combo)

    it('clean install: F2 renames', async () => {
      const { $comboIndex } = await import('./keybinds')

      expect($comboIndex.get().get('f2')?.[0]).toBe('session.rename')
    })

    it('upgrade with F2 on New worktree: F2 stays New worktree, nothing is written', async () => {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ 'workspace.newWorktree': ['f2'] }))

      const { $comboIndex, bindingsFor } = await import('./keybinds')

      expect($comboIndex.get().get('f2')).toEqual(['workspace.newWorktree'])
      expect([...$comboIndex.get().values()].flat()).not.toContain('session.rename')
      // Read time only: Rename keeps its default; nothing is stored for it.
      expect(bindingsFor('session.rename')).toEqual(['f2'])
      expect(storedDiff()).toEqual({ 'workspace.newWorktree': ['f2'] })
    })

    it('removing that binding gives F2 back to Rename, live', async () => {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ 'workspace.newWorktree': ['f2'] }))

      const { $comboIndex, resetBinding } = await import('./keybinds')
      $comboIndex.listen(() => undefined)
      resetBinding('workspace.newWorktree')

      expect($comboIndex.get().get('f2')).toEqual(['session.rename'])
      expect($comboIndex.get().get(await chord('mod+shift+b'))).toContain('workspace.newWorktree')
    })

    it('an orphan plugin override holding F2 and mod+shift+b suppresses nothing', async () => {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ 'removed.plugin': ['f2', 'mod+shift+b'] }))

      const { $comboIndex } = await import('./keybinds')

      expect($comboIndex.get().get('f2')).toEqual(['session.rename'])
      expect($comboIndex.get().get(await chord('mod+shift+b'))).toContain('workspace.newWorktree')
    })

    it('Reset of Rename and Reset All write what they write without the rule', async () => {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ 'workspace.newWorktree': ['f2'] }))

      const { resetAllBindings, resetBinding } = await import('./keybinds')

      resetBinding('session.rename')
      expect(storedDiff()).toEqual({ 'workspace.newWorktree': ['f2'] })

      resetAllBindings()
      expect(storedDiff()).toEqual({})
    })
  })

  it('treats Backspace and Delete during capture as a cleared binding', async () => {
    const keybinds = await import('./keybinds')

    expect(keybinds.captureStep('Backspace', null)).toEqual({ type: 'set', combos: [] })
    expect(keybinds.captureStep('Delete', 'mod+b')).toEqual({ type: 'set', combos: [] })
    expect(keybinds.captureStep('Escape', null)).toEqual({ type: 'cancel' })
    expect(keybinds.captureStep('b', null)).toEqual({ type: 'wait' })
    expect(keybinds.captureStep('b', 'mod+b')).toEqual({ type: 'set', combos: ['mod+b'] })
  })
})
