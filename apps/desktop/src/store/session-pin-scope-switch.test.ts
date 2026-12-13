// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { HermesConnection } from '@/global'
import { connectionScopeSuffix } from '@/lib/connection-scoped'
import type { SessionInfo } from '@/types/hermes'

const patch = vi.fn<(id: string, pinned: boolean, scope?: unknown) => Promise<{ ok: boolean }>>(() =>
  Promise.resolve({ ok: true })
)

vi.mock('@/hermes', () => ({
  setApiRequestProfile: () => {},
  setSessionPinnedRemote: (id: string, pinned: boolean, scope?: unknown) => patch(id, pinned, scope)
}))

import { $primaryGatewayRoute } from '@/store/gateway-primary-route'
import { $pinnedSessionIds } from '@/store/layout'
import { $connection, $sessions, setConnection } from '@/store/session'

import { resetSessionPinMirror, watchSessionPins } from './session-pin-sync'
import { settleRemotePinWrite } from './session-pin-sync'

// The window publishes a new connection before its connection-scoped stores
// follow it. A consumer of $connection that republishes the session slices in
// that gap (seen live: the reload of a remote window repainted its rows while
// the pin set still held the local scope) runs the pin sync against the OLD
// scope's pin set and the NEW connection's rows.

const PIN_KEY = 'hermes.desktop.pinnedSessions'

const max = {
  baseUrl: 'https://max.example:9444',
  connectionId: 'max',
  mode: 'remote',
  profile: 'default',
  token: 't',
  wsUrl: 'wss://x'
} as unknown as HermesConnection

const local = {
  baseUrl: 'http://127.0.0.1:9120',
  mode: 'local',
  profile: 'default',
  token: 't',
  wsUrl: 'ws://x'
} as unknown as HermesConnection

const row = (id: string, pinned: boolean, extra: Partial<SessionInfo> = {}): SessionInfo =>
  ({
    id,
    message_count: 1,
    pinned,
    profile: 'default',
    source: 'desktop',
    started_at: 0,
    title: id,
    ...extra
  }) as SessionInfo

const flush = () => Promise.resolve()

let republish: SessionInfo[] | null = null

beforeAll(() => {
  ;(window as unknown as { hermesDesktop: unknown }).hermesDesktop = {}
  watchSessionPins()
  $connection.listen(() => {
    if (republish) {
      $sessions.set(republish)
    }
  })
})

beforeEach(() => {
  window.localStorage.clear()
  republish = null
  $primaryGatewayRoute.set({ connectionId: null, mode: null })
  setConnection(local)
  $sessions.set([])
  $pinnedSessionIds.set([])
  resetSessionPinMirror()
  patch.mockClear()
})

afterEach(() => {
  republish = null
  $sessions.set([])
  $pinnedSessionIds.set([])
  resetSessionPinMirror()
})

describe('pin sync waits for the pin set to follow a connection switch', () => {
  it('does not re-pin a remote chat from the previous scope when the window moves to that remote', async () => {
    // The local scope still holds an id the user unpinned on the remote; the remote's own set is clean.
    window.localStorage.setItem(PIN_KEY + connectionScopeSuffix(max, false), JSON.stringify([]))
    $pinnedSessionIds.set(['unpinned-on-max'])
    resetSessionPinMirror()
    patch.mockClear()

    republish = [row('unpinned-on-max', false, { connection_id: 'max' })]
    setConnection(max)
    await flush()

    expect(patch.mock.calls.filter(([, pinned]) => pinned)).toEqual([])
    expect($pinnedSessionIds.get()).toEqual([])
  })
})

it('does not replay Max storage on switch or reconnect when Max reports the chat unpinned', async () => {
  const key = PIN_KEY + connectionScopeSuffix(max, false)
  window.localStorage.setItem(key, JSON.stringify(['shared']))
  setConnection(max)
  $sessions.set([row('shared', false, { connection_id: 'max' })])
  resetSessionPinMirror()
  $sessions.set([row('shared', false, { connection_id: 'max' })])
  await flush()
  expect(patch).not.toHaveBeenCalled()
  expect($pinnedSessionIds.get()).toEqual([])
})

it('settles a cross-gateway unpin without touching the active owner twin or replaying the dormant pin', async () => {
  const key = PIN_KEY + connectionScopeSuffix(max, false)
  window.localStorage.setItem(key, JSON.stringify(['shared']))
  const air = row('shared', true, { connection_id: 'local' })
  const studio = row('shared', true, { connection_id: 'max' })
  $sessions.set([air, studio])
  settleRemotePinWrite(studio, false)
  expect($sessions.get().map(chat => chat.pinned)).toEqual([true, false])
  expect($pinnedSessionIds.get()).toEqual(['shared'])
  setConnection(max)
  $sessions.set([row('shared', false, { connection_id: 'max' })])
  await flush()
  expect(patch).not.toHaveBeenCalled()
  expect($pinnedSessionIds.get()).toEqual([])
})

it('migrates a legacy id only after its owned row is loaded without the pin field', async () => {
  window.localStorage.setItem(PIN_KEY + connectionScopeSuffix(max, false), JSON.stringify(['old']))
  setConnection(max)
  expect(patch).not.toHaveBeenCalled()
  $sessions.set([row('old', false, { connection_id: 'max', pinned: undefined })])
  await flush()
  expect(patch.mock.calls).toEqual([['old', true, { connectionId: 'max', profile: 'default' }]])
})
