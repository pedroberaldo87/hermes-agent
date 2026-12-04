import type { ModelOptionsResult } from '@hermes/shared'
import type { QueryClient } from '@tanstack/react-query'

// Cache identity and reuse are independent of how the catalog is fetched.
export function modelOptionsQueryKey(
  profile: null | string | undefined,
  sessionId?: null | string,
  ownerConnectionId?: null | string
) {
  const profileKey = (profile ?? '').trim() || 'default'
  const ownerKey = (ownerConnectionId ?? '').trim()

  return ['model-options', profileKey, sessionId || 'global', ...(ownerKey ? ['owner', ownerKey] : [])] as const
}

export function hasSelectableModels(options: ModelOptionsResult | null | undefined): boolean {
  return options?.providers?.some(provider => (provider.models?.length ?? 0) > 0) ?? false
}

/** Placeholder for a catalog query that has no data yet. The key carries the session
 *  id, so every new session starts cold while the backend rebuild takes seconds; seed
 *  it with the newest catalog the same profile + owner already holds. The real fetch
 *  still runs and replaces it. The session-specific selection (`model`, `provider`,
 *  `is_current`) is dropped so another session's pick never paints here. */
export function cachedProfileModelOptions(
  client: QueryClient,
  profile: null | string | undefined,
  ownerConnectionId?: null | string
): ModelOptionsResult | undefined {
  const [, profileKey, , ...ownerTail] = modelOptionsQueryKey(profile, null, ownerConnectionId)
  let newest: { at: number; data: ModelOptionsResult } | undefined

  for (const query of client.getQueryCache().findAll({ queryKey: ['model-options', profileKey] })) {
    const data = query.state.data as ModelOptionsResult | undefined
    const sameOwner = JSON.stringify(query.queryKey.slice(3)) === JSON.stringify(ownerTail)

    if (sameOwner && data && hasSelectableModels(data) && (!newest || query.state.dataUpdatedAt > newest.at)) {
      newest = { at: query.state.dataUpdatedAt, data }
    }
  }

  return newest && { providers: newest.data.providers.map(({ is_current: _isCurrent, ...row }) => row) }
}