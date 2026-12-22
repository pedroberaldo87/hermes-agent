// What changes in the chat's composer when another surface (a group room) mounts it.
import type { KeyboardEvent } from 'react'


/** Whether the running turn holds the send: with words to send, a surface that takes them now is not busy. */
export const turnHoldsSend = (busy: boolean, sendsWhileBusy: boolean, hasPayload: boolean): boolean =>
  busy && !(sendsWhileBusy && hasPayload)

export const hidesModelPill = (guidedChat: boolean, hideModelPill: boolean): boolean => guidedChat || hideModelPill

/** An Enter that commits an IME candidate, or the Escape that cancels one (which must not also stop the run). */
export const isImeCandidateKey = (event: KeyboardEvent): boolean =>
  (event.key === 'Enter' || event.key === 'Escape') && event.keyCode === 229

/** Whose spoken-reply ledger: a surface with no session (a group room) keeps its own, by its key. */
export const spokenLedgerId = (
  sessionId: null | string | undefined,
  ownDelivery: boolean | undefined,
  surfaceKey: null | string
): null | string | undefined => sessionId ?? (ownDelivery ? surfaceKey : sessionId)
