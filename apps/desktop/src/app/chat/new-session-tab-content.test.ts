// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { paneMirror } from '@/app/chat/pane-mirror'
import type { ClientSessionState } from '@/app/types'
import * as model from '@/components/pane-shell/tree/model'
import * as tree from '@/components/pane-shell/tree/store'
import { registry } from '@/contrib/registry'
import { clearSessionDraft } from '@/store/composer'
import * as session from '@/store/session'
import { $cronSessions, $messagingSessions, $sessions, $unlistedSessionOwnerRows } from '@/store/session'
import * as states from '@/store/session-states'
import { $sessionTiles, type TileDock } from '@/store/session-states'
import { setPortalPreferred } from '@/store/shell-variant'
import type { SessionInfo } from '@/types/hermes'

import { $workspaceIsPage } from '../routes'

import { startNewSessionBesideFocusedTab } from './focused-tab-open'
import { shouldShowIntro, useBlankTileDraft } from './intro-visibility'
import { tileCaption } from './session-tile'

// The "+" / ⌘T tab, and "New session" into a focused tab, both mint a tile
// whose session already has a row: the owner stub recorded at creation so its
// resume routes (#102792). That stub has no title, preview or messages. The tab
// read it like a real untitled conversation — captioned "Untitled session" and
// opened as an empty pane — instead of as the new session it is.

const DRAFT = 'draft-1'

function row(overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    cwd: null,
    ended_at: null,
    id: DRAFT,
    input_tokens: 0,
    is_active: true,
    last_active: 1,
    message_count: 0,
    model: null,
    output_tokens: 0,
    parent_session_id: null,
    preview: null,
    source: 'desktop',
    started_at: 1,
    title: null,
    tool_call_count: 0,
    ...overrides
  }
}

const tile = (storedSessionId: string) => ({ dir: 'center', storedSessionId }) as never

afterEach(() => {
  $sessions.set([])
  $cronSessions.set([])
  $messagingSessions.set([])
  $unlistedSessionOwnerRows.set([])
  $sessionTiles.set([])
})

describe('a new-session tab reads as a new session', () => {
  // The classic shell: the redesign names a blank stub "Untitled chat" itself (HADESK-587).
  beforeEach(() => setPortalPreferred(false))

  it('captions a fresh draft "New session", not "Untitled session"', () => {
    $sessionTiles.set([tile(DRAFT)])
    $unlistedSessionOwnerRows.set([row()])

    expect(tileCaption(DRAFT)).toBe('New session')
  })

  it('captions the same draft "New session" after a relaunch probed its blank row back', () => {
    $sessionTiles.set([tile(DRAFT)])
    $sessions.set([row()])

    expect(tileCaption(DRAFT)).toBe('New session')
  })

  it('still names a real conversation by its own title, or "Untitled session" once it has messages', () => {
    $sessionTiles.set([tile(DRAFT)])
    $sessions.set([row({ message_count: 2, title: 'Plan the launch' })])
    expect(tileCaption(DRAFT)).toBe('Plan the launch')

    $sessions.set([row({ message_count: 2 })])
    expect(tileCaption(DRAFT)).toBe('Untitled session')
  })

  it('shows the new-session intro in a draft tab, and not in a tab whose session has started', () => {
    $unlistedSessionOwnerRows.set([row()])
    const draft = renderHook(() => useBlankTileDraft(false, DRAFT))
    expect(draft.result.current).toBe(true)

    $unlistedSessionOwnerRows.set([])
    $sessions.set([row({ message_count: 4, preview: 'hello' })])
    draft.rerender()
    expect(draft.result.current).toBe(false)
  })

  it('does not treat a restored tab whose row has not resolved yet as a draft', () => {
    const { result } = renderHook(() => useBlankTileDraft(false, DRAFT))

    expect(result.current).toBe(false)
  })

  it('renders the intro for a draft tab under the same rules as main', () => {
    const tab = {
      activeSessionId: 'runtime-1',
      auxiliaryWindow: false,
      enabled: true,
      freshDraftReady: false,
      messagesEmpty: true,
      primary: false,
      routedSessionView: false,
      selectedSessionId: DRAFT,
      tileDraft: true
    }

    expect(shouldShowIntro(tab)).toBe(true)
    expect(shouldShowIntro({ ...tab, enabled: false })).toBe(false)
    expect(shouldShowIntro({ ...tab, messagesEmpty: false })).toBe(false)
    expect(shouldShowIntro({ ...tab, auxiliaryWindow: true })).toBe(false)
    expect(shouldShowIntro({ ...tab, tileDraft: false })).toBe(false)
  })
})

// "New session" with a session tab focused: the fresh chat opens as a new tab
// beside the focused one. These run on the real pane tree, so the workspace
// pane and the session-tile mirror are registered for this describe only.

const IDS = ['chat-a', 'chat-b', 'draft-a', 'busy-a', 'target', 'bot-chat']
const SESSIONS = { workspaceMode: 'sessions' } as const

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

describe('"New session" with a session tab focused opens a new tab', () => {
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

  it('opens a new tab beside the focused tab, leaving that tab and main alone', async () => {
    openTile('chat-a', 3)
    openTile('chat-b', 2)
    states.focusOpenSession('chat-a', SESSIONS)
    const open = createTile('target')

    expect(startNewSessionBesideFocusedTab(open)).toBe(true)
    await settle()

    expect(open).toHaveBeenCalledWith('center', { anchor: tilePane('chat-a'), before: tilePane('chat-b'), listed: false })
    expect(mainGroup().panes).toEqual(['workspace', tilePane('chat-a'), tilePane('target'), tilePane('chat-b')])
    expect(mainGroup().active).toBe(tilePane('target'))
    expect(session.$selectedStoredSessionId.get()).toBe('main-chat')
  })

  it('keeps an untouched untitled tab, which already is a new session', async () => {
    openTile('draft-a', 0)
    const open = createTile('target')

    expect(startNewSessionBesideFocusedTab(open)).toBe(true)
    await settle()

    expect(open).not.toHaveBeenCalled()
    expect(mainGroup().panes).toEqual(['workspace', tilePane('draft-a')])
  })

  // Main is the strip's FIRST tab to the user. Resetting it swapped out the
  // conversation they were reading, the very thing the tile branch avoids.
  it('opens a new tab beside main when main is the focused tab and holds a chat', async () => {
    openTile('chat-a', 3)
    states.frontMainIfSelected('main-chat')
    const open = createTile('target')

    expect(startNewSessionBesideFocusedTab(open)).toBe(true)
    await settle()

    expect(open).toHaveBeenCalledWith('center', { anchor: 'workspace', before: tilePane('chat-a'), listed: false })
    expect(mainGroup().panes).toEqual(['workspace', tilePane('target'), tilePane('chat-a')])
    expect(mainGroup().active).toBe(tilePane('target'))
    expect(session.$selectedStoredSessionId.get()).toBe('main-chat')
  })

  it('opens a new tab beside a lone main that holds a chat', async () => {
    const open = createTile('target')

    expect(startNewSessionBesideFocusedTab(open)).toBe(true)
    await settle()

    expect(open).toHaveBeenCalledWith('center', { anchor: 'workspace', before: null, listed: false })
    expect(mainGroup().panes).toEqual(['workspace', tilePane('target')])
    expect(session.$selectedStoredSessionId.get()).toBe('main-chat')
  })

  it('defers to main when main is the focused tab and already a blank new session', () => {
    session.$selectedStoredSessionId.set(null)
    openTile('chat-a', 3)
    tree.revealTreePane('workspace')
    tree.noteActiveTreeGroup(null)
    const open = createTile('target')

    expect(startNewSessionBesideFocusedTab(open)).toBe(false)
    expect(open).not.toHaveBeenCalled()
  })
})
