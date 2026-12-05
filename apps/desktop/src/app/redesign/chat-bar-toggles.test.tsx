import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { $promptPinned } from '@/store/prompt-pin'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { PortalConversationHeader } from './portal-conversation-header'

function renderChatBar() {
  render(
    <MemoryRouter>
      <PortalConversationHeader paneId="session-tile:chat" />
    </MemoryRouter>
  )
}

const pinButton = () => screen.queryByRole('button', { name: 'Pin prompts' })

beforeEach(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

afterEach(() => {
  cleanup()
  $promptPinned.set(true)
  window.localStorage.clear()
})

describe('chat bar pin switch', () => {
  it('sits in a session pane’s chat bar', () => {
    renderChatBar()

    expect(pinButton()).not.toBeNull()
  })

  it('reports $promptPinned through aria-pressed and flips it on click', () => {
    renderChatBar()

    expect(pinButton()?.getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(pinButton()!)

    expect($promptPinned.get()).toBe(false)
    expect(pinButton()?.getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(pinButton()!)

    expect($promptPinned.get()).toBe(true)
    expect(pinButton()?.getAttribute('aria-pressed')).toBe('true')
  })
})
