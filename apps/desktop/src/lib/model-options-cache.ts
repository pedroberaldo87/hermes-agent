import type { ModelOptionsResult } from '@hermes/shared'
import type { QueryClient } from '@tanstack/react-query'

import { hasPickerRows, modelOptionsQueryKey, withoutRouteUsage } from './model-options'

/** Borrow catalog choices while this session's request runs, never its selection or quota. */
export function cachedProfileModelOptions(
  client: QueryClient,
  profile: null | string | undefined,
  ownerConnectionId?: null | string
): ModelOptionsResult | undefined {
  const [, profileKey, , ...ownerTail] = modelOptionsQueryKey(profile, null, ownerConnectionId)

  // These settings queries share the unqualified catalog key shape.
  if (ownerTail.length === 0 && (profileKey === 'delegation' || profileKey === 'moa-status')) {
    return undefined
  }

  let newest: { at: number; data: ModelOptionsResult } | undefined

  for (const query of client.getQueryCache().findAll({ queryKey: ['model-options', profileKey] })) {
    const data = query.state.data as ModelOptionsResult | undefined
    const { dataUpdatedAt } = query.state
    const sameOwner =
      query.queryKey.length === 3 + ownerTail.length &&
      ownerTail.every((part, index) => query.queryKey[index + 3] === part)

    if (sameOwner && data && hasPickerRows(data) && (!newest || dataUpdatedAt > newest.at)) {
      newest = { at: dataUpdatedAt, data }
    }
  }

  if (newest) {
    const providers = withoutRouteUsage(newest.data.providers)

    return { providers: providers.map(({ is_current: _isCurrent, ...row }) => row) }
  }
}

/** Placeholder for `useQuery`: the borrowed catalog only while the surface is open. */
export function provisionalCatalog(
  client: QueryClient,
  open: boolean,
  profile: null | string | undefined,
  ownerConnectionId?: null | string
): ModelOptionsResult | undefined {
  return open ? cachedProfileModelOptions(client, profile, ownerConnectionId) : undefined
}

/** True once the catalog on screen is the real response, not the borrowed placeholder. */
export function isCatalogResolved(isPlaceholderData: boolean, providers: unknown): boolean {
  return !isPlaceholderData && Boolean(providers)
}

/** Usage polling runs only while open and on the definitive catalog. */
export function usageOpen(open: boolean, isPlaceholderData: boolean): boolean {
  return open && !isPlaceholderData
}
