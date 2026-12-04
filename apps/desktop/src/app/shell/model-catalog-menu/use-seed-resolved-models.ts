import type { ModelOptionProvider } from '@hermes/shared'
import { useEffect } from 'react'

import { seedKnownModels } from '@/store/model-visibility'

/** Seed known models from the definitive catalog only, never from the borrowed placeholder. */
export function useSeedResolvedModels(resolved: boolean, providers: readonly ModelOptionProvider[]): void {
  useEffect(() => {
    if (resolved) {
      seedKnownModels(providers)
    }
  }, [resolved, providers])
}
