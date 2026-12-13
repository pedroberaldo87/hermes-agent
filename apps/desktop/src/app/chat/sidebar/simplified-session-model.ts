import { ambientOwnerConnectionId } from '@/api/client'
import type { SessionInfo } from '@/hermes'
import { readSessionPin } from '@/store/pinned-sessions'
import { sessionPinId } from '@/store/session'
import { isSidebarSnapshotRow } from '@/store/sidebar-snapshot'

import { sessionOwnerKey } from './simplified-session-identity'

/** Project pins separately from row metadata. A shelf row can fill a missing flag, but it cannot
 * reverse an explicit unpin from the owning list. The shelf has no pin revision that proves a
 * later payload is newer, so keep that unpin while either source still has the conversation. */
export function projectPortalPinCandidates(
  candidates: readonly SessionInfo[],
  shelf: readonly SessionInfo[],
  listed: readonly SessionInfo[],
  key: (row: SessionInfo) => string,
  visible: (row: SessionInfo) => boolean,
  previousUnpins: ReadonlySet<string>
) {
  const shelfByChat = new Map(shelf.map(row => [key(row), row]))
  const listedByChat = new Map(listed.map(row => [key(row), row]))
  const unpins = new Set([...previousUnpins].filter(id => shelfByChat.has(id) || listedByChat.has(id)))
  for (const [id, row] of listedByChat) {
    const pin = isSidebarSnapshotRow(row) ? undefined : readSessionPin(row.pinned)
    if (pin === false) {
      unpins.add(id)
    } else if (pin === true && visible(row)) {
      unpins.delete(id)
    }
  }

  const rows: SessionInfo[] = []
  for (const [id, preferred] of new Map(candidates.map(row => [key(row), row]))) {
    const shelfRow = shelfByChat.get(id)
    const shelfPin = shelfRow && !isSidebarSnapshotRow(shelfRow) ? readSessionPin(shelfRow.pinned) : undefined
    // The snapshot is only a provisional paint. Use the live row itself when it knows the pin;
    // copying its flag onto cached metadata would still be treated as a snapshot downstream.
    const row = isSidebarSnapshotRow(preferred) && shelfRow && shelfPin !== undefined ? shelfRow : preferred
    if (!visible(row)) {
      continue
    }
    rows.push(reconcileProjectedPin(row, unpins.has(id), listedByChat.has(id), shelfRow, shelfPin, visible))
  }

  const unchanged = unpins.size === previousUnpins.size && [...unpins].every(id => previousUnpins.has(id))
  return { rows, unpins: unchanged ? previousUnpins : unpins }
}

function reconcileProjectedPin(
  row: SessionInfo,
  explicitlyUnpinned: boolean,
  listed: boolean,
  shelfRow: SessionInfo | undefined,
  shelfPin: boolean | undefined,
  visible: (row: SessionInfo) => boolean
): SessionInfo {
  if (isSidebarSnapshotRow(row)) {
    return row
  }
  const pin = readSessionPin(row.pinned)
  if (explicitlyUnpinned && pin !== false) {
    return { ...row, pinned: false }
  }
  return pin === undefined && listed && shelfRow && visible(shelfRow) && shelfPin === true
    ? { ...row, pinned: true }
    : row
}

export function ambiguousSessionIds(
  rows: readonly SessionInfo[],
  ambient = ambientOwnerConnectionId()
): Set<string> {
  const seen = new Map<string, string>()
  const ambiguous = new Set<string>()

  for (const row of rows) {
    const ownerKey = sessionOwnerKey(row, row.id, ambient)

    if (seen.has(row.id) && seen.get(row.id) !== ownerKey) {
      ambiguous.add(row.id)
    }

    seen.set(row.id, ownerKey)
  }

  return ambiguous
}

/** Backend pins are authoritative; a legacy bare-id hint cannot choose between owners. */
export function simplifiedPins(
  rows: readonly SessionInfo[],
  pinIds: readonly string[],
  pending: ReadonlySet<string>,
  pinOverride?: (row: SessionInfo) => boolean | undefined,
  ambient = ambientOwnerConnectionId(),
  allowLegacyHints = true,
  refreshingOwners?: ReadonlySet<string>
) {
  const ambiguous = ambiguousSessionIds(rows, ambient)
  const hints = new Set(pinIds)
  const roots = new Map<string, string>()
  const ambiguousRoots = new Set<string>()
  const owner = ambient?.trim() || 'local'
  const key = (row: SessionInfo) => sessionOwnerKey(row, sessionPinId(row), ambient)
  for (const row of rows) {
    const root = sessionPinId(row)
    const previous = roots.get(root)
    const current = key(row)
    if (previous !== undefined && previous !== current) {
      ambiguousRoots.add(root)
    }
    roots.set(root, current)
  }

  return rows
    .filter(row => {
      const override = pinOverride?.(row)

      if (override !== undefined) {
        return override
      }

      const root = sessionPinId(row)
      const ownsHint = (row.connection_id?.trim() || owner) === owner &&
        !ambiguous.has(row.id) && !ambiguousRoots.has(root)
      const local = ownsHint && hints.has(root)

      if (ownsHint && (pending.has(row.id) || pending.has(root))) {
        return local
      }

      if (isSidebarSnapshotRow(row)) {
        // Paint the last qualified position only while the first page is pending.
        // This never feeds the pin mirror or the live-page carry-forward.
        return Boolean(row.connection_id && refreshingOwners?.has(row.connection_id) && readSessionPin(row.pinned))
      }
      return readSessionPin(row.pinned) ?? (allowLegacyHints && local)
    })
    // The per-connection mirror order changes on activation, unlike the unified shelf's order.
    .sort(
      (a, b) =>
        Math.max(b.last_active || 0, b.started_at) - Math.max(a.last_active || 0, a.started_at) ||
        key(a).localeCompare(key(b))
    )
}

/**
 * One row per chat for Pinned, a flat list across machines. One gateway can be saved twice (a direct
 * address and an SSH connection), and each connection lists its chats, so every pinned chat showed
 * twice (HADESK-486). Rows whose connections report the same install id are one chat. The copy kept
 * is the one that can open it: a copy `openable` accepts (an open tile pins the chat to its route),
 * then one on a usable connection (reachable and signed in), then the row on `owner` (the window's
 * own connection), else the first. A connection with no known install id stands for itself. A bare
 * row answers the ambient request, which may differ from the window's pinned owner.
 */
export function onePinnedRowPerChat(
  rows: readonly SessionInfo[],
  gateway: {
    installIdOf: (connectionId: string) => string | undefined
    openable: (row: SessionInfo) => boolean
    unusable: ReadonlySet<string>
  },
  owner: string | null,
  ambient: string
): SessionInfo[] {
  const kept = new Map<string, { rank: number; row: SessionInfo }>()

  for (const row of rows) {
    const connection = row.connection_id?.trim() || ambient
    const installId = gateway.installIdOf(connection)
    const identity = installId ? ['install', installId] : ['connection', connection]
    const key = JSON.stringify([identity, row.profile?.trim() || 'default', sessionPinId(row)])

    const rank =
      (gateway.openable(row) ? 0 : 4) + (gateway.unusable.has(connection) ? 2 : 0) + (connection === owner ? 0 : 1)

    const held = kept.get(key)

    if (!held || rank < held.rank) {
      kept.set(key, { rank, row })
    }
  }

  return [...kept.values()].map(entry => entry.row)
}
