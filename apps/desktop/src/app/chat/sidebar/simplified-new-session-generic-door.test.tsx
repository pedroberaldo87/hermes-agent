/**
 * The redesigned sidebar's "New session" button and ⌘N are the window's generic New-session door,
 * like the classic sidebar's row: they run the host's `onFallback` (wired to the window's doors:
 * default agent, new tab beside the focused tab). They never start a chat in the agent of the
 * conversation on screen, which reset main in place and swapped out the chat being read.
 *
 * Enters only through `SimplifiedNewSession` and the ⌘N claim (`requestSimplifiedNewSession`).
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { $apiRequestScope } from '@/api/client'
import { $connectionsRegistry } from '@/store/connection-registry-state'
import { $defaultProfileRoute } from '@/store/default-profile'
import { $fleetRoster } from '@/store/fleet-roster'
import * as profile from '@/store/profile'
import { $selectedStoredSessionId } from '@/store/session'
import { $sessionTiles } from '@/store/session-states'
import { $shellChoice } from '@/store/shell-variant'
import { requestSimplifiedNewSession } from '@/store/simplified-new-session'
import { makeSessionInfo } from '@/test/session-info'

import { SimplifiedNewSession } from './simplified-new-session'

const VIEWED = makeSessionInfo({ id: 'viewed-research', connection_id: 'alpha', profile: 'research' })

beforeEach(() => {
  $selectedStoredSessionId.set('viewed-research')
  $sessionTiles.set([])
  $shellChoice.set(true)
  $apiRequestScope.set({ connectionId: 'alpha', profile: 'research' })
  $connectionsRegistry.set(null)
  $defaultProfileRoute.set(null)
  $fleetRoster.set(null)
  profile.$activeGatewayProfile.set('research')
  profile.$profiles.set([
    { name: 'default', is_default: true },
    { name: 'research', is_default: false }
  ] as typeof profile.$profiles.value)
  vi.spyOn(profile, 'newSessionInAgent').mockImplementation(() => {})
  vi.spyOn(profile, 'newSessionInProfile').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  $selectedStoredSessionId.set(null)
  $sessionTiles.set([])
  vi.restoreAllMocks()
  $shellChoice.set(false)
  $apiRequestScope.set({ connectionId: null, profile: null })
  $defaultProfileRoute.set(null)
  profile.$activeGatewayProfile.set('default')
  profile.$profiles.set([])
  $fleetRoster.set(null)
})

it('the button opens the generic door, not a chat in the agent on screen', () => {
  const fallback = vi.fn()
  render(<SimplifiedNewSession onFallback={fallback} sessions={[VIEWED]} />)

  fireEvent.click(screen.getByRole('button', { name: 'New session' }))

  expect(profile.newSessionInAgent).not.toHaveBeenCalled()
  expect(profile.newSessionInProfile).not.toHaveBeenCalled()
  expect(fallback).toHaveBeenCalledOnce()
})

it('⌘N, claimed by the row, opens the same generic door', () => {
  const fallback = vi.fn()
  render(<SimplifiedNewSession onFallback={fallback} sessions={[VIEWED]} />)

  act(() => {
    expect(requestSimplifiedNewSession()).toBe(true)
  })

  expect(profile.newSessionInAgent).not.toHaveBeenCalled()
  expect(profile.newSessionInProfile).not.toHaveBeenCalled()
  expect(fallback).toHaveBeenCalledOnce()
})
