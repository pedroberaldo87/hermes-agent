import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { useSubmitPrompt } from '@/app/session/hooks/use-prompt-actions/submit'
import type { GatewayRequest } from '@/app/session/hooks/use-prompt-actions/utils'
import { en } from '@/i18n/en'
import { createClientSessionState } from '@/lib/chat-runtime'

import { $activeGatewayProfile } from './profile'
import { $activeSessionId, $connection, $selectedStoredSessionId, $sessions } from './session'
import { $sessionRenameRequest, renameFocusedSession } from './session-rename'
import { $sessionStates } from './session-states'

vi.mock('@/store/gateway', async original => ({
  ...(await original<Record<string, unknown>>()),
  retainGatewayForSessionTurn: vi.fn(async () => () => undefined)
}))

type ClientSessionState = ReturnType<typeof createClientSessionState>

/** The held gateway answer of the current test's send, settled after each test. */
let answer: { reject: (error: Error) => void; resolve: (receipt: unknown) => void } | null = null

// A ⌘T tab: the backend has handed out the stored id, but writes its row only
// when the first prompt is admitted. The send below runs the real submit path;
// only the gateway answer is held, so the test sees each state on the way.

beforeEach(() => {
  window.localStorage.clear()
  $sessions.set([])
  $connection.set(null)
  $activeGatewayProfile.set('default')
  $selectedStoredSessionId.set('stored-a')
  // The main chat is open on runtime-a.
  $activeSessionId.set('runtime-a')
  $sessionStates.set({ 'runtime-a': { ...createClientSessionState(), storedSessionId: 'stored-a' } })
})

afterEach(async () => {
  // A send left waiting would hold the next test's first send behind it.
  await act(async () => answer?.reject(new Error('test over')))
  answer = null
  cleanup()
  $sessionRenameRequest.set(null)
  $selectedStoredSessionId.set(null)
  $activeSessionId.set(null)
  $sessionStates.set({})
  vi.restoreAllMocks()
})

function firstSend() {
  const requestGateway = vi.fn((method: string) =>
    method === 'prompt.submit'
      ? new Promise((resolve, reject) => (answer = { reject, resolve }))
      : Promise.resolve({} as never)
  )

  const deps = {
    activeSessionIdRef: { current: 'runtime-a' as string | null },
    selectedStoredSessionIdRef: { current: 'stored-a' as string | null },
    busyRef: { current: false },
    copy: en.desktop,
    createBackendSessionForSend: vi.fn(async () => null),
    getRoutedStoredSessionId: () => null,
    getRuntimeIdForStoredSession: () => 'runtime-a',
    getRouteToken: () => 'same-route',
    requestGateway: requestGateway as GatewayRequest,
    runtimeIdByStoredSessionIdRef: { current: new Map([['stored-a', 'runtime-a']]) },
    resumeStoredSession: vi.fn(),
    syncAttachmentsForSubmit: vi.fn(async (sessionId: string) => ({ sessionId, attachments: [] })),
    // The app's state cache: the runtime's state in the shared store.
    updateSessionState: (id: string, updater: (state: ClientSessionState) => ClientSessionState) => {
      const next = updater($sessionStates.get()[id] ?? createClientSessionState())
      $sessionStates.set({ ...$sessionStates.get(), [id]: next })

      return next
    }
  }

  const { result } = renderHook(() => useSubmitPrompt(deps as never))
  let sent: Promise<unknown> = Promise.resolve()

  act(() => {
    sent = result.current('hello', { submission_id: 'sub-1' })
  })

  return { answer: () => answer!, sent: () => sent }
}

const offered = () => {
  renameFocusedSession()
  const storedSessionId = $sessionRenameRequest.get()?.storedSessionId ?? null
  $sessionRenameRequest.set(null)

  return storedSessionId
}

it('offers no rename before the first send', () => {
  expect(offered()).toBeNull()
})

it('offers no rename while the first send waits on the backend, nor after the backend refuses it', async () => {
  const send = firstSend()
  await vi.waitFor(() => expect(send.answer()).not.toBeNull())

  // The optimistic bubble is up and the tab is busy: still nothing the backend holds.
  expect($sessionStates.get()['runtime-a'].messages.some(message => message.role === 'user')).toBe(true)
  expect(offered()).toBeNull()

  await act(async () => {
    send.answer().reject(new Error('backend down'))
    await send.sent().catch(() => undefined)
  })

  expect(offered()).toBeNull()
})

it('offers rename once the backend admits the send and names its stored row', async () => {
  const send = firstSend()
  await vi.waitFor(() => expect(send.answer()).not.toBeNull())

  await act(async () => {
    send.answer().resolve({ session_id: 'runtime-a', status: 'started', submission_id: 'sub-1', user_row_id: 41 })
    await send.sent()
  })

  expect(offered()).toBe('stored-a')
})
