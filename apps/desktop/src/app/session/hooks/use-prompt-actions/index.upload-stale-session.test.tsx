import { cleanup, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { $composerAttachments } from '@/store/composer'
import { $connection } from '@/store/session'

import { actRender, Harness } from './index-test-utils'
import { clearSingleFlightSessionResumeState } from './single-flight-resume'

vi.mock('@/hermes', () => ({
  getLatestSessionMessages: vi.fn(async () => ({ messages: [], session_id: 'session' })),
  getProfiles: vi.fn(async () => ({ profiles: [] })),
  getSession: vi.fn(),
  PROMPT_SUBMIT_REQUEST_TIMEOUT_MS: 1_800_000,
  setApiRequestProfile: vi.fn(),
  transcribeAudio: vi.fn()
}))

vi.mock('@/store/gateway', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestGatewayForAgent: vi.fn()
}))

describe('usePromptActions eager attachment upload (drop-time)', () => {
  beforeEach(() => {
    clearSingleFlightSessionResumeState()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    $connection.set(null)
    $composerAttachments.set([])
  })

  it('resumes a stale runtime id when the eager upload meets "session not found"', async () => {
    $connection.set({ mode: 'remote' } as never)
    Object.defineProperty(window, 'hermesDesktop', {
      configurable: true, writable: true,
      value: { readFileDataUrl: vi.fn(async () => 'data:application/pdf;base64,JVBERi0=') }
    })

    const requestGateway = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'session.resume') {
        return { session_id: 'rt-recovered' } as never
      }

      if (method === 'file.attach') {
        if (params?.session_id !== 'rt-recovered') {
          throw new Error('session not found')
        }

        return { attached: true, ref_text: '@file:x.pdf', uploaded: true } as never
      }

      return {} as never
    })

    $composerAttachments.set([{ id: 'file:x', kind: 'file', label: 'x.pdf', path: '/abs/x.pdf' }])

    await actRender(
      <Harness
        onReady={() => undefined}
        refreshSessions={async () => undefined}
        requestGateway={requestGateway}
        storedSessionId="stored-1"
      />
    )

    await waitFor(() => expect($composerAttachments.get()[0]?.attachedSessionId).toBe('rt-recovered'))
  })
})
