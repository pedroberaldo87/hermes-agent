import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { $sessions } from '@/store/session'
import type { SessionInfo } from '@/types/hermes'

import { SessionTabMenu } from './session-tile'

const menu = vi.hoisted(() => vi.fn())

vi.mock('./sidebar/session-actions-menu', async importOriginal => ({
  ...(await importOriginal<object>()),
  SessionContextMenu: (props: { children: unknown }) => {
    menu(props)

    return props.children
  }
}))

afterEach(() => {
  cleanup()
  $sessions.set([])
})

it('gives a tab menu the connection and profile that own its chat', () => {
  $sessions.set([{ connection_id: 'remote-box', id: 'stored-1', profile: 'research' } as SessionInfo])

  render(
    <SessionTabMenu storedSessionId="stored-1" tabPaneId="session-tile:stored-1">
      <span>tab</span>
    </SessionTabMenu>
  )

  expect(menu).toHaveBeenLastCalledWith(
    expect.objectContaining({ ownerRoute: expect.objectContaining({ connectionId: 'remote-box', profile: 'research' }) })
  )
})
