import type { SessionInfo } from '@/types/hermes'

import { $connectionsRegistry, hasRegistryTopology } from './connection-registry-state'
import { $primaryGatewayRoute } from './gateway-primary-route'
import { allProjectTreeSessions } from './project-tree'
import {
  getSessionOwnerHints,
  ownerLookupSessionRows,
  sessionMatchesStoredId,
  setCronSessions,
  setMessagingSessions,
  setSessions,
  setUnlistedSessionOwnerRows
} from './session'
import type { SessionOwnerRoute } from './session-request-router'
import { $sessionTabTitleReceipt, confirmTabTitle, rememberedTabTitle, type TabTitleOwner } from './session-tab-title-cache'

// A confirmed clear is not the same thing as an incomplete list row.
const titleClearedRows = new WeakSet<SessionInfo>()
export const sessionTitleWasCleared = (row: SessionInfo): boolean => titleClearedRows.has(row)

/** Untagged aggregate rows belong to the primary pool, never the foreground gateway. */
export function sessionTitleRowConnection(row: SessionInfo): string | undefined {
  return (
    row.connection_id?.trim() ||
    $connectionsRegistry.get()?.primary ||
    $primaryGatewayRoute.get().connectionId ||
    (typeof window !== 'undefined' && hasRegistryTopology() ? undefined : 'local')
  )
}

/** Resolve the owner once by the same rules for both list and project title receipts. */
export function sessionTitleReceiptTarget(id: string, ownerRoute?: SessionOwnerRoute) {
  const ownerFromRoute = (route: SessionOwnerRoute) => ({
    connectionId: route.connectionId,
    profile: (route.targetProfile ?? route.profile)?.trim() || 'default'
  })
  const rowOwner = (row: SessionInfo) => ({
    connectionId: sessionTitleRowConnection(row), profile: row.profile?.trim() || 'default'
  })
  const matching = [...ownerLookupSessionRows(), ...allProjectTreeSessions()].filter(row => sessionMatchesStoredId(row, id))
  const owners = new Map<string, ReturnType<typeof rowOwner>>()
  const ownerKey = (owner: ReturnType<typeof rowOwner>) => JSON.stringify([owner.connectionId, owner.profile])
  for (const owner of [...getSessionOwnerHints(id).map(ownerFromRoute), ...matching.map(rowOwner)]) {
    owners.set(ownerKey(owner), owner)
  }
  const selectedOwner = ownerRoute ? ownerFromRoute(ownerRoute) : owners.size === 1 ? owners.values().next().value : undefined
  if (!selectedOwner || (!selectedOwner.connectionId && typeof window !== 'undefined' && hasRegistryTopology())) {
    return
  }
  const matches = (row: SessionInfo) =>
    sessionMatchesStoredId(row, id) &&
    sessionTitleRowConnection(row) === selectedOwner.connectionId &&
    (row.profile?.trim() || 'default') === selectedOwner.profile

  return { selectedOwner, matches, rows: matching.filter(matches) }
}

function confirmTitleForAliases(owner: TabTitleOwner, id: string, rows: readonly SessionInfo[], title: string): void {
  const ids = new Set([id])
  const previousNames: string[] = []
  const prior = rememberedTabTitle(owner, id)
  let record = { id: prior?.id ?? id, startedAt: prior?.startedAt ?? 0, segment: prior?.segment ?? 0 }
  for (const row of rows) {
    ids.add(row.id)
    if (row._lineage_root_id) {
      ids.add(row._lineage_root_id)
    }
    row._lineage_ids?.forEach(alias => ids.add(alias))
    if (row.title?.trim() && row.title_source !== 'derived') {
      previousNames.push(row.title.trim())
    }
    const segment = Math.max(0, row._lineage_ids?.indexOf(row.id) ?? 0)
    if (segment > record.segment || (segment === record.segment && (row.started_at ?? 0) > record.startedAt)) {
      record = { id: row.id, startedAt: row.started_at ?? 0, segment }
    }
  }
  confirmTabTitle(owner, ids, record, title, previousNames)
}

/** Patch a confirmed title across all sidebar slices by owner and lineage. */
export function applySessionTitle(storedSessionId: string | null | undefined, title: string | null, ownerRoute?: SessionOwnerRoute): void {
  const id = storedSessionId?.trim()
  const target = id ? sessionTitleReceiptTarget(id, ownerRoute) : undefined
  if (!target || !id) {
    return
  }

  const { selectedOwner, matches, rows: matching } = target
  const next = title?.trim() || null
  if (selectedOwner.connectionId) {
    confirmTitleForAliases({ ...selectedOwner, connectionId: selectedOwner.connectionId }, id, matching, next ?? '')
  }

  const patch = (rows: SessionInfo[]): SessionInfo[] => {
    let changed = false
    const mapped = rows.map(session => {
      if (!matches(session) || (session.title === next && (next !== null || sessionTitleWasCleared(session)))) {
        return session
      }
      changed = true
      const updated: SessionInfo = { ...session, title: next, title_source: next === null ? null : 'user' }
      if (next === null) {
        titleClearedRows.add(updated)
      }
      return updated
    })
    return changed ? mapped : rows
  }

  setSessions(patch)
  setCronSessions(patch)
  setMessagingSessions(patch)
  setUnlistedSessionOwnerRows(patch)
  $sessionTabTitleReceipt.set($sessionTabTitleReceipt.get() + 1)
}
