// @vitest-environment jsdom
// A surface that is not one session (a group room) mounts the chat's own ChatBar.
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { atom } from 'nanostores'
import { Profiler, type ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n'
import type { ChatMessage } from '@/lib/chat-messages'
import { createComposerAttachmentScope, takeSessionDraft } from '@/store/composer'
import { $shellChoice } from '@/store/shell-variant'

import { chatSurfaceProps, surfaceComposerKey } from './surface-address'
import { SurfaceChatBar } from './surface-chat-bar'

const owner = { connectionId: 'local', profile: 'default' }

let roomRenders = 0

function Room({ name, onSubmit }: { name: string; onSubmit: (text: string) => Promise<boolean> }) {
  roomRenders++

  return (
    <div {...chatSurfaceProps(`id-${name}`, surfaceComposerKey(name))} data-testid={name}>
      <SurfaceChatBar
        $messages={messages}
        atSource={members}
        attachments={attachments[name]!}
        busy={false}
        disabled={false}
        onCancel={vi.fn()}
        onSubmit={onSubmit}
        owner={owner}
        surfaceId={`id-${name}`}
        surfaceKey={surfaceComposerKey(name)}
      />
    </div>
  )
}

const messages = atom<ChatMessage[]>([])

const members = {
  provide: (query: string) =>
    ['ana', 'bruno'].filter(name => name.startsWith(query)).map(name => ({ insert: `@${name}` }))
}

let attachments: Record<string, ReturnType<typeof createComposerAttachmentScope>>

const shell = (children: ReactNode) => (
  <MemoryRouter>
    <I18nProvider configClient={null} initialLocale="en">
      {children}
    </I18nProvider>
  </MemoryRouter>
)

const editorOf = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-slot="composer-rich-input"]')!

async function type(editor: HTMLElement, text: string) {
  await act(async () => {
    editor.textContent = text
    fireEvent.input(editor)
    await new Promise(resolve => setTimeout(resolve, 40))
  })
}

beforeEach(() => {
  $shellChoice.set(true)
  attachments = { a: createComposerAttachmentScope(), b: createComposerAttachmentScope() }
})

afterEach(() => {
  cleanup()
  $shellChoice.set(null)
})

it('sends through its own handler, and only from the room that was typed in', async () => {
  const sendA = vi.fn(async () => true)
  const sendB = vi.fn(async () => true)

  const { getByTestId } = render(
    shell(
      <>
        <Room name="a" onSubmit={sendA} />
        <Room name="b" onSubmit={sendB} />
      </>
    )
  )

  const editor = editorOf(getByTestId('a'))
  await type(editor, 'hello room')
  expect(editorOf(getByTestId('b')).textContent).toBe('')

  fireEvent.keyDown(editor, { key: 'Enter' })
  await waitFor(() => expect(sendA).toHaveBeenCalledOnce())
  expect((sendA.mock.calls as unknown[][])[0]![0]).toBe('hello room')
  expect(sendB).not.toHaveBeenCalled()
  await waitFor(() => expect(editor.textContent).toBe(''))
})

it('gives the words back when the room refuses the send', async () => {
  const refuse = vi.fn(async () => false)
  const { getByTestId } = render(shell(<Room name="a" onSubmit={refuse} />))
  const editor = editorOf(getByTestId('a'))
  await type(editor, 'keep me')
  fireEvent.keyDown(editor, { key: 'Enter' })
  await waitFor(() => expect(refuse).toHaveBeenCalledOnce())
  await waitFor(() => expect(editor.textContent).toBe('keep me'))
  expect(takeSessionDraft(surfaceComposerKey('b')).text).toBe('')
})

it('types without rendering the surface around it', async () => {
  const bar = vi.fn()

  const { getByTestId } = render(
    shell(
      <Profiler id="chat-bar" onRender={bar}>
        <Room name="a" onSubmit={async () => true} />
      </Profiler>
    )
  )

  const editor = editorOf(getByTestId('a'))
  await type(editor, 'h')
  bar.mockClear()
  const rooms = roomRenders

  for (const text of ['he', 'hel', 'hell', 'hello']) {
    await type(editor, text)
  }

  // The room (its transcript) never renders for a letter; the bar itself only on an edge, not per letter.
  expect(roomRenders - rooms).toBe(0)
  expect(bar.mock.calls.length).toBeLessThan(2)
})

it("offers the room's members for @, and nothing else", async () => {
  const { getByTestId } = render(shell(<Room name="a" onSubmit={async () => true} />))
  const editor = editorOf(getByTestId('a'))
  editor.focus()
  editor.textContent = '@'
  window.getSelection()!.collapse(editor.firstChild, 1)
  fireEvent.input(editor)
  await waitFor(() => expect(document.body.textContent).toContain('@bruno'))
  expect(document.body.textContent).toContain('@ana')
  expect(document.body.textContent).not.toContain('@file:')
})

it('has no model control', () => {
  const { getByTestId } = render(shell(<Room name="a" onSubmit={async () => true} />))
  expect(getByTestId('a').innerHTML).not.toMatch(/model-pill|reasoning-pill/)
  expect(getByTestId('a').querySelector('button[aria-label*="odel"]')).toBeNull()
})
