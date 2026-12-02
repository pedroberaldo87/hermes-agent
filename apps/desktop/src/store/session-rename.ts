import { atom } from 'nanostores'

import { tileOwnerRoute } from '@/app/chat/session-tile-owner'
import { workspaceSessionRenameable } from '@/components/pane-shell/workspace-scope'
import { NEW_SESSION_TITLE, sessionTitle } from '@/lib/chat-runtime'
import { declareKeybindAvailability } from '@/lib/keybinds/actions'
import type { SessionInfo } from '@/types/hermes'

import { normalizeProfileKey } from './profile'
import { $projectTree } from './project-tree'
import { $activeSessionId, getSessionOwnerHint, ownerLookupSessionRows, sessionMatchesStoredId } from './session'
import { $focusedSessionIsTile, $focusedStoredSessionId } from './session-focus'
import { isSessionOwnerRoute, type SessionOwnerRoute, type SessionOwnerScope } from './session-request-router'
import { $botChatScopes, $sessionStates, $sessionTiles, runtimeSessionOwner } from './session-states'

// The `session.rename` shortcut (F2) renames the session in use. It asks here; the main window's
// host (`SessionRenameHost`, session-tile.tsx) shows the Rename dialog that session's menus open.
// Mirrors `openProjectRename` / `$projectDialog`.

export interface SessionRenameRequest {
  /** One per keypress: the host mounts one dialog per request, so a save still pending from an
   *  earlier request can only close its own dialog. */
  id: number
  storedSessionId: string
  /** The owning connection, taken with the target at the keypress, so the REST fallback reaches
   *  the backend that owns the session, as the sidebar row's menu does. */
  ownerRoute?: SessionOwnerRoute
  /** The row's title and profile, read at the keypress from the rows the save patches, so a title
   *  saved a moment ago is the one shown (the host never re-reads it). */
  profile?: string
  title: string
  /** Where the keyboard was; closing the dialog returns there. */
  returnFocus: HTMLElement | null
}

export const $sessionRenameRequest = atom<null | SessionRenameRequest>(null)

/** True while this window mounts the host. A window without one (the browser pop-out) does not
 *  offer the action, so the key is not swallowed there. */
export const $sessionRenameHostMounted = atom(false)

declareKeybindAvailability('session.rename', $sessionRenameHostMounted)

let lastRequestId = 0

/** A tile's workspace scope (else a bot chat's), the fields `workspaceOwnerTitle` reads, so the
 *  rename gate agrees with the tab caption's notion of a bot tab. */
function sessionWorkspaceScope(storedSessionId: string): Parameters<typeof workspaceSessionRenameable>[0] {
  const tile = $sessionTiles.get().find(candidate => candidate.storedSessionId === storedSessionId)

  return tile
    ? { workspaceMode: tile.workspaceMode, workspaceTabTitle: tile.workspaceTabTitle }
    : ($botChatScopes.get()[storedSessionId] ?? {})
}

/** May the user rename this stored session? False for a canonical Bot Chat tab. */
export function sessionRenameable(storedSessionId: string): boolean {
  return workspaceSessionRenameable(sessionWorkspaceScope(storedSessionId))
}

const asRoute = (owner: SessionOwnerScope): SessionOwnerRoute | undefined =>
  isSessionOwnerRoute(owner) && owner.connectionId ? owner : undefined

/** An untagged row is the ambient backend's (`sessionOwnerRouteFromRow`), so it cannot rule an
 *  owner out; a tagged one must be that owner's. */
const rowOwnedBy = (row: { connection_id?: null | string; profile?: null | string }, owner: SessionOwnerRoute) =>
  (!row.connection_id || row.connection_id === owner.connectionId) &&
  normalizeProfileKey(row.profile) === normalizeProfileKey(owner.profile)

/** What F2 acts on, read from the surface at the keypress: the open runtime and its owner. A tile
 *  routes as its own RPCs do. The main chat takes the owner its runtime's events proved, else the
 *  one its open recorded, else the one owner every matching row agrees on; never the first of
 *  twin rows (one id and profile on two connections), which may be a gateway it is not open on.
 *  `ambiguous` when twins exist and nothing proves which one is open. */
function surfaceTarget(storedSessionId: string): { ambiguous: boolean; owner?: SessionOwnerRoute; runtimeId?: string } {
  const rows = ownerLookupSessionRows().filter(row => sessionMatchesStoredId(row, storedSessionId))

  if ($focusedSessionIsTile.get()) {
    const tile = $sessionTiles.get().find(candidate => candidate.storedSessionId === storedSessionId)

    return {
      ambiguous: false,
      owner:
        asRoute(tile?.ownerRoute) ??
        asRoute(runtimeSessionOwner(tile?.runtimeId)) ??
        tileOwnerRoute($sessionTiles.get(), rows, storedSessionId),
      runtimeId: tile?.runtimeId ?? undefined
    }
  }

  const active = $activeSessionId.get()
  const runtimeId = active && $sessionStates.get()[active]?.storedSessionId === storedSessionId ? active : undefined
  const proven = asRoute(runtimeSessionOwner(runtimeId)) ?? getSessionOwnerHint(storedSessionId)

  if (proven) {
    return { ambiguous: false, owner: proven, runtimeId }
  }

  const owners = new Set(rows.map(row => JSON.stringify([row.connection_id || '', normalizeProfileKey(row.profile)])))

  return owners.size > 1
    ? { ambiguous: true, runtimeId }
    : { ambiguous: false, owner: tileOwnerRoute([], rows, storedSessionId), runtimeId }
}

/** Does that owner's backend hold this session? A ⌘T tab gets its stored id before the first send
 *  writes the row, and a title write would create it. Only after a persisted message: a durable
 *  message row id in the open runtime (`rowId`, from a send's receipt or a loaded transcript) or
 *  the owner's row listing messages. Not the optimistic first bubble; a chat the backend created
 *  with no message yet waits for one too. */
function sessionPersisted(storedSessionId: string, owner?: SessionOwnerRoute, runtimeId?: string): boolean {
  const rows = ownerLookupSessionRows().filter(
    row => sessionMatchesStoredId(row, storedSessionId) && (!owner || rowOwnedBy(row, owner))
  )

  const state = runtimeId ? $sessionStates.get()[runtimeId] : undefined

  return (
    rows.some(row => (row.message_count ?? 0) > 0) ||
    Boolean(state?.storedSessionId === storedSessionId && state.messages.some(message => message.rowId !== undefined))
  )
}

/** The owner's row, as the tab menu finds a row: the session lists, then the project tree. */
function targetRow(storedSessionId: string, owner?: SessionOwnerRoute): SessionInfo | undefined {
  const match = (row: SessionInfo) => sessionMatchesStoredId(row, storedSessionId) && (!owner || rowOwnedBy(row, owner))

  return (
    ownerLookupSessionRows().find(match) ??
    $projectTree
      .get()
      .flatMap(p => [...p.repos.flatMap(r => r.groups.flatMap(g => g.sessions)), ...(p.previewSessions ?? [])])
      .find(match)
  )
}

/** The focused tile's session, else the primary one. Nothing for a canonical Bot Chat (its menus
 *  offer no Rename), for twins whose open owner is unproven, or for a session that owner's backend
 *  does not hold yet. */
export function renameFocusedSession(): void {
  const storedSessionId = $focusedStoredSessionId.get()

  if (!storedSessionId || !sessionRenameable(storedSessionId)) {
    return
  }

  const target = surfaceTarget(storedSessionId)

  if (target.ambiguous || !sessionPersisted(storedSessionId, target.owner, target.runtimeId)) {
    return
  }

  const active = document.activeElement
  const row = targetRow(storedSessionId, target.owner)
  const tile = $sessionTiles.get().find(candidate => candidate.storedSessionId === storedSessionId)

  $sessionRenameRequest.set({
    id: ++lastRequestId,
    ownerRoute: target.owner,
    profile: row?.profile,
    title: row ? sessionTitle(row) : tile?.workspaceTabTitle || NEW_SESSION_TITLE,
    returnFocus: active instanceof HTMLElement && active !== document.body ? active : null,
    storedSessionId
  })
}

/** Closes `request`'s dialog, if it is still the one asked for. */
export function closeSessionRename(request: SessionRenameRequest): void {
  if ($sessionRenameRequest.get() === request) {
    $sessionRenameRequest.set(null)
  }
}
