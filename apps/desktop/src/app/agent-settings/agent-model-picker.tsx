import type { ModelOptionProvider } from '@hermes/shared'
import { useStore } from '@nanostores/react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { getGlobalModelInfo } from '@/hermes'
import { useI18n } from '@/i18n'
import { findCatalogProvider } from '@/lib/model-options'
import { cn } from '@/lib/utils'
import { $customModels, withCustomModels } from '@/store/custom-models'

import { useColdCustomEndpointModels } from '../settings/cold-custom-endpoint-models'
import { CONTROL_TEXT } from '../settings/constants'
import { MainModelDefaults } from '../settings/main-model-defaults'
import { ModelSelect } from '../settings/model-select'
import {
  isProviderReady,
  MainModelApplyButton,
  mainProviderOptionsFor,
  ModelSettingsSkeleton
} from '../settings/model-settings'
import { ListRow } from '../settings/primitives'
import { type MainModelApply, type MainModelRoute, useMainModelApply } from '../settings/use-main-model-apply'

import { agentModelCatalogKey, useAgentModelCatalog, useAgentModelMenu } from './agent-model-catalog'
import type { AgentRouteOwner } from './data'

/** An agent's default model as the profile list reports it (empty strings when none is saved). */
export interface AgentModel {
  model: string
  provider: string
}

interface AgentModelPickerProps {
  /** Starts the agent's Apply (owned by the pill, so it outlives this picker). */
  onApply: (apply: MainModelApply) => Promise<MainModelRoute | null>
  /** Opens the agent's own Settings → Model page. */
  onOpenSettings: () => void
  owner: AgentRouteOwner
  /** An Apply for this agent is in flight (maybe started before the picker last closed). */
  pending: boolean
  saved: AgentModel
}

const FIELD = 'w-full min-w-0 max-w-full @2xl:w-72 [&_[data-slot=select-value]]:truncate'

/** A first load that takes longer than this stops showing a skeleton and offers a retry instead.
 *  The read keeps going: a late answer still opens the picker. */
export const FIRST_LOAD_BUDGET_MS = 15_000

/** Whether `waiting` has lasted past the budget, restartable by a retry. */
function useLoadDeadline(waiting: boolean) {
  const [round, setRound] = useState(0)
  const [expiredRound, setExpiredRound] = useState<number | null>(null)

  useEffect(() => {
    if (!waiting) {
      return
    }

    const timer = setTimeout(() => setExpiredRound(round), FIRST_LOAD_BUDGET_MS)

    return () => clearTimeout(timer)
  }, [round, waiting])

  return { expired: waiting && expiredRound === round, restart: () => setRound(previous => previous + 1) }
}

/** A provider the picker can apply a model from: Settings' readiness, and a row the backend marks
 *  unauthenticated is never ready here even when it still lists the saved model (its key is gone). */
const providerUsable = (row: ModelOptionProvider | undefined) =>
  Boolean(row && row.authenticated !== false && isProviderReady(row))

/** The roster seeds the draft without waiting for the network. Model info can fill a missing
 * saved route, but cannot overwrite a draft the user has already touched. */
function useAgentModelDraft(owner: AgentRouteOwner, saved: AgentModel) {
  const [mainModel, setMainModel] = useState<AgentModel | null>(saved.model ? saved : null)
  const [selectedProvider, setSelectedProvider] = useState(saved.provider)
  const [selectedModel, setSelectedModel] = useState(saved.model)
  // Latched by user edits: the model-info reply fills only a still-untouched draft.
  const touched = useRef(Boolean(saved.model || saved.provider))
  const catalog = useAgentModelCatalog(owner)
  const customModels = useStore($customModels)
  const providers = useMemo(() => withCustomModels(catalog.providers, customModels), [catalog.providers, customModels])
  const { model: savedModel, provider: savedProvider } = saved

  useEffect(() => {
    if (savedModel) {
      setMainModel({ model: savedModel, provider: savedProvider })
    }

    let cancelled = false
    void getGlobalModelInfo(owner)
      .then(info => {
        if (cancelled) {
          return
        }

        setMainModel({ model: info.model, provider: info.provider })
        // The reply fills a still-empty, untouched route; an edited draft wins over it.
        if (!touched.current) {
          setSelectedProvider(prev => prev || info.provider)
          setSelectedModel(prev => prev || info.model)
        }
      })
      .catch(() => undefined)

    return () => void (cancelled = true)
  }, [owner, savedModel, savedProvider])

  return {
    catalog,
    mainModel,
    providers,
    selectedModel,
    selectedProvider,
    setMainModel,
    setSelectedModel: (value: string) => {
      touched.current = true
      setSelectedModel(value)
    },
    switchProvider: (slug: string) => {
      if (slug !== selectedProvider) {
        touched.current = true
        setSelectedProvider(slug)
        setSelectedModel('')
      }
    }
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

/** The card's picker stages the route and reasoning/speed defaults together. Provider setup
 * goes through the agent's Settings page, whose credentials editor already owns that flow. */
export function AgentModelPicker(props: AgentModelPickerProps) {
  return <OwnedAgentModelPicker {...props} key={JSON.stringify(agentModelCatalogKey(props.owner))} />
}

interface FirstLoadProps {
  catalog: ReturnType<typeof useAgentModelCatalog>
  /** The config read has an answer (a record, or a failure the picker opens without). */
  configSettled: boolean
  deadline: ReturnType<typeof useLoadDeadline>
  retryConfig: () => void
}

/** What the card shows until the catalog and the config are both in: a skeleton, or a retry once
 *  the read failed or outlasted the budget. */
function FirstLoad({ catalog, configSettled, deadline, retryConfig }: FirstLoadProps) {
  const { t } = useI18n()

  const retry = () => {
    deadline.restart()
    catalog.retry()

    if (!configSettled) {
      retryConfig()
    }
  }

  return catalog.error || deadline.expired ? (
    <div>
      <p className="text-[length:var(--portal-type-meta-size)] text-destructive" role="alert">
        {t.settings.model.loadFailed}
      </p>
      <Button onClick={retry} size="sm" variant="textStrong">
        {t.common.retry}
      </Button>
    </div>
  ) : (
    <ModelSettingsSkeleton subpage="main" />
  )
}

/** The model menu and list for the selected provider; a cold custom endpoint supplies both. */
function useProviderModels(
  owner: AgentRouteOwner,
  catalogProviders: ModelOptionProvider[],
  row: ModelOptionProvider | undefined,
  selectedProvider: string
) {
  const coldEndpoint = useColdCustomEndpointModels(owner, findCatalogProvider(catalogProviders, selectedProvider))
  const regularMenu = useAgentModelMenu(owner, !coldEndpoint && providerUsable(row) ? row?.slug : undefined)
  const rowModels = row?.models ?? []

  return {
    menu: coldEndpoint?.menu ?? regularMenu,
    models: coldEndpoint ? [...new Set([...coldEndpoint.models, ...rowModels])] : rowModels
  }
}

function OwnedAgentModelPicker({ onApply, onOpenSettings, owner, pending, saved }: AgentModelPickerProps) {
  const { t } = useI18n()
  const m = t.settings.model
  const draft = useAgentModelDraft(owner, saved)
  const { providers, selectedModel, selectedProvider } = draft
  const row = findCatalogProvider(providers, selectedProvider)
  const anyUsable = providers.some(providerUsable)
  const needsSetup = selectedProvider ? !providerUsable(row) : !anyUsable
  const locked = pending
  const mainDraft = useMainModelApply({
    applied: draft.mainModel,
    needsSetup,
    scopeProfile: owner,
    selectedModel,
    selectedProvider,
    selectedProviderRow: row
  })

  const { menu, models } = useProviderModels(owner, draft.catalog.providers, row, selectedProvider)

  // Open whole: Provider/Model and the reasoning/speed rows paint together. A config read that
  // failed does not hold the picker; it opens without those rows, as before.
  const configSettled = Boolean(mainDraft.config) || mainDraft.configFailed
  const ready = draft.catalog.hasData && configSettled
  const deadline = useLoadDeadline(!ready)

  if (!ready) {
    return (
      <FirstLoad
        catalog={draft.catalog}
        configSettled={configSettled}
        deadline={deadline}
        retryConfig={mainDraft.retryConfig}
      />
    )
  }

  const apply = async () => {
    const savedRoute = await onApply(mainDraft.apply)

    if (savedRoute) {
      draft.setMainModel(savedRoute)
    }
  }

  return (
    <div data-slot="agent-model-picker">
      <p className="mb-3 text-[length:var(--portal-type-meta-size)] text-muted-foreground">{m.appliesDesc}</p>
      {/* The receipt updates the saved route; the draft stays locked until Apply settles. */}
      <fieldset className="m-0 grid min-w-0 gap-1 border-0 p-0" disabled={locked}>
        <ListRow
          action={
            <Select
              disabled={locked}
              onValueChange={slug => {
                menu.onOpenChange?.(false)
                draft.switchProvider(slug)
              }}
              value={row?.slug ?? selectedProvider}
            >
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
                {...menu}
                aria-label={m.model}
                className={FIELD}
                disabled={locked}
                models={models}
                onValueChange={draft.setSelectedModel}
                provider={row}
                providerSlug={selectedProvider}
                searchable
                value={selectedModel}
              />
            }
            title={m.model}
          />
        )}
        {needsSetup && (
          <SetupHandoff
            absent={Boolean(selectedProvider) && !row}
            name={selectedProvider ? (row?.name ?? selectedProvider) : ''}
            onOpenSettings={onOpenSettings}
          />
        )}
        {mainDraft.config && mainDraft.defaultsModel && (
          <MainModelDefaults
            compact
            config={mainDraft.config}
            disabled={locked}
            mainModel={mainDraft.defaultsModel}
            onChange={mainDraft.onChange}
            providers={providers}
            staged={mainDraft.staged}
          />
        )}
        <MainModelApplyButton
          applying={pending}
          disabled={!mainDraft.canApply || locked}
          onApply={apply}
          visible={mainDraft.showApply}
        />
      </fieldset>
    </div>
  )
}
