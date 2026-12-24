import type { MessageStartPayload } from '@hermes/shared/gateway-events'

import type { Msg } from '../types.js'

import { takePeerPrompt } from './pendingBubbles.js'
import { turnController } from './turnController.js'

// `message.start`: paint the prompt when another client sent it, then open the turn below it.
export function startTurn(
  ev: { payload?: MessageStartPayload; replayed?: boolean },
  appendMessage: (msg: Msg) => void
) {
  const peerPrompt = takePeerPrompt(ev.payload, ev.replayed)

  if (peerPrompt) {
    appendMessage({ role: 'user', text: peerPrompt })
  }

  turnController.startMessage()
}
