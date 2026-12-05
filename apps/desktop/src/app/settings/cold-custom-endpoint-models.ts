import type { ModelOptionProvider } from '@hermes/shared'
import { useQuery } from '@tanstack/react-query'

import { getGlobalModelOptions } from '@/hermes'
import { queryClient } from '@/lib/query-client'

import { agentModelCatalogKey } from '../agent-settings/agent-model-catalog'
import type { AgentRouteOwner } from '../agent-settings/data'

const NO_OWNER = { connectionId: '', profile: '' }

/** Normal catalog reads cannot probe an unselected custom endpoint on a cache miss.
 * Offer the legacy authenticated discovery path only on explicit user request.
 * The backend's refresh API returns the whole inventory; do not use it to replace
 * the regular catalog or expose any of its other rows. */
export function useColdCustomEndpointModels(owner: AgentRouteOwner | undefined, row: ModelOptionProvider | undefined) {
  const slug = row?.slug
  const url = row?.api_url
  const eligible = Boolean(
    owner &&
    slug &&
    url &&
    row?.is_user_defined &&
    !row.is_current &&
    row.authenticated !== false &&
    !row.models?.length &&
    row.native_catalog_empty !== true
  )
  const queryKey = [...agentModelCatalogKey(owner ?? NO_OWNER), 'cold-custom-endpoint', slug, url] as const
  const query = useQuery(
    {
      // Even a stale result must never trigger a forced backend refresh automatically.
      enabled: false,
      queryKey,
      queryFn: async () => {
        const { providers } = await getGlobalModelOptions({ refresh: true }, owner)
        return (
          providers.find(
            provider => provider.slug === slug && provider.api_url === url && provider.authenticated !== false
          )?.models ?? []
        )
      },
      staleTime: 30_000,
      retry: false,
      retryOnMount: false,
      refetchOnReconnect: false,
      refetchOnWindowFocus: false
    },
    queryClient
  )

  if (!eligible) {
    return undefined
  }

  return {
    models: query.data ?? row?.models ?? [],
    menu: {
      catalogStatus: query.isFetching
        ? 'refreshing'
        : query.isError
          ? 'error'
          : query.data?.length
            ? 'ready'
            : 'paused',
      onOpenChange: undefined,
      onRetry: () => void query.refetch()
    } as const
  }
}
