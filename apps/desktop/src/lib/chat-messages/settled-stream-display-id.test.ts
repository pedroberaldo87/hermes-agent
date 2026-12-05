import { expect, it } from 'vitest'

import { type ChatMessage, preserveLocalAssistantErrors, textPart, toChatMessages } from './index'

const row = (id: string, role: 'user' | 'assistant', text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  role,
  parts: [textPart(text)],
  ...extra
})

it('keeps the visible id of a completed stream when history refreshes the same saved reply', () => {
  const stored = toChatMessages([
    { id: 1, role: 'user', content: 'question', timestamp: 1 },
    { id: 2, role: 'assistant', content: 'answer', timestamp: 2 },
    { id: 3, role: 'user', content: 'question', timestamp: 3 },
    { id: 4, role: 'assistant', content: 'answer', timestamp: 4 }
  ])
  const liveId = 'assistant-stream-1000-1'
  const local = [stored[0], row(liveId, 'assistant', 'answer', { rowId: 2, durableComplete: true })]
  const refreshed = preserveLocalAssistantErrors(stored, local)
  expect(refreshed[1]).toEqual({ ...stored[1], id: liveId })
  expect(refreshed[3]).toBe(stored[3])
  expect(preserveLocalAssistantErrors(stored, refreshed)[1]).toBe(refreshed[1])
  expect(preserveLocalAssistantErrors(stored, [local[0], { ...local[1], pending: true }])[1].id).toBe(stored[1].id)
})
