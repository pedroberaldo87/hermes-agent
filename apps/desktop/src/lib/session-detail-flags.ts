import type { SessionInfo } from '@/types/hermes'

const detailFlags = [
  'archived', 'hidden', 'is_active', 'is_default_profile', 'is_internal_child', 'pinned', 'scheduler_owned', 'unread'
] as const

/** Older SQLite-backed detail endpoints return 0/1. Missing or malformed
 * flags are not assertions; in particular they must not clear a list pin. */
export function normalizeSessionDetailFlags(row: SessionInfo): SessionInfo {
  const normalized: Partial<SessionInfo> = { ...row }
  for (const key of detailFlags) {
    const value: unknown = row[key]
    if (value === 0 || value === 1) {
      normalized[key] = value === 1
    } else if (typeof value !== 'boolean') {
      delete normalized[key]
    }
  }
  return normalized as SessionInfo
}