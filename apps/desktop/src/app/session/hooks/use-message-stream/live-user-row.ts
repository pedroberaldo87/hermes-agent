import { appendMidTurnUserMessage, sealLiveStream } from '@/app/session/hooks/use-prompt-actions/rewind'
import { transcriptRowIds } from '@/app/session/hooks/use-session-actions/pending-turn-identity'
import type { ClientSessionState } from '@/app/types'
import { type ChatMessage, toChatMessages } from '@/lib/chat-messages'
import type { SessionMessage } from '@/types/hermes'

import type { GatewayEventContext } from './gateway-event/types'
import { isRowId } from './receipt-user-rows'

const QUEUED_PREFIX = 'user-queued-'

/** A committed user row of the running turn (`message.user`), as this window draws it: the
 *  transcript hydration of that one row, keyed by its durable row id. `null` when the frame is not
 *  a visible user row with a row id (nothing to draw, nothing to key a re-sent frame on). */
export function liveUserRowMessage(raw: unknown): ChatMessage | null {
  if (!raw || typeof raw !== 'object') {
    return null
  }

  const row = raw as SessionMessage

  if (row.role !== 'user' || !isRowId(row.row_id) || row.display_kind === 'hidden') {
    return null
  }

  const [message] = toChatMessages([row])

  if (!message || message.role !== 'user' || message.rowId !== row.row_id) {
    return null
  }

  return { ...message, id: `user-row-${row.row_id}` }
}

const isQueuedProjection = (message: ChatMessage) => message.role === 'user' && message.id.startsWith(QUEUED_PREFIX)

/** A drawn user bubble no stored row backs yet (an optimistic send, a projected correction). */
const unboundUserBubble = (message: ChatMessage) =>
  message.role === 'user' && !message.hidden && message.rowId === undefined && !isQueuedProjection(message)

function bind(messages: ChatMessage[], index: number, row: ChatMessage): ChatMessage[] {
  return messages.map((message, at) =>
    at === index
      ? { ...message, rowId: row.rowId, ...(row.submissionId ? { submissionId: row.submissionId } : {}) }
      : message
  )
}

/**
 * Show a committed user row (`message.user`) in this window before the reply it provokes, exactly once.
 *
 * Identity only, never text, so two identical sends stay two bubbles:
 * 1. a bubble that already carries the row id is that row (a replayed or re-sent frame, a reload);
 * 2. the submitter's optimistic copy is `user-<submission_id>` (or a bubble naming the same submission);
 * 3. a resume-projected queued prompt whose own turn has started (`queuedTurnStarted`) is this prompt;
 * 4. a row that names no submission (a redirect/steer correction, a prompt of an older host) takes the
 *    first unbound user bubble of the running turn: the turn's corrections commit in the order they
 *    were drawn, the same positional rule the completion receipt binds with (`bindReceiptUserRows`);
 * 5. otherwise another window sent it, or the queue drained it: the row is drawn after what the turn
 *    already showed, sealing a live reply so the output it provokes streams below it, and above a
 *    queued prompt still waiting for a later turn.
 */
export function applyLiveUserRow(
  state: ClientSessionState,
  row: ChatMessage,
  { steer = false }: { steer?: boolean } = {}
): ClientSessionState {
  const rowId = row.rowId
  const { messages } = state

  if (rowId === undefined || messages.some(message => transcriptRowIds(message).includes(rowId))) {
    return state
  }

  if (row.submissionId) {
    const own = messages.findIndex(
      message =>
        message.role === 'user' &&
        (message.id === `user-${row.submissionId}` || message.submissionId === row.submissionId)
    )

    if (own >= 0) {
      return messages[own].rowId === undefined ? { ...state, messages: bind(messages, own, row) } : state
    }
  }

  const startedQueued = messages.findLastIndex(
    message => isQueuedProjection(message) && message.queuedTurnStarted === true && message.rowId === undefined
  )

  if (startedQueued >= 0) {
    return { ...state, messages: messages.map((message, at) => (at === startedQueued ? row : message)) }
  }

  const anchor = state.turnAnchorId ? messages.findIndex(message => message.id === state.turnAnchorId) : -1

  if (!row.submissionId) {
    const correction = messages.findIndex((message, at) => at >= Math.max(anchor, 0) && unboundUserBubble(message))

    if (correction >= 0 && anchor >= 0) {
      return { ...state, messages: bind(messages, correction, row) }
    }
  }

  const waiting = messages.findLastIndex(message => isQueuedProjection(message) && !message.queuedTurnStarted)

  if (waiting >= 0) {
    return { ...state, messages: [...messages.slice(0, waiting), row, ...messages.slice(waiting)] }
  }

  const replyShown = messages.slice(anchor + 1).some(message => message.role === 'assistant')

  if (state.streamId && replyShown) {
    if (steer) {
      const sealed = sealLiveStream(state, { keepRunningTools: true })

      return { ...sealed, messages: [...sealed.messages, row] }
    }

    return appendMidTurnUserMessage(state, row)
  }

  return { ...state, messages: [...messages, row] }
}

/** The turn's committed user row, before the reply it provokes: every window of the conversation draws
 *  it now, not only the one that sent it. */
export function handleLiveUserRowEvent({ deps, event, payload, sessionId }: GatewayEventContext): boolean {
  if (event.type !== 'message.user') {
    return false
  }

  const raw = (payload as { message?: unknown } | undefined)?.message
  const row = liveUserRowMessage(raw)

  if (sessionId && row) {
    const steer = (raw as { display_kind?: unknown }).display_kind === 'steer'

    // Output already queued belongs above the row: it streamed before the row committed.
    deps.flushQueuedDeltas(sessionId)
    deps.updateSessionState(sessionId, state => (state.interrupted ? state : applyLiveUserRow(state, row, { steer })))
  }

  return true
}
