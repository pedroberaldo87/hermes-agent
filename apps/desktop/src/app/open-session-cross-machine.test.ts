// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as SessionHistory from '@/app/shell/session-history'
import { findGroupOfPane, group } from '@/components/pane-shell/tree/model'
import * as tree from '@/components/pane-shell/tree/store'
import { registry } from '@/contrib/registry'
import type { HermesConnection } from '@/global'
import type { SessionInfo } from '@/hermes'
import { $activeGatewayProfile } from '@/store/profile'
import * as session from '@/store/session'
import * as states from '@/store/session-states'
import { $sessionListSpansProfiles } from '@/store/shell-policy'
import { $shellChoice } from '@/store/shell-variant'

import { paneMirror } from './chat/pane-mirror'
import { openSession, openSessionFromPicker, openSessionIntentFromModifiers } from './open-session'
import { $workspaceIsPage, sessionRoute } from './routes'
import type { ClientSessionState } from './types'

// Session-visit history entries are covered by shell/session-history tests; this spec asserts routing only.
vi.mock('@/app/shell/session-history', async importOriginal => ({
  ...(await importOriginal<typeof SessionHistory>()),
  noteSessionVisit: vi.fn()
}))

const AIR = { connectionId: 'local', profile: 'default' }
const MAX = { connectionId: 'max', profile: 'default' }
const airConnection = { ...AIR, mode: 'local' } as HermesConnection
const maxConnection = { ...MAX, mode: 'remote', baseUrl: 'https://max.example.invalid' } as HermesConnection
const maxBucket = 'conn:max::default'
const tilesKey = 'hermes.desktop.sessionTiles.v2'
const tilePane = (id: string) => `session-tile:${id}`
const mainGroup = () => findGroupOfPane(tree.$layoutTree.get()!, 'workspace')!
const scope = (ownerRoute: typeof AIR) => ({ ownerRoute, workspaceMode: 'sessions' }) as const
const savedTiles = () =>
  (JSON.parse(localStorage.getItem(tilesKey) || '{}') as Record<string, states.SessionTile[]>)[maxBucket]
const navigate = vi.fn()

beforeAll(() => {
  const disposeWorkspace = registry.register({
    area: 'panes',
    data: { placement: 'main', uncloseable: true },
    id: 'workspace',
    render: () => null,
    title: 'Chat'
  })
  tree.watchContributedPanes()
  paneMirror({
    anchor: tile => tile.anchor,
    before: tile => tile.before,
    close: states.closeSessionTile,
    dir: tile => tile.dir,
    key: tile => tile.storedSessionId,
    minWidth: '20rem',
    prefix: 'session-tile',
    render: () => null,
    source: states.$sessionTiles,
    title: id => id
  })()
  return disposeWorkspace
})

function openTile(id: string, owner: typeof AIR) {
  states.openSessionTile(id, 'center', 'workspace', undefined, scope(owner))
  states.focusOpenSession(id, scope(owner))
}

function occupyMain(owner: typeof AIR) {
  session.setSessionOwnerHint('main-chat', owner)
  session.$selectedStoredSessionId.set('main-chat')
  states.recordSessionEventScope({ ...owner, session_id: 'main-runtime' })
  session.$activeSessionId.set('main-runtime')
  states.$sessionStates.set({ 'main-runtime': { busy: true, messages: [] } as unknown as ClientSessionState })
}

beforeEach(() => {
  navigate.mockClear()
  $shellChoice.set(true)
  localStorage.clear()
  session.setConnection(maxConnection)
  $activeGatewayProfile.set('default')
  tree.$layoutTree.set(null)
  tree.$activeTreeGroup.set(null)
  tree.declareDefaultTree(group(['workspace'], { active: 'workspace', id: 'main' }))
  $workspaceIsPage.set(false)
})

afterEach(() => {
  $shellChoice.set(null)
  session.$sessionResumeRequest.set(null)
  session.$lastReadAtBySessionId.set({})
  for (const { storedSessionId } of states.$sessionTiles.get()) {
    states.discardSessionTile(storedSessionId)
  }
  session.$activeSessionId.set(null)
  session.$selectedStoredSessionId.set(null)
  session.setSessions([])
  session.$messagingSessions.set([])
  session._resetSessionOwnerHintsForTests({ storage: true })
  states.$sessionStates.set({})
})

describe('openSession across machine owners', () => {
  it('opens Air beside the focused Max tab, then restores both owners from the saved Max tab set', async () => {
    occupyMain(MAX)
    openTile('max-chat', MAX)
    openTile('max-next', MAX)
    states.focusOpenSession('max-chat', scope(MAX))

    openSession('air-chat', navigate, 'in-place', scope(AIR))

    expect(mainGroup().panes).toEqual(['workspace', tilePane('max-chat'), tilePane('air-chat'), tilePane('max-next')])
    expect(mainGroup().active).toBe(tilePane('air-chat'))
    expect(navigate).not.toHaveBeenCalled()
    expect(session.$connection.get()).toBe(maxConnection)
    expect(session.$selectedStoredSessionId.get()).toBe('main-chat')
    expect(savedTiles()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ownerRoute: MAX, storedSessionId: 'max-chat' }),
        expect.objectContaining({
          anchor: tilePane('max-chat'),
          before: tilePane('max-next'),
          ownerRoute: AIR,
          storedSessionId: 'air-chat'
        })
      ])
    )

    // Reload the real tile reader against the same localStorage, not the original module's cache.
    vi.resetModules()
    const restored = await import('@/store/session-states')
    const restoredSession = await import('@/store/session')
    restoredSession.setConnection(airConnection)
    expect(restored.$sessionTiles.get()).toEqual([])
    restoredSession.setConnection(maxConnection)
    expect(restored.$sessionTiles.get().map(tile => [tile.storedSessionId, tile.ownerRoute])).toEqual([
      ['max-chat', MAX],
      ['max-next', MAX],
      ['air-chat', AIR]
    ])
  })

  it('opens Max beside occupied main when main belongs to Air, even with Max as the ambient connection', () => {
    occupyMain(AIR)

    openSession('max-chat', navigate, 'in-place', scope(MAX))

    expect(navigate).not.toHaveBeenCalled()
    expect(mainGroup().panes).toEqual(['workspace', tilePane('max-chat')])
    expect(mainGroup().active).toBe(tilePane('max-chat'))
    expect(session.$selectedStoredSessionId.get()).toBe('main-chat')
    expect(session.$activeSessionId.get()).toBe('main-runtime')
    expect(states.$sessionStates.get()['main-runtime']?.busy).toBe(true)
    expect(savedTiles()).toEqual([expect.objectContaining({ ownerRoute: MAX, storedSessionId: 'max-chat' })])
  })

  it('opens the other machine in the remembered sidebar split without closing its idle chat', () => {
    occupyMain(MAX)
    states.openSessionTile('max-split', 'right', 'workspace', undefined, scope(MAX))
    states.focusOpenSession('max-split', scope(MAX))

    openSession('air-chat', navigate, 'sidebar', scope(AIR))

    expect(findGroupOfPane(tree.$layoutTree.get()!, tilePane('max-split'))?.active).toBe(tilePane('air-chat'))
    expect(states.$sessionTiles.get()).toEqual(expect.arrayContaining([
      expect.objectContaining({ storedSessionId: 'max-split', ownerRoute: MAX }),
      expect.objectContaining({ storedSessionId: 'air-chat', ownerRoute: AIR })
    ]))
    expect(navigate).not.toHaveBeenCalled()
  })

  it('uses the list connection for an untagged Max row when the focused tab belongs to Air', () => {
    openTile('air-chat', AIR)
    session.setSessions([{ id: 'max-chat', profile: 'default' } as SessionInfo])

    openSession('max-chat', navigate)

    expect(mainGroup().panes).toEqual(['workspace', tilePane('air-chat'), tilePane('max-chat')])
    expect(mainGroup().active).toBe(tilePane('max-chat'))
    expect(navigate).not.toHaveBeenCalled()
    expect(savedTiles()).toContainEqual(expect.objectContaining({ ownerRoute: MAX, storedSessionId: 'max-chat' }))
  })

  it('still replaces a focused Max tab with another Max profile, even if main belongs to Air', () => {
    occupyMain(AIR)
    openTile('max-chat', MAX)
    const otherProfile = { ...MAX, profile: 'research' }

    openSession('max-next', navigate, 'in-place', scope(otherProfile))

    expect(mainGroup().panes).toEqual(['workspace', tilePane('max-next')])
    expect(mainGroup().active).toBe(tilePane('max-next'))
    expect(navigate).not.toHaveBeenCalled()
    expect(savedTiles()).toEqual([expect.objectContaining({ ownerRoute: otherProfile, storedSessionId: 'max-next' })])
  })

  it('still routes a same-machine selection into focused main', () => {
    occupyMain(AIR)

    openSession('air-chat', navigate, 'in-place', scope(AIR))

    expect(navigate).toHaveBeenCalledWith(sessionRoute('air-chat', AIR))
    expect(mainGroup().panes).toEqual(['workspace'])
  })

  it('fronts an already-open Air tab without moving it or replacing the Max tab', () => {
    occupyMain(MAX)
    openTile('air-chat', AIR)
    openTile('max-chat', MAX)
    const before = savedTiles()

    openSession('air-chat', navigate, 'in-place', scope(AIR))

    expect(mainGroup().panes).toEqual(['workspace', tilePane('air-chat'), tilePane('max-chat')])
    expect(mainGroup().active).toBe(tilePane('air-chat'))
    expect(navigate).not.toHaveBeenCalled()
    expect(savedTiles()).toEqual(before)

    states.focusOpenSession('max-chat', scope(MAX))
    session.setSessions([
      {
        connection_id: AIR.connectionId,
        profile: AIR.profile,
        id: 'air-tip',
        _lineage_root_id: 'air-chat'
      } as SessionInfo
    ])
    openSession('air-tip', navigate, 'in-place', scope(AIR))

    expect(mainGroup().active).toBe(tilePane('air-chat'))
    expect(navigate).not.toHaveBeenCalled()
    expect(savedTiles()).toEqual(before)
  })

  it('fronts the Air conversation already in main instead of creating another Air tab', () => {
    occupyMain(AIR)
    openTile('max-chat', MAX)

    openSession('main-chat', navigate, 'in-place', scope(AIR))

    expect(mainGroup().panes).toEqual(['workspace', tilePane('max-chat')])
    expect(mainGroup().active).toBe('workspace')
    expect(navigate).not.toHaveBeenCalled()
  })

  it('fronts a pinned Air conversation through an alias loaded only outside recents', () => {
    occupyMain(MAX)
    openTile('air-root', AIR)
    openTile('max-chat', MAX)
    const before = savedTiles()
    session.$messagingSessions.set([
      { id: 'air-tip', _lineage_root_id: 'air-root', connection_id: 'local', profile: 'default' } as SessionInfo
    ])

    openSession('air-tip', navigate, 'in-place', scope(AIR))

    expect(mainGroup().active).toBe(tilePane('air-root'))
    expect(savedTiles()).toEqual(before)
    expect(navigate).not.toHaveBeenCalled()
  })

  it('does not open or reassign a same-ID Max tab when the Air twin is selected', () => {
    expect($sessionListSpansProfiles.get()).toBe(true)
    openTile('max-chat', MAX)
    openTile('max-next', MAX)
    const before = savedTiles()

    openSession('max-chat', navigate, 'in-place', scope(AIR))

    expect(mainGroup().active).toBe(tilePane('max-next'))
    expect(navigate).not.toHaveBeenCalled()
    expect(savedTiles()).toEqual(before)
  })

  it('does not front a Max tab through an Air compression alias', () => {
    expect($sessionListSpansProfiles.get()).toBe(true)
    openTile('max-chat', MAX)
    openTile('max-next', MAX)
    session.setSessions([
      {
        connection_id: AIR.connectionId,
        profile: AIR.profile,
        id: 'air-tip',
        _lineage_root_id: 'max-chat'
      } as SessionInfo
    ])

    openSession('air-tip', navigate, 'in-place', scope(AIR))

    expect(mainGroup().active).toBe(tilePane('max-next'))
    expect(navigate).not.toHaveBeenCalled()
    expect(savedTiles()).toEqual([
      expect.objectContaining({ ownerRoute: MAX, storedSessionId: 'max-chat' }),
      expect.objectContaining({ ownerRoute: MAX, storedSessionId: 'max-next' })
    ])
  })

  it('reselects a compacted main conversation using the admitted owner and the root URL id', () => {
    const priorHash = window.location.hash
    try {
      occupyMain(AIR)
      window.history.replaceState(null, '', `#${sessionRoute('air-root')}`)
      session.$messagingSessions.set([{
        id: 'main-chat', connection_id: 'local', profile: 'default',
        _lineage_root_id: 'air-root', _lineage_ids: ['air-root', 'main-chat']
      } as SessionInfo])

      openSessionFromPicker('main-chat', navigate)

      expect(session.$sessionResumeRequest.get()).toMatchObject({ sessionId: 'air-root', ownerRoute: AIR })
      expect(navigate).not.toHaveBeenCalled()
    } finally {
      window.history.replaceState(null, '', priorHash || window.location.pathname)
    }
  })

  it('does not mark an ambiguous listed alias as read or enqueue it from the picker', () => {
    session.$sessions.set([
      { id: 'air-tip', connection_id: 'local', profile: 'default', _lineage_root_id: 'shared-root' } as SessionInfo,
      { id: 'max-tip', connection_id: 'max', profile: 'default', _lineage_root_id: 'shared-root' } as SessionInfo
    ])

    openSessionFromPicker('air-tip', navigate)

    expect(session.$sessionResumeRequest.get()).toBeNull()
    expect(session.$lastReadAtBySessionId.get()).toEqual({})
    expect(navigate).not.toHaveBeenCalled()
  })

  it('keeps the route into an unoccupied main draft', () => {
    openSession('air-chat', navigate, 'in-place', scope(AIR))

    expect(navigate).toHaveBeenCalledWith(sessionRoute('air-chat', AIR))
    expect(mainGroup().panes).toEqual(['workspace'])
  })

  it.each([undefined, MAX])('uses blank main for ⌘K without replacing the focused Max chat (owner %j)', owner => {
    openTile('max-chat', MAX)
    if (owner) {
      session.setSessions([{ id: 'max-next', connection_id: owner.connectionId, profile: owner.profile } as SessionInfo])
    }

    openSessionFromPicker('max-next', navigate, openSessionIntentFromModifiers({}, 'stack'))

    expect(mainGroup().panes).toEqual(['workspace', tilePane('max-chat')])
    expect(savedTiles()).toEqual([expect.objectContaining({ ownerRoute: MAX, storedSessionId: 'max-chat' })])
    expect(navigate).toHaveBeenCalledWith(sessionRoute('max-next', owner))
    const resume = session.$sessionResumeRequest.get()
    expect(resume?.sessionId).toBe('max-next')
    expect(resume?.ownerRoute).toEqual(owner)
  })

  it('fronts an existing ⌘K target instead of resuming it in blank main', () => {
    openTile('max-existing', MAX)
    openTile('max-chat', MAX)
    const before = savedTiles()

    openSessionFromPicker('max-existing', navigate, openSessionIntentFromModifiers({}, 'stack'))

    expect(mainGroup().active).toBe(tilePane('max-existing'))
    expect(savedTiles()).toEqual(before)
    expect(navigate).not.toHaveBeenCalled()
    expect(session.$sessionResumeRequest.get()).toBeNull()
  })

  it('preserves an untouched Max draft when opening an Air chat from the list', () => {
    openTile('max-draft', MAX)
    states.patchSessionTile('max-draft', { runtimeId: 'draft-runtime' })
    states.$sessionStates.set({ 'draft-runtime': { busy: false, messages: [] } as unknown as ClientSessionState })

    openSession('air-chat', navigate, 'in-place', scope(AIR))

    expect(mainGroup().panes).toEqual(['workspace', tilePane('max-draft'), tilePane('air-chat')])
    expect(mainGroup().active).toBe(tilePane('air-chat'))
    expect(navigate).not.toHaveBeenCalled()
  })

  it('still spends an untouched Max draft on another Max chat', () => {
    openTile('max-draft', MAX)
    states.patchSessionTile('max-draft', { runtimeId: 'draft-runtime' })
    states.$sessionStates.set({ 'draft-runtime': { busy: false, messages: [] } as unknown as ClientSessionState })

    openSession('max-chat', navigate, 'in-place', scope(MAX))

    expect(mainGroup().panes).toEqual(['workspace', tilePane('max-chat')])
    expect(mainGroup().active).toBe(tilePane('max-chat'))
    expect(navigate).not.toHaveBeenCalled()
  })

  it('keeps ⌘-click stacking instead of replacing a same-machine tab', () => {
    openTile('max-chat', MAX)

    openSession('max-next', navigate, openSessionIntentFromModifiers({ metaKey: true }), scope(MAX))

    expect(mainGroup().panes).toEqual(['workspace', tilePane('max-chat'), tilePane('max-next')])
    expect(mainGroup().active).toBe(tilePane('max-next'))
  })
})
