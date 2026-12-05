import { replaceEqualDeep } from '@tanstack/react-query'

import { type ProfileScope, profileScopeKey } from '@/api/client'
import { retainConfigReadOrigin } from '@/api/config'
import type { HermesConfigRecord } from '@/types/hermes'

// The config-record cache key and structural sharing, kept free of the stores so a prefetch (the agent
// model catalog) can use them without loading store/connections and the chain behind it.
// `use-config-record.ts` owns the hook and the active-connection default; this module owns the key shape.

// One shared cache for the whole profile config record (`GET /api/config`).
export const HERMES_CONFIG_KEY = ['hermes-config-record'] as const

// Slot for one gateway inside the existing config-record cache. The id is
// `$activeConnectionId` — the resolved descriptor identity the rest of the app
// already uses — not a second cache. A bare root key let a settings save after
// a gateway switch paint the previous machine's record and PUT it onto the
// other config.yaml. An explicit pin that already names a connection keeps
// profileScopeKey's suffix; a string profile (settings "Applies to") is
// namespaced the same way so two gateways' `default` profiles do not share a row.
function configRecordSlot(profile: ProfileScope | undefined, connectionId: null | string | undefined): string | null {
  const active = (connectionId ?? '').trim()

  if (profile && typeof profile === 'object') {
    const pinned = (profile.connectionId ?? '').trim()

    if (pinned || !active) {
      return profileScopeKey(profile)
    }

    return profileScopeKey({ ...profile, connectionId: active })
  }

  if (profile == null) {
    return active || null
  }

  const scope = profileScopeKey(profile)

  return active ? `${active}::${scope}` : scope
}

/** The record's structural sharing, shared with a prefetch so the read origin survives either way. */
export const shareConfigRecord = (previous: unknown, next: unknown) =>
  retainConfigReadOrigin(
    replaceEqualDeep(previous as HermesConfigRecord | undefined, next as HermesConfigRecord),
    next as object
  )

/** The key for a record read from `connectionId`; the caller names it (`use-config-record` defaults to the active one). */
export const configRecordKey = (profile: ProfileScope | undefined, connectionId: null | string | undefined) => {
  const slot = configRecordSlot(profile, connectionId)

  return slot == null ? HERMES_CONFIG_KEY : ([...HERMES_CONFIG_KEY, slot] as const)
}
