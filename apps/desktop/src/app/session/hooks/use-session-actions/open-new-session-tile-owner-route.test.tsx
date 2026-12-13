import { act, cleanup, render, waitFor } from '@testing-library/react'
import { type MutableRefObject, useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/hermes', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchStoredTranscriptAcrossBackends: vi.fn(async () => null),
  getSession: vi.fn(async () => { throw new Error('offline') }),
  getProfiles: vi.fn(async () => ({ profiles: [{ name: 'default' }] })),
  setApiRequestProfile: vi.fn()
}))

vi.mock('@/store/gateway', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  openGatewayForAgent: vi.fn(async () => undefined),
  requestGatewayForAgent: vi.fn(),
  retainGatewayForAgent: vi.fn(async () => () => undefined)
}))

vi.mock('@/store/profile', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ensureGatewayAgent: vi.fn().mockResolvedValue(undefined),
  ensureGatewayProfile: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/components/pane-shell/tree/store', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  noteActiveTreeGroup: vi.fn(),
  revealTreePane: vi.fn()
}))

vi.mock('@/api/sessions', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getLatestSessionMessages: vi.fn(async () => { throw new Error('offline') })
}))

import { group } from '@/components/pane-shell/tree/model'
import { $activeTreeGroup, $layoutTree, activateTreePane, revealTreePane } from '@/components/pane-shell/tree/store'
import type { DesktopConnectionsRegistry, HermesConnection } from '@/global'
import { fetchStoredTranscriptAcrossBackends, getLatestSessionMessages, getSession } from '@/hermes'
import { createClientSessionState } from '@/lib/chat-runtime'
import { clearSessionDraft, stashSessionDraft, takeSessionDraft } from '@/store/composer'
import { $connectionsRegistry } from '@/store/connection-registry-state'
import { draftTabFolder } from '@/store/fresh-draft-cwd'
import { requestGatewayForAgent, retainGatewayForAgent } from '@/store/gateway'
import { $activeGatewayProfile, $newChatProfile, $profiles, ensureGatewayAgent } from '@/store/profile'
import { $projectScope, ALL_PROJECTS } from '@/store/project-scope'
import {
  $activeSessionId,
  $currentCwd,
  $currentCwdExplicit,
  $messages,
  $selectedStoredSessionId,
  applyConfiguredDefaultProjectDir,
  getSessionOwnerHints,
  ownerLookupSessionRows,
  setConnection,
  setCurrentCwdTransient,
  setCurrentModel,
  setCurrentModelSource,
  setCurrentReasoningEffort,
  setMessages,
  setSessionOwnerHint,
  setSessions
} from '@/store/session'
import { noteUserSessionOpen } from '@/store/session-open-intent'
import { SessionOwnerResolutionError } from '@/store/session-owner-resolution'
import { $sessionTiles, openSessionTile } from '@/store/session-states'
import { loadPortalTiles } from '@/store/session-tile-persistence'
import { $shellChoice } from '@/store/shell-variant'

import type { ClientSessionState } from '../../../types'

import { useSessionActions } from './index'

const RUNTIME_SESSION_ID = 'rt-owner-route'
const route = { connectionId: 'workbox', mode: 'remote' as const, profile: 'ops', targetProfile: 'wire-ops' }
const max = { connectionId: 'max', mode: 'remote', profile: 'default', registryScoped: true } as HermesConnection
const air = { connectionId: 'local', mode: 'local', profile: 'default', registryScoped: true } as HermesConnection
const maxOwner = { connectionId: 'max', profile: 'default' }
const airOwner = { connectionId: 'local', profile: 'default' }
const mixedRegistry: DesktopConnectionsRegistry = {
  connections: [
    { id: 'max', kind: 'remote', label: 'Max', tokenPreview: null, tokenSet: false },
    { id: 'local', kind: 'local', label: 'Air', tokenPreview: null, tokenSet: false }
  ],
  primary: 'max',
  secureTokenStorage: true,
  version: 2
}
const createdChat = (stored: string, cwd = '/workbox/project') => ({
  info: { cwd, model: 'test-model', skills: {}, tools: {} },
  session_id: `runtime-${stored}`,
  stored_session_id: stored
})
type Actions = ReturnType<typeof useSessionActions>

function Harness({
  onReady,
  requestGateway
}: {
  onReady: (handle: Actions) => void
  requestGateway: <T>(method: string, params?: Record<string, unknown>) => Promise<T>
}) {
  const ref = <T,>(value: T): MutableRefObject<T> => ({ current: value })

  const actions = useSessionActions({
    activeSessionId: null,
    activeSessionIdRef: ref(null),
    busyRef: ref(false),
    creatingSessionRef: ref(false),
    ensureSessionState: () => createClientSessionState(null),
    getRouteToken: () => 'token',
    getRoutedStoredSessionId: () => null,
    navigate: vi.fn() as never,
    requestGateway,
    resetViewSync: vi.fn(),
    routedSessionId: null,
    runtimeIdByStoredSessionIdRef: ref(new Map<string, string>()),
    selectedStoredSessionId: null,
    selectedStoredSessionIdRef: ref(null),
    sessionStateByRuntimeIdRef: ref(new Map<string, ClientSessionState>()),
    syncSessionStateToView: vi.fn(),
    updateSessionState: () => createClientSessionState(null)
  })

  useEffect(() => {
    onReady(actions)
  }, [actions, onReady])

  return null
}

function mountActions(requestGateway = vi.fn(async () => ({}) as never)): Actions {
  let handle!: Actions
  render(<Harness onReady={value => (handle = value)} requestGateway={requestGateway} />)
  return handle
}

describe('openNewSessionTile owner route', () => {
  beforeEach(() => {
    $shellChoice.set(true)
    $sessionTiles.set([])
    $profiles.set([])
    $newChatProfile.set(null)
    $activeGatewayProfile.set('default')
    $projectScope.set(ALL_PROJECTS)
    setConnection(null)
    vi.clearAllMocks()
  })

  afterEach(() => {
    cleanup()
    $shellChoice.set(null)
    $layoutTree.set(null)
    $activeTreeGroup.set(null)
    $activeSessionId.set(null)
    $selectedStoredSessionId.set(null)
    setMessages([])
    setSessions([])
    setCurrentCwdTransient('')
    $currentCwdExplicit.set(false)
    applyConfiguredDefaultProjectDir('')
    setCurrentModel('')
    setCurrentModelSource('default')
    setCurrentReasoningEffort('')
    $sessionTiles.set([])
    $newChatProfile.set(null)
    $activeGatewayProfile.set('default')
    $projectScope.set(ALL_PROJECTS)
    setConnection(null)
    $connectionsRegistry.set(null)
    vi.restoreAllMocks()
  })

  it('keeps a remote secondary agent’s create route on its new tab', async () => {
    const storedSessionId = 'stored-remote-secondary-tab'
    const route = { connectionId: 'workbox', mode: 'remote' as const, profile: 'ops' }

    vi.mocked(requestGatewayForAgent).mockImplementation(async (_connectionId, _profile, method) => {
      if (method === 'session.create') {
        return {
          info: { cwd: '', model: 'test-model', skills: {}, tools: {} },
          session_id: RUNTIME_SESSION_ID,
          stored_session_id: storedSessionId
        } as never
      }

      return {} as never
    })

    const requestGateway = vi.fn(async () => ({}) as never)
    let handle: Actions | null = null
    render(<Harness onReady={value => (handle = value)} requestGateway={requestGateway} />)
    await waitFor(() => expect(handle).not.toBeNull())

    await act(async () => {
      await handle!.openNewSessionTile('center', { listed: false, route })
    })

    expect($sessionTiles.get()).toContainEqual(expect.objectContaining({ ownerRoute: route, storedSessionId }))
  })

  it('creates once on the retained owner without activating it or sending the primary machine folder', async () => {
    setConnection({ connectionId: 'primary', mode: 'remote' } as never)
    applyConfiguredDefaultProjectDir('/primary/configured-folder')
    setCurrentModel('primary-only-model')
    setCurrentModelSource('manual')
    setCurrentReasoningEffort('high')
    const tree = group(['workspace', 'session-tile:already-open'])
    $layoutTree.set(tree)
    $activeTreeGroup.set(tree.id)
    vi.mocked(requestGatewayForAgent).mockResolvedValue(createdChat('workbox-create') as never)
    const handle = mountActions()

    await act(() => handle.openNewSessionTile('center', { listed: false, route }))

    expect(ensureGatewayAgent).not.toHaveBeenCalled()
    expect(retainGatewayForAgent).toHaveBeenCalledExactlyOnceWith('workbox', 'ops', { spawnPriority: 'foreground' })
    const creates = vi.mocked(requestGatewayForAgent).mock.calls.filter(call => call[2] === 'session.create')
    expect(creates).toHaveLength(1)
    expect(creates[0]?.slice(0, 3)).toEqual(['workbox', 'ops', 'session.create'])
    expect(creates[0]?.[3]).toMatchObject({ profile: 'wire-ops', source: 'desktop' })
    expect(creates[0]?.[3]).not.toHaveProperty('cwd')
    expect(creates[0]?.[3]).not.toHaveProperty('model')
    expect(creates[0]?.[3]).not.toHaveProperty('reasoning_effort')
    expect($currentCwd.get()).toBe('/workbox/project')
    expect(draftTabFolder('runtime-workbox-create')).toBeUndefined()
    expect($sessionTiles.get()).toContainEqual(expect.objectContaining({
      anchor: 'workspace', before: 'session-tile:already-open', storedSessionId: 'workbox-create'
    }))
  })

  it('keeps a late-created tab without stealing the newer conversation focus or Files folder', async () => {
    const handle = mountActions()
    act(() => {
      $selectedStoredSessionId.set('primary-chat')
      $currentCwdExplicit.set(true)
    })
    let finish!: (value: never) => void
    const result = new Promise<never>(resolve => { finish = resolve })
    vi.mocked(requestGatewayForAgent).mockImplementation(async (_connectionId, _profile, method) =>
      method === 'session.create' ? result : ({} as never)
    )

    let pending!: Promise<void>
    act(() => { pending = handle.openNewSessionTile('center', { listed: false, route }) })
    await waitFor(() => expect(requestGatewayForAgent).toHaveBeenCalledWith('workbox', 'ops', 'session.create', expect.anything(), undefined, undefined, expect.anything()))
    act(() => {
      $selectedStoredSessionId.set('newer-chat')
      setCurrentCwdTransient('/newer/folder')
    })
    await act(async () => { finish(createdChat('late-create') as never); await pending })

    expect($sessionTiles.get()).toContainEqual(expect.objectContaining({ storedSessionId: 'late-create', ownerRoute: route }))
    expect(revealTreePane).not.toHaveBeenCalledWith('session-tile:late-create')
    expect($currentCwd.get()).toBe('/newer/folder')
    expect($currentCwdExplicit.get()).toBe(true)
  })

  it('keeps both tabs when creates finish in reverse order without fronting the older one', async () => {
    const handle = mountActions()
    let finishFirst!: (value: never) => void
    let finishSecond!: (value: never) => void
    vi.mocked(requestGatewayForAgent)
      .mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve }))
      .mockImplementationOnce(() => new Promise(resolve => { finishSecond = resolve }))
    let first!: Promise<void>
    let second!: Promise<void>
    act(() => { first = handle.openNewSessionTile('center', { listed: false, route }) })
    await waitFor(() => expect(finishFirst).toBeTypeOf('function'))
    act(() => { second = handle.openNewSessionTile('center', { listed: false, route }) })
    await waitFor(() => expect(finishSecond).toBeTypeOf('function'))

    await act(async () => { finishSecond(createdChat('newer-create', '/newer/project') as never); await second })
    await act(async () => { finishFirst(createdChat('older-create', '/older/project') as never); await first })

    expect($sessionTiles.get().map(tile => tile.storedSessionId)).toEqual(['newer-create', 'older-create'])
    expect(revealTreePane).toHaveBeenCalledWith('session-tile:newer-create')
    expect(revealTreePane).not.toHaveBeenCalledWith('session-tile:older-create')
    expect($currentCwd.get()).toBe('/newer/project')
  })

  it('treats a re-open of the same conversation as newer than a pending create', async () => {
    const handle = mountActions()
    let finish!: (value: never) => void
    vi.mocked(requestGatewayForAgent).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    let pending!: Promise<void>
    act(() => { pending = handle.openNewSessionTile('center', { listed: false, route }) })
    await waitFor(() => expect(finish).toBeTypeOf('function'))
    noteUserSessionOpen()
    await act(async () => { finish(createdChat('after-reopen') as never); await pending })

    expect($sessionTiles.get()).toContainEqual(expect.objectContaining({ storedSessionId: 'after-reopen' }))
    expect(revealTreePane).not.toHaveBeenCalledWith('session-tile:after-reopen')
  })

  it.each(['offline', 'superseded', 'confirmed'] as const)('hands off the existing tile only after a confirmed primary resume (%s)', async outcome => {
    const stored = `existing-on-workbox-${outcome}`
    let finishResume!: (value: never) => void
    let rejectResume!: (error: Error) => void
    const response = new Promise<never>((resolve, reject) => { finishResume = resolve; rejectResume = reject })
    const handle = mountActions()
    const otherPane = 'session-tile:newer-conversation'
    const tree = group(['workspace', otherPane])
    $layoutTree.set(tree)
    $activeTreeGroup.set(tree.id)
    const sibling = { dir: 'center' as const, storedSessionId: 'newer-conversation', workspaceMode: 'sessions' as const }
    $sessionTiles.set([{ dir: 'center', ownerRoute: route, storedSessionId: stored, workspaceMode: 'sessions' }, sibling])
    stashSessionDraft(stored, 'Unsent draft', [])
    vi.mocked(requestGatewayForAgent).mockImplementation(async (_connectionId, _profile, method) =>
      method === 'session.resume' ? response : ({} as never)
    )

    let pending!: Promise<void>
    act(() => { pending = handle.resumeSession(stored, false, route) })
    const keptDuring = $sessionTiles.get().some(tile => tile.storedSessionId === stored)
    await waitFor(() => expect(vi.mocked(requestGatewayForAgent).mock.calls.some(call => call[2] === 'session.resume')).toBe(true))
    if (outcome === 'superseded') {
      act(() => activateTreePane(tree.id, otherPane))
    }
    await act(async () => {
      if (outcome === 'offline') {
        rejectResume(new Error('offline'))
      } else {
        finishResume({ ...createdChat(stored), messages: [], resumed: stored, session_key: stored } as never)
      }
      await pending
    })

    expect(keptDuring).toBe(true)
    expect($sessionTiles.get().some(tile => tile.storedSessionId === stored)).toBe(outcome !== 'confirmed')
    expect($sessionTiles.get()).toContainEqual(sibling)
    expect(takeSessionDraft(stored).text).toBe('Unsent draft')
    if (outcome === 'confirmed') {
      expect($activeSessionId.get()).toBe(`runtime-${stored}`)
    } else {
      expect($activeSessionId.get()).toBeNull()
    }
    clearSessionDraft(stored)
  })

  it('does not bind a primary chat over an identically named tile on a different owner', async () => {
    const stored = 'colliding-workbox-id'
    const handle = mountActions()
    $sessionTiles.set([{ dir: 'center', ownerRoute: route, storedSessionId: stored, workspaceMode: 'sessions' }])

    await act(() => handle.resumeSession(stored, false, { ...route, targetProfile: 'different-profile' }))

    expect(vi.mocked(requestGatewayForAgent).mock.calls.some(call => call[2] === 'session.resume')).toBe(false)
    expect($selectedStoredSessionId.get()).toBeNull()
    expect($sessionTiles.get()).toContainEqual(expect.objectContaining({ storedSessionId: stored, ownerRoute: route }))
  })

  it('does not attach a newly created runtime to a same-id tile of another target profile', async () => {
    const stored = 'colliding-created-id'
    const handle = mountActions()
    const existing = { dir: 'center' as const, ownerRoute: route, runtimeId: 'other-runtime', storedSessionId: stored, workspaceMode: 'sessions' as const }
    $sessionTiles.set([existing])
    vi.mocked(requestGatewayForAgent).mockResolvedValue(createdChat(stored) as never)

    await act(() => handle.openNewSessionTile('center', {
      listed: false, route: { ...route, targetProfile: 'different-profile' }
    }))

    expect($sessionTiles.get()).toEqual([existing])
    expect(revealTreePane).not.toHaveBeenCalledWith(`session-tile:${stored}`)
  })

  it('keeps a scoped primary resume from reading the first responding backend on owner failure', async () => {
    const stored = 'exact-route-offline'
    const handle = mountActions()
    vi.mocked(requestGatewayForAgent).mockRejectedValue(new SessionOwnerResolutionError(stored, 'session.resume'))
    vi.mocked(fetchStoredTranscriptAcrossBackends).mockResolvedValueOnce({
      messages: [{ role: 'user', content: 'Different owner’s history' }], session_id: stored
    } as never)

    await act(() => handle.resumeSession(stored, false, route))

    expect(fetchStoredTranscriptAcrossBackends).not.toHaveBeenCalled()
    expect($messages.get()).toEqual([])
    expect($selectedStoredSessionId.get()).toBe(stored)
  })

  it('checks a primary 404 again only within the captured owner scope', async () => {
    const stored = 'exact-route-404'
    const handle = mountActions()
    const gone = new Error('404: Session not found')
    vi.mocked(getSession).mockRejectedValueOnce(gone).mockRejectedValueOnce(new Error('Owner temporarily unreachable'))
    vi.mocked(getLatestSessionMessages).mockRejectedValueOnce(gone)
    vi.mocked(requestGatewayForAgent).mockRejectedValue(gone)

    await act(() => handle.resumeSession(stored, false, route, { authoritativeSnapshot: true }))

    expect(vi.mocked(getSession).mock.calls).toEqual([
      [stored, { connectionId: 'workbox', profile: 'wire-ops' }],
      [stored, { connectionId: 'workbox', profile: 'wire-ops' }]
    ])
    expect($selectedStoredSessionId.get()).toBe(stored)
  })

  it('leaves main untouched when an ownerless id has rows from two machines', async () => {
    const stored = 'ambiguous-resume-id'
    const handle = mountActions()
    act(() => {
      $selectedStoredSessionId.set('previous-primary')
      setSessions([
        { id: stored, connection_id: 'max', profile: 'default' },
        { id: stored, connection_id: 'local', profile: 'default' }
      ] as never)
    })

    await act(() => handle.resumeSession(stored))

    expect($selectedStoredSessionId.get()).toBe('previous-primary')
    expect(getLatestSessionMessages).not.toHaveBeenCalled()
    expect(getSession).not.toHaveBeenCalled()
    expect(fetchStoredTranscriptAcrossBackends).not.toHaveBeenCalled()
    expect(requestGatewayForAgent).not.toHaveBeenCalled()
  })

  it('does not retarget an open primary chat to the same id on an exact foreign route', async () => {
    const stored = 'primary-id-on-both-machines'
    act(() => {
      setConnection(max)
      $connectionsRegistry.set(mixedRegistry)
      $selectedStoredSessionId.set(stored)
      setSessionOwnerHint(stored, maxOwner)
    })
    const handle = mountActions()

    await act(() => handle.resumeSession(stored, false, airOwner))

    expect(getSession).not.toHaveBeenCalled()
    expect(getLatestSessionMessages).not.toHaveBeenCalled()
    expect(requestGatewayForAgent).not.toHaveBeenCalled()
    expect(getSessionOwnerHints(stored)).toEqual([expect.objectContaining(maxOwner)])
  })

  it('persists a late create in the mixed Portal strip without following the explicit connection switch', async () => {
    setConnection(max)
    $connectionsRegistry.set(mixedRegistry)
    openSessionTile('existing-max', 'center', 'workspace', null, { workspaceMode: 'sessions', ownerRoute: maxOwner })
    openSessionTile('existing-air', 'center', 'workspace', null, { workspaceMode: 'sessions', ownerRoute: airOwner })
    const handle = mountActions()
    let finish!: (value: never) => void
    vi.mocked(requestGatewayForAgent).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    let pending!: Promise<void>
    act(() => { pending = handle.openNewSessionTile('center', { listed: false, route: airOwner }) })
    await waitFor(() => expect(finish).toBeTypeOf('function'))
    act(() => {
      setConnection(air)
      $selectedStoredSessionId.set('air-primary')
      setCurrentCwdTransient('/air/current')
    })
    await act(async () => {
      finish({ ...createdChat('new-air-tab'), info: { model: 'test-model' } } as never)
      await pending
    })

    expect(vi.mocked(requestGatewayForAgent).mock.calls.filter(call => call[2] === 'session.create').map(call => call.slice(0, 3)))
      .toEqual([['local', 'default', 'session.create']])
    const persisted = loadPortalTiles()
    expect(persisted && persisted !== 'unreadable' && persisted.tiles.map(tile => [
      tile.storedSessionId, tile.ownerRoute?.connectionId, tile.ownerRoute?.profile
    ])).toEqual([
      ['existing-max', 'max', 'default'], ['existing-air', 'local', 'default'], ['new-air-tab', 'local', 'default']
    ])
    expect(revealTreePane).not.toHaveBeenCalledWith('session-tile:new-air-tab')
    expect($currentCwd.get()).toBe('/air/current')
    act(() => setConnection(max))
    expect($sessionTiles.get().map(tile => tile.storedSessionId)).toEqual(['existing-max', 'existing-air', 'new-air-tab'])
    expect.soft(ownerLookupSessionRows().find(row => row.id === 'new-air-tab')?.cwd).toBe('')

    const collision = 'foreign-id-when-create-settles'
    setSessionOwnerHint(collision, maxOwner)
    vi.mocked(requestGatewayForAgent).mockResolvedValueOnce(createdChat(collision) as never)
    await act(() => handle.openNewSessionTile('center', { listed: false, route: airOwner }))
    expect.soft(getSessionOwnerHints(collision)).toEqual([expect.objectContaining(maxOwner)])
    expect($sessionTiles.get().some(tile => tile.storedSessionId === collision)).toBe(false)
  })
})
