// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'

import { type ChatMessage, type ChatMessagePart, textPart } from '@/lib/chat-messages'

import { appendLiveSessionProjection } from './utils'

describe('appendLiveSessionProjection', () => {
  // Saved tool rounds sit between the running turn's prompts; they do not end it.
  it('does not project prompts again below the turn when tool rounds separate them', () => {
    const user = (id: string, text: string, timestamp: number): ChatMessage => ({
      id,
      role: 'user',
      parts: [textPart(text)],
      timestamp
    })

    const round = (id: string, timestamp: number): ChatMessage => ({
      id,
      role: 'assistant',
      parts: [{ type: 'tool-call', toolCallId: id, toolName: 'terminal', result: 'ok' } as ChatMessagePart],
      timestamp
    })

    const stored = [
      user('u1', 'start the task', 101),
      round('r1', 110),
      user('u2', 'also this', 120),
      round('r2', 130),
      user('u3', 'change course', 140)
    ]

    const restored = appendLiveSessionProjection(stored, {
      session_id: 'runtime-1',
      turn_started_at: 100,
      inflight: {
        user: 'start the task',
        corrections: ['also this', 'change course'],
        assistant: 'Done.',
        streaming: true
      }
    })

    expect(restored.filter(message => message.role === 'user').map(message => message.id)).toEqual(['u1', 'u2', 'u3'])
  })
})
