import { atom } from 'nanostores'

// Bumped when the person opens a chat in this window (sidebar row, ⌘K, a
// notification, the session switcher: every door goes through openSession).
// Route effects that select a chat on their own (the cold-start route resume,
// runtime recovery) never bump it, so a background restore can tell a chat the
// user chose, which it must leave open, from one selected automatically.
let userSessionOpenRevision = 0

/** The revision at window start. Module load precedes any input, so a launch
 *  restore compares against this rather than a value read once boot reaches
 *  the registry: the connecting overlay lifts at the socket open while config
 *  still loads, and a chat clicked in that gap would otherwise become the
 *  baseline and be closed by the restore. */
export const LAUNCH_USER_SESSION_OPEN = 0

/** Subscribable mirror of the revision, for surfaces that must REACT to a
 *  person opening a chat (the narrow drawer dismissing itself) rather than
 *  merely compare against it. */
export const $userSessionOpenRevision = atom(LAUNCH_USER_SESSION_OPEN)

export function currentUserSessionOpen(): number {
  return userSessionOpenRevision
}

// A relaunch can first initialize a blank draft on / and only later
// resolve its remembered main route. That navigation is still part of boot.
let bootSelection: string | null = null

export function rememberBootSelection(id: string): void {
  bootSelection = id
}

export function takeBootSelection(id: string): boolean {
  const matches = bootSelection === id
  bootSelection = null
  return matches
}

export function noteUserSessionOpen(): void {
  bootSelection = null
  userSessionOpenRevision += 1
  $userSessionOpenRevision.set(userSessionOpenRevision)
}

export function _resetUserSessionOpenForTests(): void {
  bootSelection = null
  userSessionOpenRevision = LAUNCH_USER_SESSION_OPEN
  $userSessionOpenRevision.set(userSessionOpenRevision)
}
