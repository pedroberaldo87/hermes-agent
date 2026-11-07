// Three queue failure modes found on a real MacBook (2026-11-06):
// 1. ↑/↓ out of a queued edit saved an EMPTY entry (no text, no attachment) — the explicit Save
//    refuses that, the step did not.
// 2. An empty entry can never send: submit refused it silently, the drains retried it forever and
//    no button could move it.
// 3. "Queued message not sent" never said why.
import { JsonRpcGatewayError } from '@hermes/shared'
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { useBackgroundQueueDrain } from '@/app/session/hooks/use-background-queue-drain'
import { useSubmitPrompt } from '@/app/session/hooks/use-prompt-actions/submit'
import { clearSubmitInFlight } from '@/app/session/hooks/use-prompt-actions/utils'
import { useSessionStateCache } from '@/app/session/hooks/use-session-state-cache'
import { en } from '@/i18n/en'
import { $parkedQueueSessions, $queuedPromptsBySession, enqueueQueuedPrompt, getQueuedPrompts, MAX_AUTO_DRAIN_ATTEMPTS } from '@/store/composer-queue'
import { $notifications, clearNotifications } from '@/store/notifications'
import {
  $connection,
  setActiveSessionId,
  setAwaitingResponse,
  setBusy,
  setMessages,
  setSelectedStoredSessionId,
  setSessions,
  setSessionsLoading
} from '@/store/session'
import { clearAllSessionStates } from '@/store/session-states'
import { makeSessionInfo } from '@/test/session-info'

import type { QueueEditState } from '../composer-utils'
import type { ChatBarProps } from '../types'

import { useComposerQueue } from './use-composer-queue'

const KEY = 'stored-empty-and-reason'
const RUNTIME = 'rt-empty-and-reason'
const IMAGE = { id: 'image:/x/print.png', kind: 'image', label: 'print.png', path: '/x/print.png' } as never

function renderQueue<T extends ChatBarProps['onSubmit']>(onSubmit: T, busy = false) {
  const draftRef = { current: '' }
  const queueEditRef: { current: QueueEditState | null } = { current: null }

  const hook = renderHook(
    ({ busy: isBusy }: { busy: boolean }) =>
      useComposerQueue({
        activeQueueSessionKey: KEY,
        attachments: [],
        busy: isBusy,
        clearDraft: () => {
          draftRef.current = ''
        },
        draftRef,
        focusInput: () => undefined,
        loadIntoComposer: (text: string) => {
          draftRef.current = text
        },
        onCancel: vi.fn(),
        onSteer: undefined,
        onSubmit,
        queueEditRef,
        queueSessionKey: KEY,
        sessionId: RUNTIME
      }),
    { initialProps: { busy } }
  )

  return { draftRef, hook, onSubmit }
}

beforeEach(() => {
  window.localStorage.clear()
  $queuedPromptsBySession.set({})
  $parkedQueueSessions.set({})
  clearNotifications()
  clearAllSessionStates()
  setSessionsLoading(false)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  $queuedPromptsBySession.set({})
  clearNotifications()
  clearAllSessionStates()
  clearSubmitInFlight()
  setActiveSessionId(null)
  setSelectedStoredSessionId(null)
  setSessions([])
  $connection.set(null)
  setSessionsLoading(true)
})

it('stepping out of a queued edit with an empty composer keeps the entry intact', () => {
  enqueueQueuedPrompt(KEY, { attachments: [], text: 'first' })
  enqueueQueuedPrompt(KEY, { attachments: [IMAGE], text: '' })
  const { hook } = renderQueue(
    vi.fn(async () => true),
    true
  )
  const second = getQueuedPrompts(KEY)[1]!

  act(() => hook.result.current.beginQueuedEdit(second))
  act(() => {
    hook.result.current.stepQueuedEdit(-1)
  })

  const after = getQueuedPrompts(KEY).find(entry => entry.id === second.id)!
  expect(after.attachments).toHaveLength(1)
})

it('the foreground drain removes an empty entry with a notice instead of retrying it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  enqueueQueuedPrompt(KEY, { attachments: [], text: '' })
  enqueueQueuedPrompt(KEY, { attachments: [], text: 'next' })
  const { onSubmit } = renderQueue(vi.fn(async () => true))

  await waitFor(() => expect(getQueuedPrompts(KEY)).toEqual([]))
  expect(onSubmit).toHaveBeenCalledTimes(1)
  expect(onSubmit).toHaveBeenCalledWith('next', expect.anything())
  expect($notifications.get().some(n => n.title === 'Empty queued message removed')).toBe(true)
})

function BackgroundHarness({ submitText }: { submitText: () => Promise<boolean> }) {
  useBackgroundQueueDrain({
    enabled: true,
    runtimeIdByStoredSessionIdRef: { current: new Map() },
    selectedStoredSessionId: 'another-session',
    submitText
  })

  return null
}

it('the background drain removes an empty entry with a notice instead of retrying it', async () => {
  enqueueQueuedPrompt(KEY, { attachments: [], text: '   ' })
  const submitText = vi.fn(async () => true)

  render(<BackgroundHarness submitText={submitText} />)

  await waitFor(() => expect(getQueuedPrompts(KEY)).toEqual([]))
  expect(submitText).not.toHaveBeenCalled()
  expect($notifications.get().some(n => n.title === 'Empty queued message removed')).toBe(true)
})

it('the background drain removes an empty entry even after its retry budget was spent', async () => {
  enqueueQueuedPrompt(KEY, { attachments: [], text: '' })
  const [entry] = getQueuedPrompts(KEY)
  $queuedPromptsBySession.set({ [KEY]: [{ ...entry!, drainFailures: MAX_AUTO_DRAIN_ATTEMPTS }] })
  const submitText = vi.fn(async () => true)

  render(<BackgroundHarness submitText={submitText} />)

  await waitFor(() => expect(getQueuedPrompts(KEY)).toEqual([]))
  expect(submitText).not.toHaveBeenCalled()
})

async function exhaustDrainRetries() {
  await act(async () => {
    await Promise.resolve()
  })

  for (let attempt = 1; attempt < MAX_AUTO_DRAIN_ATTEMPTS; attempt++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
  }
}

it('the give-up notice includes the gateway refusal after queued submits return false', async () => {
  vi.useFakeTimers()
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const reason = 'Could not read board.pdf'
  const refusePrompt = vi.fn(async () => {
    throw new JsonRpcGatewayError(reason, { code: 4090 })
  })
  const requestGateway = async (method: string) => (method === 'prompt.submit' ? refusePrompt() : {})
  setActiveSessionId(RUNTIME)
  setSelectedStoredSessionId(KEY)
  setSessions([makeSessionInfo({ id: KEY, source: 'gui', message_count: 4 })])
  $connection.set({
    mode: 'local',
    connectionId: 'local',
    profile: 'default',
    baseUrl: 'http://127.0.0.1:1',
    wsUrl: 'ws://127.0.0.1:1/api/ws?native_dial=1',
    token: '',
    logs: [],
    isFullscreen: false,
    nativeOverlayWidth: 0,
    windowButtonPosition: null
  })
  const submit = renderHook(() => {
    const busyRef = useRef(false)
    const cache = useSessionStateCache({
      activeSessionId: RUNTIME,
      selectedStoredSessionId: KEY,
      busyRef,
      setMessages,
      setBusy,
      setAwaitingResponse
    })

    const send = useSubmitPrompt({
      ...cache,
      busyRef,
      copy: en.desktop,
      createBackendSessionForSend: async () => null,
      getRoutedStoredSessionId: () => KEY,
      getRouteToken: () => `/${KEY}`,
      requestGateway: requestGateway as Parameters<typeof useSubmitPrompt>[0]['requestGateway'],
      resumeStoredSession: async () => undefined,
      syncAttachmentsForSubmit: async (sessionId, attachments) => ({ sessionId, attachments })
    })

    return { ensureSessionState: cache.ensureSessionState, send }
  })
  act(() => {
    submit.result.current.ensureSessionState(RUNTIME, KEY)
  })
  const onSubmit = vi.fn((...args: Parameters<ChatBarProps['onSubmit']>) => submit.result.current.send(...args))
  enqueueQueuedPrompt(KEY, { attachments: [], text: 'with a pdf' })
  renderQueue(onSubmit)
  await exhaustDrainRetries()

  expect(onSubmit).toHaveBeenCalledTimes(MAX_AUTO_DRAIN_ATTEMPTS)
  expect(refusePrompt).toHaveBeenCalledTimes(MAX_AUTO_DRAIN_ATTEMPTS)
  await expect(Promise.all(onSubmit.mock.results.map(result => result.value))).resolves.toEqual(
    Array.from({ length: MAX_AUTO_DRAIN_ATTEMPTS }, () => false)
  )
  const stuck = $notifications.get().find(n => n.title === 'Queued message not sent')
  expect(stuck?.message).toContain(reason)
  expect(errors.mock.calls.filter(([line]) => String(line).startsWith('[queue-drain] submit-error '))).toHaveLength(
    MAX_AUTO_DRAIN_ATTEMPTS
  )
})

it('the give-up notice includes the cause when the queued submit throws', async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  enqueueQueuedPrompt(KEY, { attachments: [], text: 'with a pdf' })
  const onSubmit = vi.fn(async () => {
    throw new Error('Could not read board.pdf')
  })
  renderQueue(onSubmit)
  await exhaustDrainRetries()

  expect(onSubmit).toHaveBeenCalledTimes(MAX_AUTO_DRAIN_ATTEMPTS)
  const stuck = $notifications.get().find(n => n.title === 'Queued message not sent')
  expect(stuck?.message).toContain('Could not read board.pdf')
})
