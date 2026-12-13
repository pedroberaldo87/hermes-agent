import { LOCAL_CONNECTION_ID } from '@hermes/shared'

import { mainChatOccupied } from '@/app/open-session'
import { ambientResumeConnectionId } from '@/app/session/hooks/use-session-actions/resume-owner'
import { findGroupOfPane } from '@/components/pane-shell/tree/model'
import { $layoutTree, focusedSessionTabAnchor } from '@/components/pane-shell/tree/store'
import type { AgentProfileRoute } from '@/store/profile'
import { $activeSessionId, $connection, $selectedStoredSessionId } from '@/store/session'
import { TILE_PANE_PREFIX } from '@/store/session-focus'
import { isSessionOwnerRoute, type SessionOwnerRoute } from '@/store/session-request-router'
import {
  $sessionTiles,
  closeSessionTile,
  discardSessionTile,
  focusOpenSession,
  knownOwnerForSession,
  openSessionTile,
  runtimeSessionOwner,
  type SessionTile,
  type SessionTileWorkspaceScope,
  type TileDock
} from '@/store/session-states'

import { isUntouchedDraftTile, mainIsUntouchedDraft } from './reuse-draft-tab'

/** Main's pane: the uncloseable workspace, the strip's first tab to the user. */
const MAIN_PANE = 'workspace'

interface FocusedSessionTabSlot {
  /** The pane after the focused tab in its group: a replacement stacks before it. */
  before: null | string
  paneId: string
  replaced: SessionTile
}

/** The focused tab when it is a session TAB (not main, not a page); null otherwise. */
function focusedSessionTabSlot(): FocusedSessionTabSlot | null {
  const paneId = focusedSessionTabAnchor()
  const tree = $layoutTree.get()
  const group = paneId && tree ? findGroupOfPane(tree, paneId) : null

  if (!paneId?.startsWith(TILE_PANE_PREFIX) || !group || group.active !== paneId) {
    return null
  }

  const replaced = $sessionTiles.get().find(tile => `${TILE_PANE_PREFIX}${tile.storedSessionId}` === paneId)

  return replaced ? { before: group.panes[group.panes.indexOf(paneId) + 1] ?? null, paneId, replaced } : null
}

/** Main when it is the focused tab; `before` is the pane after it in its group. */
function focusedMainSlot(): { before: null | string } | null {
  const tree = $layoutTree.get()
  const group = focusedSessionTabAnchor() === MAIN_PANE && tree ? findGroupOfPane(tree, MAIN_PANE) : null

  if (!group || group.active !== MAIN_PANE) {
    return null
  }

  return { before: group.panes[group.panes.indexOf(MAIN_PANE) + 1] ?? null }
}

/** The replaced chat goes to the ⌘⇧T stack (a busy one keeps streaming in the background —
 *  closeSessionTile keeps its state); an untouched untitled draft never held a conversation. */
function retireReplacedTab(replaced: SessionTile): void {
  if (isUntouchedDraftTile(replaced)) {
    discardSessionTile(replaced.storedSessionId)
  } else {
    closeSessionTile(replaced.storedSessionId)
  }
}

function exactOwner(storedSessionId: null | string, runtimeId?: null | string): SessionOwnerRoute | undefined {
  const live = runtimeSessionOwner(runtimeId)
  const owner = isSessionOwnerRoute(live) ? live : knownOwnerForSession(storedSessionId)

  return isSessionOwnerRoute(owner) ? owner : undefined
}

/** An untagged row belongs to the connection that serves the list, as on resume. */
function clickedOwner(storedSessionId: string, scope: SessionTileWorkspaceScope): SessionOwnerRoute | undefined {
  const owner = scope.ownerRoute ?? knownOwnerForSession(storedSessionId)

  if (isSessionOwnerRoute(owner)) {
    return owner
  }

  const connectionId = ambientResumeConnectionId()

  return connectionId && owner ? { connectionId, profile: owner } : undefined
}

function crossesMachines(source?: SessionOwnerRoute, target?: SessionOwnerRoute): boolean {
  const connection = $connection.get()
  const ambient = connection?.connectionId || (connection?.mode === 'local' ? LOCAL_CONNECTION_ID : undefined)
  const from = source?.connectionId || ambient
  const to = target?.connectionId || ambient

  return Boolean(from && to && from !== to)
}

/** Would loading `storedSessionId` into `tile`'s slot swap one machine's chat for another's? */
export function tileOnOtherMachine(tile: SessionTile, storedSessionId: string, scope: SessionTileWorkspaceScope): boolean {
  return crossesMachines(
    tile.ownerRoute ?? exactOwner(tile.storedSessionId, tile.runtimeId),
    clickedOwner(storedSessionId, scope)
  )
}

/**
 * A plain click on a session while a session TAB is the focused tab loads the
 * session into that tab, like a link opened in the current browser tab. Routing
 * it into main instead replaced whichever tab happened to hold main — a tab the
 * user neither picked nor could identify, and one that moves whenever main is
 * closed and a neighbour is promoted into it (close-tab.ts).
 *
 * The new tab takes the focused tab's slot and is opened BEFORE the old one
 * closes, so a lone tab's zone never empties and collapses under the click.
 *
 * A chat of ANOTHER machine replaces nothing: it opens right after the focused
 * tab (or main, when main holds a chat), which stays as it is.
 * `onlyAcrossMachines` limits the door to that case.
 *
 * False when the caller should keep loading the session into main.
 */
export function openInFocusedSessionTab(
  storedSessionId: string,
  workspaceScope: SessionTileWorkspaceScope,
  onlyAcrossMachines = false
): boolean {
  const slot = focusedSessionTabSlot()
  const mainId = $selectedStoredSessionId.get()
  const main = !slot && mainChatOccupied($activeSessionId.get(), mainId) ? focusedMainSlot() : null

  if (!slot && !main) {
    return false
  }

  const target = clickedOwner(storedSessionId, workspaceScope)

  const crosses = slot
    ? tileOnOtherMachine(slot.replaced, storedSessionId, workspaceScope)
    : crossesMachines(exactOwner(mainId, $activeSessionId.get()), target)

  if (!crosses && (!slot || onlyAcrossMachines)) {
    return false
  }

  // Pin the new tab to its machine: an untagged row carries no route of its own.
  const scope =
    crosses && target && !workspaceScope.ownerRoute ? { ...workspaceScope, ownerRoute: target } : workspaceScope

  openSessionTile(storedSessionId, 'center', slot?.paneId ?? MAIN_PANE, slot ? slot.before : main?.before, scope)

  if (slot && !crosses) {
    retireReplacedTab(slot.replaced)
  }

  focusOpenSession(storedSessionId, scope)

  return true
}

/** The owner a door names for the new tab; omitted, the tile resolves it as "+" does. */
export interface NewSessionTabOwner {
  profile?: string
  route?: AgentProfileRoute | null
}

type OpenNewSessionTile = (
  dir: TileDock,
  options: NewSessionTabOwner & { anchor: string; before: null | string; listed: boolean }
) => Promise<unknown>

/**
 * "New session" (the sidebar row and ⌘N) with a session TAB focused opens the
 * fresh chat as a new tab right after it. It never replaces the conversation
 * the user is in (that tab stays open, untouched), and it never resets main,
 * which replaced whichever tab held main. An untouched untitled tab already IS
 * a new session, so it is kept as is instead of minting a twin.
 *
 * Main is the strip's first tab to the user, so the same rule holds there: a
 * focused main holding a chat gets the new tab right after it.
 *
 * False when the focused tab is main as a blank new session (the caller resets
 * it in place, its own twin) or not a session tab: the caller starts the fresh
 * draft in main as before.
 */
export function startNewSessionBesideFocusedTab(
  openNewSessionTile: OpenNewSessionTile,
  owner: NewSessionTabOwner = {}
): boolean {
  const slot = focusedSessionTabSlot()

  if (!slot) {
    return openBesideFocusedMain(openNewSessionTile, owner)
  }

  // An untouched draft is kept only when no other owner was named: a door that picks an agent
  // must not leave the user on a blank draft that belongs to someone else.
  if (!isUntouchedDraftTile(slot.replaced) || owner.route !== undefined || owner.profile !== undefined) {
    void openNewSessionTile('center', { ...owner, anchor: slot.paneId, before: slot.before, listed: false })
  }

  return true
}

function openBesideFocusedMain(openNewSessionTile: OpenNewSessionTile, owner: NewSessionTabOwner): boolean {
  const main = focusedMainSlot()

  if (!main || mainIsUntouchedDraft()) {
    return false
  }

  void openNewSessionTile('center', { ...owner, anchor: MAIN_PANE, before: main.before, listed: false })

  return true
}
