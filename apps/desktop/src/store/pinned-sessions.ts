import { connectionScopedAtom } from '@/lib/connection-scoped'
import { Codecs } from '@/lib/persisted'

const SIDEBAR_PINNED_STORAGE_KEY = 'hermes.desktop.pinnedSessions'

/** Older reads and snapshots can carry SQLite's integer representation. Absence is not an unpin. */
export function readSessionPin(value: unknown): boolean | undefined {
  return value === true || value === 1 ? true : value === false || value === 0 ? false : undefined
}

// Pins are CONNECTION-scoped, not global: they are lists of session ids owned by
// one gateway's state.db, and multiple windows in this app can be connected to
// different gateways while sharing one localStorage area. A global key here is
// how one gateway's pins bleed into another window's sidebar (#77318). The local
// connection keeps the bare legacy key; remote connections get their own
// namespaced keys.
//
// Pins omit the profile from that key: `sessions.pinned` is gateway-wide, and a
// per-profile localStorage copy is how an unpin in profile A comes back when the
// window rescopes to B (stale ids flush as pinned=true).
export const $pinnedSessionIds = connectionScopedAtom(
  SIDEBAR_PINNED_STORAGE_KEY,
  [] as string[],
  Codecs.stringArray,
  { includeProfile: false }
)
