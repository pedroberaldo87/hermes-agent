import { render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { hermesApi } from '@/api/client'
import type * as ApiClient from '@/api/client'
import { probeStoredSession } from '@/app/session/hooks/use-session-actions/utils'
import { createClientSessionState } from '@/lib/chat-runtime'
import { stashSessionDraft } from '@/store/composer'
import { $projectTree } from '@/store/project-tree'
import {
  $activeSessionId,
  $activeSessionStoredIdRotation,
  $selectedStoredSessionId,
  $sessionResumeRequest,
  $sessions,
  $unlistedSessionOwnerRows,
  _resetSessionOwnerHintsForTests,
  applySessionTitle,
  requestSessionResume
} from '@/store/session'
import { $sessionStates, $sessionTiles, publishSessionState } from '@/store/session-states'
import { setPortalPreferred } from '@/store/shell-variant'
import type { SessionInfo } from '@/types/hermes'

vi.mock('@/api/client', async importOriginal => ({
  ...(await importOriginal<typeof ApiClient>()),
  hermesApi: vi.fn()
}))
// Caption tests run the real controller and pane mirror, not discovery of
// every bundled plugin at import time (including the desktop plugin SDK).
vi.mock('@/contrib/plugins', () => ({ discoverBundledPlugins: () => {} }))

const { registry } = await import('@/contrib/registry')
await import('./controller')

const air = { connectionId: 'lab-air', profile: 'default' }
const max = { connectionId: 'lab-max', profile: 'default' }
const tipActivity = { started_at: 1_780_000_000, last_active: 1_780_000_010 }
let sequence = 0
let root: string
let tip: string
const continuation = () => ({ _lineage_ids: [root, tip], _lineage_root_id: root, id: tip })

const row = (id: string, title: string | null, extra: Partial<SessionInfo> = {}): SessionInfo => ({
  connection_id: air.connectionId,
  cwd: null,
  ended_at: null,
  id,
  input_tokens: 0,
  is_active: false,
  last_active: 1,
  message_count: 4,
  model: null,
  output_tokens: 0,
  parent_session_id: null,
  preview: null,
  profile: air.profile,
  source: 'desktop',
  started_at: 1,
  title,
  tool_call_count: 0,
  ...extra
})

const showMain = (id: string, owner = air) => {
  requestSessionResume(id, owner)
  $selectedStoredSessionId.set(id)
}

const showAdditional = (id: string, owner = air) => $sessionTiles.set([{ ownerRoute: owner, storedSessionId: id }])
const showProjects = (...rows: SessionInfo[]) => $projectTree.set([
  { id: 'lab-project', label: 'Lab project', path: null, previewSessions: rows, repos: [], sessionCount: rows.length }
])

function caption(paneId: string): string {
  const pane = registry.getArea('panes').find(candidate => candidate.id === paneId)
  expect(pane).toBeDefined()
  if (!pane) {
    throw new Error(`Missing pane ${paneId}`)
  }
  const node = (pane.data as { tabTitle?: () => ReactNode }).tabTitle?.()
  if (node == null) {
    return pane.title ?? ''
  }

  const rendered = render(<>{node}</>)
  try {
    return rendered.container.textContent ?? ''
  } finally {
    rendered.unmount()
  }
}

beforeEach(() => {
  sequence += 1
  root = `saved-root-${sequence}`
  tip = `saved-tip-${sequence}`
  setPortalPreferred(true)
})
afterEach(() => {
  $selectedStoredSessionId.set(null)
  $activeSessionId.set(null)
  $activeSessionStoredIdRotation.set(null)
  $sessionResumeRequest.set(null)
  $sessionTiles.set([])
  $sessionStates.set({})
  $sessions.set([])
  $projectTree.set([])
  $unlistedSessionOwnerRows.set([])
  _resetSessionOwnerHintsForTests({ storage: true })
  for (const id of [null, root, tip, 'another-chat']) {
    stashSessionDraft(id, '', [])
  }
  setPortalPreferred(false)
  vi.mocked(hermesApi).mockReset()
})

describe.each([
  { surface: 'main tab', show: showMain, read: (_id: string) => caption('workspace') },
  { surface: 'additional tab', show: showAdditional, read: (id: string) => caption(`session-tile:${id}`) }
])('Portal $surface', ({ show, read }) => {
  it('shows the manual continuation when the old-id detail returns after the list', async () => {
    let deliver!: (row: unknown) => void
    vi.mocked(hermesApi).mockReturnValueOnce(new Promise(resolve => { deliver = resolve }))
    show(root)
    const pending = probeStoredSession(root, air)
    const live = row(tip, 'Manual continuation', { ...continuation(), pinned: true, title_source: 'user' })
    $sessions.set([live])
    expect(read(root)).toBe('Manual continuation')
    deliver({ ...row(root, null), pinned: 1 })
    await expect(pending).resolves.toEqual({ status: 'found', session: live })
    expect(read(root)).toBe('Manual continuation')
    expect($sessions.get()).toEqual([live])
  })

  it('adopts the continuation when the list arrives after the cold detail', async () => {
    const blank = row(root, null)
    $sessions.set([blank, row(root, 'Other machine', { connection_id: max.connectionId })])
    vi.mocked(hermesApi).mockResolvedValueOnce({ ...blank, pinned: 1 })
    show(root)
    expect(read(root)).toBe('Untitled chat')
    await expect(probeStoredSession(root, air)).resolves.toMatchObject({
      status: 'found', session: { id: root, pinned: true }
    })
    expect(hermesApi).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: `/api/sessions/${root}?profile=default`, connectionId: air.connectionId
    }))

    $sessions.set([row(tip, 'Late continuation', { ...continuation(), pinned: true, title_source: 'user' })])
    expect(read(root)).toBe('Late continuation')
  })

  it('keeps the acknowledged rename or clear ahead of stale rows for the same segment', () => {
    const stale = row(tip, 'Before F2', { ...continuation(), title_source: 'user' })
    $sessions.set([stale])
    show(root)
    expect(read(root)).toBe('Before F2')
    applySessionTitle(tip, 'After F2')
    expect(read(root)).toBe('After F2')
    $sessions.set([stale])
    expect.soft(read(root)).toBe('After F2')
    applySessionTitle(tip, null)
    $sessions.set([stale])
    expect(read(root)).toBe('Untitled chat')
  })

  it.each([
    { newerSource: 'Projects', setNewer: showProjects, setOlder: (...rows: SessionInfo[]) => $sessions.set(rows) },
    { newerSource: 'Recents', setNewer: (...rows: SessionInfo[]) => $sessions.set(rows), setOlder: showProjects }
  ])('keeps the newer $newerSource title across a conflicting projection and a list gap', ({ setNewer, setOlder }) => {
    const older = row(tip, 'Earlier title', { ...continuation(), ...tipActivity, title_source: 'user' })
    const newer = { ...older, title: 'Updated title', last_active: tipActivity.last_active + 10 }
    setOlder(older)
    setNewer(newer)
    show(root)
    expect.soft(read(root)).toBe('Updated title')

    setOlder()
    expect(read(root)).toBe('Updated title')
    setOlder(older)
    expect.soft(read(root)).toBe('Updated title')
    setNewer()
    expect(read(root)).toBe('Updated title')
  })

  it('keeps scoped F2 and clear receipts ahead of stale titles from both projections', () => {
    const recent = row(tip, 'Stale Recents', { ...continuation(), ...tipActivity, title_source: 'user' })
    const project = { ...recent, title: 'Stale Projects', last_active: tipActivity.last_active + 10 }
    $sessions.set([recent])
    showProjects(project)
    show(root)
    applySessionTitle(tip, 'After F2', air)
    $sessions.set([recent])
    showProjects(project)
    expect(read(root)).toBe('After F2')

    applySessionTitle(tip, null, air)
    $sessions.set([recent])
    showProjects(project)
    expect(read(root)).toBe('Untitled chat')
  })

  it('keeps the saved name when a refresh temporarily unlists the chat', () => {
    $sessions.set([row(root, 'Air title')])
    show(root)
    expect(read(root)).toBe('Air title')
    stashSessionDraft(root, 'Unsent next message', [])
    $sessions.set([])
    expect(read(root)).toBe('Air title')
  })

  it('keeps the saved name when a refresh returns a blank row or only a preview', () => {
    $sessions.set([row(root, 'Air title')])
    show(root)
    expect(read(root)).toBe('Air title')
    $sessions.set([row(root, null)])
    expect.soft(read(root)).toBe('Air title')
    $sessions.set([row(root, null, { preview: 'Older preview' })])
    expect(read(root)).toBe('Air title')
  })

  it('takes the renamed compression tip over its older root and keeps the name on resume', () => {
    $sessions.set([row(root, 'Root title', { ended_at: 2, title_source: 'user' })])
    show(root)
    expect(read(root)).toBe('Root title')
    $sessions.set([
      row(root, 'Root title', { ended_at: 2, title_source: 'user' }),
      row(tip, 'Continuation title', { ...continuation(), title_source: 'user' })
    ])
    expect.soft(read(root)).toBe('Continuation title')
    applySessionTitle(tip, 'Renamed continuation')
    expect.soft(read(root)).toBe('Renamed continuation')
    $sessions.set([row(root, 'Root title', { ended_at: 2 })])
    expect.soft(read(root)).toBe('Renamed continuation')
    $sessions.set([])
    show('another-chat')
    show(tip)
    expect(read(tip)).toBe('Renamed continuation')
  })

  it('never resolves a twin from another connection or profile', () => {
    $sessions.set([
      row(root, 'Air other profile', { profile: 'work' }),
      row(root, 'Max title', { connection_id: max.connectionId }),
      row(root, 'Air title')
    ])
    show(root)
    expect.soft(read(root)).toBe('Air title')
    show(root, max)
    expect.soft(read(root)).toBe('Max title')
    $sessions.set([row(root, 'Air title')])
    expect.soft(read(root)).toBe('Max title')
    show(root)
    expect(read(root)).toBe('Air title')
  })

  it('does not apply an ownerless rename receipt to a twin on another machine', () => {
    $sessions.set([row(root, 'Air title'), row(root, 'Max title', { connection_id: max.connectionId })])
    show(root)
    expect(read(root)).toBe('Air title')
    // No owner proof in this receipt. The next scoped list update can rename Air.
    applySessionTitle(root, 'Renamed on Air')
    show(root, max)
    expect.soft(read(root)).toBe('Max title')
    $sessions.set([row(root, 'Renamed on Air'), row(root, 'Max title', { connection_id: max.connectionId })])
    expect(read(root)).toBe('Max title')
    show(root)
    expect(read(root)).toBe('Renamed on Air')
  })

  it('applies a scoped receipt only to that owner through compaction and a list gap', () => {
    const onAir = row(root, 'Air title')
    const onMax = row(root, 'Max title', { connection_id: max.connectionId })
    $sessions.set([onAir, onMax])
    show(root)
    applySessionTitle(root, 'Air renamed', air)
    expect(read(root)).toBe('Air renamed')

    $sessions.set([row(tip, 'Air title', { ...continuation() }), onMax])
    show(tip)
    expect(read(tip)).toBe('Air renamed')
    $sessions.set([onMax])
    show(root, max)
    expect(read(root)).toBe('Max title')
    show(root, air)
    expect(read(root)).toBe('Air renamed')
  })

  it('does not use a composer draft to name an unnamed saved row', () => {
    stashSessionDraft(root, 'Unsent next message', [])
    $sessions.set([row(root, null)])
    show(root)
    expect(read(root)).toBe('Untitled chat')
  })

  it('does not treat a provisional row arriving for a known saved chat as a draft', () => {
    $sessions.set([row(root, 'Air title')])
    show(root)
    expect(read(root)).toBe('Air title')
    stashSessionDraft(root, 'Unsent next message', [])
    $sessions.set([row(root, null, { message_count: 0, provisional: true })])
    expect(read(root)).toBe('Air title')
  })

  it('honors an acknowledged title removal without forgetting the chat is saved', () => {
    $sessions.set([row(root, 'Air title')])
    show(root)
    expect(read(root)).toBe('Air title')
    stashSessionDraft(root, 'Unsent next message', [])
    applySessionTitle(root, null)
    expect.soft(read(root)).toBe('Untitled chat')
    $sessions.set([])
    expect(read(root)).toBe('Untitled chat')
  })
})

it('follows the active runtime rotation before the main list learns the new stored id', () => {
  const runtime = `runtime-${root}`
  const state = { ...createClientSessionState(root), owner: air }
  $sessions.set([row(root, 'Air title')])
  showMain(root)
  $activeSessionId.set(runtime)
  publishSessionState(runtime, state)
  expect(caption('workspace')).toBe('Air title')

  $sessions.set([])
  publishSessionState(runtime, { ...state, storedSessionId: tip })
  expect($activeSessionStoredIdRotation.get()?.nextStoredSessionId).toBe(tip)
  // The route-following effect consumes the rotation signal before setting the selection.
  $activeSessionStoredIdRotation.set(null)
  $selectedStoredSessionId.set(tip)
  expect(caption('workspace')).toBe('Air title')
})

it('follows a live additional tile rotation before the list learns its new stored id', () => {
  const runtime = `runtime-${root}`
  const state = { ...createClientSessionState(root), owner: air }
  $sessions.set([row(root, 'Air title')])
  $sessionTiles.set([{ ownerRoute: air, runtimeId: runtime, storedSessionId: root }])
  publishSessionState(runtime, state)
  expect(caption(`session-tile:${root}`)).toBe('Air title')

  $sessions.set([])
  publishSessionState(runtime, { ...state, storedSessionId: tip })
  expect($sessionTiles.get().find(tile => tile.runtimeId === runtime)?.storedSessionId).toBe(tip)
  expect(caption(`session-tile:${tip}`)).toBe('Air title')
})

it('still names a new workspace draft and a provisional additional draft from their composers', () => {
  stashSessionDraft(null, 'New workspace draft', [])
  expect(caption('workspace')).toBe('New workspace draft')
  $unlistedSessionOwnerRows.set([row(root, null, { message_count: 0, provisional: true })])
  stashSessionDraft(root, 'New additional draft', [])
  showAdditional(root)
  expect(caption(`session-tile:${root}`)).toBe('New additional draft')
})

it.each(['old root', 'stale Recents tip'])('recovers the confirmed name on a cold reopen with only the %s cached', async cached => {
  showProjects(row(tip, 'Saved manual name', {
    ...continuation(), ...tipActivity, last_active: tipActivity.last_active + 10,
    title_source: 'user', preview: 'Do not persist this preview'
  }))
  showMain(root)
  expect(caption('workspace')).toBe('Saved manual name')

  vi.resetModules()
  const fresh = await import('@/store/session')
  const { registry: freshRegistry } = await import('@/contrib/registry')
  const { setPortalPreferred: preferFreshPortal } = await import('@/store/shell-variant')
  await import('./controller')
  try {
    preferFreshPortal(true)
    const stale = cached === 'old root' ? row(root, null) :
      row(tip, 'Stale cached title', { ...continuation(), ...tipActivity, title_source: 'user' })
    fresh.$sessions.set([stale, row(root, 'Max twin', { connection_id: max.connectionId })])
    fresh.requestSessionResume(root, air)
    fresh.$selectedStoredSessionId.set(root)
    expect(freshRegistry.getArea('panes').find(candidate => candidate.id === 'workspace')?.title).toBe('Saved manual name')
    expect(Object.values(localStorage).join(' ')).not.toContain('Do not persist this preview')
  } finally {
    fresh.$selectedStoredSessionId.set(null)
    preferFreshPortal(false)
  }
})
