// The menu's catalog while this session's own request runs: borrowed from the profile, never polled for usage.
import type { ModelOptionsResult } from '@hermes/shared'
import { useQuery, useQueryClient, type UseQueryOptions, type UseQueryResult } from '@tanstack/react-query'

import { usePickerUsage } from '@/components/use-picker-usage'
import { cachedProfileModelOptions } from '@/lib/model-options-cache'

export function useProfileModelsQuery(
  profile: Parameters<typeof cachedProfileModelOptions>[1],
  ownerConnectionId: Parameters<typeof cachedProfileModelOptions>[2],
  options: UseQueryOptions<ModelOptionsResult>
) {
  const queryClient = useQueryClient()

  return useQuery<ModelOptionsResult>({
    ...options,
    placeholderData: () => cachedProfileModelOptions(queryClient, profile, ownerConnectionId)
  })
}

export function useCatalogUsage(
  catalog: Pick<UseQueryResult<ModelOptionsResult>, 'data' | 'isPlaceholderData'>,
  options: Omit<Parameters<typeof usePickerUsage>[1], 'open'>
) {
  return usePickerUsage(catalog.data?.providers, { ...options, open: !catalog.isPlaceholderData })
}
