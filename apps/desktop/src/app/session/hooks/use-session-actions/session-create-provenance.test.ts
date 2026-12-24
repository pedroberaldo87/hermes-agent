// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'

import { setCurrentCwdExplicit } from '@/store/session'

import { desktopSessionCreateParams } from './session-create-request'

const handshake = vi.hoisted(() => vi.fn(async () => undefined))

vi.mock('@/store/profile', async importOriginal => ({
  ...(await importOriginal<typeof import('@/store/profile')>()),
  ensureGatewayProfile: handshake
}))

it('keeps the cwd explicit when a fresh draft lands during the profile handshake', async () => {
  setCurrentCwdExplicit(true)
  handshake.mockImplementationOnce(async () => {
    setCurrentCwdExplicit(false)
  })

  const params = await desktopSessionCreateParams('/repos/picked', null, 'work')

  expect(params).toMatchObject({ cwd: '/repos/picked', cwd_explicit: true })
})
