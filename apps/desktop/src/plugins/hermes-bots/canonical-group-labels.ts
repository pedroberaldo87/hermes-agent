import { useI18n } from '@hermes/plugin-sdk'

import type { CanonicalGroupMessages } from './canonical-group-locales'
import { useBots } from './i18n'

export interface CanonicalGroupLabels extends CanonicalGroupMessages {
  back: string
  cancel: string
  close: string
  refresh: string
  retry: string
  send: string
  stop: string
  discard: string
  details: string
  download: string
  rename: string
  renameLabel: string
  save: string
  manageMembers: string
  everyoneMeta: string
  disband: string
  disbanding: string
  disbandDone: string
  disbanded: (group: string) => string
  disbandDescPrefix: string
  disbandDescSuffix: (count: number) => string
  disbandTitle: string
}

type Translations = ReturnType<typeof useI18n>['t']

// Resolved once per language, not once per component: every row of a room's history reads these.
const resolved = new WeakMap<ReturnType<typeof useBots>, { labels: CanonicalGroupLabels; t: Translations }>()

/** Hosted group copy stays plugin-owned; generic controls reuse the core catalog. */
export function useCanonicalGroupLabels(): CanonicalGroupLabels {
  const { t } = useI18n()
  const bots = useBots()
  const known = resolved.get(bots)

  if (known?.t === t) {return known.labels}
  const labels = resolveLabels(t, bots)
  resolved.set(bots, { labels, t })

  return labels
}

function resolveLabels(t: Translations, { canonical, group }: ReturnType<typeof useBots>): CanonicalGroupLabels {
  return {
    ...canonical,
    back: t.common.back,
    cancel: t.common.cancel,
    close: t.common.close,
    refresh: t.common.refresh,
    retry: t.common.retry,
    send: t.common.send,
    stop: t.composer.stop,
    discard: t.composer.queueLostDiscard,
    details: t.notifications.details,
    download: t.fileMenu.download,
    rename: t.fileMenu.renameTitle,
    renameLabel: t.fileMenu.renameLabel,
    save: t.common.save,
    manageMembers: group.manageMembers,
    everyoneMeta: group.everyoneMeta,
    disband: group.disbandAction,
    disbanding: group.disbanding,
    disbandDone: group.disbandDone,
    disbanded: group.disbanded,
    disbandDescPrefix: group.disbandDescPrefix,
    disbandDescSuffix: group.disbandDescSuffix,
    disbandTitle: group.disbandTitle
  }
}
