import { beforeEach, expect, it, vi } from 'vitest'

import { createGatewayEventHandler } from '../app/createGatewayEventHandler.js'
import { turnController } from '../app/turnController.js'
import { resetTurnState } from '../app/turnStore.js'
import { patchUiState, resetUiState } from '../app/uiStore.js'
import type { Msg } from '../types.js'

beforeEach(() => {
  resetUiState()
  resetTurnState()
  turnController.fullReset()
})

it('paints the prompt another client started on this session, once', () => {
  const appended: Msg[] = []

  const ctx = {
    composer: { setInput: vi.fn() },
    gateway: { gw: { request: vi.fn(async () => null) }, rpc: vi.fn(async () => null) },
    session: { colsRef: { current: 80 }, newSession: vi.fn() },
    submission: { submitRef: { current: vi.fn() } },
    system: { sys: vi.fn() },
    transcript: { appendMessage: (msg: Msg) => appended.push(msg), panel: vi.fn(), setHistoryItems: vi.fn() },
    voice: { setProcessing: vi.fn(), setRecording: vi.fn(), setVoiceEnabled: vi.fn() }
  } as any

  const onEvent = createGatewayEventHandler(ctx)
  const payload = { user_submission_id: 'desktop-1', user_text: 'sent from Desktop' }
  const emit = () => onEvent({ type: 'message.start', payload, session_id: 'focused' } as any)

  patchUiState({ sid: 'focused' })
  emit()
  emit()

  expect(appended.filter(m => m.role === 'user')).toEqual([{ role: 'user', text: 'sent from Desktop' }])
})
