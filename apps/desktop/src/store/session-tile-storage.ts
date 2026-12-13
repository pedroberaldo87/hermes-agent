import { backendScopeKey, LOCAL_CONNECTION_ID } from '@hermes/shared'
import { atom } from 'nanostores'

import { findGroupOfPane } from '@/components/pane-shell/tree/model'
import { $layoutTree, isPaneVisible, noteActiveTreeGroup, revealTreePane } from '@/components/pane-shell/tree/store'
import { $workspaceMode } from '@/components/pane-shell/workspace-scope'
import type { WorkspaceMode } from '@/contrib/types'
import { readJson, writeJson } from '@/lib/storage'

import { $connectionsRegistry, registryConnectionKind } from './connection-registry-state'
import { $activeGatewayProfile, normalizeProfileKey } from './profile'
import { $connection } from './session'
import { $focusedTreePaneId, TILE_PANE_PREFIX } from './session-focus'
import { currentUserSessionOpen, LAUNCH_USER_SESSION_OPEN } from './session-open-intent'
import type { SessionOwnerRoute } from './session-request-router'
import { parseTileList, rotateOwnedTiles, sameSessionOwner, type StoredTile, toStoredTile } from './session-tile-identity'
import {
  canMigratePortalLaunch, importPortalTiles, loadPortalTiles, mergePortalProjection, ownerIsRegistered,
  type PortalTileFocus, type PortalTileRecord, rotateLegacyPortalReferences, savePortalTiles,
  LEGACY_SCOPED_TILES_KEY as TILES_KEY
} from './session-tile-persistence'
import { $sessionListSpansProfiles } from './shell-policy'
import { isBrowserWindow, isMainWindow, isProfilePinnedWindow, isSecondaryWindow, windowConnectionOverride, windowProfileOverride } from './windows'

/** Edge a tile docks against main when it first joins the tree. Shared by
 *  session tiles and route (page) tiles. */
export type SplitDir = 'bottom' | 'left' | 'right' | 'top'

/** Where a tile lands on adoption: an edge split, or `center` = stack into
 *  the anchor's zone as a tab (a drop on the zone's tab strip). */
export type TileDock = 'center' | SplitDir

export interface SessionTile {
  /** Stored session id — the durable identity (runtime ids are ephemeral). */
  storedSessionId: string
  /** Dock against `anchor` on adoption (default right; center = stack). */
  dir?: TileDock
  /** Pane to dock against (a drop's target zone) — default the workspace.
   *  Persisted so a restart re-docks in place; a stale id falls back to the
   *  workspace (findGroupOfPane misses → the move is skipped). */
  anchor?: string
  /** Center docks: stack BEFORE this pane id (`null`/omitted = append) — the
   *  strip divider's slot. Persisted, like `anchor`; a stale id appends. */
  before?: null | string
  /** Live runtime id once the tile's resume has bound one. */
  runtimeId?: string
  /** Resume failed terminally (shown in the tile; retryable). */
  error?: string
  /** Presentation workspace this tab belongs to. Missing legacy values are Sessions. */
  workspaceMode?: WorkspaceMode
  /** Exact opaque owner key for Bot Mode tabs. */
  workspaceOwnerKey?: string
  /** Legacy profile-pool owner when no registry connection identifies the route. */
  ownerProfile?: string
  /** Credential-free exact route used to resume this tab after relaunch. */
  ownerRoute?: SessionOwnerRoute
  /** Stable title for hidden relationship chats absent from the Sessions list. */
  workspaceTabTitle?: string
}

export interface SessionTileWorkspaceScope {
  ownerProfile?: string
  ownerRoute?: SessionOwnerRoute
  workspaceMode: WorkspaceMode
  workspaceOwnerKey?: string
  workspaceTabTitle?: string
}

// The compatibility sets remain per connection/profile. Only the main
// multi-connection Portal window uses the independent strip below.
const LEGACY_TILES_KEY = 'hermes.desktop.sessionTiles.v1'
export const BOTS_TILE_BUCKET = '__bots_workspace__'
export const PORTAL_TILE_BUCKET = '__portal_window__'

function loadTilesByProfile(): Record<string, StoredTile[]> {
  const byProfile: Record<string, StoredTile[]> = Object.create(null)
  const parsed = readJson<unknown>(TILES_KEY)

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    for (const [profile, list] of Object.entries(parsed as Record<string, unknown>)) {
      const tiles = parseTileList(list)
      // Existing profile-only buckets belong to the local connection. New
      // remote buckets carry the same backend scope key as the socket pool;
      // never collapse them back into a same-named local profile on reload.
      const separator = profile.lastIndexOf('::')
      const isScopedBucket = profile.startsWith('conn:') && separator > 'conn:'.length

      const key =
        profile === BOTS_TILE_BUCKET
          ? BOTS_TILE_BUCKET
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
          const scope = isScopedBucket ? key : backendScopeKey(tile.ownerRoute?.connectionId, key)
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

  return byProfile
}

const tileConnectionScopeId = (connection: ReturnType<typeof $connection.get>) => {
  const id = connection?.connectionId?.trim()

  if (id) {
    return id
  }

  // Older direct remotes have no registry id. Keep them separate from local
  // and from each other instead of writing into the local profile bucket.
  return connection?.mode === 'remote' ? `url:${connection.baseUrl || 'remote'}` : null
}

/** Persist the complete strip but publish only tabs whose owner is currently registered.
 * Source and focus subscriptions are installed separately in the session store's boot order. */
export function createSessionTileStorage(
  portalSessionOwnerOpenable: (id: string, owner: SessionOwnerRoute, record: PortalTileRecord) => boolean
) {
  // The remote bucket arrives after layout reconciliation has removed its panes.
  // Keep the layout choice, not a second copy of the main conversation route.
  const launchTree = $layoutTree.get()
  const legacyLaunchPane = launchTree ? findGroupOfPane(launchTree, 'workspace')?.active : undefined
  const tilesByProfile = loadTilesByProfile()
  // Keyed by the GATEWAY profile: the rail's profile switch is a soft swap
  // ($activeGatewayProfile moves, no reload) — $activeProfile mirrors the
  // window's primary backend and never changes on a rail switch, so keying on
  // it left the previous profile's tiles registered (phantom "Session" tabs).
  const profileKey = () => normalizeProfileKey($activeGatewayProfile.get())

  let tileConnectionId = tileConnectionScopeId($connection.get())
  const tileScopeKey = () => backendScopeKey(tileConnectionId, profileKey())
  let visibleTileScope = tileScopeKey()
  const portalMainWindow = isMainWindow() && !isProfilePinnedWindow() && !windowConnectionOverride() && !windowProfileOverride()
  const canCarryPortalTiles = () => portalMainWindow && $sessionListSpansProfiles.get()
  let portalRecord = isMainWindow() ? loadPortalTiles() : null
  let portalVisible = false
  let portalRegistry: ReturnType<typeof $connectionsRegistry.get> = null
  let pendingPortalFocus: PortalTileFocus | null | undefined
  const pendingPortalCloses = new Map<string, SessionOwnerRoute>()
  const portalDiscoveryPending = () => {
    if (!canCarryPortalTiles()) {
      return false
    }
    const registry = $connectionsRegistry.get()
    return !registry
      ? Boolean(portalRecord || (typeof window !== 'undefined' && window.hermesDesktop?.connections?.list))
      : registry.connections.length > 1 && !tileConnectionId
  }

  const $sessionTiles = atom<SessionTile[]>(
    isSecondaryWindow() || isBrowserWindow()
      ? []
      : [
          ...(portalDiscoveryPending() ? [] : (tilesByProfile[visibleTileScope] ?? [])),
          ...(tilesByProfile[BOTS_TILE_BUCKET] ?? [])
        ]
  )

  function persistTiles() {
    // Shares the origin's storage; a secondary / browser pop-out holds no tiles,
    // so a write back would only wipe the primary's set.
    if (isSecondaryWindow() || isBrowserWindow()) {
      return
    }

    writeJson(TILES_KEY, Object.keys(tilesByProfile).length === 0 ? null : tilesByProfile)
    writeJson(LEGACY_TILES_KEY, null)
  }

  function updatePortalRecord(next: PortalTileRecord): void {
    portalRecord = next
    savePortalTiles(next)
  }

  function applyPendingPortalIntent(record: PortalTileRecord, live: SessionTile[]): PortalTileRecord {
    const tiles = new Map(record.tiles.map(tile => [tile.storedSessionId, tile]))
    for (const [id, owner] of pendingPortalCloses) {
      if (sameSessionOwner(tiles.get(id)?.ownerRoute, owner)) {
        tiles.delete(id)
      }
    }
    for (const tile of live) {
      const owner = tile.ownerRoute
      if (tile.workspaceMode !== 'bots' && owner && registryConnectionKind(owner.connectionId) &&
          portalSessionOwnerOpenable(tile.storedSessionId, owner, record)) {
        tiles.set(tile.storedSessionId, toStoredTile(tile))
      }
    }
    const focus = pendingPortalFocus === undefined ? record.focus : pendingPortalFocus
    return { ...record, tiles: [...tiles.values()], focus: focus && !sameSessionOwner(
      focus.ownerRoute, tiles.get(focus.storedSessionId)?.ownerRoute
    ) ? null : focus }
  }

  function saveTiles(tiles: SessionTile[]) {
    const stored = tiles.map(toStoredTile)
    const sessionTiles = stored.filter(tile => tile.workspaceMode !== 'bots')
    const botTiles = stored.filter(tile => tile.workspaceMode === 'bots')
    if (portalVisible || portalDiscoveryPending()) {
      if (portalVisible && portalRecord && portalRecord !== 'unreadable') {
        const registry = $connectionsRegistry.get() ?? portalRegistry
        // A registry read can be incomplete. Missing owners are not closed tabs.
        const visible = sessionTiles.filter(tile => ownerIsRegistered(tile, registry))
        const previous = portalRecord.tiles.filter(tile => ownerIsRegistered(tile, registry))
        if (registry && JSON.stringify(visible) !== JSON.stringify(previous)) {
          const tiles = mergePortalProjection(portalRecord.tiles, visible, registry)
          const focus = portalRecord.focus
          const focusClosed = focus && !tiles.some(tile =>
            tile.storedSessionId === focus.storedSessionId && sameSessionOwner(tile.ownerRoute, focus.ownerRoute))
          updatePortalRecord({ ...portalRecord, tiles, focus: focusClosed ? null : focus })
        }
      }
      if (JSON.stringify(botTiles) !== JSON.stringify(tilesByProfile[BOTS_TILE_BUCKET] ?? [])) {
        const legacy = readJson<Record<string, unknown>>(TILES_KEY) ?? {}
        for (const key of Object.keys(legacy)) {
          if (key !== BOTS_TILE_BUCKET && Array.isArray(legacy[key])) {
            legacy[key] = (legacy[key] as StoredTile[]).filter(tile => tile?.workspaceMode !== 'bots')
          }
        }
        tilesByProfile[BOTS_TILE_BUCKET] = botTiles
        writeJson(TILES_KEY, { ...legacy, [BOTS_TILE_BUCKET]: botTiles })
      }
      $sessionTiles.set(tiles)
      return
    }

    if (sessionTiles.length > 0) {
      tilesByProfile[visibleTileScope] = sessionTiles
    } else {
      delete tilesByProfile[visibleTileScope]
    }

    if (botTiles.length > 0) {
      tilesByProfile[BOTS_TILE_BUCKET] = botTiles
    } else {
      delete tilesByProfile[BOTS_TILE_BUCKET]
    }

    persistTiles()
    $sessionTiles.set(tiles)
  }

  function saveTileBucket(bucket: string, tiles: SessionTile[]) {
    const stored = tiles.map(toStoredTile)

    if (stored.length > 0) {
      tilesByProfile[bucket] = stored
    } else {
      delete tilesByProfile[bucket]
    }

    persistTiles()
  }

  // Profile or connection switch: surface only this backend's stored tiles.
  // Null connection is a reconnect blip, not a switch; keep the last scope.
  // A secondary window never carries tiles, so it stays out entirely.
  function restoreVisibleTiles() {
    const registry = $connectionsRegistry.get()
    const profile = profileKey()
    const portal = canCarryPortalTiles() && registry
    if (portal && !portalRecord && portal.connections.length > 1 && tileConnectionId &&
        portal.connections.some(entry => entry.id === tileConnectionId)) {
      // Profile and descriptor can publish in either order at boot.
      if (!canMigratePortalLaunch(portal, $connection.get(), profile, LOCAL_CONNECTION_ID)) {
        return
      }
      const launchId = legacyLaunchPane?.startsWith(TILE_PANE_PREFIX)
        ? legacyLaunchPane.slice(TILE_PANE_PREFIX.length)
        : undefined
      updatePortalRecord(importPortalTiles(portal, tileConnectionId, profile, launchId))
    }
    // Two sources are required to migrate, not to keep using the canonical
    // strip. A removal changes the projection, never the source of truth.
    if (portal && portalRecord && portalRecord !== 'unreadable') {
      restorePortalProjection(portal, portalRecord)
      return
    }
    if (portalVisible && canCarryPortalTiles() && !registry) {
      return
    }
    portalVisible = false
    const nextScope = tileScopeKey()

    const pending = portalDiscoveryPending()
    const scope = pending ? '' : nextScope
    if (scope === visibleTileScope) {
      return
    }

    visibleTileScope = scope
    $sessionTiles.set([...(pending ? [] : (tilesByProfile[nextScope] ?? [])), ...(tilesByProfile[BOTS_TILE_BUCKET] ?? [])])
  }

  function restorePortalProjection(registry: NonNullable<ReturnType<typeof $connectionsRegistry.get>>, record: PortalTileRecord) {
    if (portalVisible && portalRegistry === registry) {
      return
    }
    const pending = visibleTileScope === ''
    const live = portalVisible || pending ? $sessionTiles.get() : []
    if (pending && (live.some(tile => tile.workspaceMode !== 'bots') || pendingPortalCloses.size ||
        pendingPortalFocus !== undefined)) {
      record = applyPendingPortalIntent(record, live)
      updatePortalRecord(record)
      pendingPortalCloses.clear()
      pendingPortalFocus = undefined
    }
    const byId = new Map(live.map(tile => [tile.storedSessionId, tile]))
    portalVisible = true
    portalRegistry = registry
    visibleTileScope = PORTAL_TILE_BUCKET
    const restored = record.tiles.filter(tile => ownerIsRegistered(tile, registry)).map(tile => {
      const existing = byId.get(tile.storedSessionId)
      return existing && sameSessionOwner(existing.ownerRoute, tile.ownerRoute) ? existing : tile
    })
    $sessionTiles.set([...restored, ...(tilesByProfile[BOTS_TILE_BUCKET] ?? [])])
  }

  function watchSources() {
    if (isSecondaryWindow() || isBrowserWindow()) {
      return
    }
    $activeGatewayProfile.subscribe(restoreVisibleTiles)
    $connection.subscribe(connection => {
      if (!connection) {
        return
      }

      tileConnectionId = tileConnectionScopeId(connection)
      restoreVisibleTiles()
    })
    $connectionsRegistry.subscribe(restoreVisibleTiles)
    $sessionListSpansProfiles.listen(restoreVisibleTiles)
  }

  function rotateStoredTiles(previous: string, next: string, owner: SessionOwnerRoute) {
    if (portalRecord && portalRecord !== 'unreadable') {
      const tiles = rotateOwnedTiles(portalRecord.tiles, previous, next, owner)
      if (tiles !== portalRecord.tiles) {
        const focus = portalRecord.focus
        updatePortalRecord({ ...portalRecord, tiles, focus: focus?.storedSessionId === previous && sameSessionOwner(focus.ownerRoute, owner)
          ? { ...focus, storedSessionId: next }
          : focus })
      }
    }
    for (const [key, list] of Object.entries(tilesByProfile)) {
      tilesByProfile[key] = rotateOwnedTiles(list, previous, next, owner)
    }
    rotateLegacyPortalReferences(previous, next, owner)
  }

  function removePortalTiles(matchesOwner: (owner: SessionOwnerRoute | undefined) => boolean) {
    if (!portalRecord || portalRecord === 'unreadable') {
      return false
    }
    const remaining = portalRecord.tiles.filter(tile => !matchesOwner(tile.ownerRoute))
    if (remaining.length !== portalRecord.tiles.length) {
      updatePortalRecord({ ...portalRecord, tiles: remaining,
        focus: matchesOwner(portalRecord.focus?.ownerRoute) ? null : portalRecord.focus })
    }
    return true
  }

  let portalFocusSettled = false
  let portalFocusQueued = false

  function rememberPortalFocus(focus: PortalTileFocus | null): void {
    if ($workspaceMode.get() !== 'sessions') {
      return
    }
    if (!portalVisible && portalDiscoveryPending()) {
      pendingPortalFocus = focus
      return
    }
    if (!portalVisible || !portalRecord || portalRecord === 'unreadable') {
      return
    }
    const previous = portalRecord.focus
    if (previous === focus || (previous && focus && previous.storedSessionId === focus.storedSessionId &&
        sameSessionOwner(previous.ownerRoute, focus.ownerRoute))) {
      return
    }
    updatePortalRecord({ ...portalRecord, focus })
  }

  function queuePortalFocusRestore(): void {
    if (portalFocusSettled || portalFocusQueued || !portalVisible || $workspaceMode.get() !== 'sessions') {
      return
    }
    portalFocusQueued = true
    queueMicrotask(() => {
      portalFocusQueued = false
      if (portalFocusSettled || !portalVisible || $workspaceMode.get() !== 'sessions') {
        return
      }
      if (currentUserSessionOpen() !== LAUNCH_USER_SESSION_OPEN) {
        portalFocusSettled = true
        return
      }
      const focus = portalRecord && portalRecord !== 'unreadable' ? portalRecord.focus : undefined
      if (!focus) {
        portalFocusSettled = true
        return
      }
      const tile = $sessionTiles.get().find(item => item.storedSessionId === focus.storedSessionId &&
        item.workspaceMode !== 'bots' && sameSessionOwner(item.ownerRoute, focus.ownerRoute))
      if (!tile) {
        return
      }
      const pane = `${TILE_PANE_PREFIX}${focus.storedSessionId}`
      const tree = $layoutTree.get()
      const group = tree && findGroupOfPane(tree, pane)
      if (group) {
        portalFocusSettled = true
        revealTreePane(pane)
        noteActiveTreeGroup(group.id)
      }
    })
  }

  function watchFocus() {
    if (typeof window === 'undefined' || !portalMainWindow) {
      return
    }
    const input = new AbortController()
    const preserveUserSelection = (event: Event) => {
      if (event instanceof KeyboardEvent && ['Alt', 'Control', 'Meta', 'Shift'].includes(event.key)) {
        return
      }
      portalFocusSettled = true
      input.abort()
    }
    window.addEventListener('pointerdown', preserveUserSelection, { capture: true, signal: input.signal })
    window.addEventListener('keydown', preserveUserSelection, { capture: true, signal: input.signal })
    $layoutTree.listen(queuePortalFocusRestore)
    $sessionTiles.listen(queuePortalFocusRestore)
    $workspaceMode.listen(queuePortalFocusRestore)
    $focusedTreePaneId.listen(pane => {
      if (!portalFocusSettled || !pane) {
        return
      }
      if (pane === 'workspace') {
        rememberPortalFocus(null)
      } else if (pane.startsWith(TILE_PANE_PREFIX) && isPaneVisible(pane)) {
        const storedSessionId = pane.slice(TILE_PANE_PREFIX.length)
        const tile = $sessionTiles.get().find(item => item.storedSessionId === storedSessionId && item.workspaceMode !== 'bots')
        if (tile?.ownerRoute) {
          rememberPortalFocus({ storedSessionId, ownerRoute: tile.ownerRoute })
        }
      }
    })
    queuePortalFocusRestore()
  }

  function recordMainFocus() {
    portalFocusSettled = true
    rememberPortalFocus(null)
  }

  function removeBotTiles(matchesOwner: (owner: SessionOwnerRoute | undefined) => boolean) {
    const botTiles = tilesByProfile[BOTS_TILE_BUCKET]
    if (botTiles) {
      const remaining = botTiles.filter(tile => !matchesOwner(tile.ownerRoute))
      if (remaining.length) {
        tilesByProfile[BOTS_TILE_BUCKET] = remaining
      } else {
        delete tilesByProfile[BOTS_TILE_BUCKET]
      }
    }
  }

  function rememberClose(id: string, owner: SessionOwnerRoute) {
    pendingPortalCloses.set(id, owner)
  }

  function canRotateTo(id: string, owner: SessionOwnerRoute) {
    return !portalRecord || portalRecord === 'unreadable' || portalSessionOwnerOpenable(id, owner, portalRecord)
  }

  return {
    $sessionTiles, canCarryPortalTiles, canRotateTo, legacyLaunchPane, persistTiles, portalDiscoveryPending,
    recordMainFocus, rememberClose, rememberPortalFocus, removeBotTiles, removePortalTiles, rotateStoredTiles, saveTileBucket, saveTiles, tilesByProfile,
    updatePortalRecord, watchFocus, watchSources,
    get portalRecord() { return portalRecord },
    get portalVisible() { return portalVisible },
    get tileConnectionId() { return tileConnectionId },
    get visibleTileScope() { return visibleTileScope }
  }
}
