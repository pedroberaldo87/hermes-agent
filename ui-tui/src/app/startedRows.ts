import { toTranscriptMessages } from '../domain/messages.js'
import type { Msg } from '../types.js'

import { takePastes } from './pasteStore.js'
import { markBubbleShown, newlyStartedRows, type PendingRow } from './pendingBubbles.js'

// A busy-time admission painted no bubble at submit; paint it when the
// authority starts it, so it lands after the previous assistant reply.
export function paintStartedRows(
  previous: PendingRow[] | undefined,
  incoming: PendingRow[] | undefined,
  appendMessage: (msg: Msg) => void
): void {
  for (const started of newlyStartedRows(previous, incoming)) {
    markBubbleShown(started.input_id)

    // Not typed by a person: paint it as a resumed transcript would (a notice line, or nothing).
    if (started.display_kind) {
      toTranscriptMessages([{ role: 'user', text: started.user, display_kind: started.display_kind }]).forEach(msg =>
        appendMessage(msg)
      )

      continue
    }

    // Submitted here: show it as it was typed, chips and their sections.
    const pastes = started.user ? takePastes(started.user) : undefined
    appendMessage({ role: 'user', text: pastes?.display ?? started.user, ...(pastes && { pastes: pastes.pastes }) })
  }
}
