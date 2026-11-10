/**
 * Cmd/Ctrl+Shift+Enter while a turn runs forces the draft: it goes as an interrupting send, so the
 * gateway runs it next. A server-queued row is forced by its own "Send next" control.
 */
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { useComposerSubmit } from './hooks/use-composer-submit'

afterEach(cleanup)

function renderSubmit(text: string) {
  const editor = window.document.createElement('div')
  editor.textContent = text
  const queueCurrentDraft = vi.fn(() => true)
  const onSubmit = vi.fn(async () => true)

  const hook = renderHook(() =>
    useComposerSubmit({
      activeQueueSessionKey: 'stored',
      activeQueueSessionKeyRef: { current: 'stored' },
      attachments: [],
      busy: true,
      busyInputMode: 'queue',
      clearDraft: vi.fn(),
      disabled: false,
      draftRef: { current: text },
      draftScopeRef: { current: 'stored' },
      drainNextQueued: vi.fn(async () => false),
      editorRef: { current: editor },
      exitQueuedEdit: vi.fn(() => false),
      focusInput: vi.fn(),
      inputDisabled: false,
      loadIntoComposer: vi.fn(),
      onCancel: vi.fn(),
      onSteer: undefined,
      onSteerHidden: undefined,
      onSubmit,
      queueCurrentDraft,
      queueEdit: null,
      queuedPrompts: [],
      sessionId: 'runtime',
      setComposerText: vi.fn(),
      stashAt: vi.fn()
    })
  )

  return { hook, onSubmit, queueCurrentDraft }
}

it('forces a draft as an interrupting send, and only queues it without Shift', () => {
  const forced = renderSubmit('urgent')
  act(() => forced.hook.result.current.queueDraft(true))
  expect(forced.queueCurrentDraft).toHaveBeenCalledExactlyOnceWith(undefined, undefined, 'interrupt')

  const queued = renderSubmit('later')
  act(() => queued.hook.result.current.queueDraft())
  expect(queued.queueCurrentDraft).toHaveBeenCalledExactlyOnceWith()
  expect(queued.onSubmit).not.toHaveBeenCalled()
})
