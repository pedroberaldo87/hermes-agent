// @vitest-environment jsdom
import { act, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('@/themes/context', () => ({
  useTheme: () => ({ resolvedMode: 'dark' as const, setMode: () => undefined })
}))

import { useKeybinds } from '@/app/hooks/use-keybinds'
import { createClientSessionState } from '@/lib/chat-runtime'
import { resetBinding, setBinding } from '@/store/keybinds'
import { $activeSessionId, $currentReasoningEffort, setCurrentReasoningEffort } from '@/store/session'
import { $focusedStoredSessionId } from '@/store/session-focus'
import { $focusedRuntimeId, $sessionStates } from '@/store/session-states'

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
