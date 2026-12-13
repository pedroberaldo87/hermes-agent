import { backendScopeKey } from '@hermes/shared'

import type { DesktopConnectionsRegistry, HermesConnection } from '@/global'
import { readJson, readKey, storedStringRecord, writeJson } from '@/lib/storage'

import { normalizeProfileKey } from './profile'
import { getSessionOwnerHints, lineageAliases, ownerLookupSessionRows } from './session'
import type { SessionOwnerRoute } from './session-request-router'
import { legacyPortalOwnerEvidence, parseTileList, rotateOwnedTiles, sameSessionOwner, type StoredTile } from './session-tile-identity'

export const LEGACY_SCOPED_TILES_KEY = 'hermes.desktop.sessionTiles.v2'
const PORTAL_TILES_KEY = 'hermes.desktop.portalSessionTiles.v1'

export interface PortalTileFocus {
  storedSessionId: string
  ownerRoute: SessionOwnerRoute
}

export interface PortalTileRecord {
  tiles: StoredTile[]
  blockedIds: string[]
  // A subset of blockedIds. Old records and owner collisions are never eligible.
  missingOwnerIds?: string[]
  // undefined = no trustworthy legacy focus; null = the user left main in front.
  focus?: PortalTileFocus | null
}

export function loadPortalTiles(): PortalTileRecord | 'unreadable' | null {
  const value = readJson<PortalTileRecord>(PORTAL_TILES_KEY)
  if (!value || !Array.isArray(value.tiles)) {
    return readKey(PORTAL_TILES_KEY) === null ? null : 'unreadable'
  }
  const record = projectUnambiguousTiles(
    parseTileList(value.tiles),
    Array.isArray(value.blockedIds) ? value.blockedIds.filter(id => typeof id === 'string') : []
  )
  const rawFocus = value.focus
  if (Array.isArray(value.missingOwnerIds)) {
    record.missingOwnerIds = value.missingOwnerIds.filter(id => record.blockedIds.includes(id) &&
      !value.tiles.some(tile => tile?.storedSessionId === id))
  }
  const focusOwner = rawFocus?.ownerRoute
  const focused = rawFocus && typeof focusOwner?.connectionId === 'string' && typeof focusOwner.profile === 'string'
    ? record.tiles.find(tile => tile.storedSessionId === rawFocus.storedSessionId && sameSessionOwner(tile.ownerRoute, focusOwner))
    : undefined
  return {
    ...record,
    focus: focused?.ownerRoute ? { storedSessionId: focused.storedSessionId, ownerRoute: focused.ownerRoute }
      : rawFocus === null ? null : undefined
  }
}

export function savePortalTiles(record: PortalTileRecord): void {
  // An empty list is authoritative. Never remove the migration marker on close.
  writeJson(PORTAL_TILES_KEY, record)
}

export function ownerIsRegistered(tile: StoredTile, registry: DesktopConnectionsRegistry | null): boolean {
  return Boolean(tile.ownerRoute && registry?.connections.some(entry => entry.id === tile.ownerRoute?.connectionId))
}

/** Accept the exact local launch even when Electron has no scoped redial.
 * A provisional local descriptor on the way to a remote is not a launch owner. */
export function canMigratePortalLaunch(
  registry: DesktopConnectionsRegistry,
  connection: HermesConnection | null,
  profile: string,
  localId: string
): boolean {
  if (!connection || normalizeProfileKey(connection.profile) !== profile) {
    return false
  }
  if (connection.registryScoped) {
    return true
  }
  const preferredId = registry.launchMode === 'last-used' && registry.connections.some(entry => entry.id === registry.lastUsed)
    ? registry.lastUsed : registry.primary
  const locals = registry.connections.filter(entry => entry.kind === 'local')
  return preferredId === localId && connection.mode === 'local' && !connection.launcher &&
    connection.connectionId === localId && Boolean(connection.profile?.trim()) &&
    locals.length === 1 && locals[0]?.id === localId
}

export function rotateLegacyPortalReferences(previous: string, next: string, owner: SessionOwnerRoute): void {
  const raw = readJson<Record<string, unknown>>(LEGACY_SCOPED_TILES_KEY)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return
  }
  let changed = false
  for (const [key, list] of Object.entries(raw)) {
    if (!Array.isArray(list) || !list.every(tile =>
      tile && typeof tile.storedSessionId === 'string' &&
      (!tile.ownerRoute || typeof tile.ownerRoute.connectionId === 'string')
    )) {
      continue
    }
    const rotated = rotateOwnedTiles(list, previous, next, owner)
    if (rotated !== list) {
      raw[key] = rotated
      changed = true
    }
  }
  if (changed) {
    writeJson(LEGACY_SCOPED_TILES_KEY, raw)
  }
}

function projectUnambiguousTiles(tiles: readonly StoredTile[], blockedIds: string[] = []): PortalTileRecord {
  const byId = new Map<string, StoredTile | null>(blockedIds.map(id => [id, null]))
  for (const tile of tiles) {
    if (!tile.storedSessionId || !tile.ownerRoute?.connectionId.trim() || !tile.ownerRoute.profile.trim() || tile.workspaceMode === 'bots') {
      continue
    }
    const previous = byId.get(tile.storedSessionId)
    if (previous === undefined) {
      byId.set(tile.storedSessionId, tile)
    } else if (previous && !sameSessionOwner(previous.ownerRoute, tile.ownerRoute)) {
      // Layout and composer keys are bare ids. Neither owner can claim a
      // collision, including on a later click after the ambiguous tabs were hidden.
      byId.set(tile.storedSessionId, null)
    }
  }
  return {
    tiles: [...byId.values()].filter(tile => tile !== null),
    blockedIds: [...byId].filter(([, tile]) => tile === null).map(([id]) => id)
  }
}

// Only one unowned v2 entry across *all* buckets, including inactive profiles. Never take
// its layout, label, or bucket as evidence of ownership. Recheck on click in case v2 changed.
export function loneUnownedTile(id: string, raw = readJson<Record<string, unknown>>(LEGACY_SCOPED_TILES_KEY)) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {return undefined}
  const matches = Object.values(raw).flatMap(list => Array.isArray(list)
    ? list.filter(tile => tile?.storedSessionId === id) : [])
  const only = matches[0]
  return matches.length === 1 && only.workspaceMode !== 'bots' && only.ownerRoute == null
    ? parseTileList(matches)[0] : undefined
}

export function importPortalTiles(
  registry: DesktopConnectionsRegistry,
  connectionId: string,
  profile: string,
  launchStoredId: string | undefined
): PortalTileRecord {
  // Read the raw v2 layout, not its compatibility projection by owner: the
  // simple local key can contain an intentionally mixed window just like a
  // remote key. A simple key alone neither proves a legacy format nor an owner.
  const raw = readJson<Record<string, unknown>>(LEGACY_SCOPED_TILES_KEY) ?? {}
  const buckets = new Map(Object.entries(raw).map(([key, list]) => [key, parseTileList(list)] as const))
  const explicitOwners = new Map<string, SessionOwnerRoute[]>()
  for (const tiles of buckets.values()) {
    for (const { storedSessionId, ownerRoute, workspaceMode } of tiles) {
      if (ownerRoute && workspaceMode !== 'bots') {
        explicitOwners.set(storedSessionId, [...(explicitOwners.get(storedSessionId) ?? []), ownerRoute])
      }
    }
  }
  const remembered = storedStringRecord('hermes.desktop.lastProfileByConnection')
  const activeProfiles = new Map(registry.connections.map(entry => [
    entry.id, entry.id === connectionId ? profile : normalizeProfileKey(remembered[entry.id])
  ]))
  const active = (owner: SessionOwnerRoute) =>
    activeProfiles.get(owner.connectionId) === normalizeProfileKey(owner.profile)
  const unresolved = new Set<string>()
  const readActive = (id: string, activeProfile: string): StoredTile[] => {
    return (buckets.get(backendScopeKey(id, activeProfile)) ?? []).flatMap(tile => {
      if (tile.workspaceMode === 'bots' || !tile.storedSessionId) {
        return []
      }
      if (tile.ownerRoute) {
        return active(tile.ownerRoute) ? [tile] : []
      }
      const evidence = legacyPortalOwnerEvidence(tile.storedSessionId)
      if (evidence && active(evidence.owner) &&
          (!tile.ownerProfile || tile.ownerProfile === normalizeProfileKey(evidence.owner.targetProfile ?? evidence.owner.profile)) &&
          evidence.aliases.every(alias => !explicitOwners.get(alias)?.some(owner => !sameSessionOwner(owner, evidence.owner)))) {
        return [{ ...tile, ownerRoute: evidence.owner }]
      }
      // Leave the original in v2 and keep its bare pane/draft key quarantined.
      unresolved.add(tile.storedSessionId)
      return []
    })
  }
  const visible = readActive(connectionId, profile)
  const candidates = [...visible]
  const eligible = [...visible]
  for (const [id, activeProfile] of activeProfiles) {
    if (id !== connectionId) {
      const other = readActive(id, activeProfile)
      // Import foreign tabs, not the other connection's private workspace.
      // Still check those private tabs for bare-id collisions with any import.
      candidates.push(...other.filter(tile => tile.ownerRoute?.connectionId !== id))
      eligible.push(...other)
    }
  }
  const { blockedIds } = projectUnambiguousTiles(eligible, [...unresolved])
  const record = projectUnambiguousTiles(candidates, blockedIds)
  const rows = ownerLookupSessionRows()
  const missingOwnerIds = [...unresolved].filter(id => !getSessionOwnerHints(id).length &&
    loneUnownedTile(id, raw) && lineageAliases(id, rows).length === 1 &&
    rows.filter(row => row.id === id).length <= 1)
  if (missingOwnerIds.length) {record.missingOwnerIds = missingOwnerIds}
  const focused = visible.find(tile => tile.storedSessionId === launchStoredId && record.tiles.includes(tile))
  return {
    ...record,
    focus: focused?.ownerRoute ? { storedSessionId: focused.storedSessionId, ownerRoute: focused.ownerRoute } : undefined
  }
}

/** Keep unknown registrations in their original slots relative to surviving
 * neighbours. An invisible owner is not an explicit close. */
export function mergePortalProjection(
  previous: StoredTile[], visible: StoredTile[], registry: DesktopConnectionsRegistry
): StoredTile[] {
  const before = new Map<string, StoredTile[]>()
  const surviving = new Set(visible.map(tile => tile.storedSessionId))
  let pending: StoredTile[] = []
  for (const tile of previous) {
    if (!ownerIsRegistered(tile, registry)) {
      pending.push(tile)
    } else if (pending.length && surviving.has(tile.storedSessionId)) {
      before.set(tile.storedSessionId, pending)
      pending = []
    }
  }
  return [...visible.flatMap(tile => [...(before.get(tile.storedSessionId) ?? []), tile]), ...pending]
}
