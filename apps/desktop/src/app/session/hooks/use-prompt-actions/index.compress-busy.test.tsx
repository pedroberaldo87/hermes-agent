import { cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { clearNotifications } from '@/store/notifications'
import { setSessions } from '@/store/session'

import { actRender, Harness, type HarnessHandle, sessionInfo } from './index-test-utils'
import { clearSingleFlightSessionResumeState } from './single-flight-resume'

vi.mock('@/hermes', () => ({
  getLatestSessionMessages: vi.fn(async () => ({ messages: [], session_id: 'session' })),
  getProfiles: vi.fn(async () => ({ profiles: [] })),
  getSession: vi.fn(),
  PROMPT_SUBMIT_REQUEST_TIMEOUT_MS: 1_800_000,
  setApiRequestProfile: vi.fn(),
  transcribeAudio: vi.fn()
}))

beforeEach(() => {
  clearSingleFlightSessionResumeState()
  setSessions(() => [sessionInfo()])
})

afterEach(() => {
  cleanup()
  clearNotifications()
  vi.restoreAllMocks()
})

describe('/compress refused mid-turn', () => {
  it('hands the typed text back when a running turn refuses the compress', async () => {
    const onAttachmentsUnconsumed = vi.fn()

    const requestGateway = vi.fn(async (method: string) => {
      if (method === 'session.compress') {
        throw new Error('session_busy')
      }

      return {} as never
    })

    let handle: HarnessHandle | null = null
    await actRender(
      <Harness onReady={h => (handle = h)} refreshSessions={async () => undefined} requestGateway={requestGateway} />
    )

    await handle!.submitText('/compress keep the plan', { onAttachmentsUnconsumed })

    // The composer's own return path (returnSlashFiles) repaints the editor from this call.
    expect(onAttachmentsUnconsumed).toHaveBeenCalledWith([], { prefill: true, text: '/compress keep the plan' })
  })
})
