import { Button } from '@/components/ui/button'
import { useI18n } from '@/i18n'

import type { useAgentModelCatalog } from '../../agent-settings/agent-model-catalog'

/** The agent catalog's own read failed and nothing is cached: say so and offer a retry. */
export function CatalogLoadError({
  catalog
}: {
  catalog?: Pick<ReturnType<typeof useAgentModelCatalog>, 'hasData' | 'error' | 'retry'>
}) {
  const { t } = useI18n()

  if (!catalog || catalog.hasData || !catalog.error) {
    return null
  }

  return (
    <div role="alert">
      <p className="text-xs text-destructive">{t.settings.model.loadFailed}</p>
      <Button onClick={catalog.retry} size="sm" variant="textStrong">
        {t.common.retry}
      </Button>
    </div>
  )
}
