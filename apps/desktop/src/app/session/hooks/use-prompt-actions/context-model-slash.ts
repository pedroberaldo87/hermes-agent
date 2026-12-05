// `/model` on a long conversation: the context warning comes before the switch.
import { type ContextModelReceipt, planContextModelSlash, runContextModelSwitch } from '@/store/model-context-switch'
import { notifyError } from '@/store/notifications'

import type { ClientSessionState, SlashExecResponse } from '../../../types'

import type { GatewayRequest } from './utils'

interface ContextModelSlash {
  command: string
  failureMessage: string
  name: string
  render: (text: string) => void
  requestGateway: GatewayRequest
  sessionId: string
  storedSessionId?: null | string
  updateSessionState: (
    sessionId: string,
    updater: (state: ClientSessionState) => ClientSessionState,
    storedSessionId?: null | string
  ) => ClientSessionState
}

/** The guarded switch when `command` needs the warning, else `undefined`: it runs as any slash command. */
export function runContextModelSlash({
  command,
  failureMessage,
  name,
  render,
  requestGateway,
  sessionId,
  storedSessionId,
  updateSessionState
}: ContextModelSlash): Promise<void> | undefined {
  const plan = name === 'model' ? planContextModelSlash(sessionId, command) : undefined

  if (!plan) {
    return
  }

  return runContextModelSwitch(
    plan,
    (context_preflight, confirmOtherGuard) =>
      requestGateway<ContextModelReceipt & SlashExecResponse>('slash.exec', {
        command: command.replace(/^\/+/, ''),
        session_id: sessionId,
        context_preflight,
        ...(confirmOtherGuard ? { confirm_expensive_model: true } : {})
      }),
    receipt => {
      const { model, provider, revision } = receipt

      if (model && provider && revision !== undefined) {
        updateSessionState(
          sessionId,
          state =>
            (state.modelRevision ?? -1) < revision
              ? {
                  ...state,
                  model,
                  provider,
                  modelRevision: revision,
                  revision: Math.max(state.revision ?? 0, revision)
                }
              : state,
          storedSessionId
        )
      }
    }
  )
    .then(result => {
      if (result && result.status !== 'deferred') {
        render(result.output || '/model: no output')
      }
    })
    .catch(error => {
      notifyError(error, failureMessage)
    })
}
