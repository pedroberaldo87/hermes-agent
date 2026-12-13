import { useStore } from '@nanostores/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { useSessionTileDelegate } from '@/app/contrib/hooks/use-session-tile-delegate'
import { useSessionStateCache } from '@/app/session/hooks/use-session-state-cache'
import * as hermes from '@/hermes'
import { resolveTranslations } from '@/i18n'
import { I18nProvider } from '@/i18n/context'
import { chatMessageText } from '@/lib/chat-messages'
import { $connectionsRegistry } from '@/store/connection-registry-state'
import * as gateway from '@/store/gateway'
import { noteGatewaySocketState } from '@/store/gateway-socket-states'
import { $activeSessionId, $connection, $gatewayState } from '@/store/session'
import {
  $sessionStates,
  $sessionTiles,
  resetRouteOwnedTileRuntimeBindings,
  type SessionTileDelegate,
  sessionTileDelegate,
  setSessionTileDelegate
} from '@/store/session-states'
import { $shellChoice } from '@/store/shell-variant'
import type { SessionMessagesResponse } from '@/types/hermes'

import { SessionTilePane } from './session-tile'
import { useSessionView } from './session-view'

vi.mock('./index', () => ({
  ChatView: () => <div>{useStore(useSessionView().$messages).map(chatMessageText).join(' ')}</div>
}))


it('starts a secondary tile before its first socket or roster report', () => {
  const previous = sessionTileDelegate()
  const gateway = $gatewayState.get()
  const resumeTile = vi.fn(() => new Promise<string>(() => {}))

  try {
    $gatewayState.set('open')
    setSessionTileDelegate({ resumeTile } as unknown as SessionTileDelegate)
    $sessionTiles.set([{ ownerRoute: { connectionId: 'remote', profile: 'writer' }, storedSessionId: 'cold' }])
    render(<SessionTilePane storedSessionId="cold" />)
    expect(resumeTile).toHaveBeenCalledWith('cold')
  } finally {
    cleanup()
    setSessionTileDelegate(previous as SessionTileDelegate)
    $gatewayState.set(gateway)
  }
})
afterEach(() => {
  cleanup()
  $sessionTiles.set([])
  $sessionStates.set({})
  $activeSessionId.set(null)
  $shellChoice.set(null)
  $connectionsRegistry.set(null)
  $connection.set(null)
  $gatewayState.set('idle')
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

it('reads a failed tile in fixed English in classic, and wholly in the app language in the redesign', () => {
  $shellChoice.set(false)
  $sessionTiles.set([{ storedSessionId: 'broken', error: 'boom' }])
  render(
    <I18nProvider configClient={null} initialLocale="de">
      <SessionTilePane storedSessionId="broken" />
    </I18nProvider>
  )

  expect(screen.getByText("Couldn't open this session")).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()

  act(() => $shellChoice.set(true))
  const de = resolveTranslations('de', 'redesign')
  expect(screen.getByText(de.desktop.sessionOpenFailed)).toBeTruthy()
  expect(screen.getByRole('button', { name: de.common.retry })).toBeTruthy()
  expect(de.common.retry).not.toBe('Retry')
})

function mountAirTile(resumeTile: (id: string) => Promise<string>) {
  $shellChoice.set(true)
  $connection.set({ connectionId: 'max', mode: 'remote' } as never)
  $connectionsRegistry.set({ connections: [{ id: 'local' }, { id: 'max' }] } as never)
  $gatewayState.set('open')
  $sessionTiles.set([{ ownerRoute: { connectionId: 'local', profile: 'default' }, storedSessionId: 'air' }])
  setSessionTileDelegate({ resumeTile } as never)
  render(
    <I18nProvider configClient={null} initialLocale="en">
      <SessionTilePane storedSessionId="air" />
    </I18nProvider>
  )
}

it.each([
  ['404: Session not found', 'Session not found on its owner.'],
  ['503: Owner offline', 'Session owner is unavailable — you can retry resuming it.']
])('classifies an Air 404 by its exact REST owner verdict (%s), regardless of Max focus', async (failure, copy) => {
  const getSession = vi.spyOn(hermes, 'getSession').mockRejectedValueOnce(new Error(failure))
  await act(async () => mountAirTile(vi.fn().mockRejectedValue(new Error('4001: session not found'))))

  expect(screen.getByText(copy)).toBeTruthy()
  expect(getSession).toHaveBeenCalledExactlyOnceWith('air', { connectionId: 'local', profile: 'default' })
})

it('retries an unavailable Air tile once when Air opens, without waiting for Max or looping', async () => {
  const resume = vi.fn().mockRejectedValue(new Error('Air connection unavailable'))
  let airOpen = false
  vi.spyOn(gateway, 'gatewayRouteState').mockImplementation(connectionId => ({
    gateway: null,
    key: connectionId ?? '',
    open: connectionId === 'local' && airOpen
  }))
  await act(async () => mountAirTile(resume))
  expect(screen.getByText('Air connection unavailable')).toBeTruthy()
  act(() => $gatewayState.set('closed'))
  act(() => $gatewayState.set('open'))
  expect(resume).toHaveBeenCalledTimes(1)
  act(() => $gatewayState.set('closed'))
  await act(async () => {
    airOpen = true
    noteGatewaySocketState()
  })
  expect(resume).toHaveBeenCalledTimes(2)
  act(noteGatewaySocketState)
  expect(resume).toHaveBeenCalledTimes(2)
  expect($connection.get()?.connectionId).toBe('max')
})

it.each(['first open', 'reconnect'] as const)('handles Air %s while an exact-owner tile loads its history', async event => {
  const reopening = event === 'reconnect'
  const air = { connectionId: 'local', profile: 'air-alias', targetProfile: 'default' }
  const open = new Map([['local:air-alias', reopening], ['max:air-alias', true], ['local:other', true]])
  vi.spyOn(gateway, 'gatewayRouteState').mockImplementation((connectionId, profile) => {
    const key = `${connectionId}:${profile}`
    return { gateway: null, key, open: open.get(key) ?? false }
  })
  const setOpen = (key: string, value: boolean) => {
    open.set(key, value)
    noteGatewaySocketState()
  }
  const firstRpc = Promise.withResolvers<{ session_id: string }>()
  const firstHistory = Promise.withResolvers<SessionMessagesResponse>()
  const freshHistory = Promise.withResolvers<SessionMessagesResponse>()
  const routed = vi.spyOn(gateway, 'requestGatewayForAgent')
    .mockReturnValueOnce(firstRpc.promise)
    .mockResolvedValueOnce({ session_id: 'air-fresh-runtime' })
  const history = vi.spyOn(hermes, 'getLatestSessionMessages')
    .mockReturnValueOnce(firstHistory.promise)
    .mockReturnValueOnce(freshHistory.promise)
  vi.spyOn(hermes, 'getSession').mockRejectedValue(new Error('test: title lookup not needed'))
  const maxRuntime = 'max-focused-runtime'
  $activeSessionId.set(maxRuntime)
  $shellChoice.set(true)
  $connection.set({ connectionId: 'max', mode: 'remote' } as never)
  $connectionsRegistry.set({ connections: [{ id: 'local' }, { id: 'max' }] } as never)
  $gatewayState.set('open')
  $sessionTiles.set([{ ownerRoute: air, storedSessionId: 'air-root' }])

  const ambient = vi.fn()
  const noop = () => undefined
  const busyRef = { current: false }
  const { result } = renderHook(() => {
    const cache = useSessionStateCache({
      activeSessionId: maxRuntime,
      busyRef,
      selectedStoredSessionId: 'max-stored',
      setAwaitingResponse: noop,
      setBusy: noop,
      setMessages: noop
    })
    useSessionTileDelegate({
      archiveSession: noop as never,
      branchLoadedSession: noop as never,
      branchStoredSession: noop as never,
      executeSlashCommand: noop as never,
      removeSession: noop as never,
      requestGateway: ambient,
      ...cache
    })
    return cache
  })
  const resume = vi.spyOn(sessionTileDelegate()!, 'resumeTile')
  const queryClient = new QueryClient()
  const page = (content: string): SessionMessagesResponse => ({
    messages: [{ content, role: 'assistant', timestamp: 1 }],
    session_id: 'air-root'
  })
  try {
    await act(async () => {
      render(
        <QueryClientProvider client={queryClient}>
          <I18nProvider configClient={null} initialLocale="en">
            <button>Max foreground</button>
            <SessionTilePane storedSessionId="air-root" />
          </I18nProvider>
        </QueryClientProvider>
      )
    })
    const focus = screen.getByRole('button', { name: 'Max foreground' })
    focus.focus()
    expect(routed).toHaveBeenCalledExactlyOnceWith('local', 'air-alias', 'session.resume', {
      cols: 96, omit_messages: true, profile: 'default', session_id: 'air-root'
    })
    expect(history).toHaveBeenCalledExactlyOnceWith('air-root', { connectionId: 'local', profile: 'default' })

    await act(async () => {
      if (!reopening) {setOpen('local:air-alias', true)}
      firstRpc.resolve({ session_id: 'air-first-runtime' })
    })
    expect($sessionTiles.get()[0]?.runtimeId).toBeUndefined()
    // Neither a different machine with the same alias nor a different profile on Air is the owner.
    await act(async () => {
      for (const key of ['max:air-alias', 'local:other']) {
        setOpen(key, false)
        setOpen(key, true)
      }
    })
    expect(routed).toHaveBeenCalledTimes(1)
    if (reopening) {
      await act(async () => {
        setOpen('local:air-alias', false)
        resetRouteOwnedTileRuntimeBindings({ connectionId: 'local', profile: 'default' })
        setOpen('local:air-alias', true)
        noteGatewaySocketState()
      })
    }
    const attemptsWhileFirstHistoryHeld = routed.mock.calls.length
    await act(async () => {
      firstHistory.resolve(page('history from the first Air socket'))
      await resume.mock.results[0]?.value.catch(() => undefined)
    })

    if (reopening) {
      expect(result.current.runtimeIdByStoredSessionIdRef.current.get('air-root')).not.toBe('air-first-runtime')
      expect($sessionStates.get()['air-first-runtime']).toBeUndefined()
      expect($sessionTiles.get()[0]?.runtimeId).toBeUndefined()
      expect(screen.queryByText('history from the first Air socket')).toBeNull()
      expect(attemptsWhileFirstHistoryHeld).toBe(2)
      await act(async () => {
        freshHistory.resolve(page('history from the fresh Air socket'))
        await resume.mock.results[1]?.value
      })
      expect($sessionTiles.get()[0]).toMatchObject({ ownerRoute: air, runtimeId: 'air-fresh-runtime' })
      expect(screen.getByText('history from the fresh Air socket')).toBeTruthy()
    } else {
      expect($sessionTiles.get()[0]?.runtimeId).toBe('air-first-runtime')
      expect(screen.getByText('history from the first Air socket')).toBeTruthy()
    }
    expect(routed.mock.calls.map(args => args.slice(0, 3))).toEqual(Array.from(
      { length: reopening ? 2 : 1 }, () => ['local', 'air-alias', 'session.resume']
    ))
    expect(history.mock.calls).toEqual(Array.from(
      { length: reopening ? 2 : 1 }, () => ['air-root', { connectionId: 'local', profile: 'default' }]
    ))
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(document.activeElement).toBe(focus)
    expect($activeSessionId.get()).toBe(maxRuntime)
    expect($connection.get()?.connectionId).toBe('max')
    expect(ambient).not.toHaveBeenCalled()
  } finally {
    await act(async () => {
      firstRpc.resolve({ session_id: 'air-first-runtime' })
      firstHistory.resolve(page('history from the first Air socket'))
      freshHistory.resolve(page('history from the fresh Air socket'))
    })
    queryClient.clear()
  }
})
