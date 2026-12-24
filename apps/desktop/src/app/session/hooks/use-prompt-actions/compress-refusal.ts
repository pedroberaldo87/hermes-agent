import { isSessionBusyError } from './utils'

/** `/compress <text>` refused mid-turn: the composer was cleared on submit, so hand the typed
 *  command back to the composer that sent it (returnSlashFiles keys it to that chat). */
export function returnRefusedCompress(
  error: unknown,
  focusTopic: string,
  command: string,
  returnUnsent: (text: string) => void
): void {
  if (isSessionBusyError(error) && focusTopic) {
    returnUnsent(command)
  }
}
