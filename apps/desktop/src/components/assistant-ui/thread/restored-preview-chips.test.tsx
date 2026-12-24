import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'

import type { ChatMessage } from '@/lib/chat-messages'
import { $previewStatusBySession, recordPreviewArtifact } from '@/store/preview-status'
import { $activeSessionId, $messages } from '@/store/session'

import { RestoredPreviewChips } from './restored-preview-chips'

afterEach(() => {
  cleanup()
  $activeSessionId.set(null)
  $messages.set([])
  $previewStatusBySession.set({})
})

function opened(index: number): ChatMessage {
  const url = `/tmp/sheet-${index}.html`

  return {
    id: `a${index}`,
    parts: [
      {
        args: { calls: [{ arguments: { action: 'open', url }, name: 'desktop_preview' }] },
        result: { success: true, url },
        toolCallId: `c${index}`,
        toolName: 'tool_call',
        type: 'tool-call'
      }
    ],
    role: 'assistant'
  }
}

const listed = () => $previewStatusBySession.get()['runtime-1']?.map(item => item.target)

it('restores the newest previews of a transcript without displacing a chip already listed', async () => {
  $messages.set([1, 2, 3, 4, 5].map(opened))
  recordPreviewArtifact('runtime-1', 'http://localhost:3000', '')

  render(<RestoredPreviewChips />)

  // After a restart the transcript is on screen before the resume names its runtime session.
  expect(listed()).toEqual(['http://localhost:3000'])
  act(() => $activeSessionId.set('runtime-1'))

  await waitFor(() =>
    expect(listed()).toEqual(['/tmp/sheet-3.html', '/tmp/sheet-4.html', '/tmp/sheet-5.html', 'http://localhost:3000'])
  )
})
