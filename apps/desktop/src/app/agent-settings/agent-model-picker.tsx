import type { ModelOptionProvider } from '@hermes/shared'
import { useStore } from '@nanostores/react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { getGlobalModelInfo, getGlobalModelOptions } from '@/hermes'
import { useI18n } from '@/i18n'
import { Loader2 } from '@/lib/icons'
import { findCatalogProvider } from '@/lib/model-options'
import { cn } from '@/lib/utils'
import { $customModels, withCustomModels } from '@/store/custom-models'

import { CONTROL_TEXT } from '../settings/constants'
import { ModelSelect } from '../settings/model-select'
import {
  isProviderReady,
  MainModelDefaults,
  mainProviderOptionsFor,
  ModelSettingsSkeleton,
  switchProviderFor,
  useAgentDefaults
} from '../settings/model-settings'
import { ListRow } from '../settings/primitives'

import type { AgentModelRoute } from './agent-model-apply'
import type { AgentRouteOwner } from './data'

/** An agent's default model as the profile list reports it (empty strings when none is saved). */
export interface AgentModel {
  model: string
  provider: string
}

interface AgentModelPickerProps {
  /** Starts the agent's Apply (owned by the pill, so it outlives this picker). */
  onApply: (route: AgentModelRoute) => Promise<AgentModelRoute | null>
  /** Opens the agent's own Settings → Model page. */
  onOpenSettings: () => void
  owner: AgentRouteOwner
  /** An Apply for this agent is in flight (maybe started before the picker last closed). */
  pending: boolean
  saved: AgentModel
}

const FIELD = 'w-full min-w-0 max-w-full @2xl:w-72 [&_[data-slot=select-value]]:truncate'

/** A provider the picker can apply a model from: Settings' readiness, and a row the backend marks
 *  unauthenticated is never ready here even when it still lists the saved model (its key is gone). */
const providerUsable = (row: ModelOptionProvider | undefined) =>
  Boolean(row && row.authenticated !== false && isProviderReady(row))

/** The agent's current main model and its catalog, read the way Settings → Model reads them for its
 *  main picker (model info + the explicit-only catalog, scoped to this agent), plus the draft pick. */
function useAgentModelDraft(owner: AgentRouteOwner, saved: AgentModel) {
  const [mainModel, setMainModel] = useState<AgentModel | null>(null)
  const [catalog, setCatalog] = useState<ModelOptionProvider[]>([])
  const [loading, setLoading] = useState(true)
  // The catalog read failed: nothing here can say whether a provider needs setup.
  const [failed, setFailed] = useState(false)
  const [selectedProvider, setSelectedProvider] = useState('')
  const [selectedModel, setSelectedModel] = useState('')
  const customModels = useStore($customModels)
  const providers = useMemo(() => withCustomModels(catalog, customModels), [catalog, customModels])
  // Re-read when the roster's route for this agent changes (an Apply landed): like Settings' refresh.
  const { model: savedModel, provider: savedProvider } = saved
  const routeKey = `${savedProvider}\0${savedModel}`
  // The route the last finished read was for: until it matches, a re-read is under way.
  const [readFor, setReadFor] = useState<null | string>(null)
  // Bumped before each re-read and on unmount: a read that lands late paints nothing.
  const epoch = useRef(0)

  useEffect(
    () => () => {
      epoch.current += 1
    },
    [owner, savedModel, savedProvider]
  )

  useEffect(() => {
    const current = epoch.current
    const fallback = savedModel ? { model: savedModel, provider: savedProvider } : null

    void Promise.allSettled([getGlobalModelInfo(owner), getGlobalModelOptions(undefined, owner)]).then(
      ([info, options]) => {
        if (epoch.current !== current) {
          return
        }

        const main = info.status === 'fulfilled' ? info.value : fallback
        setMainModel(main && { model: main.model, provider: main.provider })
        setSelectedProvider(main?.provider ?? '')
        setSelectedModel(main?.model ?? '')
        setCatalog(options.status === 'fulfilled' ? options.value.providers || [] : [])
        setFailed(options.status === 'rejected')
        setLoading(false)
        setReadFor(routeKey)
      }
    )
  }, [owner, routeKey, savedModel, savedProvider])

  const switchProvider = useMemo(
    () => switchProviderFor(providers, owner, epoch, setCatalog, setSelectedProvider, setSelectedModel),
    [providers, owner]
  )

  return {
    failed,
    loading,
    settling: readFor !== routeKey,
    mainModel,
    providers,
    selectedModel,
    selectedProvider,
    setMainModel,
    setSelectedModel,
    switchProvider,
    epoch
  }
}

interface SetupHandoffProps {
  /** The selected provider's row is missing from the agent's catalog (excluded or unknown). */
  absent: boolean
  name: string
  onOpenSettings: () => void
}

/** The provider can't be used from here: say why (not signed in, not available, none at all) and
 *  point to the agent's Settings, without promising what that page will do about it. */
function SetupHandoff({ absent, name, onOpenSettings }: SetupHandoffProps) {
  const { t } = useI18n()
  const copy = t.profiles.agentModel
  const reason = !name ? copy.noProviders : absent ? copy.unavailable(name) : copy.needsSetup(name)

  return (
    <div className="mt-2 grid justify-items-start gap-2">
      <p className="text-[length:var(--portal-type-meta-size)] text-muted-foreground">{reason}</p>
      <Button onClick={onOpenSettings} size="sm" variant="textStrong">
        {copy.openSettings}
      </Button>
    </div>
  )
}

/** The agent's Settings → Model main picker, composed from the same pieces: Provider, Model (with
 *  its "Custom model…" row) and Apply, then the reasoning/speed defaults, which save on change.
 *  Provider setup (keys, sign-in) is not offered here: it opens the agent's Settings page. */
export function AgentModelPicker({ onApply, onOpenSettings, owner, pending, saved }: AgentModelPickerProps) {
  const { t } = useI18n()
  const m = t.settings.model
  const draft = useAgentModelDraft(owner, saved)
  const { config, writeAgentDefault } = useAgentDefaults(owner)
  const { providers, selectedModel, selectedProvider } = draft
  const row = findCatalogProvider(providers, selectedProvider)
  const anyUsable = providers.some(providerUsable)
  const needsSetup = selectedProvider ? !providerUsable(row) : !anyUsable

  if (draft.loading) {
    return <ModelSettingsSkeleton subpage="main" />
  }

  if (draft.failed) {
    return (
      <p className="text-[length:var(--portal-type-meta-size)] text-destructive" role="alert">
        {m.loadFailed}
      </p>
    )
  }

  const apply = async () => {
    const epoch = draft.epoch.current
    const route = {
      model: selectedModel,
      provider: selectedProvider,
      ...(row?.api_url ? { base_url: row.api_url } : {})
    }
    const savedRoute = await onApply(route)

    if (savedRoute && draft.epoch.current === epoch) {
      draft.setMainModel(savedRoute)
    }
  }

  return (
    <div data-slot="agent-model-picker">
      <p className="mb-3 text-[length:var(--portal-type-meta-size)] text-muted-foreground">{m.appliesDesc}</p>
      {/* Locked while an Apply is in flight: its receipt re-reads the agent and resets the draft. */}
      <fieldset className="m-0 grid min-w-0 gap-1 border-0 p-0" disabled={pending || draft.settling}>
        <ListRow
          action={
            <Select onValueChange={draft.switchProvider} value={row?.slug ?? selectedProvider}>
              <SelectTrigger aria-label={m.provider} className={cn(FIELD, CONTROL_TEXT)}>
                <SelectValue placeholder={m.provider} />
              </SelectTrigger>
              <SelectContent>
                {mainProviderOptionsFor(providers, selectedProvider).map(provider => (
                  <SelectItem key={provider.slug || 'none'} value={provider.slug || 'none'}>
                    {provider.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
          title={m.provider}
        />
        {!needsSetup && (
          <ListRow
            action={
              <ModelSelect
                aria-label={m.model}
                className={FIELD}
                models={row?.models ?? []}
                onValueChange={draft.setSelectedModel}
                provider={row}
                providerSlug={selectedProvider}
                value={selectedModel}
              />
            }
            title={m.model}
          />
        )}
      </fieldset>
      {needsSetup ? (
        <SetupHandoff
          absent={Boolean(selectedProvider) && !row}
          name={selectedProvider ? (row?.name ?? selectedProvider) : ''}
          onOpenSettings={onOpenSettings}
        />
      ) : (
        <div className="flex justify-end pt-1">
          <Button disabled={!selectedProvider || !selectedModel || pending} onClick={() => void apply()} size="sm">
            {pending && <Loader2 className="size-3.5 animate-spin" />}
            {pending ? m.applying : t.common.apply}
          </Button>
        </div>
      )}
      {config && draft.mainModel && (
        <MainModelDefaults
          config={config}
          mainModel={draft.mainModel}
          onChange={writeAgentDefault}
          providers={providers}
        />
      )}
    </div>
  )
}
