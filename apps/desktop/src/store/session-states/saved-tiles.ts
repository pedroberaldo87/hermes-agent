import { backendScopeKey } from '@hermes/shared'

import { readJson, writeJson } from '@/lib/storage'
import { readWindowJson } from '@/lib/window-storage'

import { normalizeProfileKey } from '../profile'
import { parseTileList, type StoredTile } from '../session-tile-identity'
import { BOTS_TILE_BUCKET, savedTiles, WINDOW_TILE_BUCKET } from '../session-tile-window'
import { isBrowserWindow, isSecondaryWindow } from '../windows'

export const TILES_KEY = 'hermes.desktop.sessionTiles.v2'
const LEGACY_TILES_KEY = 'hermes.desktop.sessionTiles.v1'
const PORTAL_TILES_KEY = 'hermes.desktop.portalSessionTiles.v1'

/** One-time read of the tab strip an earlier local build kept apart (`portalSessionTiles.v1`). It is
 *  newer than the per-backend buckets that build stopped updating, so it replaces them. */
export function adoptPortalTiles(): void {
  const saved = readJson<{ tiles?: unknown }>(PORTAL_TILES_KEY)

  if (!saved || !Array.isArray(saved.tiles)) {
    return
  }

  const buckets = readJson<Record<string, unknown>>(TILES_KEY) ?? {}
  const bots = Object.values(buckets).flatMap(parseTileList).filter(tile => tile.workspaceMode === 'bots')
  const tiles = parseTileList(saved.tiles).filter(tile => tile.workspaceMode !== 'bots')

  writeJson(
    TILES_KEY,
    savedTiles({
      ...(tiles.length ? { [WINDOW_TILE_BUCKET]: tiles } : {}),
      ...(bots.length ? { [BOTS_TILE_BUCKET]: bots } : {})
    })
  )
  writeJson(PORTAL_TILES_KEY, null)
}

/** The strip this window launches with; the main window of the one-sidebar layout adopts the old one first. */
export function loadWindowTiles(spansProfiles: boolean): Record<string, StoredTile[]> {
  if (spansProfiles && !isSecondaryWindow() && !isBrowserWindow()) {
    adoptPortalTiles()
  }

  return loadTilesByProfile()
}

export function loadTilesByProfile(parsed = readWindowJson<unknown>(TILES_KEY)): Record<string, StoredTile[]> {
  const byProfile: Record<string, StoredTile[]> = Object.create(null)

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    for (const [profile, list] of Object.entries(parsed as Record<string, unknown>)) {
      const tiles = parseTileList(list)
      // Existing profile-only buckets belong to the local connection. New
      // remote buckets carry the same backend scope key as the socket pool;
      // never collapse them back into a same-named local profile on reload.
      const separator = profile.lastIndexOf('::')
      const isScopedBucket = profile.startsWith('conn:') && separator > 'conn:'.length

      const key =
        profile === BOTS_TILE_BUCKET || profile === WINDOW_TILE_BUCKET
          ? profile
          : isScopedBucket
            ? backendScopeKey(
                profile.slice('conn:'.length, separator),
                normalizeProfileKey(profile.slice(separator + 2))
              )
            : normalizeProfileKey(profile)

      if (tiles.length > 0) {
        const sessionTiles = tiles.filter(tile => tile.workspaceMode !== 'bots')
        const botTiles = tiles.filter(tile => tile.workspaceMode === 'bots')

        for (const tile of sessionTiles) {
          // Old profile-only buckets can contain remote tiles whose owner was
          // already recorded. Preserve those tabs on upgrade; unknown owners
          // stay local rather than being guessed onto another backend.
          const scope =
            isScopedBucket || key === WINDOW_TILE_BUCKET ? key : backendScopeKey(tile.ownerRoute?.connectionId, key)
          byProfile[scope] = [...(byProfile[scope] ?? []), tile]
        }

        if (botTiles.length > 0) {
          byProfile[BOTS_TILE_BUCKET] = [...(byProfile[BOTS_TILE_BUCKET] ?? []), ...botTiles]
        }
      }
    }
  }

  // Migrate a v1 flat list into the default profile, then retire the key.
  const legacy = parseTileList(readJson<unknown>(LEGACY_TILES_KEY))

  if (legacy.length > 0) {
    const key = normalizeProfileKey('default')
    const sessionTiles = legacy.filter(tile => tile.workspaceMode !== 'bots')
    const botTiles = legacy.filter(tile => tile.workspaceMode === 'bots')

    byProfile[key] = [...(byProfile[key] ?? []), ...sessionTiles]
    byProfile[BOTS_TILE_BUCKET] = [...(byProfile[BOTS_TILE_BUCKET] ?? []), ...botTiles]
  }

  if (byProfile[BOTS_TILE_BUCKET]?.length) {
    byProfile[BOTS_TILE_BUCKET] = [
      ...new Map(byProfile[BOTS_TILE_BUCKET].map(tile => [tile.storedSessionId, tile])).values()
    ]
  }

  writeJson(LEGACY_TILES_KEY, null)

  return byProfile
}
