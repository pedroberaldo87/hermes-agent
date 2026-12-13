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
import { $portalShell } from '@/store/shell-variant'
import { isMainWindow } from '@/store/windows'

import { isUntouchedDraftTile, mainIsUntouchedDraft } from './reuse-draft-tab'

/** Main's pane: the uncloseable workspace, the strip's first tab to the user. */
const MAIN_PANE = 'workspace'

interface FocusedSessionTabSlot {
  /** The pane after the focused tab in its group: the new tab stacks before it. */
  before: null | string
  paneId: string
  tile: SessionTile
}

/** The focused tab when it is a session TAB (not main, not a page); null otherwise. */
function focusedSessionTabSlot(): FocusedSessionTabSlot | null {
  const paneId = focusedSessionTabAnchor()
  const tree = $layoutTree.get()
  const group = paneId && tree ? findGroupOfPane(tree, paneId) : null

  if (!paneId?.startsWith(TILE_PANE_PREFIX) || !group || group.active !== paneId) {
    return null
  }

  const tile = $sessionTiles.get().find(candidate => `${TILE_PANE_PREFIX}${candidate.storedSessionId}` === paneId)

  return tile ? { before: group.panes[group.panes.indexOf(paneId) + 1] ?? null, paneId, tile } : null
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

function tabOwnerRoute(storedSessionId: null | string, runtimeId?: null | string): SessionOwnerRoute | undefined {
  const liveOwner = runtimeSessionOwner(runtimeId)
  const owner = isSessionOwnerRoute(liveOwner) ? liveOwner : knownOwnerForSession(storedSessionId)
  return isSessionOwnerRoute(owner) ? owner : undefined
}

function clickedSessionOwnerRoute(storedSessionId: string, scope: SessionTileWorkspaceScope) {
  const owner = scope.ownerRoute ?? knownOwnerForSession(storedSessionId)
  if (isSessionOwnerRoute(owner)) {
    return owner
  }

  // An untagged row on a registered remote belongs to the connection serving
  // the list, just as in main's resume. Do not turn a legacy local profile
  // into a `local` pin: that would bypass its per-profile remote overrides.
  const connectionId = ambientResumeConnectionId()
  return connectionId && typeof owner === 'string' ? { connectionId, profile: owner } : undefined
}

function crossesSessionMachines(sourceOwner?: SessionOwnerRoute, targetOwner?: SessionOwnerRoute): boolean {
  const connection = $connection.get()
  // Ambient is only a placement fallback, not proof of a session's RPC route.
  const ambient = connection?.connectionId || (connection?.mode === 'local' ? LOCAL_CONNECTION_ID : undefined)
  const source = sourceOwner?.connectionId || ambient
  const target = targetOwner?.connectionId || ambient
  return Boolean(source && target && source !== target)
}

/** A remembered split target may not own current pointer focus. */
export function preservesOtherMachineTab(tile: SessionTile, id: string, scope: SessionTileWorkspaceScope): boolean {
  return crossesSessionMachines(tile.ownerRoute ?? tabOwnerRoute(tile.storedSessionId, tile.runtimeId),
    clickedSessionOwnerRoute(id, scope))
}

function retireReplacedTab(
  replaced: { tile: SessionTile; untouchedDraft: boolean },
  crossesMachines: boolean,
  directClick: boolean,
  scope: SessionTileWorkspaceScope
): void {
  const preserveDraft = crossesMachines && directClick && $portalShell.get() && isMainWindow() &&
    scope.workspaceMode === 'sessions'
  if (replaced.untouchedDraft && !preserveDraft) {
    discardSessionTile(replaced.tile.storedSessionId)
  } else if (!crossesMachines) {
    closeSessionTile(replaced.tile.storedSessionId)
  }
}

/**
 * A plain click normally reuses the focused session tab (or lets the caller
 * route into main). A different machine instead gets a tab beside the chat
 * that would be replaced, without changing the window's active connection.
 * Open before retiring a tab so its zone never empties and collapses.
 */
export function openInFocusedSessionTab(
  storedSessionId: string,
  workspaceScope: SessionTileWorkspaceScope,
  directClick = true,
  onlyAcrossMachines = false
): boolean {
  const slot = focusedSessionTabSlot()
  const mainRuntimeId = $activeSessionId.get()
  const mainStoredId = $selectedStoredSessionId.get()
  const main = !slot && mainChatOccupied(mainRuntimeId, mainStoredId) ? focusedMainSlot() : null

  if (!slot && !main) {
    return false
  }

  const sourceOwner = slot
    ? (slot.tile.ownerRoute ?? tabOwnerRoute(slot.tile.storedSessionId, slot.tile.runtimeId))
    : tabOwnerRoute(mainStoredId, mainRuntimeId)
  const targetOwner = clickedSessionOwnerRoute(storedSessionId, workspaceScope)
  const crossesMachines = crossesSessionMachines(sourceOwner, targetOwner)

  if ((!slot || onlyAcrossMachines) && !crossesMachines) {
    return false
  }

  const replacedTile = slot && { tile: slot.tile, untouchedDraft: isUntouchedDraftTile(slot.tile) }
  const scope =
    crossesMachines && targetOwner && !workspaceScope.ownerRoute
      ? { ...workspaceScope, ownerRoute: targetOwner }
      : workspaceScope
  openSessionTile(storedSessionId, 'center', slot?.paneId ?? MAIN_PANE, slot ? slot.before : main?.before, scope)
  if (replacedTile) {
    retireReplacedTab(replacedTile, crossesMachines, directClick, workspaceScope)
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
) => Promise<void>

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
  if (!isUntouchedDraftTile(slot.tile) || owner.route !== undefined || owner.profile !== undefined) {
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
