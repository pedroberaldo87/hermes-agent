import { LOCAL_CONNECTION_ID } from '@hermes/shared'

import { $workspaceMode } from '@/components/pane-shell/workspace-scope'
import { getSession } from '@/hermes'
import { isBrowserHostedDesktop } from '@/lib/platform'
import { hasRegistryTopology } from '@/store/connection-registry-state'
import { normalizeProfileKey } from '@/store/profile'
import { allProjectTreeSessions } from '@/store/project-tree'
import {
  $connection, getSessionOwnerHints, ownerLookupSessionRows, sessionMatchesStoredId, sessionTitleRowConnection
} from '@/store/session'
import { canOpenSessionOwner } from '@/store/session-owner-open'
import { isSessionOwnerRoute, sessionOwnerRouteFromRow, type SessionProfileRoute } from '@/store/session-request-router'
import { $sessionTiles, closeSessionTile, runtimeSessionOwner, type SessionTile } from '@/store/session-states'
import { sameSessionOwner } from '@/store/session-tile-identity'
import { $sessionListSpansProfiles } from '@/store/shell-policy'
import { isSecondaryWindow, isWatchWindow } from '@/store/windows'
import type { SessionInfo } from '@/types/hermes'

import { rememberedOwnerForResume } from './remembered-owner'

function matchingRows(id: string) {
  return [...ownerLookupSessionRows(), ...allProjectTreeSessions()].filter(row => sessionMatchesStoredId(row, id))
}

function listedOwnerKeys(rows: readonly SessionInfo[]) {
  return rows.filter(row => row.connection_id?.trim() || row.profile?.trim())
    .map(row => JSON.stringify([sessionTitleRowConnection(row), normalizeProfileKey(row.profile)]))
}

function inPrimaryPortal() {
  return $workspaceMode.get() === 'sessions' && $sessionListSpansProfiles.get() && !isSecondaryWindow() && !isWatchWindow()
}

function shouldProveBrowserOwner(browser: boolean, registry: boolean, route: SessionProfileRoute | undefined, claims: number) {
  return browser && registry && !route && claims === 0 && $connection.get()?.connectionId === LOCAL_CONNECTION_ID
}

function ambiguousOwner(claims: number, captured: SessionProfileRoute | undefined, portal: boolean, browserWithoutRegistry: boolean) {
  return claims > 1 && (!captured || (portal && !browserWithoutRegistry))
}

function allowHandoff(id: string, tile: SessionTile, route: SessionProfileRoute | undefined, conflict: () => void) {
  const owner = tile.ownerRoute ?? runtimeSessionOwner(tile.runtimeId)
  if (!route || (isSessionOwnerRoute(owner) && !sameSessionOwner(owner, route))) {
    // Bare stored ids cannot distinguish two owners' transcript or draft keys.
    conflict()
    return false
  }
  return canOpenSessionOwner(id, route)
}

function routeClaims(storedSessionId: string, rows: SessionInfo[], capturedOwner: SessionProfileRoute | undefined, registryTopology: boolean, portalPrimary: boolean) {
  const ownerKeys = new Set(listedOwnerKeys(rows))
  let hints = getSessionOwnerHints(storedSessionId)
  if (!capturedOwner && !registryTopology && ownerKeys.size <= 1 && hints.length === 1) {
    // Keep the legacy repair of a singleton stale hint. With a registry,
    // another connection's hint could name a real same-id conversation.
    const validated = rememberedOwnerForResume(storedSessionId)
    hints = validated ? [validated] : []
  }
  for (const hint of hints) {
    ownerKeys.add(JSON.stringify([hint.connectionId, normalizeProfileKey(hint.targetProfile ?? hint.profile)]))
  }
  if (portalPrimary && registryTopology && capturedOwner) {
    ownerKeys.add(JSON.stringify([capturedOwner.connectionId, normalizeProfileKey(capturedOwner.targetProfile ?? capturedOwner.profile)]))
  }
  // The primary view, runtime map and drafts are keyed by bare id. A first
  // hit in the list cannot identify that id when multiple owners claim it.
  const ownerRoute = capturedOwner ?? (ownerKeys.size <= 1
    ? (hints[0] ?? rows.map(sessionOwnerRouteFromRow).find(Boolean))
    : undefined)
  return { claims: ownerKeys.size, ownerRoute }
}

/** Resolve the owner before remapping selection, focus, or transcript bindings. */
export function planResumeOwner(storedSessionId: string, capturedOwner: SessionProfileRoute | undefined, conflict: () => void) {
  const rows = matchingRows(storedSessionId)
  const registryTopology = hasRegistryTopology()
  const portalPrimary = inPrimaryPortal()
  const browserHosted = isBrowserHostedDesktop()
  // A browser without a registry does not project a shared multi-owner strip.
  // An explicit URL route can switch owners; the warm cache still requires a matching owner.
  const browserWithoutRegistry = browserHosted && !registryTopology
  const { claims, ownerRoute } = routeClaims(storedSessionId, rows, capturedOwner, registryTopology, portalPrimary)
  // Bare links served by the local Webapp may prove ownership with one exact
  // detail read on the serving gateway. Never search relays or reuse an ambient transcript.
  const proveBrowserOwner = shouldProveBrowserOwner(browserHosted, registryTopology, ownerRoute, claims)
  if (ambiguousOwner(claims, capturedOwner, portalPrimary, browserWithoutRegistry) ||
    (portalPrimary && registryTopology && !ownerRoute && !proveBrowserOwner)) {
    conflict()
    return
  }
  if (portalPrimary && !canOpenSessionOwner(storedSessionId, registryTopology ? ownerRoute : undefined)) {
    return
  }
  const existingTile = $sessionTiles.get().find(tile => tile.storedSessionId === storedSessionId)
  const handoff = Boolean(existingTile && existingTile.workspaceMode !== 'bots' && portalPrimary)
  if (existingTile && handoff && !allowHandoff(storedSessionId, existingTile, ownerRoute, conflict)) {
    return
  }
  return { existingTile, handoff, ownerRoute, portalPrimary, proveBrowserOwner, rows }
}

/** A bare Webapp link may only prove ownership on the local gateway serving it. */
export async function proveLocalBrowserOwner(storedSessionId: string, portalPrimary: boolean, current: () => boolean, conflict: () => void) {
  const detail = await getSession(storedSessionId, { connectionId: LOCAL_CONNECTION_ID }).catch(() => undefined)

  if (!current() || $connection.get()?.connectionId !== LOCAL_CONNECTION_ID) {
    return
  }
  const provenOwner = sessionOwnerRouteFromRow(detail)
  if (!detail || !sessionMatchesStoredId(detail, storedSessionId) || provenOwner?.connectionId !== LOCAL_CONNECTION_ID) {
    conflict()
    return
  }
  const provenKey = JSON.stringify([provenOwner.connectionId, normalizeProfileKey(provenOwner.profile)])
  if (listedOwnerKeys(matchingRows(storedSessionId)).some(key => key !== provenKey) ||
    getSessionOwnerHints(storedSessionId).some(hint => !sameSessionOwner(hint, provenOwner))) {
    conflict()
    return
  }
  if (portalPrimary && !canOpenSessionOwner(storedSessionId, provenOwner, 'confirmed-unbound-main')) {
    return
  }
  return { detail, ownerRoute: provenOwner }
}

export function completeResumeHandoff(id: string, route: SessionProfileRoute | undefined) {
  const tile = $sessionTiles.get().find(candidate => candidate.storedSessionId === id)
  if (tile && tile.workspaceMode !== 'bots' && sameSessionOwner(tile.ownerRoute ?? runtimeSessionOwner(tile.runtimeId), route)) {
    closeSessionTile(id)
  }
}
