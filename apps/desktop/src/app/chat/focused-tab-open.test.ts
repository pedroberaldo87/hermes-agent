// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { paneMirror } from '@/app/chat/pane-mirror'
import type { ClientSessionState } from '@/app/types'
import * as model from '@/components/pane-shell/tree/model'
import * as tree from '@/components/pane-shell/tree/store'
import { registry } from '@/contrib/registry'
import { clearSessionDraft } from '@/store/composer'
import * as session from '@/store/session'
import * as states from '@/store/session-states'
import type { TileDock } from '@/store/session-states'

import { openSession, type OpenSessionNavigate } from '../open-session'
import { $workspaceIsPage } from '../routes'
import { SESSION_VISIT_STATE_KEY } from '../shell/session-history'

import { startNewSessionBesideFocusedTab } from './focused-tab-open'

// A plain click on a session (sidebar row, switcher, picker) belongs to the tab
// the user is in. Routing it into main instead replaced whichever tab happened
// to hold main — a tab the user neither picked nor could identify, and one that
// moves whenever main is closed and a neighbour is promoted into it.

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
    source: states.$sessionTiles,
    key: tile => tile.storedSessionId,
    prefix: 'session-tile',
    dir: tile => tile.dir ?? 'center',
    anchor: tile => tile.anchor,
    before: tile => tile.before,
    minWidth: '20rem',
    title: id => id,
    render: () => null,
    close: states.closeSessionTile
  })()

  return disposeWorkspace
})

const IDS = ['chat-a', 'chat-b', 'draft-a', 'busy-a', 'target', 'bot-chat']
const SESSIONS = { workspaceMode: 'sessions' } as const
const BOT = { workspaceMode: 'bots', workspaceOwnerKey: 'local::emp', workspaceTabTitle: 'Bot Chat' } as const

function state(messages: number, busy = false): ClientSessionState {
  return { busy, messages: Array.from({ length: messages }, (_, i) => ({ id: `m${i}` })) } as ClientSessionState
}

function openTile(
  id: string,
  messages: number,
  { busy = false, dir = 'center' }: { busy?: boolean; dir?: TileDock } = {}
) {
  states.openSessionTile(id, dir, 'workspace', undefined, SESSIONS)
  states.patchSessionTile(id, { runtimeId: `rt-${id}` })
  states.$sessionStates.set({ ...states.$sessionStates.get(), [`rt-${id}`]: state(messages, busy) })
  states.focusOpenSession(id, SESSIONS)
}

const tilePane = (id: string) => `session-tile:${id}`
const groupOf = (paneId: string) => model.findGroupOfPane(tree.$layoutTree.get()!, paneId)
const mainGroup = () => groupOf('workspace')!

function reset() {
  IDS.forEach(id => states.discardSessionTile(id))
  IDS.forEach(id => clearSessionDraft(id))
  states.$sessionStates.set({})
  tree.$layoutTree.set(null)
  tree.$activeTreeGroup.set(null)
  session.$selectedStoredSessionId.set(null)
  session.$activeSessionId.set(null)
  session.setSessions([])
  $workspaceIsPage.set(false)
  window.localStorage.clear()

  // Drain the ⌘⇧T stack so one test's closed tab never reopens in the next.
  for (let i = 0; i < 20; i++) {
    states.reopenLastClosedTile()
  }

  IDS.forEach(id => states.discardSessionTile(id))
}

describe('a plain session click opens in the focused tab', () => {
  const mainRoute = '/main-chat'
  const navigateToRoute = vi.fn()
  const recordVisit = vi.fn()
  const navigate: OpenSessionNavigate = (to, options) => {
    if (to === mainRoute && options?.state !== undefined) {
      recordVisit(to, options)
    } else {
      navigateToRoute(to)
    }
  }

  beforeEach(() => {
    reset()
    navigateToRoute.mockClear()
    recordVisit.mockClear()
    window.history.replaceState(null, '', `#${mainRoute}`)
    tree.declareDefaultTree(model.group(['workspace'], { active: 'workspace', id: 'main' }))
    session.$selectedStoredSessionId.set('main-chat')
  })

  afterEach(() => {
    reset()
    window.history.replaceState(null, '', '/')
  })

  it('takes the focused tab’s slot and leaves main alone', () => {
    openTile('chat-a', 3)
    openTile('chat-b', 2)
    states.focusOpenSession('chat-a', SESSIONS)

    openSession('target', navigate)

    expect(navigateToRoute).not.toHaveBeenCalled()
    expect(mainGroup().panes).toEqual(['workspace', tilePane('target'), tilePane('chat-b')])
    expect(mainGroup().active).toBe(tilePane('target'))
    expect(session.$selectedStoredSessionId.get()).toBe('main-chat')
  })

  it('uses the focused tab when the sidebar has no split to target', () => {
    openTile('chat-a', 3)

    openSession('target', navigate, 'sidebar')

    expect(navigateToRoute).not.toHaveBeenCalled()
    expect(mainGroup().panes).toEqual(['workspace', tilePane('target')])
    expect(mainGroup().active).toBe(tilePane('target'))
    expect(session.$selectedStoredSessionId.get()).toBe('main-chat')
  })

  it('records a replacement after the previous visit and does not record a reselect', () => {
    openTile('chat-b', 2)
    openTile('chat-a', 3)

    openSession('chat-b', navigate)
    openSession('target', navigate)
    openSession('target', navigate)

    expect(recordVisit.mock.calls).toEqual([
      [mainRoute, { state: { [SESSION_VISIT_STATE_KEY]: { scope: SESSIONS, sessionId: 'chat-b' } } }],
      [mainRoute, { state: { [SESSION_VISIT_STATE_KEY]: { scope: SESSIONS, sessionId: 'target' } } }]
    ])
    expect(navigateToRoute).not.toHaveBeenCalled()
  })

  it('gives the replaced chat back with ⌘⇧T, in its old slot', () => {
    openTile('chat-a', 3)

    openSession('target', navigate)
    states.reopenLastClosedTile()

    expect(mainGroup().panes).toEqual(['workspace', tilePane('chat-a'), tilePane('target')])
  })

  it('spends an untouched untitled tab without an undo entry', () => {
    openTile('draft-a', 0)

    openSession('target', navigate)
    expect(mainGroup().panes).toEqual(['workspace', tilePane('target')])

    states.reopenLastClosedTile()
    expect(mainGroup().panes).toEqual(['workspace', tilePane('target')])
  })

  it('keeps a busy chat streaming in the background', () => {
    openTile('busy-a', 1, { busy: true })

    openSession('target', navigate)

    expect(mainGroup().panes).toEqual(['workspace', tilePane('target')])
    expect(states.$sessionStates.get()['rt-busy-a']?.busy).toBe(true)
  })

  it('replaces a lone tab inside its own zone instead of collapsing the zone', () => {
    openTile('chat-a', 3, { dir: 'right' })
    const zone = groupOf(tilePane('chat-a'))!.id
    expect(zone).not.toBe(mainGroup().id)

    openSession('target', navigate)

    expect(navigateToRoute).not.toHaveBeenCalled()
    expect(groupOf(tilePane('target'))?.id).toBe(zone)
    expect(groupOf(tilePane('target'))?.panes).toEqual([tilePane('target')])
    expect(mainGroup().panes).toEqual(['workspace'])
  })

  it('still loads into main when main is the focused tab', () => {
    openTile('chat-a', 3)
    states.frontMainIfSelected('main-chat')

    openSession('target', navigate)

    expect(navigateToRoute).toHaveBeenCalledWith('/target')
    expect(recordVisit).not.toHaveBeenCalled()
    expect(mainGroup().panes).toEqual(['workspace', tilePane('chat-a')])
  })

  it('fronts a chat already open in another tab instead of duplicating it', () => {
    openTile('chat-b', 2)
    openTile('chat-a', 3)

    openSession('chat-b', navigate)

    expect(navigateToRoute).not.toHaveBeenCalled()
    expect(mainGroup().panes).toEqual(['workspace', tilePane('chat-b'), tilePane('chat-a')])
    expect(mainGroup().active).toBe(tilePane('chat-b'))
  })

  it('opens a Bot roster click in the focused tab, keeping the Bot scope on the new tab', () => {
    openTile('chat-a', 3)
    openTile('chat-b', 2)
    states.focusOpenSession('chat-a', SESSIONS)

    openSession('bot-chat', navigate, 'in-place', BOT)

    expect(navigateToRoute).not.toHaveBeenCalled()
    expect(mainGroup().panes).toEqual(['workspace', tilePane('bot-chat'), tilePane('chat-b')])
    expect(mainGroup().active).toBe(tilePane('bot-chat'))

    const tile = states.$sessionTiles.get().find(t => t.storedSessionId === 'bot-chat')
    expect(tile?.workspaceMode).toBe('bots')
    expect(tile?.workspaceOwnerKey).toBe(BOT.workspaceOwnerKey)
  })

  it('fronts main for a Bot roster click on the chat main already holds (#125899)', () => {
    session.$selectedStoredSessionId.set('bot-chat')
    openTile('chat-a', 3)

    openSession('bot-chat', navigate, 'in-place', BOT)

    expect(mainGroup().panes).toEqual(['workspace', tilePane('chat-a')])
    expect(mainGroup().active).toBe('workspace')
  })

  it('replaces a focused Bot tab with a plain session click', () => {
    states.openSessionTile('bot-chat', 'center', 'workspace', undefined, BOT)
    states.patchSessionTile('bot-chat', { runtimeId: 'rt-bot-chat' })
    states.$sessionStates.set({ ...states.$sessionStates.get(), 'rt-bot-chat': state(4) })
    states.focusOpenSession('bot-chat', BOT)

    openSession('target', navigate)

    expect(navigateToRoute).not.toHaveBeenCalled()
    expect(mainGroup().panes).toEqual(['workspace', tilePane('target')])
  })

  it('keeps ⌘-click as a new tab beside the focused one', () => {
    openTile('chat-a', 3)

    openSession('target', navigate, 'tab')

    expect(mainGroup().panes).toEqual(['workspace', tilePane('chat-a'), tilePane('target')])
  })
})

describe('"New session" with a named owner opens a new tab beside the focused tab', () => {
  // Stands in for useSessionActions().openNewSessionTile: the backend create is
  // async, then the tile opens at the requested slot and takes focus.
  const createTile = (id: string) =>
    vi.fn(async (_dir: TileDock, options: { anchor: string; before: null | string }) => {
      await Promise.resolve()
      states.openSessionTile(id, 'center', options.anchor, options.before, SESSIONS)
      states.patchSessionTile(id, { runtimeId: `rt-${id}` })
      states.$sessionStates.set({ ...states.$sessionStates.get(), [`rt-${id}`]: state(0) })
      states.focusOpenSession(id, SESSIONS)
    })

  const settle = () => new Promise(resolve => setTimeout(resolve, 0))

  beforeEach(() => {
    reset()
    tree.declareDefaultTree(model.group(['workspace'], { active: 'workspace', id: 'main' }))
    session.$selectedStoredSessionId.set('main-chat')
  })

  afterEach(reset)

  // The redesigned sidebar's agent picker and per-agent "+" name their agent; the tab rule is the
  // same, and the named owner reaches the tile instead of the default the tile would resolve.
  const ROUTE = { connectionId: 'beta', profile: 'research' }

  it('passes a named owner to the new tab beside the focused tab', async () => {
    openTile('chat-a', 3)
    const open = createTile('target')

    expect(startNewSessionBesideFocusedTab(open, { route: ROUTE })).toBe(true)
    await settle()

    expect(open).toHaveBeenCalledWith('center', {
      route: ROUTE,
      anchor: tilePane('chat-a'),
      before: null,
      listed: false
    })
    expect(mainGroup().panes).toEqual(['workspace', tilePane('chat-a'), tilePane('target')])
  })

  it('passes a named owner to the new tab beside a focused main that holds a chat', async () => {
    const open = createTile('target')

    expect(startNewSessionBesideFocusedTab(open, { profile: 'research' })).toBe(true)
    await settle()

    expect(open).toHaveBeenCalledWith('center', {
      profile: 'research',
      anchor: 'workspace',
      before: null,
      listed: false
    })
  })

  it('opens a named agent beside an untouched draft instead of keeping a draft of another owner', async () => {
    openTile('draft-a', 0)
    const open = createTile('target')

    expect(startNewSessionBesideFocusedTab(open, { route: ROUTE })).toBe(true)
    await settle()

    expect(open).toHaveBeenCalledWith('center', {
      route: ROUTE,
      anchor: tilePane('draft-a'),
      before: null,
      listed: false
    })
  })
})
