// Every window of a conversation shows the turn's question before its answer
// (`message.user`): the second window used to get the answer with no question
// above it, and a prompt the queue drained showed it in neither window until the
// turn's history arrived. Drives the real stream reducer through the frames the
// session authority publishes, in their order: message.start → message.user
// (the committed row) → message.delta.
import type { GatewayEvent } from '@hermes/shared'
import { act, cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ClientSessionState } from '@/app/types'
import { type ChatMessage, chatMessageText, textPart } from '@/lib/chat-messages'
import { createClientSessionState } from '@/lib/chat-runtime'

import { type MessageStreamHarness, renderMessageStream } from './test-harness'

const SID = 'live-user-row'

let stream: MessageStreamHarness
let states: Map<string, ClientSessionState>

const send = (type: string, payload: Record<string, unknown>) =>
  act(() => stream.handleEvent({ type, payload, session_id: SID } as GatewayEvent))

const userRow = (rowId: number, text: string, extra: Record<string, unknown> = {}) =>
  send('message.user', { message: { role: 'user', text, row_id: rowId, timestamp: 1000 + rowId, ...extra } })

const flush = () => act(() => vi.advanceTimersByTime(1000))

/** The visible transcript as `role:text` lines, in order. */
const transcript = () =>
  stream
    .state()
    .messages.filter(message => !message.hidden)
    .map(message => `${message.role}:${chatMessageText(message).trim()}`)

const users = () => stream.state().messages.filter(message => message.role === 'user' && !message.hidden)

function mount(seed?: Partial<ClientSessionState>) {
  states = new Map([[SID, { ...createClientSessionState(SID), ...seed }]])
  stream = renderMessageStream(SID, { states })
}

describe('a committed user row reaches every window before its reply (message.user)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1)
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('a window that did not send the prompt draws it above the first delta', async () => {
    mount()
    await send('message.start', {})
    await userRow(11, 'QUESTION')
    await send('message.delta', { text: 'ANSWER' })
    await flush()

    expect(transcript()).toEqual(['user:QUESTION', 'assistant:ANSWER'])
    expect(users()[0].rowId).toBe(11)
  })

  it('the sender keeps its own optimistic bubble and binds it by submission id, never a second copy', async () => {
    const optimistic: ChatMessage = { id: 'user-sub-1', role: 'user', parts: [textPart('QUESTION')] }
    mount({ messages: [optimistic] })
    await send('message.start', {})
    await userRow(12, 'QUESTION', { display_metadata: { submission_id: 'sub-1' } })
    await send('message.delta', { text: 'ANSWER' })
    await flush()

    expect(transcript()).toEqual(['user:QUESTION', 'assistant:ANSWER'])
    expect(users().map(message => [message.id, message.rowId, message.submissionId])).toEqual([
      ['user-sub-1', 12, 'sub-1']
    ])
  })

  it('a replayed or re-sent row is the one already drawn; two identical sends stay two bubbles', async () => {
    mount()
    await send('message.start', {})
    await userRow(21, 'SAME')
    await userRow(21, 'SAME')
    await send('message.delta', { text: 'FIRST' })
    await send('message.complete', { text: 'FIRST', status: 'complete' })
    await send('message.start', {})
    await userRow(22, 'SAME')
    await userRow(21, 'SAME')
    await send('message.delta', { text: 'SECOND' })
    await flush()

    expect(transcript()).toEqual(['user:SAME', 'assistant:FIRST', 'user:SAME', 'assistant:SECOND'])
    expect(users().map(message => message.rowId)).toEqual([21, 22])
  })

  it('a redirect row lands after the reply it interrupted and above the reply it provokes', async () => {
    mount()
    await send('message.start', {})
    await userRow(31, 'QUESTION')
    await send('message.delta', { text: 'PARTIAL' })
    await flush()
    await userRow(32, 'CORRECTION')
    await send('message.delta', { text: 'REDIRECTED' })
    await flush()

    expect(transcript()).toEqual(['user:QUESTION', 'assistant:PARTIAL', 'user:CORRECTION', 'assistant:REDIRECTED'])
  })

  it("the redirecting window's own correction bubble takes the row instead of drawing it twice", async () => {
    const prompt: ChatMessage = { id: 'user-sub-4', role: 'user', parts: [textPart('QUESTION')] }
    mount({ messages: [prompt] })
    await send('message.start', {})
    await userRow(41, 'QUESTION', { display_metadata: { submission_id: 'sub-4' } })
    await send('message.delta', { text: 'PARTIAL' })
    await flush()
    // The redirecting window's optimistic correction (use-prompt-actions redirectPrompt).
    const correction: ChatMessage = { id: 'user-local-fix', role: 'user', parts: [textPart('FIX')] }
    act(() => {
      const state = states.get(SID)!
      states.set(SID, { ...state, messages: [...state.messages, correction] })
    })
    await userRow(42, 'FIX')
    await send('message.delta', { text: 'AFTER' })
    await flush()

    expect(users().map(message => [message.id, message.rowId])).toEqual([
      ['user-sub-4', 41],
      ['user-local-fix', 42]
    ])
  })

  it('hidden rows and rows without a durable id are never drawn', async () => {
    mount()
    await send('message.start', {})
    await send('message.user', { message: { role: 'user', text: 'SCAFFOLD', row_id: 51, display_kind: 'hidden' } })
    await send('message.user', { message: { role: 'user', text: 'NO-ROW' } })
    await send('message.user', { message: { role: 'assistant', text: 'NOT-A-USER', row_id: 52 } })
    await send('message.delta', { text: 'ANSWER' })
    await flush()

    expect(transcript()).toEqual(['assistant:ANSWER'])
  })

  it("a resume-projected queued prompt whose turn started becomes that row; one still waiting stays below", async () => {
    const queued: ChatMessage = { id: `user-queued-${SID}`, role: 'user', parts: [textPart('QUEUED')] }
    mount({ messages: [queued] })
    await send('message.start', {})
    await userRow(61, 'QUEUED')
    await send('message.delta', { text: 'ANSWER' })
    await flush()

    expect(transcript()).toEqual(['user:QUEUED', 'assistant:ANSWER'])
    expect(users().map(message => message.rowId)).toEqual([61])
  })
})
