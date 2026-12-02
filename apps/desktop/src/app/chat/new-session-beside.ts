import { atom } from 'nanostores'

import type { NewSessionTabOwner } from './focused-tab-open'

type NewSessionBeside = (owner?: NewSessionTabOwner) => boolean

/** The window's "new session beside the focused tab" door, registered by `useNewSessionDoors`
 *  (it holds the tile opener). Lets doors outside that hook, such as the redesigned sidebar's agent
 *  picker and its per-agent "+", follow the same tab rule as the sidebar row and ⌘N. */
export const $newSessionBesideAction = atom<NewSessionBeside | null>(null)

/** Opens a new session as a tab right after the focused tab, owned by `owner` when given. False
 *  when the caller should start its draft in main instead: main focused as a blank new session, a
 *  page focused, or no door wired yet. */
export function openNewSessionBesideFocusedTab(owner?: NewSessionTabOwner): boolean {
  return $newSessionBesideAction.get()?.(owner) ?? false
}
