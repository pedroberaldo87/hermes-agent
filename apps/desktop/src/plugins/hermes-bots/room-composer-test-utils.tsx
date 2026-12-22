/** The room tests drive the real composer: the chat's own `ChatBar`, as `SurfaceChatBar` mounts it. */
import { act, fireEvent } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { MemoryRouter } from 'react-router'
import { beforeAll } from 'vitest'

import { composerPlainText } from '@/app/chat/composer/rich-editor'
import { chatSurfaceProps, surfaceComposerKey } from '@/app/chat/composer/surface-address'
import { I18nProvider } from '@/i18n'
import { SurfaceChatBar } from '@/sdk/surface-chat-bar'
import { clearSessionDraft, createComposerAttachmentScope } from '@/store/composer'
import { $replyTargets, clearReplyTarget, setReplyTarget } from '@/store/reply-target'

// The composer's chunk loads as it first draws; loaded here so no test waits on it.
beforeAll(async () => { await import('@/app/chat/composer/surface-chat-bar') }, 60_000)

/** The mounted room composer's own send, as its voice conversation calls it. */
export const roomBar: { submit?: ComponentProps<typeof SurfaceChatBar>['onSubmit'] } = {}

function RoomChatBar(props: ComponentProps<typeof SurfaceChatBar>) {
  roomBar.submit = props.onSubmit

  return (
    <MemoryRouter>
      <I18nProvider configClient={null} initialLocale="en">
        <SurfaceChatBar {...props} />
      </I18nProvider>
    </MemoryRouter>
  )
}

/** The SDK members a room's composer is made of, for a `@hermes/plugin-sdk` mock. */
export const roomComposerSdk = {
  $replyTargets,
  chatSurfaceProps,
  clearReplyTarget,
  clearSurfaceDraft: clearSessionDraft,
  createComposerAttachmentScope,
  setReplyTarget,
  SurfaceChatBar: RoomChatBar,
  surfaceComposerKey
}

/** The room's composer editor, read live like the text field it stands for. */
export function roomBox(scope?: HTMLElement) {
  const editor = () => {
    const found = (scope ?? document.body).querySelectorAll<HTMLElement>('[data-slot="composer-rich-input"]')

    if (found.length !== 1) {
      throw new Error(`Expected one room composer, found ${found.length}`)
    }

    return found[0]!
  }

  return {
    get disabled() {
      return editor().getAttribute('aria-disabled') === 'true'
    },
    get editor() {
      return editor()
    },
    get value() {
      return composerPlainText(editor())
    }
  }
}

/** Files as a paste or a drop carries them. */
export const filesTransfer = (...files: File[]) => ({
  files,
  getData: () => '',
  items: files.map(file => ({ getAsFile: () => file, kind: 'file', type: file.type })),
  types: ['Files']
})

export async function roomType(text: string, scope?: HTMLElement) {
  const { editor } = roomBox(scope)

  await act(async () => {
    editor.focus()
    editor.textContent = text
    window.getSelection()?.selectAllChildren(editor)
    window.getSelection()?.collapseToEnd()
    fireEvent.input(editor)
    await Promise.resolve()
  })
}

/** Enter in the room's composer. */
export async function roomSend(scope?: HTMLElement) {
  const { editor } = roomBox(scope)

  await act(async () => {
    fireEvent.keyDown(editor, { key: 'Enter' })
    await Promise.resolve()
  })
}

/** The message the room could not confirm, shown with its Retry above the composer. */
export const roomPending = (scope: ParentNode = document) => scope.querySelector('[data-room-pending-send]')?.textContent ?? null

/** Tests that share a room must not inherit the draft its composer kept. */
export const clearRoomDraft = (roomKey: string) => clearSessionDraft(surfaceComposerKey(`group-room:${roomKey}`))
