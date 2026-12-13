import { afterEach, describe, expect, it } from 'vitest'

import { $apiRequestScope } from '@/api/client'
import { makeSessionInfo } from '@/test/session-info'

import { ambiguousSessionIds, simplifiedPins } from './simplified-session-model'

afterEach(() => {
  $apiRequestScope.set({ connectionId: null, profile: null })
})

describe('ambiguousSessionIds', () => {
  it('does not flag an untagged ambient row and its local-tagged copy as twins', () => {
    $apiRequestScope.set({ connectionId: null, profile: 'default' })
    const bare = makeSessionInfo({ id: 'same', profile: 'default' })
    const local = makeSessionInfo({ connection_id: 'local', id: 'same', profile: 'default' })

    expect(ambiguousSessionIds([bare, local]).has('same')).toBe(false)
  })

  it('normalizes an untagged row to the ambient remote owner, not to local', () => {
    $apiRequestScope.set({ connectionId: 'remote-a', profile: 'default' })
    const bare = makeSessionInfo({ id: 'same', profile: 'default' })
    const remote = makeSessionInfo({ connection_id: 'remote-a', id: 'same', profile: 'default' })
    const local = makeSessionInfo({ connection_id: 'local', id: 'same', profile: 'default' })

    expect(ambiguousSessionIds([bare, remote]).has('same')).toBe(false)
    expect(ambiguousSessionIds([bare, local]).has('same')).toBe(true)
  })

  it('flags a local row and its same-id remote twin, however local is spelled', () => {
    const remote = makeSessionInfo({ connection_id: 'remote-b', id: 'same', profile: 'default' })

    for (const connectionId of [null, 'local']) {
      $apiRequestScope.set({ connectionId, profile: 'default' })

      expect(
        ambiguousSessionIds([makeSessionInfo({ id: 'same', profile: 'default' }), remote]).has('same')
      ).toBe(true)
      expect(
        ambiguousSessionIds([makeSessionInfo({ connection_id: 'local', id: 'same', profile: 'default' }), remote]).has(
          'same'
        )
      ).toBe(true)
    }
  })

  it('collapses a bare row and its local-tagged copy when local is spelled explicitly', () => {
    $apiRequestScope.set({ connectionId: 'local', profile: 'default' })
    const bare = makeSessionInfo({ id: 'same', profile: 'default' })
    const local = makeSessionInfo({ connection_id: 'local', id: 'same', profile: 'default' })

    expect(ambiguousSessionIds([bare, local]).has('same')).toBe(false)
  })

  it('still flags genuine same-ID twins on different machines and in different profiles', () => {
    $apiRequestScope.set({ connectionId: 'local', profile: 'default' })

    expect(
      ambiguousSessionIds([
        makeSessionInfo({ connection_id: 'remote-a', id: 'same', profile: 'default' }),
        makeSessionInfo({ connection_id: 'remote-b', id: 'same', profile: 'default' })
      ]).has('same')
    ).toBe(true)
    expect(
      ambiguousSessionIds([
        makeSessionInfo({ id: 'same', profile: 'default' }),
        makeSessionInfo({ id: 'same', profile: 'research' })
      ]).has('same')
    ).toBe(true)
  })
})

describe('Portal pins', () => {
  it.each(['local', 'max'])('reads numeric and boolean flags for the same conversation on %s', owner => {
    const tip = makeSessionInfo({ connection_id: owner, id: 'tip', profile: 'default', _lineage_root_id: 'root' })
    for (const pinned of [true, 1, false, 0, undefined]) {
      const row = { ...tip, pinned } as typeof tip
      expect(simplifiedPins([row], [], new Set(), undefined, owner)).toEqual(
        pinned === true || pinned === 1 ? [row] : []
      )
      expect(simplifiedPins([row], ['root'], new Set(), undefined, owner)).toEqual(
        pinned === false || pinned === 0 ? [] : [row]
      )
    }
  })

  it('orders confirmed pins independently of the active gateway mirror and keeps owner/profile twins', () => {
    const chat = (connection_id: string, profile: string, id: string, started_at: number) =>
      makeSessionInfo({ connection_id, profile, id, started_at, _lineage_root_id: 'root', pinned: true })
    const air = chat('local', 'default', 'air-tip', 1)
    const max = chat('max', 'default', 'max-tip', 2)
    const twin = chat('max', 'work', 'max-other-tip', 2)
    const next = makeSessionInfo({ connection_id: 'local', id: 'next', started_at: 3, pinned: true })
    const expected = [next, max, twin, air]
    expect(simplifiedPins([air, twin, max, next], ['root'], new Set(), undefined, 'local')).toEqual(expected)
    expect(simplifiedPins([twin, next, air, max], ['next', 'root'], new Set(), undefined, 'max')).toEqual(expected)
  })

  it('does not treat a bare cached hint or pending write as a remote twin pin', () => {
    const air = makeSessionInfo({ connection_id: 'local', id: 'tip', _lineage_root_id: 'root' })
    const max = makeSessionInfo({ connection_id: 'max', id: 'other-tip', _lineage_root_id: 'root' })
    expect(simplifiedPins([max], ['root'], new Set(), undefined, 'local')).toEqual([])
    expect(simplifiedPins([air, max], ['root'], new Set(), undefined, 'local')).toEqual([])
    expect(simplifiedPins([{ ...max, pinned: true }], [], new Set(['root']), undefined, 'local')).toHaveLength(1)
  })
})
