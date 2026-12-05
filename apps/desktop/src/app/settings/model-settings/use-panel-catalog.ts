import type { ModelOptionProvider } from '@hermes/shared'
import { useStore } from '@nanostores/react'
import { useMemo } from 'react'

import { $customModels, withCustomModels } from '@/store/custom-models'

import { useAgentModelCatalog } from '../../agent-settings/agent-model-catalog'
import type { AgentRouteOwner } from '../../agent-settings/data'

/** The provider rows the Model panel draws: the agent's own catalog, or the ones the page read itself. */
export function usePanelCatalog(owner: AgentRouteOwner | undefined, pageProviders: ModelOptionProvider[]) {
  const catalog = useAgentModelCatalog(owner)
  const agentCatalog = owner ? catalog : undefined
  const rows = agentCatalog?.providers ?? pageProviders
  // Slugs typed into any picker ride along as rows of their provider, so a
  // model added from the composer is selectable here too.
  const customModels = useStore($customModels)
  const providers = useMemo(() => withCustomModels(rows, customModels), [rows, customModels])

  return { agentCatalog, catalog, providers, rows }
}
