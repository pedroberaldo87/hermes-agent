// @vitest-environment jsdom
// A surface that delivers by itself (a group room) talks through the chained loop, whatever engine is set.
import { act, cleanup, renderHook } from '@testing-library/react'
import { atom } from 'nanostores'
import type { ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n'
import type { ChatMessage } from '@/lib/chat-messages'
import type { VoiceLiveStatus } from '@/lib/voice-live'
import { $voiceLiveStatus } from '@/store/voice-live'

import { ComposerScopeProvider, MAIN_COMPOSER_SCOPE } from '../scope'

import { useComposerVoice } from './use-composer-voice'

interface EngineProps {
  consumePendingResponse: () => void
  enabled: boolean
  onSubmit: (text: string) => Promise<void>
  pendingResponse: () => unknown
}

const engines = vi.hoisted(() => ({ chained: {} as unknown, live: {} as unknown }))

vi.mock('./use-mic-recorder', () => ({
  useMicRecorder: () => ({ handle: { cancel: vi.fn(), start: vi.fn(), stop: vi.fn() }, recording: false })
}))
vi.mock('./use-voice-conversation', () => ({
  useVoiceConversation: (props: unknown) => {
    engines.chained = props

    return { end: vi.fn(), status: 'idle' }
  }
}))
vi.mock('./use-voice-live-conversation', () => ({
  useVoiceLiveConversation: (props: unknown) => {
    engines.live = props

    return { end: vi.fn(), status: 'idle' }
  }
}))
vi.mock('@/lib/stt-lease', () => ({ VOICE_INPUT_LEASE: 'voice', syncSttLease: vi.fn(async () => undefined) }))

const chained = () => engines.chained as EngineProps
const live = () => engines.live as EngineProps

const LIVE = {
  available: true,
  engines: { 'gpt-live': { available: true } },
  mode: 'gpt-live',
  selected: 'gpt-live'
} as unknown as VoiceLiveStatus

const said = (id: string): ChatMessage[] => [
  { id: `${id}-q`, parts: [{ text: 'question', type: 'text' }], role: 'user' },
  { id: `${id}-a`, parts: [{ text: `answer in ${id}`, type: 'text' }], role: 'assistant' }
]

function surface(name: string, ownDelivery: boolean) {
  const onSubmit = vi.fn(async () => true)
  const scope = { ...MAIN_COMPOSER_SCOPE, $messages: atom(said(name)), ownDelivery, target: `surface:${name}` as const }

  const { result } = renderHook(
    () =>
      useComposerVoice({
        busy: false,
        clearDraft: vi.fn(),
        disabled: false,
        focusInput: vi.fn(),
        insertText: vi.fn(),
        onSubmit,
        onTranscribeAudio: async () => 'words',
        sessionId: null,
        sessionKey: `surface:${name}`,
        target: scope.target
      }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <I18nProvider configClient={null} initialLocale="en">
          <ComposerScopeProvider value={scope as never}>{children}</ComposerScopeProvider>
        </I18nProvider>
      )
    }
  )

  return { onSubmit, result }
}

afterEach(() => {
  cleanup()
  $voiceLiveStatus.set(null)
})

it.each([
  ['a chat starts the live engine that is set', false],
  ['a surface with its own delivery starts the chained loop', true]
])('%s', async (_name, ownDelivery) => {
  $voiceLiveStatus.set(LIVE)
  const { onSubmit, result } = surface('one', ownDelivery)
  await act(async () => result.current.startConversation())

  expect(result.current.voiceConversationActive).toBe(true)
  expect(live().enabled).toBe(!ownDelivery)
  expect(chained().enabled).toBe(ownDelivery)

  if (ownDelivery) {
    await act(async () => chained().onSubmit('what is left?'))
    expect(onSubmit).toHaveBeenCalledWith('what is left?', { voiceTurn: true })
  }
})

it('keeps what was already read aloud per surface: hearing another room does not read the first one again', () => {
  for (const room of ['first', 'second']) {
    surface(room, true)
    expect(chained().pendingResponse()).toBeTruthy()
    act(() => chained().consumePendingResponse())
    expect(chained().pendingResponse()).toBeNull()
    cleanup()
  }

  surface('first', true)
  expect(chained().pendingResponse()).toBeNull()
})
