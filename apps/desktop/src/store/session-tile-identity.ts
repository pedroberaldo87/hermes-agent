import type { WorkspaceMode } from '@/contrib/types'
import type { SessionInfo } from '@/types/hermes'

import { normalizeProfileKey } from './profile'
import {
  getSessionOwnerHint,
  getSessionOwnerHints,
  lineageAliases,
  ownerLookupSessionRows,
  sessionMatchesStoredId,
  sessionOwnerRouteFromRow
} from './session'
import { TILE_PANE_PREFIX } from './session-focus'
import { isSessionOwnerRoute, type SessionOwnerRoute, type SessionOwnerScope } from './session-request-router'
import type { SessionTile } from './session-states'

export function ownerProfileKey(owner: SessionOwnerScope): string | undefined {
  if (isSessionOwnerRoute(owner)) {
    return normalizeProfileKey(owner.profile)
  }

  return typeof owner === 'string' ? normalizeProfileKey(owner) : undefined
}

export function sameSessionOwner(left: SessionOwnerScope, right: SessionOwnerScope): boolean {
  if (isSessionOwnerRoute(left) && isSessionOwnerRoute(right)) {
    return (
      left.connectionId.trim() === right.connectionId.trim() &&
      normalizeProfileKey(left.profile) === normalizeProfileKey(right.profile) &&
      normalizeProfileKey(left.targetProfile ?? left.profile) ===
        normalizeProfileKey(right.targetProfile ?? right.profile)
    )
  }

  if (typeof left === 'string' && typeof right === 'string') {
    return normalizeProfileKey(left) === normalizeProfileKey(right)
  }

  return false
}

export function rowBelongsToTileOwner(row: SessionInfo, owner: SessionOwnerRoute): boolean {
  const route = sessionOwnerRouteFromRow(row)
  return Boolean(route && route.connectionId === owner.connectionId &&
    normalizeProfileKey(route.profile) === normalizeProfileKey(owner.targetProfile ?? owner.profile))
}

export function hasConflictingPortalOwner(id: string, owner: SessionOwnerRoute, rows: SessionInfo[]): boolean {
  return getSessionOwnerHints(id).some(route => !sameSessionOwner(route, owner)) ||
    rows.some(row => sessionMatchesStoredId(row, id) && row.connection_id && !rowBelongsToTileOwner(row, owner))
}

export function legacyPortalOwnerEvidence(id: string) {
  // An exact persisted owner hint is a receipt for this id; the window's
  // bucket, a bare profile or an alias alone cannot supply that receipt.
  const owner = getSessionOwnerHint(id)
  if (!owner) {
    return undefined
  }
  const rows = ownerLookupSessionRows()
  const aliases = lineageAliases(id, rows.filter(row => rowBelongsToTileOwner(row, owner)))
  return aliases.some(alias => hasConflictingPortalOwner(alias, owner, rows)) ? undefined : { owner, aliases }
}

export function tileWorkspaceMode(tile: SessionTile): WorkspaceMode {
  return tile.workspaceMode ?? 'sessions'
}

export function tilesShareOwner(left: SessionTile, right: SessionTile): boolean {
  if (left.workspaceMode && right.workspaceMode && left.workspaceMode !== right.workspaceMode) {
    return false
  }

  const workspaceMode = left.workspaceMode ?? right.workspaceMode ?? 'sessions'

  if (workspaceMode === 'bots') {
    if (left.workspaceOwnerKey && right.workspaceOwnerKey) {
      return left.workspaceOwnerKey === right.workspaceOwnerKey
    }

    if (left.ownerRoute && right.ownerRoute) {
      return sameSessionOwner(left.ownerRoute, right.ownerRoute)
    }

    return true
  }

  if (left.ownerRoute && right.ownerRoute) {
    return sameSessionOwner(left.ownerRoute, right.ownerRoute)
  }

  return true
}

export function mergeSessionTile(previous: SessionTile, next: SessionTile, storedSessionId: string): SessionTile {
  const merged: SessionTile = { ...previous, storedSessionId }

  if (next.anchor !== undefined) {
    merged.anchor = next.anchor
  }

  if (next.before !== undefined) {
    merged.before = next.before
  }

  if (next.dir !== undefined) {
    merged.dir = next.dir
  }

  if (next.error !== undefined) {
    merged.error = next.error
  }

  if (next.ownerRoute !== undefined) {
    merged.ownerRoute = next.ownerRoute
  }

  if (next.runtimeId !== undefined) {
    merged.runtimeId = next.runtimeId
  }

  if (next.workspaceMode !== undefined) {
    merged.workspaceMode = next.workspaceMode
  }

  if (next.workspaceOwnerKey !== undefined) {
    merged.workspaceOwnerKey = next.workspaceOwnerKey
  }

  if (next.workspaceTabTitle !== undefined) {
    merged.workspaceTabTitle = next.workspaceTabTitle
  }

  return merged
}

/** Persisted placement — `dir` + strip slot (`before`) + dock `anchor` so a
 *  restart / profile swap re-adopts tiles in the same order, not all stacked
 *  right of workspace. */
export type StoredTile = Pick<
  SessionTile,
  | 'anchor'
  | 'before'
  | 'dir'
  | 'ownerProfile'
  | 'ownerRoute'
  | 'storedSessionId'
  | 'workspaceMode'
  | 'workspaceOwnerKey'
  | 'workspaceTabTitle'
>

export const toStoredTile = (t: SessionTile): StoredTile => ({
  anchor: t.anchor,
  before: t.before,
  dir: t.dir,
  ...(t.ownerProfile ? { ownerProfile: t.ownerProfile } : {}),
  ...(t.ownerRoute ? { ownerRoute: t.ownerRoute } : {}),
  storedSessionId: t.storedSessionId,
  ...(t.workspaceMode ? { workspaceMode: t.workspaceMode } : {}),
  ...(t.workspaceOwnerKey ? { workspaceOwnerKey: t.workspaceOwnerKey } : {}),
  ...(t.workspaceTabTitle ? { workspaceTabTitle: t.workspaceTabTitle } : {})
})

/** The pane key is a bare stored id. Rewrite dock references only when the
 * old pane in this strip unambiguously belongs to the rotating owner. */
export function rotateOwnedTiles<T extends StoredTile>(
  tiles: T[], previous: string, next: string, owner: SessionOwnerRoute
): T[] {
  const owns = (tile: T) => tileWorkspaceMode(tile) === 'sessions' && sameSessionOwner(tile.ownerRoute, owner)
  const stale = tiles.find(tile => tile.storedSessionId === previous && owns(tile))
  if (!stale || tiles.some(tile => tile.storedSessionId === next && !owns(tile))) {
    return tiles
  }
  const oldPane = `${TILE_PANE_PREFIX}${previous}`
  const newPane = `${TILE_PANE_PREFIX}${next}`
  const ambiguousDock = tiles.some(tile => tile.storedSessionId === previous && !owns(tile))
  return tiles.flatMap(tile => {
    if (tile !== stale && owns(tile) && (tile.storedSessionId === previous || tile.storedSessionId === next)) {
      return []
    }
    const rotated = tile === stale ? { ...tile, storedSessionId: next } : tile
    if (ambiguousDock || (rotated.anchor !== oldPane && rotated.before !== oldPane)) {
      return [rotated]
    }
    return [{
      ...rotated,
      anchor: rotated.anchor === oldPane ? (tile === stale ? undefined : newPane) : rotated.anchor,
      before: rotated.before === oldPane ? (tile === stale ? undefined : newPane) : rotated.before
    }]
  })
}

export function parseTileList(value: unknown): StoredTile[] {
  return Array.isArray(value)
    ? value
        .filter((t): t is SessionTile => Boolean(t && typeof (t as SessionTile).storedSessionId === 'string'))
        .map(t => {
          const raw = t as SessionTile

          return {
            // #108679: a tile whose anchor is its OWN pane id is
            // self-referential — the re-dock target can never exist (the
            // pane is not in the tree at adoption time), so the dock falls
            // through to an arbitrary same-placement neighbor instead of the
            // recorded layout. Rewrite it to the workspace anchor at load,
            // the same surface an anchorless tile re-docks against.
            anchor:
              typeof raw.anchor === 'string' && raw.anchor !== `${TILE_PANE_PREFIX}${raw.storedSessionId}`
                ? raw.anchor
                : undefined,
            before: typeof raw.before === 'string' || raw.before === null ? raw.before : undefined,
            dir: raw.dir,
            ownerProfile: typeof raw.ownerProfile === 'string' ? normalizeProfileKey(raw.ownerProfile) : undefined,
            ownerRoute:
              raw.ownerRoute &&
              typeof raw.ownerRoute.connectionId === 'string' &&
              typeof raw.ownerRoute.profile === 'string'
                ? {
                    connectionId: raw.ownerRoute.connectionId,
                    mode: raw.ownerRoute.mode,
                    profile: raw.ownerRoute.profile,
                    ...(typeof raw.ownerRoute.targetProfile === 'string'
                      ? { targetProfile: raw.ownerRoute.targetProfile }
                      : {})
                  }
                : undefined,
            storedSessionId: raw.storedSessionId,
            workspaceMode: raw.workspaceMode === 'bots' ? 'bots' : 'sessions',
            workspaceOwnerKey:
              raw.workspaceMode === 'bots' && typeof raw.workspaceOwnerKey === 'string'
                ? raw.workspaceOwnerKey
                : undefined,
            workspaceTabTitle: typeof raw.workspaceTabTitle === 'string' ? raw.workspaceTabTitle : undefined
          }
        })
    : []
}
