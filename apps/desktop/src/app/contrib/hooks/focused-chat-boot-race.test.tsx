import { useStore } from '@nanostores/react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { type PropsWithChildren, useCallback, useRef } from 'react'
import { HashRouter, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useFreshSessionSync } from '@/app/contrib/wiring-effects'
import { useConnectionsRegistry } from '@/app/gateway/hooks/use-connections-registry'
import { routeSessionId, sessionRoute } from '@/app/routes'
import { useRouteResume } from '@/app/session/hooks/use-route-resume'
import { useSessionActions } from '@/app/session/hooks/use-session-actions'
import { useSessionListActions } from '@/app/session/hooks/use-session-list-actions'
import { useSessionStateCache } from '@/app/session/hooks/use-session-state-cache'
import type { DesktopConnectionsRegistry, HermesApiRequest, HermesConnection } from '@/global'
import { HermesGateway } from '@/hermes'
import type * as Hermes from '@/hermes'
import { $desktopBoot, completeDesktopBoot } from '@/store/boot'
import type * as ConnectionsStore from '@/store/connections'
import {
  $activeConnectionId,
  $pendingConnectionId,
  _resetConnectionsForTests,
  initializeConnectionsRegistry,
  selectConnection
} from '@/store/connections'
import { _resetFleetRosterForTests } from '@/store/fleet-roster'
import {
  activeGateway,
  closeSecondaryGateways,
  configureGatewayRegistry,
  gatewayRouteState,
  openGatewayForAgent,
  setPrimaryGateway,
  setPrimaryGatewayConnection
} from '@/store/gateway'
import { getLastFocusedChat, setLastFocusedChat } from '@/store/last-focused-chat'
import { $activeGatewayProfile, $sessionListProfileScope, $showAllProfiles } from '@/store/profile'
import {
  $activeSessionId,
  $freshDraftReady,
  $resumeExhaustedSessionId,
  $resumeFailedSessionId,
  $selectedStoredSessionId,
  $sessionResumeRequest,
  $sessions,
  _resetSessionOwnerHintsForTests,
  setActiveSessionId,
  setAwaitingResponse,
  setBusy,
  setConnection,
  setMessages,
  setSelectedStoredSessionId,
  setSessions
} from '@/store/session'
import { clearAllSessionStates } from '@/store/session-states'
import { setPortalPreferred } from '@/store/shell-variant'
import { _resetSidebarSnapshotForTests } from '@/store/sidebar-snapshot'
import { deferred } from '@/test/deferred'
import { makeSessionInfo } from '@/test/session-info'

import { useRememberedNavigation } from './use-remembered-navigation'

// Track completion of the actual call made by the boot effect.
vi.mock('@/store/connections', async importOriginal => {
  const actual = await importOriginal<typeof ConnectionsStore>()
  return { ...actual, initializeConnectionsRegistry: vi.fn(actual.initializeConnectionsRegistry) }
})
// Tests explicitly open the kept route before publishing its first list, without a window-lifetime timer.
vi.mock('@/store/gateway-persistence', () => ({ keepGatewaysConnected: vi.fn() }))
vi.mock('@/hermes', async importOriginal => ({
  ...(await importOriginal<typeof Hermes>()),
  HermesGateway: class {
    connectionState = 'closed'
    request = vi.fn(async (method: string, params: { session_id?: string }) => {
      if (method === 'session.resume') {
        return { session_id: `${params.session_id}-runtime`, session_key: params.session_id, messages: [] }
      }
      return {}
    })
    async connect() {
      this.connectionState = 'open'
    }
    close() {
      this.connectionState = 'closed'
    }
    onEvent = () => () => undefined
    onState = () => () => undefined
  }
}))

const air = makeSessionInfo({ id: 'air-chat', connection_id: 'local', profile: 'default', source: 'desktop', title: 'Air' })
const max = makeSessionInfo({ id: 'max-chat', connection_id: 'max', profile: 'default', source: 'desktop', title: 'Max' })
const registry: DesktopConnectionsRegistry = {
  connections: [
    { id: 'max', kind: 'ssh', label: 'Max', tokenPreview: null, tokenSet: false },
    { id: 'local', kind: 'local', label: 'Air', tokenPreview: null, tokenSet: false }
  ],
  lastUsed: 'max',
  launchMode: 'primary',
  primary: 'max',
  secureTokenStorage: true,
  version: 2
}

function descriptor(connectionId: string, profile = 'default'): HermesConnection {
  return {
    baseUrl: `http://${connectionId}.invalid`,
    connectionId,
    isFullscreen: false,
    logs: [],
    mode: connectionId === 'local' ? 'local' : 'remote',
    nativeOverlayWidth: 0,
    profile,
    registryScoped: true,
    token: '',
    windowButtonPosition: null,
    wsUrl: `ws://${connectionId}.invalid/ws`
  }
}

function useBootView() {
  const location = useLocation()
  const navigate = useNavigate()
  const routedSessionId = routeSessionId(location.pathname)
  const routeToken = useRef('')
  routeToken.current = `${location.pathname}:${location.search}:${location.hash}`
  const getRouteToken = useCallback(() => routeToken.current, [])
  const routedSessionIdRef = useRef(routedSessionId)
  routedSessionIdRef.current = routedSessionId
  const getRoutedStoredSessionId = useCallback(() => routedSessionIdRef.current, [])
  const clearRoutedSessionIntent = useCallback(() => {
    routedSessionIdRef.current = null
  }, [])
  const activeSessionId = useStore($activeSessionId)
  const selectedStoredSessionId = useStore($selectedStoredSessionId)
  const activeProfile = useStore($activeGatewayProfile)
  const sessions = useStore($sessions)
  const boot = useStore($desktopBoot)
  const busyRef = useRef(false)
  const creatingSessionRef = useRef(false)
  const cache = useSessionStateCache({
    activeSessionId,
    busyRef,
    selectedStoredSessionId,
    setAwaitingResponse,
    setBusy,
    setMessages
  })
  const { refreshSessions } = useSessionListActions({ profileScope: useStore($sessionListProfileScope) })
  const { resumeSession, startFreshSessionDraft } = useSessionActions({
    ...cache,
    activeSessionId,
    busyRef,
    creatingSessionRef,
    getRouteToken,
    getRoutedStoredSessionId,
    navigate,
    onFreshDraftRouteIntent: clearRoutedSessionIntent,
    requestGateway: requestActiveGateway,
    routedSessionId,
    selectedStoredSessionId
  })
  useFreshSessionSync(startFreshSessionDraft, navigate, location.pathname, selectedStoredSessionId, activeSessionId)
  useRouteResume({
    ...cache,
    activeSessionId,
    creatingSessionRef,
    currentView: 'chat',
    freshDraftReady: useStore($freshDraftReady),
    gatewayState: 'open',
    locationPathname: location.pathname,
    locationSearch: location.search,
    resumeExhaustedSessionId: useStore($resumeExhaustedSessionId),
    resumeFailedSessionId: useStore($resumeFailedSessionId),
    resumeSession,
    routedSessionId,
    selectedStoredSessionId,
    sessionResumeRequest: useStore($sessionResumeRequest),
    startFreshSessionDraft
  })
  useConnectionsRegistry()
  useRememberedNavigation({
    activeProfile,
    creatingSessionRef,
    locationPathname: location.pathname,
    navigate,
    profileReady: boot.phase === 'renderer.ready',
    resumeExhaustedSessionId: useStore($resumeExhaustedSessionId),
    resumeLastSession: true,
    routedSessionId,
    sessions
  })
  return { pathname: location.pathname, refreshSessions }
}

const originalBoot = $desktopBoot.get()
let useAirRows: boolean
let preferences: ReturnType<typeof deferred<null>>
let maxDial: Promise<HermesConnection> | undefined
let setLastUsed: ReturnType<typeof vi.fn>

function requestActiveGateway<T>(method: string, params?: Record<string, unknown>): Promise<T> {
  const gateway = activeGateway()
  if (!gateway) {
    throw new Error('No active fixture gateway')
  }
  return gateway.request<T>(method, params)
}

function bootOn(connectionId: string) {
  const primary = descriptor(connectionId)
  configureGatewayRegistry({
    onEvent: () => undefined,
    onActiveConnectionChanged: setConnection,
    onActiveRouteChanged: profile => $activeGatewayProfile.set(profile),
    primaryConnection: () => primary
  })
  const socket = new HermesGateway()
  void socket.connect(primary.wsUrl)
  setPrimaryGateway(socket, 'default')
  setPrimaryGatewayConnection(primary)
  setConnection(primary)
}

beforeEach(() => {
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
  $desktopBoot.set(originalBoot)
  $showAllProfiles.set(false)
  setPortalPreferred(true)
  $activeGatewayProfile.set('default')
  _resetConnectionsForTests()
  _resetFleetRosterForTests()
  _resetSidebarSnapshotForTests()
  _resetSessionOwnerHintsForTests({ storage: true })
  $sessionResumeRequest.set(null)
  vi.mocked(initializeConnectionsRegistry).mockClear()
  vi.stubGlobal('fetch', vi.fn(async () => {
    throw new Error('Network is disabled in this test')
  }))
  useAirRows = false
  preferences = deferred<null>()
  maxDial = undefined
  setLastUsed = vi.fn(async (id: string) => ({ ok: true, registry: { ...registry, lastUsed: id } }))
  vi.stubGlobal('hermesDesktop', {
    api: vi.fn(async (request: HermesApiRequest) => {
      const url = new URL(request.path, 'http://fixture.invalid')
      if (url.pathname === '/api/profiles/sessions/sidebar') {
        const aggregate = url.searchParams.get('recents_profile') === 'all'
        const rows = [
          ...(gatewayRouteState('max', 'default').open && (aggregate || request.connectionId === 'max') ? [max] : []),
          ...(useAirRows && (aggregate || request.connectionId === 'local') ? [air] : [])
        ]
        return { recents: { sessions: rows, total: rows.length }, cron: { sessions: [] }, messaging: { sessions: [] } }
      }
      if (url.pathname === '/api/profiles') {return { profiles: [{ name: 'default' }] }}
      if (url.pathname === '/api/sessions/air-chat') {return air}
      if (url.pathname.includes('/api/sessions/air-chat/messages')) {return { session_id: air.id, messages: [] }}
      return {}
    }),
    connections: { list: async () => registry, setLastUsed },
    getAgentRoster: async () => ({ agents: [], sources: [] }),
    getConnectionFor: async ({ connectionId, profile }: { connectionId: string; profile?: string }) =>
      (connectionId === 'max' ? maxDial : undefined) ?? descriptor(connectionId, profile),
    profile: { getDefault: () => preferences.promise }
  })
})

afterEach(() => {
  cleanup()
  closeSecondaryGateways()
  setPrimaryGateway(null)
  setPrimaryGatewayConnection(null)
  setConnection(null)
  setActiveSessionId(null)
  setSelectedStoredSessionId(null)
  setSessions([])
  setPortalPreferred(false)
  clearAllSessionStates()
  vi.unstubAllGlobals()
})

async function start({ from = 'max', remember = true } = {}) {
  bootOn(from)
  if (remember) {
    setLastFocusedChat(air.id, air)
    expect(getLastFocusedChat()).toEqual({ id: air.id, owner: { connectionId: 'local', profile: 'default' } })
  }
  const view = renderHook(useBootView, {
    wrapper: ({ children }: PropsWithChildren) => <HashRouter useTransitions={false}>{children}</HashRouter>
  })
  await act(() => view.result.current.refreshSessions())
  await act(async () => completeDesktopBoot())
  expect(initializeConnectionsRegistry).toHaveBeenCalledOnce()
  expect($showAllProfiles.get()).toBe(false)
  expect($activeConnectionId.get()).toBe(from)
  expect(view.result.current.pathname).toBe('/')
  return view
}

async function registryAnswers() {
  await act(async () => {
    preferences.resolve(null)
    await vi.mocked(initializeConnectionsRegistry).mock.results[0].value
  })
}

async function airLists(view: Awaited<ReturnType<typeof start>>) {
  await act(async () => {
    await openGatewayForAgent('local', 'default')
    expect(gatewayRouteState('local', 'default').open).toBe(true)
    useAirRows = true
    await view.result.current.refreshSessions()
  })
  expect($sessions.get()).toEqual(expect.arrayContaining([expect.objectContaining({ connection_id: 'local', id: air.id })]))
}

function expectAir(view: Awaited<ReturnType<typeof start>>) {
  expect({
    connection: $activeConnectionId.get(),
    route: view.result.current.pathname,
    selection: $selectedStoredSessionId.get(),
    runtime: $activeSessionId.get()
  }).toEqual({ connection: 'local', route: sessionRoute(air.id), selection: air.id, runtime: `${air.id}-runtime` })
  expect(activeGateway()?.request).toHaveBeenCalledWith(
    'session.resume',
    expect.objectContaining({ profile: 'default', session_id: air.id })
  )
}

describe('Portal cold start: Max primary and last chat on the Air', () => {
  it('keeps the Air conversation when the registry answers after its resume', async () => {
    const view = await start()
    await airLists(view)
    await vi.waitFor(() => expectAir(view))
    const published: Array<string | null> = []
    const unlisten = $activeConnectionId.listen(id => published.push(id))
    try {
      await registryAnswers()
      expectAir(view)
      expect(published).not.toContain('max')
    } finally {
      unlisten()
    }
  })

  it('restores the Air conversation when the registry answers before its list', async () => {
    const view = await start()
    await registryAnswers()
    expect(setLastUsed).toHaveBeenCalledWith('max')
    await airLists(view)
    await vi.waitFor(() => expectAir(view))
  })

  it('still selects the Max primary from an Air fallback when no conversation is remembered', async () => {
    const view = await start({ from: 'local', remember: false })
    await registryAnswers()
    expect($activeConnectionId.get()).toBe('max')
    expect(view.result.current.pathname).toBe('/')
    expect($selectedStoredSessionId.get()).toBeNull()
  })

  it('keeps the restored chat when a pending fallback-to-primary dial finishes', async () => {
    const dial = deferred<HermesConnection>()
    maxDial = dial.promise
    const view = await start({ from: 'local' })
    try {
      await act(async () => preferences.resolve(null))
      expect($pendingConnectionId.get()).toBe('max')
      await airLists(view)
      await vi.waitFor(() => expectAir(view))
    } finally {
      dial.resolve(descriptor('max'))
      await registryAnswers()
    }
    expect($pendingConnectionId.get()).toBeNull()
    expectAir(view)
  })

  it('honors a manual Max pick even with an automatic Max dial already pending', async () => {
    const dial = deferred<HermesConnection>()
    maxDial = dial.promise
    const view = await start({ from: 'local' })
    let manualPick: Promise<void> | undefined
    try {
      await act(async () => preferences.resolve(null))
      expect($pendingConnectionId.get()).toBe('max')
      await airLists(view)
      await vi.waitFor(() => expectAir(view))
      await act(async () => {
        window.dispatchEvent(new Event('pointerdown'))
        manualPick = selectConnection('max', { profile: 'default' })
      })
    } finally {
      dial.resolve(descriptor('max'))
      await registryAnswers()
      await act(async () => manualPick)
    }
    expect($activeConnectionId.get()).toBe('max')
    expect(view.result.current.pathname).toBe('/')
    expect($selectedStoredSessionId.get()).toBeNull()
  })

  it('still lets the person pick Max after the Air resume won', async () => {
    const view = await start()
    await airLists(view)
    await vi.waitFor(() => expectAir(view))
    await act(() => selectConnection('max', { profile: 'default' }))
    expect($activeConnectionId.get()).toBe('max')
    expect(setLastUsed).toHaveBeenCalledWith('max')
    await registryAnswers()
    expect($activeConnectionId.get()).toBe('max')
    expect(view.result.current.pathname).toBe('/')
    expect($selectedStoredSessionId.get()).toBeNull()
  })

  it('does not restore the Air conversation over a manual pick made before it lists', async () => {
    const view = await start()
    await act(async () => {
      window.dispatchEvent(new Event('pointerdown'))
      await selectConnection('max', { profile: 'default' })
    })
    await airLists(view)
    await registryAnswers()
    expect($activeConnectionId.get()).toBe('max')
    expect(view.result.current.pathname).toBe('/')
    expect($selectedStoredSessionId.get()).toBeNull()
  })
})
