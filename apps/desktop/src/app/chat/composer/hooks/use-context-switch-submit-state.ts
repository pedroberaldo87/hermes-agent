import { isContextModelSwitchPending, usePendingContextModelSwitch } from '@/store/model-context-switch'

import { type BusySubmitInputs, deriveBusySubmitState } from '../busy-submit-state'

// Enter is held while a context-window model switch waits for its answer,
// except when the user is editing a queued prompt (that never sends).
export function enterHeldBySwitch(blocked: boolean, queueEdit: boolean, sessionId: null | string | undefined): boolean {
  return blocked || (!queueEdit && isContextModelSwitchPending(sessionId))
}

export function useContextSwitchSubmitState(
  sessionId: string | null | undefined,
  inputs: BusySubmitInputs,
  cardWaiting: boolean
) {
  const pending = Boolean(usePendingContextModelSwitch(sessionId))
  const { busyAction, canSteer, canSubmit } = deriveBusySubmitState(inputs)
  // The classic control's empty-composer Stop still works during a switch.
  return {
    busyAction,
    canSteer: canSteer && !pending,
    canSubmit: canSubmit && !pending,
    canSubmitOrStop: canSubmit && (!pending || (inputs.busy && !inputs.hasComposerPayload)),
    cardWaiting: cardWaiting || pending
  }
}
