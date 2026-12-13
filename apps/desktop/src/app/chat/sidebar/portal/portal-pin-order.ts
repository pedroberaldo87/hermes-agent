import type { SessionInfo } from '@/hermes'
import { Codecs, persistentAtom } from '@/lib/persisted'
import { sessionPinId } from '@/store/session'

import { sessionOwnerKey } from '../simplified-session-identity'

// Presentation only: Classic's gateway-scoped pin membership is neither read nor written here.
export const $portalPinOrder = persistentAtom<string[]>(
  'hermes.desktop.portalSidebar.pinOrder.v1',
  [],
  Codecs.stringArray
)

interface PortalPinOrderScope {
  ambient: string
  aliasesOf: (connection: string) => readonly string[]
}

function pinOrderKey(row: SessionInfo, rank: ReadonlyMap<string, number>, scope: PortalPinOrderScope): string {
  const root = sessionPinId(row)
  let key = sessionOwnerKey(row, root, scope.ambient)
  let first = rank.get(key) ?? Infinity
  // Reuse the earliest saved route when only another known alias can list or open the chat.
  for (const alias of scope.aliasesOf(row.connection_id?.trim() || scope.ambient)) {
    const candidate = sessionOwnerKey({ id: root, profile: row.profile, connection_id: alias }, root, scope.ambient)
    const index = rank.get(candidate)
    if (index !== undefined && index < first) {
      key = candidate
      first = index
    }
  }
  return key
}

export function orderPortalPins(rows: SessionInfo[], order: readonly string[], scope: PortalPinOrderScope): SessionInfo[] {
  if (order.length === 0) {
    return rows
  }
  const rank = new Map(order.map((key, index) => [key, index]))
  // The incoming projection already provides the fallback order for pins the user has not arranged.
  return rows
    .map(row => ({ row, index: rank.get(pinOrderKey(row, rank, scope)) ?? order.length }))
    .sort((a, b) => a.index - b.index)
    .map(({ row }) => row)
}

/** Re-slot only the visible pins. An absent pin may just be on an offline or filtered source. */
export function persistPortalPinOrder(rows: readonly SessionInfo[], scope: PortalPinOrderScope): void {
  const previous = $portalPinOrder.get()
  const rank = new Map(previous.map((key, index) => [key, index]))
  const visible = [...new Set(rows.map(row => pinOrderKey(row, rank, scope)))]
  if (visible.length < 2) {
    return
  }
  const all = [...new Set([...previous, ...visible])]
  const moved = new Set(visible)
  let index = 0
  const next = all.map(key => moved.has(key) ? visible[index++]! : key)
  if (next.length !== previous.length || next.some((key, i) => key !== previous[i])) {
    $portalPinOrder.set(next)
  }
}