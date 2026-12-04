import type { ModelOptionProvider } from '@hermes/shared'
import { useEffect } from 'react'

import { isCatalogResolved } from '@/lib/model-options-cache'
import { seedKnownModels } from '@/store/model-visibility'

/** Seed known models from the definitive catalog only, never from the borrowed placeholder. */
export function useSeedResolvedModels(
  isPlaceholderData: boolean,
  catalog: unknown,
  providers: readonly ModelOptionProvider[]
): void {
  const resolved = isCatalogResolved(isPlaceholderData, catalog)

  useEffect(() => {
    if (resolved) {
      seedKnownModels(providers)
    }
  }, [resolved, providers])
}
