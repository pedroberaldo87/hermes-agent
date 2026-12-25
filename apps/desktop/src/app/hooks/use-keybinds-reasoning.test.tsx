// @vitest-environment jsdom
import { act, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('@/themes/context', () => ({
  useTheme: () => ({ resolvedMode: 'dark' as const, setMode: () => undefined })
}))

import { useKeybinds } from '@/app/hooks/use-keybinds'
import { createClientSessionState } from '@/lib/chat-runtime'
import { modelOptionsQueryKey } from '@/lib/model-options'
import { queryClient } from '@/lib/query-client'
import { resetBinding, setBinding } from '@/store/keybinds'
import { $activeSessionId, $currentReasoningEffort, $sessions, setCurrentReasoningEffort } from '@/store/session'
import { $focusedStoredSessionId } from '@/store/session-focus'
import { $focusedRuntimeId, $sessionStates } from '@/store/session-states'
import type { SessionInfo } from '@/types/hermes'

const requestGateway = vi.fn(() => Promise.resolve({ value: 'high' }))

function Harness() {
  useKeybinds({
    archiveSelectedSession: () => undefined,
    openNewSessionTab: () => undefined,
    requestGateway: requestGateway as <T>() => Promise<T>,
    startFreshSession: () => undefined,
    toggleCommandCenter: () => undefined,
    toggleSelectedPin: () => undefined
  })

  return null
}

afterEach(() => {
  resetBinding('composer.reasoningUp')
  $activeSessionId.set(null)
  $sessionStates.set({})
  $sessions.set([])
  queryClient.clear()
  requestGateway.mockClear()
  setCurrentReasoningEffort('')
  vi.restoreAllMocks()
})

it('steps the reasoning level of the focused tile, not of the primary chat', async () => {
  setBinding('composer.reasoningUp', ['mod+u'])
  $activeSessionId.set('runtime-first')
  setCurrentReasoningEffort('low')
  $sessionStates.set({
    'runtime-second': { ...createClientSessionState('stored-second'), reasoningEffort: 'medium' }
  })
  vi.spyOn($focusedStoredSessionId, 'get').mockReturnValue('stored-second')
  vi.spyOn($focusedRuntimeId, 'get').mockReturnValue('runtime-second')

  const { unmount } = render(
    <MemoryRouter>
      <Harness />
    </MemoryRouter>
  )

  await act(async () => {
    window.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'KeyU', ctrlKey: true, key: 'u' })
    )
  })

  expect(requestGateway).toHaveBeenCalledWith('config.set', {
    key: 'reasoning',
    session_id: 'runtime-second',
    value: 'high'
  })
  expect($currentReasoningEffort.get()).toBe('low')
  unmount()
})

it("steps through the levels of the tile owner's catalog when the tile saved no route", async () => {
  setBinding('composer.reasoningUp', ['mod+u'])
  $sessionStates.set({
    'runtime-second': {
      ...createClientSessionState('stored-second'),
      model: 'thinker',
      provider: 'acme',
      reasoningEffort: 'medium'
    }
  })
  $sessions.set([{ connection_id: 'other-machine', id: 'stored-second', profile: 'default' } as SessionInfo])
  queryClient.setQueryData(modelOptionsQueryKey('default', 'runtime-second', 'other-machine'), {
    providers: [
      {
        capabilities: { thinker: { reasoning_efforts: ['medium', 'xhigh'] } },
        models: ['thinker'],
        name: 'Acme',
        slug: 'acme'
      }
    ]
  })
  vi.spyOn($focusedStoredSessionId, 'get').mockReturnValue('stored-second')
  vi.spyOn($focusedRuntimeId, 'get').mockReturnValue('runtime-second')

  const { unmount } = render(
    <MemoryRouter>
      <Harness />
    </MemoryRouter>
  )

  await act(async () => {
    window.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'KeyU', ctrlKey: true, key: 'u' })
    )
  })

  expect(requestGateway).toHaveBeenCalledWith('config.set', {
    key: 'reasoning',
    session_id: 'runtime-second',
    value: 'xhigh'
  })
  unmount()
})
