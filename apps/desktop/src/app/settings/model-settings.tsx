import type { ModelOptionProvider, ModelOptionsResult } from '@hermes/shared'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ComponentProps, Dispatch, ReactNode, SetStateAction } from 'react'
import { useLocation, useNavigate } from 'react-router'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import {
  getAuxiliaryModels,
  getGlobalModelInfo,
  getGlobalModelOptions,
  getMoaModels,
  getRecommendedDefaultModel,
  profileScopeKey,
  saveMoaModels,
  setEnvVar,
  setModelAssignment
} from '@/hermes'
import type {
  AuxiliaryModelsResponse,
  AuxiliaryTaskAssignment,
  MoaConfigResponse,
  MoaModelSlot,
  ModelAssignmentRequest,
  ProfileScope,
  StaleAuxAssignment
} from '@/hermes'
import { useI18n } from '@/i18n'
import { isCodeSkewRestartRequired } from '@/lib/code-skew-error'
import { AlertTriangle, ChevronDown, Loader2 } from '@/lib/icons'
import { isSubmitEnter } from '@/lib/ime'
import { catalogProviderMatches, connectableInProviders, findCatalogProvider } from '@/lib/model-options'
import { cn } from '@/lib/utils'
import { notifyError, readableError } from '@/store/notifications'
import { startManualLocalEndpoint, startManualOnboarding, startManualProviderOAuth } from '@/store/onboarding'
import { usePortalShell } from '@/store/shell-variant'
import type { HermesConfigRecord } from '@/types/hermes'

import {
  agentModelCatalogKey,
  invalidateAgentModelCatalog,
  readAgentModelCatalog,
  useAgentModelCatalog,
  useAgentModelMenu
} from '../agent-settings/agent-model-catalog'
import type { AgentRouteOwner } from '../agent-settings/data'
import { useAgentSettingsLayoutCopy } from '../agent-settings/settings-layout-copy'
import { agentSettingsSearch } from '../agent-settings/settings-routes'
import { invalidateHermesConfig } from '../hooks/use-config-record'
import { useOnProfileSwitch } from '../hooks/use-on-profile-switch'
import { useSaveOnLeave } from '../hooks/use-save-on-leave'
import { PageSectionHeader } from '../redesign/page-section'
import { SETTINGS_ROUTE } from '../routes'

import { useAuxTaskRows } from './aux-task-rows'
import { useColdCustomEndpointModels } from './cold-custom-endpoint-models'
import { CONTROL_TEXT } from './constants'
import { MainModelDefaults } from './main-model-defaults'
import { ModelSelect } from './model-select'
import { type ModelSettingsSubpage, MoreModelSettingsSection } from './model-settings-unified'
import type { AuxiliaryModelDraft } from './model-settings/auxiliary-model-section'
import { AuxiliaryModelsSection } from './model-settings/auxiliary-model-section'
import { CatalogLoadError } from './model-settings/catalog-load-error'
import { MoaPresetEditor } from './model-settings/moa-preset-editor'
import { usePanelCatalog } from './model-settings/use-panel-catalog'
import { ListRow, ListRowSkeleton, Pill, RowFootnoteAction, SectionHeadingSkeleton } from './primitives'
import { useSettingsRequestScope } from './profile-scope'
import { SettingsCard, SettingsDisclosure, SettingsGroup } from './settings-card'
import { useSettingsEditsActiveAgent } from './settings-owner-request'
import { dismissStaleAux, readStaleAuxDismissal, staleAuxFingerprint } from './stale-aux-dismissal'
import { useMainModelApply, useSettingsMainModelApply } from './use-main-model-apply'
import { useRefreshModels } from './use-refresh-models'

// Skeleton mirror of the Model settings DOM so the page keeps its shape while
// the provider/model catalog loads, instead of collapsing to a centered
// spinner. Same containers/rhythm as the real render below.
export function ModelSettingsSkeleton({ subpage }: Pick<ModelSettingsProps, 'subpage'> = {}) {
  return (
    <div className="grid gap-6" data-slot="model-settings-skeleton">
      {(subpage === undefined || subpage === 'main') && (
        <section>
          <Skeleton className="mb-3 h-3 w-72 max-w-full" />
          <div className="grid gap-1">
            <ListRowSkeleton />
            <ListRowSkeleton />
          </div>
          <div className="flex justify-end pt-1">
            <Skeleton className="h-8 w-16" />
          </div>
          <div className="mt-6 grid gap-1">
            <Skeleton className="mb-1 h-3 w-16" />
            <ListRowSkeleton />
            <ListRowSkeleton />
          </div>
        </section>
      )}

      {(subpage === undefined || subpage === 'auxiliary' || subpage === 'moa') && (
        <section>
          <SectionHeadingSkeleton />
          <div className="grid gap-1">
            {[0, 1, 2, 3].map(row => (
              <ListRowSkeleton key={row} />
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

// A provider row is "ready" to pick a model from when it reports models. The
// backend now surfaces the full `hermes model` universe (every canonical
// provider), so unconfigured providers come back with `authenticated:false`
// and an empty `models` list — those need a setup step before a model exists.
export function isProviderReady(p?: ModelOptionProvider): boolean {
  return !!p && (p.authenticated !== false || (p.models?.length ?? 0) > 0)
}

// The generic custom endpoint keeps its URL and key in the model config, not in a provider
// account, so its catalog row cannot tell whether a slot on it works.
const GENERIC_CUSTOM_PROVIDER = 'custom'

// "Not connected" states what Providers shows, not whether the slot runs: a row for the slot's
// provider (matched case-insensitively on slug, name or alias), not connected, and of a kind the
// Providers connect flow can set up itself. Anything else is unknown and gets no label. Connection,
// not picker readiness: a provider that lost its credentials still lists its saved model.
function slotNotConnected(rows: readonly ModelOptionProvider[] | null, provider: string): boolean {
  const id = provider.trim().toLowerCase()

  if (!rows || !id || id === GENERIC_CUSTOM_PROVIDER) {
    return false
  }

  const row = rows.find(r => [r.slug, r.name, ...(r.aliases ?? [])].some(v => v?.toLowerCase() === id))

  return !!row && row.authenticated === false && connectableInProviders(row)
}

// The status source: a second, read-only catalog request that also lists the providers that are
// not connected (the page's own request lists connected ones only, so a fresh install's stock
// providers are absent from it). It lives in the `model-options` query family, so connecting a
// provider anywhere (the setup overlay, Providers, a profile switch) re-reads it. No rows while a
// read is in flight or after it failed, so a pending, failed or stale answer never yields a mark.
function useMoaProviderStatus(enabled: boolean, scopeProfile: ProfileScope | undefined) {
  const queryClient = useQueryClient()
  const queryKey = useMemo(() => ['model-options', 'moa-status', profileScopeKey(scopeProfile)], [scopeProfile])

  const query = useQuery({
    enabled,
    queryFn: () => getGlobalModelOptions({ includeUnconfigured: true }, scopeProfile),
    queryKey,
    retry: false,
    // Re-read on every mount, as the page re-reads its own catalog.
    staleTime: 0
  })

  // The page's own re-read points (profile switch, key activation) re-read it too; a read already
  // started by the app-wide invalidation is joined, not restarted.
  const reload = useCallback(
    () => void queryClient.invalidateQueries({ exact: true, queryKey }, { cancelRefetch: false }),
    [queryClient, queryKey]
  )
  const settled = query.isSuccess && !query.isFetching

  return { reload, rows: enabled && settled ? (query.data.providers ?? []) : null }
}

// The status read waits for the page's first load (the condition of its skeleton): beside it, the
// two catalog builds share one backend and the page's own read takes more than twice as long.
const moaStatusReady = (showMoa: boolean, loading: boolean, mainModel: unknown) => showMoa && !(loading && !mainModel)

// Redesign only: a MoA preset names its providers whether or not they are set up (the stock preset
// ships providers a fresh install has no credentials for), so a slot on one is flagged with the way
// to fix it. The saved preset is left as it is. `pendingSave` is the editor's debounced autosave,
// run before leaving so following the link keeps a just-made edit.
function useMoaSlotRows(
  showMoa: boolean,
  scopeProfile: ProfileScope | undefined,
  agentLayout: boolean | undefined,
  pendingSave: { current: (() => void) | null }
) {
  const { t } = useI18n()
  const m = t.settings.model
  const portal = usePortalShell()
  const status = useMoaProviderStatus(portal && showMoa, scopeProfile)
  const navigate = useNavigate()
  const { pathname, search } = useLocation()

  // An agent page opens that agent's own Providers section; app Settings opens Providers.
  const openProviders = () => {
    pendingSave.current?.()

    return agentLayout
      ? navigate({ pathname, search: agentSettingsSearch(search, 'providers') })
      : navigate(`${SETTINGS_ROUTE}?tab=providers`)
  }

  // The title and description of one slot's row.
  const slotRow = (slot: MoaModelSlot, title: string, hint: string, model: string) => {
    const unready = portal && slotNotConnected(status.rows, slot.provider)

    return {
      description: (
        <>
          <span className="font-mono text-[0.68rem]">
            {slot.provider} · {model}
          </span>
          {unready && <RowFootnoteAction onClick={openProviders}>{m.moaOpenProviders}</RowFootnoteAction>}
        </>
      ),
      title: (
        <span className="flex items-baseline gap-2">
          {title}
          <Pill>{hint}</Pill>
          {unready && <Pill tone="warn">{m.moaNotConnected}</Pill>}
        </span>
      )
    }
  }

  return { reloadStatus: status.reload, slotRow }
}

const NO_PROVIDERS: readonly ModelOptionProvider[] = [{ name: '—', slug: '', models: [] }]

// Options for the main provider Select: the full catalog, but a saved provider
// missing from it stays visible (Radix renders a blank trigger when the
// controlled value has no matching item) while remaining out of the real
// inventory used for readiness/setup metadata.
export function mainProviderOptionsFor(providers: readonly ModelOptionProvider[], selectedProvider: string) {
  const options = providers.length ? providers : NO_PROVIDERS

  return selectedProvider && !findCatalogProvider(providers, selectedProvider)
    ? [{ name: selectedProvider, slug: selectedProvider, models: [] as string[] }, ...providers]
    : options
}

// True when the provider row is a configured endpoint the backend may know
// more models for than the normal (non-refresh) options load probed: that
// load probes only the CURRENT custom provider, so a named custom_providers
// entry the user just switched to arrives empty until an explicit refresh.
function mayDiscoverModels(row: ModelOptionProvider | undefined): boolean {
  if (!row || row.authenticated === false || (row.models?.length ?? 0) > 0) {
    return false
  }

  return !!row.api_url || row.source === 'model-config' || row.is_user_defined === true
}

// Switching to a configured endpoint whose models list is empty triggers one
// refresh-scoped options fetch so the row populates without blocking the
// switch (#59063). The normal (non-refresh) load probes only the CURRENT
// custom provider, so a freshly-selected one arrives empty. On failure the
// selection stays empty and the user can still type a custom model id in
// ModelSelect.
function refreshEmptyProviderModels(
  slug: string,
  providers: readonly ModelOptionProvider[],
  scopeProfile: ProfileScope | undefined,
  isCurrentEpoch: () => boolean,
  apply: (providers: ModelOptionProvider[]) => void
): void {
  if (!mayDiscoverModels(providers.find(p => catalogProviderMatches(p, slug)))) {
    return
  }

  getGlobalModelOptions({ refresh: true }, scopeProfile)
    .then(options => {
      if (isCurrentEpoch()) {
        apply(options.providers || [])
      }
    })
    .catch(() => {})
}

// User-driven provider switch for the main picker: a provider's model list is
// per-provider, so switching must not carry the previous provider's model
// over — ModelSelect's withActive() would keep painting it as a selectable
// row, and Apply would pin the new provider to the old provider's model
// (#59063). Programmatic switches (initial load, profile switch,
// activate-key auto-select) set state directly and keep their own model
// restore semantics.
export function switchProviderFor(
  providers: readonly ModelOptionProvider[],
  scopeProfile: ProfileScope | undefined,
  profileEpoch: { current: number },
  setCatalogProviders: (rows: ModelOptionProvider[]) => void,
  setSelectedProvider: Dispatch<SetStateAction<string>>,
  setSelectedModel: Dispatch<SetStateAction<string>>
) {
  return (slug: string) => {
    const epoch = profileEpoch.current

    setSelectedProvider((prev: string) => {
      if (prev === slug) {
        return prev
      }

      setSelectedModel('')

      return slug
    })

    refreshEmptyProviderModels(slug, providers, scopeProfile, () => profileEpoch.current === epoch, setCatalogProviders)
  }
}

// A slot is complete when both halves are chosen. Changing a slot's provider
// intentionally clears its model (see updateMoaSlot), so every provider change
// passes through an incomplete state while the user picks the new model.
export const moaSlotComplete = (slot: MoaModelSlot): boolean => !!(slot.provider.trim() && slot.model.trim())

// True when every slot in every preset is fully specified — the only state
// that is safe to persist. The backend rejects configs with half-filled slots
// (HTTP 422) instead of silently swapping the preset for hardcoded defaults
// (#64156), so the autosave must simply wait for the edit to finish rather
// than trying to "repair" the payload.
export const moaConfigComplete = (config: MoaConfigResponse): boolean =>
  Object.values(config.presets).every(
    preset =>
      preset.reference_models.length > 0 &&
      preset.reference_models.every(moaSlotComplete) &&
      moaSlotComplete(preset.aggregator)
  )

// Persistent mismatch: any aux slot pinned to a provider different from the
// current main, regardless of whether the user just switched. Catches the
// "I pinned aux months ago and forgot, now it bills a dead provider" case.
// A pin on a private/LAN endpoint (per-task base_url, e.g. a home Ollama box)
// never bills a provider, so the backend's `local_endpoint` verdict exempts it.
export function staleAuxAssignments(
  tasks: readonly AuxiliaryTaskAssignment[],
  mainProvider: string
): StaleAuxAssignment[] {
  const main = mainProvider.toLowerCase()

  if (!main) {
    return []
  }

  return (
    tasks
      .filter(entry => {
        const p = (entry.provider ?? '').toLowerCase()

        // 'main' is a backend alias meaning "follow the current main provider"
        // (auxiliary_client._normalize_aux_provider), so it can never be a stale pin.
        return p && p !== 'auto' && p !== 'main' && p !== main && !entry.local_endpoint
      })
      // base_url rides along for the dismissal fingerprint (see
      // stale-aux-dismissal.ts): repointing a pin at a different endpoint changes
      // the billing surface and must re-arm an acknowledged banner.
      .map(entry => ({ base_url: entry.base_url, task: entry.task, provider: entry.provider, model: entry.model }))
  )
}

interface StaleAuxWarningProps {
  applying: boolean
  /** Offered only on the persistent variant — the post-switch notice announces
   *  a change that just happened and must not be silenced. */
  onDismiss?: () => void
  onReset: () => void
  slots: readonly StaleAuxAssignment[]
  taskLabel: (key: string) => string
}

// Shared notice: auxiliary tasks still pinned to a provider that isn't the
// current main. Surfaces the silent credit-burn path (e.g. aux pinned to a
// $0-balance provider after switching main away from it) and offers the
// existing one-click reset rather than auto-clearing legitimate pins.
// Sized to be read at a glance (#66740) with the theme-aware amber text the
// app's warn badges use, so light mode keeps its contrast.
/** The warning a main-model switch leaves behind, spaced under the controls it follows. */
function SwitchStaleAux(props: StaleAuxWarningProps) {
  return props.slots.length > 0 ? (
    <div className="mt-2">
      <StaleAuxWarning {...props} />
    </div>
  ) : null
}

function StaleAuxWarning({ applying, onDismiss, onReset, slots, taskLabel }: StaleAuxWarningProps) {
  const { t } = useI18n()
  const m = t.settings.model

  if (!slots.length) {
    return null
  }

  const provider = slots[0].provider
  const allSameProvider = slots.every(slot => slot.provider === provider)
  const names = slots.map(slot => taskLabel(slot.task)).join(', ')

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-ds-warning/60 bg-ds-warning/15 px-3 py-2.5 text-sm text-ds-warning">
      <AlertTriangle className="size-4 shrink-0" />
      <span className="grow font-medium">
        {m.staleAuxBefore(slots.length, names)}
        <span className="font-mono">{allSameProvider ? provider : m.staleAuxOtherProviders}</span>
        {m.staleAuxAfter}
      </span>
      <Button disabled={applying} onClick={onReset} size="sm" variant="textStrong">
        {m.resetAllToMain}
      </Button>
      {onDismiss && (
        <Button disabled={applying} onClick={onDismiss} size="sm" variant="textStrong">
          {m.staleAuxDismiss}
        </Button>
      )}
    </div>
  )
}

function PersistentStaleAuxWarning({
  coveredBySwitchNotice,
  dismissed,
  mainProvider = '',
  onDismiss,
  scope,
  ...props
}: Omit<StaleAuxWarningProps, 'onDismiss'> & {
  coveredBySwitchNotice: boolean
  dismissed: string | null
  mainProvider?: string
  onDismiss: (fingerprint: string) => void
  scope: ProfileScope | undefined
}) {
  const { slots } = props
  if (coveredBySwitchNotice || !slots.length || dismissed === staleAuxFingerprint(mainProvider, slots)) {
    return null
  }

  return (
    <div className="mb-2.5">
      <StaleAuxWarning
        {...props}
        onDismiss={() => {
          dismissStaleAux(scope, mainProvider, slots)
          onDismiss(staleAuxFingerprint(mainProvider, slots))
        }}
      />
    </div>
  )
}

interface ModelSettingsProps {
  agentLayout?: boolean
  unifiedLayout?: boolean
  mainFooter?: ReactNode
  defaultsExtra?: ReactNode
  advancedChildren?: ReactNode
  advancedOpen?: boolean
  onOpenSubpage?: (page: ModelSettingsSubpage) => void
  /** Visibility only: changing pages must not reset drafts or cancel autosave. */
  subpage?: string
  /** Notified after the main model is applied, so live UI stores can sync. */
  onMainModelChanged?: (provider: string, model: string) => void
  /** Shared settings "Applies to" scope: a concrete profile to edit instead of
   *  the app's active one, or undefined to follow the active profile (default).
   *  Request-shaped on purpose — the API helpers treat `null` as "deliberately
   *  target the primary/default backend", so this prop never carries null. */
  scopeProfile?: string
}

export function ModelSettings(props: ModelSettingsProps) {
  const scope = useSettingsRequestScope(props.scopeProfile)
  const owner =
    props.agentLayout &&
    (props.subpage === undefined || props.subpage === 'main') &&
    typeof scope === 'object' &&
    scope?.connectionId
      ? { connectionId: scope.connectionId, profile: scope.profile }
      : undefined

  return (
    <ModelSettingsPanel {...props} catalogOwner={owner} key={owner && JSON.stringify(agentModelCatalogKey(owner))} />
  )
}

function ModelSettingsPanel({
  onMainModelChanged,
  scopeProfile: requestedProfile,
  subpage,
  agentLayout,
  unifiedLayout,
  mainFooter,
  defaultsExtra,
  advancedChildren,
  advancedOpen,
  onOpenSubpage,
  catalogOwner
}: ModelSettingsProps & { catalogOwner?: AgentRouteOwner }) {
  const scopeProfile = useSettingsRequestScope(requestedProfile)
  const editsActiveAgent = useSettingsEditsActiveAgent(requestedProfile)
  const { t } = useI18n()
  const m = t.settings.model
  const { showAuxiliary, showMain, showMoa } = visibleModelSections(subpage)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [skewRestart, setSkewRestart] = useState(false)
  const [restartingBackend, setRestartingBackend] = useState(false)
  const [mainModel, setMainModel] = useState<{ model: string; provider: string } | null>(null)
  const [catalogProviders, setCatalogProviders] = useState<ModelOptionProvider[]>([])
  const { agentCatalog, catalog, providers, rows } = usePanelCatalog(catalogOwner, catalogProviders)
  const moaPendingSave = useRef<(() => void) | null>(null)
  const moaRead = moaStatusReady(showMoa, loading, mainModel)
  const { reloadStatus: reloadMoaStatus, slotRow: moaSlotRow } = useMoaSlotRows(
    moaRead,
    scopeProfile,
    agentLayout,
    moaPendingSave
  )
  const [selectedProvider, setSelectedProvider] = useState('')
  const [selectedModel, setSelectedModel] = useState('')
  const draftSeeded = useRef(false)
  const draftRevision = useRef(0)
  const usesAgentCatalog = !!catalogOwner
  const [auxiliary, setAuxiliary] = useState<AuxiliaryModelsResponse | null>(null)
  const [moa, setMoa] = useState<MoaConfigResponse | null>(null)
  const [selectedMoaPreset, setSelectedMoaPreset] = useState('')
  const [newMoaPresetName, setNewMoaPresetName] = useState('')
  const [applying, setApplying] = useState(false)
  const mainPanelLocked = !agentLayout && applying
  // Inline API-key entry for picking an unconfigured `api_key` provider in
  // place — mirrors the onboarding ApiKeyForm but scoped to the model picker.
  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [activating, setActivating] = useState(false)

  // Every profile-scoped async here captures this and bails before writing back,
  // so a request in flight when the user switches profiles can't paint profile
  // A's models/providers into profile B (or fire onMainModelChanged for A).
  const profileEpoch = useRef(0)
  const refreshVersion = useRef(0)
  // Counts "Refresh models" answers: a page read that started before one holds an older, shorter list.
  const refreshed = useRef(0)
  const applyRefreshed = useCallback((options: ModelOptionsResult) => {
    refreshed.current += 1
    setCatalogProviders(options.providers || [])
  }, [])
  const refreshModels = useRefreshModels(scopeProfile, applyRefreshed, { epoch: profileEpoch })
  useEffect(
    () => () => {
      profileEpoch.current += 1
    },
    []
  )

  const setCaughtError = useCallback(
    (err: unknown, fallback: string) => {
      const skew = isCodeSkewRestartRequired(err)
      setSkewRestart(skew)
      setError(skew ? m.restartRequired : readableError(err, fallback).message)
    },
    [m.restartRequired]
  )

  const refresh = useCallback(
    async ({ replaceSelection = false }: { replaceSelection?: boolean } = {}) => {
      const epoch = profileEpoch.current
      const version = ++refreshVersion.current
      const listed = refreshed.current
      const isCurrent = () => profileEpoch.current === epoch && refreshVersion.current === version
      setLoading(true)
      setError('')
      setSkewRestart(false)

      try {
        const adoptMain = (route: { model: string; provider: string }) => {
          setMainModel({ model: route.model, provider: route.provider })

          if (usesAgentCatalog) {
            if (replaceSelection || !draftSeeded.current) {
              draftSeeded.current = true
              draftRevision.current += 1
              setSelectedProvider(route.provider)
              setSelectedModel(route.model)
            }
          } else if (replaceSelection) {
            setSelectedProvider(route.provider)
            setSelectedModel(route.model)
          } else {
            setSelectedProvider(prev => prev || route.provider)
            setSelectedModel(prev => prev || route.model)
          }
        }

        // Degrade per call: a hung /api/model/info (its context-length probe
        // hits the configured provider, which can be unreachable) must not
        // block the config-backed sections — auxiliary and MOA are fast
        // config-file reads — behind a single all-or-nothing Promise.all.
        const [modelInfoResult, modelOptionsResult, auxiliaryModelsResult, moaModelsResult] = await Promise.allSettled([
          getGlobalModelInfo(scopeProfile),
          usesAgentCatalog ? Promise.resolve(null) : getGlobalModelOptions(undefined, scopeProfile),
          getAuxiliaryModels(scopeProfile).then(aux => {
            // The saved route is config-backed. Don't wait for the live model-info probe.
            if (usesAgentCatalog && aux?.main && isCurrent()) {
              adoptMain(aux.main)
            }

            return aux
          }),
          getMoaModels(scopeProfile)
        ])

        if (!isCurrent()) {
          return
        }

        const failures: string[] = []

        const settledValue = <T,>(result: PromiseSettledResult<T>): T | null => {
          if (result.status === 'fulfilled') {
            return result.value
          }

          failures.push(result.reason instanceof Error ? result.reason.message : String(result.reason))

          return null
        }

        const modelInfo = settledValue(modelInfoResult)
        const modelOptions = settledValue(modelOptionsResult)
        const auxiliaryModels = settledValue(auxiliaryModelsResult)
        // MOA has always been optional-on-failure; keep it out of the banner.
        const moaModels = moaModelsResult.status === 'fulfilled' ? moaModelsResult.value : null
        // The main assignment also lives in the auxiliary config read, so the
        // page still knows the current model when only the live probe failed.
        const resolvedMain = usesAgentCatalog
          ? auxiliaryModels?.main
            ? null
            : modelInfo
          : (modelInfo ?? auxiliaryModels?.main)

        if (resolvedMain) {
          adoptMain(resolvedMain)
        }

        if (modelOptions && refreshed.current === listed) {
          setCatalogProviders(modelOptions.providers || [])
        }

        setAuxiliary(auxiliaryModels)
        setMoa(moaModels)

        if (moaModels) {
          setSelectedMoaPreset(prev => (prev && moaModels.presets[prev] ? prev : moaModels.default_preset))
        }

        if (failures.length > 0) {
          setCaughtError(new Error(failures.join('; ')), m.loadFailed)
        }

        // The config record loads via its own shared query; a model switch can
        // change it server-side (aux slots), so nudge that cache to refetch.
        void invalidateHermesConfig(scopeProfile)
      } catch (err) {
        if (isCurrent()) {
          setCaughtError(err, m.loadFailed)
        }
      } finally {
        if (isCurrent()) {
          setLoading(false)
        }
      }
    },
    [m.loadFailed, scopeProfile, setCaughtError, usesAgentCatalog]
  )

  useEffect(() => {
    void refresh()
  }, [refresh])

  const auxiliarySettings = useAuxiliaryModelSettings({
    applying,
    auxiliary,
    loading,
    mainModel,
    providers,
    refresh,
    scopeProfile,
    setApplying,
    setCaughtError,
    setError,
    showAuxiliary,
    showMain
  })
  const providerOptions = providers.length ? providers : NO_PROVIDERS

  // User-driven switch: never carries the old provider's model over (#59063).
  const legacySwitchProvider = useMemo(
    () =>
      switchProviderFor(
        providers,
        scopeProfile,
        profileEpoch,
        setCatalogProviders,
        setSelectedProvider,
        setSelectedModel
      ),
    [providers, scopeProfile]
  )

  const { menu, models: selectedProviderModels, needsSetup, selectedProviderRow, setupIsApiKey } = useMainPickerOptions(
    catalogOwner,
    catalog.hasData,
    rows,
    providers,
    selectedProvider
  )
  const switchProvider = (slug: string) => {
    if (!usesAgentCatalog) {
      legacySwitchProvider(slug)
    } else if (slug !== selectedProvider) {
      menu.onOpenChange?.(false)
      draftSeeded.current = true
      draftRevision.current += 1
      setSelectedProvider(slug)
      setSelectedModel('')
    }
  }

  const mainDraft = useMainModelApply({
    applied: mainModel,
    immediate: agentLayout,
    needsSetup,
    scopeProfile,
    selectedModel,
    selectedProvider,
    selectedProviderRow
  })
  const refreshAfterApply = () => {
    if (catalogOwner) {
      void readAgentModelCatalog(catalogOwner, true).catch(() => undefined)
    }

    return refresh()
  }
  const applyMainModel = useSettingsMainModelApply({
    apply: mainDraft.apply,
    applying,
    editsActiveAgent,
    onMainModelChanged,
    profileEpoch,
    refresh: refreshAfterApply,
    scopeProfile,
    setApplying,
    setCaughtError,
    setError,
    setMainModel,
    setSwitchStaleAux: auxiliarySettings.setSwitchStaleAux
  })

  // A profile switch swaps the backend under the mounted panel — reload for the
  // new profile (bumping the epoch first so any in-flight A request is discarded).
  useOnProfileSwitch(() => {
    if (usesAgentCatalog) {
      return
    }

    profileEpoch.current += 1
    // The panel stays mounted across profile switches, so clear the previous
    // profile's draft selection before loading the new profile's source of
    // truth. Ordinary same-profile refreshes still preserve in-progress edits.
    setSelectedProvider('')
    setSelectedModel('')
    setApiKeyDraft('')
    mainDraft.reset()
    void refresh({ replaceSelection: true })
    reloadMoaStatus()
  })

  // Clear any half-typed key when switching provider so it can't leak across.
  useEffect(() => {
    setApiKeyDraft('')
  }, [selectedProvider])

  const currentMoaPreset = useMemo(() => {
    if (!moa) {
      return null
    }

    return moa.presets[selectedMoaPreset] || moa.presets[moa.default_preset] || Object.values(moa.presets)[0] || null
  }, [moa, selectedMoaPreset])

  // Mirror of `moa` so inline edits compute the next state purely (outside the
  // setState updater) and hand it straight to the debounced autosave.
  const moaRef = useRef<MoaConfigResponse | null>(null)

  // eslint-disable-next-line hermes-desktop/no-atom-mirrored-ref -- legitimate non-atom ref write (see eslint rule comment)
  useEffect(() => {
    moaRef.current = moa
  }, [moa])

  const moaSaveTimer = useRef<number | null>(null)

  const mounted = useRef(true)
  useSaveOnLeave(() => moaPendingSave.current?.())

  // eslint-disable-next-line hermes-desktop/no-atom-mirrored-ref -- mount flag, not an atom mirror
  useEffect(() => {
    mounted.current = true

    return () => void (mounted.current = false)
  }, [])

  // Guard against stale save responses overwriting newer state.
  const moaSaveGeneration = useRef(0)

  // Quiet debounced persist for inline MoA edits — mirrors the config page's
  // autosave so slot/aggregator tweaks save themselves, matching the
  // preset-level ops (set default / add / delete) that already persist on
  // click. No `applying` spinner, so selecting stays responsive.
  //
  // While any slot is half-filled (provider picked, model pending) the save is
  // HELD, not sent: the previous complete config stays on disk and the next
  // edit that completes the slot flushes the whole preset. Every edit bumps
  // the generation so an in-flight response from an older save can never
  // repaint over the user's mid-edit state.
  const scheduleMoaSave = useCallback(
    (next: MoaConfigResponse) => {
      if (moaSaveTimer.current) {
        window.clearTimeout(moaSaveTimer.current)
        moaSaveTimer.current = null
      }

      moaPendingSave.current = null
      const generation = moaSaveGeneration.current + 1
      moaSaveGeneration.current = generation

      if (!moaConfigComplete(next)) {
        return
      }

      // Also run directly (once) when the editor is left before the delay ends.
      const save = () => {
        window.clearTimeout(moaSaveTimer.current ?? undefined)
        moaSaveTimer.current = null
        moaPendingSave.current = null
        void saveMoaModels(next, scopeProfile)
          .then(saved => {
            if (moaSaveGeneration.current === generation) {
              setMoa(saved)
            }
          })
          .catch(err => {
            if (moaSaveGeneration.current !== generation) {
              return
            }

            // The inline error is gone with the page: tell the user where they are now.
            if (mounted.current) {
              setCaughtError(err, m.loadFailed)
            } else {
              notifyError(err, t.settings.config.autosaveFailed, { durationMs: 0 })
            }
          })
      }

      moaPendingSave.current = save
      moaSaveTimer.current = window.setTimeout(save, 600)
    },
    [m.loadFailed, scopeProfile, setCaughtError, t.settings.config.autosaveFailed]
  )

  const updateMoaPreset = useCallback(
    (updater: (preset: NonNullable<typeof currentMoaPreset>) => NonNullable<typeof currentMoaPreset>) => {
      const prev = moaRef.current

      if (!prev || !selectedMoaPreset || !prev.presets[selectedMoaPreset]) {
        return
      }

      const next: MoaConfigResponse = {
        ...prev,
        presets: {
          ...prev.presets,
          [selectedMoaPreset]: updater(prev.presets[selectedMoaPreset])
        }
      }

      moaRef.current = next
      setMoa(next)
      scheduleMoaSave(next)
    },
    [scheduleMoaSave, selectedMoaPreset]
  )

  const updateMoaSlot = useCallback((slot: MoaModelSlot, patch: Partial<MoaModelSlot>): MoaModelSlot => {
    const next = { ...slot, ...patch }

    // Picking a new provider invalidates the model choice (models are
    // per-provider). A same-provider update must not wipe the model — Radix
    // filters same-value changes, but programmatic callers may not.
    if (patch.provider && patch.provider !== slot.provider) {
      next.model = ''
    }

    return next
  }, [])

  const saveMoa = useCallback(
    async (next: MoaConfigResponse) => {
      const epoch = profileEpoch.current

      // Explicit preset ops (set default / add / delete) supersede any pending
      // debounced slot autosave — cancel it and invalidate in-flight responses
      // so the two writers can't race each other's state.
      if (moaSaveTimer.current) {
        window.clearTimeout(moaSaveTimer.current)
        moaSaveTimer.current = null
      }

      moaPendingSave.current = null
      moaSaveGeneration.current += 1
      setApplying(true)
      setError('')

      try {
        const saved = await saveMoaModels(next, scopeProfile)

        if (profileEpoch.current !== epoch) {
          return
        }

        setMoa(saved)
      } catch (err) {
        setCaughtError(err, m.loadFailed)
      } finally {
        setApplying(false)
      }
    },
    [m.loadFailed, scopeProfile, setCaughtError]
  )

  // Paste an API key for the selected `api_key` provider, persist it, then
  // refresh so the now-authenticated provider's models populate. Auto-selects
  // the recommended default model so the user can Apply in one more click.
  const activateApiKeyProvider = useCallback(async () => {
    const keyEnv = selectedProviderRow?.key_env
    const slug = selectedProviderRow?.slug

    if (!keyEnv || !slug || !apiKeyDraft.trim()) {
      return
    }

    const epoch = profileEpoch.current
    const revision = draftRevision.current
    const stillEditing = () => profileEpoch.current === epoch && draftRevision.current === revision
    setActivating(true)
    setError('')

    try {
      await setEnvVar(keyEnv, apiKeyDraft.trim(), scopeProfile, { providerSetup: true })

      if (catalogOwner) {
        void invalidateAgentModelCatalog(catalogOwner)
      }

      if (!stillEditing()) {
        return
      }

      setApiKeyDraft('')

      // Pick a sensible default for the freshly-activated provider (mirrors
      // `hermes model` curation). Best-effort — fall through to the refreshed
      // model list if it fails.
      let nextModel = ''

      try {
        const rec = await getRecommendedDefaultModel(slug, scopeProfile)
        nextModel = rec.model || ''
      } catch {
        nextModel = ''
      }

      if (!stillEditing()) {
        return
      }

      const options = await (catalogOwner
        ? readAgentModelCatalog(catalogOwner)
        : getGlobalModelOptions(undefined, scopeProfile))

      if (!stillEditing()) {
        return
      }

      if (!catalogOwner) {
        setCatalogProviders(options.providers || [])
      }
      reloadMoaStatus()
      const refreshedRow = options.providers?.find(p => p.slug === slug)
      const fallbackModel = refreshedRow?.models?.[0] ?? ''
      setSelectedModel(nextModel || fallbackModel)
    } catch (err) {
      if (stillEditing()) {
        setCaughtError(err, m.loadFailed)
      }
    } finally {
      setActivating(false)
    }
  }, [apiKeyDraft, catalogOwner, m.loadFailed, reloadMoaStatus, scopeProfile, selectedProviderRow, setCaughtError])

  // OAuth / external providers can't be activated with a pasted key — hand off
  // to the shared onboarding flow scoped to this provider's real sign-in. The
  // custom / local endpoint is NOT an OAuth provider, so it gets the dedicated
  // local-endpoint form (URL + optional API key) instead of being dead-ended
  // on the OAuth picker (the original "booted back to the first screen" loop).
  const startProviderSetup = () => {
    const rowSlug = selectedProviderRow?.slug.trim() ?? ''
    const slug = rowSlug || selectedProvider.trim()

    if (!slug) {
      return
    }

    const lower = slug.toLowerCase()

    if (lower === 'custom' || lower === 'local' || lower.startsWith('custom:')) {
      startManualLocalEndpoint(null, scopeProfile)
    } else if (rowSlug) {
      startManualProviderOAuth(rowSlug, scopeProfile)
    } else {
      // An absent row has no trustworthy auth metadata. Open the generic
      // provider picker instead of deep-linking an unknown or stale slug.
      startManualOnboarding(undefined, scopeProfile)
    }
  }

  const recycleStaleBackend = useCallback(async () => {
    setRestartingBackend(true)
    setError('')
    setSkewRestart(false)

    try {
      await window.hermesDesktop?.recycleBackend?.(
        typeof scopeProfile === 'object' ? (scopeProfile?.profile ?? undefined) : scopeProfile
      )
      await refresh({ replaceSelection: true })
    } catch (err) {
      setCaughtError(err, m.restartFailed)
    } finally {
      setRestartingBackend(false)
    }
  }, [m.restartFailed, refresh, scopeProfile, setCaughtError])

  // Fallbacks are schema-backed controls in ConfigSettings. Keep this
  // controller alive there without rendering controls from another child page.
  if (!showMain && !showAuxiliary && !showMoa) {
    return null
  }

  if (waitingForInitialModels(agentCatalog, loading, mainModel)) {
    return <ModelSettingsSkeleton subpage={subpage} />
  }

  const errorNotice = (
    <ModelSettingsErrorNotice
      canRestart={skewRestart}
      error={error}
      locked={mainPanelLocked}
      onRestart={recycleStaleBackend}
      restarting={restartingBackend}
    />
  )

  const mainNotices = (
    <>
      {errorNotice}
      <SwitchStaleAux {...auxiliarySettings.switchWarning} />
    </>
  )

  const mainDefaults = renderMainModelDefaults({
    agentLayout,
    config: mainDraft.config,
    defaultsExtra,
    defaultsLabel: m.defaultsLabel,
    disabled: mainPanelLocked,
    mainModel: mainDraft.defaultsModel,
    onChange: mainDraft.onChange,
    providers,
    staged: mainDraft.staged,
    unifiedLayout
  })

  const moreModelSettings = onOpenSubpage ? (
    <MoreModelSettingsSection auxiliary={auxiliary} config={mainDraft.config} moa={moa} onOpenSubpage={onOpenSubpage} />
  ) : null

  return (
    <div className={unifiedLayout ? 'global-settings-overview' : 'model-settings-stack'}>
      {!showMain && errorNotice}
      {showMain && (
        <MainModelSettingsSection
          agentLayout={agentLayout}
          appliedModel={mainModel?.model}
          apply={{ applying, canApply: mainDraft.canApply, onApply: applyMainModel, visible: mainDraft.showApply }}
          catalog={agentCatalog}
          defaults={mainDefaults}
          notices={mainNotices}
          picker={{
            catalogMenu: menu,
            disabled: mainPanelLocked,
            models: selectedProviderModels,
            onModelChange: value => {
              draftSeeded.current = true
              if (usesAgentCatalog) {
                draftRevision.current += 1
              }
              setSelectedModel(value)
            },
            onProviderChange: switchProvider,
            onRefreshModels: refreshModels,
            providers,
            selectedModel,
            selectedProvider,
            selectedProviderRow,
            setup: {
              activating,
              apiKey: apiKeyDraft,
              enabled: needsSetup,
              inline: setupIsApiKey,
              onActivate: activateApiKeyProvider,
              onKeyChange: setApiKeyDraft,
              onStart: startProviderSetup
            }
          }}
          unifiedLayout={unifiedLayout}
        />
      )}
      {mainFooter}
      {(unifiedLayout || agentLayout) && mainDefaults}
      {shouldShowMoreModelSettings(unifiedLayout, agentLayout, advancedOpen) && moreModelSettings}
      <ModelAdvanced enabled={agentLayout} open={advancedOpen} title={t.settings.sections.advanced}>
        {advancedChildren}

        {showAuxiliary && (
          <AuxiliaryModelsSection
            {...auxiliarySettings.section}
            onRefreshModels={refreshModels}
            providerOptions={providerOptions}
            providers={providers}
            showHeading={subpage === undefined}
            warning={<PersistentStaleAuxWarning {...auxiliarySettings.persistentWarning} />}
          />
        )}
        {showMoa && (
          <MoaPresetEditor
            applying={applying}
            currentMoaPreset={currentMoaPreset}
            loading={loading}
            moa={moa}
            newMoaPresetName={newMoaPresetName}
            onRefreshModels={refreshModels}
            providerOptions={providerOptions}
            providers={providers}
            refresh={refresh}
            saveMoa={saveMoa}
            selectedMoaPreset={selectedMoaPreset}
            setNewMoaPresetName={setNewMoaPresetName}
            setSelectedMoaPreset={setSelectedMoaPreset}
            slotRow={moaSlotRow}
            subpage={subpage}
            updateMoaPreset={updateMoaPreset}
            updateMoaSlot={updateMoaSlot}
          />
        )}
      </ModelAdvanced>
    </div>
  )
}

/** Keeps the auxiliary editor and its warnings alive when the section is hidden. */
function useAuxiliaryModelSettings({
  applying,
  auxiliary,
  loading,
  mainModel,
  providers,
  refresh,
  scopeProfile,
  setApplying,
  setCaughtError,
  setError,
  showAuxiliary,
  showMain
}: {
  applying: boolean
  auxiliary: AuxiliaryModelsResponse | null
  loading: boolean
  mainModel: AuxiliaryModelsResponse['main'] | null
  providers: readonly ModelOptionProvider[]
  refresh: () => Promise<void>
  scopeProfile: ProfileScope | undefined
  setApplying: (applying: boolean) => void
  setCaughtError: (err: unknown, fallback: string) => void
  setError: (message: string) => void
  showAuxiliary: boolean
  showMain: boolean
}) {
  const { t } = useI18n()
  const { loadFailed } = t.settings.model
  const [editingAuxTask, setEditingAuxTask] = useState<null | string>(null)
  const [auxDraft, setAuxDraft] = useState<AuxiliaryModelDraft>({
    model: '',
    provider: '',
    reasoningEffort: '__inherit__'
  })
  const auxDraftProviderModels = useMemo(
    () => findCatalogProvider(providers, auxDraft.provider)?.models ?? [],
    [auxDraft.provider, providers]
  )
  const taskRows = useAuxTaskRows(auxiliary?.tasks, { loading, visible: showAuxiliary })

  // Aux slots reported stale by the backend immediately after a main-model
  // switch (provider differs from the new main). Cleared on next switch/reset.
  const [switchStaleAux, setSwitchStaleAux] = useState<StaleAuxAssignment[]>([])
  const persistentStaleAux = useMemo(
    () => staleAuxAssignments(auxiliary?.tasks ?? [], mainModel?.provider ?? ''),
    [auxiliary, mainModel]
  )

  // Acknowledgement of the persistent stale-aux banner (#66740): a dismissal
  // is bound to the exact pin configuration it acknowledged, so any slot edit,
  // main switch, or endpoint repoint produces a different fingerprint and
  // re-arms the warning. Seeded lazily at first render (before the data can
  // paint, so an acknowledged banner never flashes); the panel stays mounted
  // across profile switches, so re-read when the scope changes.
  const [dismissedStaleAux, setDismissedStaleAux] = useState<null | string>(() => readStaleAuxDismissal(scopeProfile))

  useEffect(() => {
    setDismissedStaleAux(readStaleAuxDismissal(scopeProfile))
  }, [scopeProfile])

  // An aux assignment for a user-defined provider needs its own endpoint;
  // otherwise the backend falls back to the possibly different main endpoint.
  const endpointForProvider = useCallback(
    (provider: string) => {
      const row = findCatalogProvider(providers, provider)

      return row?.api_url ? { base_url: row.api_url } : {}
    },
    [providers]
  )

  const assignAuxiliary = useCallback(
    async (task: string, route: Omit<ModelAssignmentRequest, 'scope' | 'task'>) => {
      setApplying(true)
      setError('')

      try {
        await setModelAssignment({ ...route, scope: 'auxiliary', task }, scopeProfile)
        await refresh()
      } catch (err) {
        setCaughtError(err, loadFailed)
      } finally {
        setApplying(false)
      }
    },
    [loadFailed, refresh, scopeProfile, setApplying, setCaughtError, setError]
  )

  const applyAuxiliaryDraft = useCallback(
    async (task: string) => {
      if (!auxDraft.provider || !auxDraft.model) {
        return
      }

      setApplying(true)
      setError('')

      try {
        await setModelAssignment(
          {
            model: auxDraft.model,
            provider: auxDraft.provider,
            reasoning_effort: auxDraft.reasoningEffort === '__inherit__' ? null : auxDraft.reasoningEffort,
            scope: 'auxiliary',
            task,
            ...endpointForProvider(auxDraft.provider)
          },
          scopeProfile
        )
        setEditingAuxTask(null)
        await refresh()
      } catch (err) {
        setCaughtError(err, loadFailed)
      } finally {
        setApplying(false)
      }
    },
    [auxDraft, endpointForProvider, loadFailed, refresh, scopeProfile, setApplying, setCaughtError, setError]
  )

  const beginAuxiliaryEdit = useCallback(
    (task: string) => {
      const current = auxiliary?.tasks.find(entry => entry.task === task)

      const initialProvider =
        current?.provider && current.provider !== 'auto' ? current.provider : (mainModel?.provider ?? '')

      const initialModel = current?.model || mainModel?.model || ''
      const initialReasoningEffort =
        current?.reasoning_effort === 'persistent' ? '__inherit__' : (current?.reasoning_effort ?? '__inherit__')
      setAuxDraft({ provider: initialProvider, model: initialModel, reasoningEffort: initialReasoningEffort })
      setEditingAuxTask(task)
    },
    [auxiliary, mainModel]
  )

  const resetAuxiliaryModels = useCallback(async () => {
    if (!mainModel) {
      return
    }

    setApplying(true)
    setError('')

    try {
      await setModelAssignment(
        { model: mainModel.model, provider: mainModel.provider, scope: 'auxiliary', task: '__reset__' },
        scopeProfile
      )
      setSwitchStaleAux([])
      await refresh()
    } catch (err) {
      setCaughtError(err, loadFailed)
    } finally {
      setApplying(false)
    }
  }, [loadFailed, mainModel, refresh, scopeProfile, setApplying, setCaughtError, setError])

  const sharedWarning = { applying, onReset: () => void resetAuxiliaryModels(), taskLabel: taskRows.auxiliaryTaskLabel }
  return {
    setSwitchStaleAux,
    switchWarning: { ...sharedWarning, slots: switchStaleAux },
    persistentWarning: {
      ...sharedWarning,
      coveredBySwitchNotice: showMain && switchStaleAux.length > 0,
      dismissed: dismissedStaleAux,
      mainProvider: mainModel?.provider,
      onDismiss: setDismissedStaleAux,
      scope: scopeProfile,
      slots: persistentStaleAux
    },
    section: {
      applying,
      editor: {
        task: editingAuxTask,
        draft: auxDraft,
        models: auxDraftProviderModels,
        onApply: applyAuxiliaryDraft,
        onCancel: () => setEditingAuxTask(null),
        onChange: setAuxDraft,
        onEdit: beginAuxiliaryEdit
      },
      endpointForProvider,
      mainModel,
      onAssign: assignAuxiliary,
      onReset: sharedWarning.onReset,
      taskRows,
      tasks: auxiliary?.tasks
    }
  }
}

/** Which model sections a subpage shows; no subpage shows them all. */
function visibleModelSections(subpage: ModelSettingsProps['subpage']) {
  const all = subpage === undefined

  return {
    showAuxiliary: all || subpage === 'auxiliary',
    showMain: all || subpage === 'main',
    showMoa: all || subpage === 'moa'
  }
}

function waitingForInitialModels(
  catalog: Pick<ReturnType<typeof useAgentModelCatalog>, 'hasData' | 'error'> | undefined,
  loading: boolean,
  mainModel: AuxiliaryModelsResponse['main'] | null
) {
  return catalog ? !catalog.hasData && !catalog.error : loading && !mainModel
}

/** Catalog-derived picker options; draft edits and their writeback guards stay in the panel. */
function useMainPickerOptions(
  owner: AgentRouteOwner | undefined,
  hasCatalogData: boolean,
  rows: readonly ModelOptionProvider[],
  providers: readonly ModelOptionProvider[],
  selectedProvider: string
) {
  const selectedProviderRow = useMemo(
    () => findCatalogProvider(providers, selectedProvider),
    [providers, selectedProvider]
  )
  const coldEndpoint = useColdCustomEndpointModels(owner, findCatalogProvider(rows, selectedProvider))
  const regularModels = selectedProviderRow?.models ?? []
  const models = coldEndpoint ? [...new Set([...coldEndpoint.models, ...regularModels])] : regularModels

  // A catalog that is still loading cannot say the provider needs credentials.
  const needsSetup =
    !!selectedProvider &&
    (owner
      ? hasCatalogData && (!selectedProviderRow || selectedProviderRow.authenticated === false)
      : !isProviderReady(selectedProviderRow))
  const regularMenu = useAgentModelMenu(owner, needsSetup || coldEndpoint ? undefined : selectedProviderRow?.slug)
  const setupIsApiKey = needsSetup && selectedProviderRow?.auth_type === 'api_key' && !!selectedProviderRow?.key_env

  return { menu: coldEndpoint?.menu ?? regularMenu, models, needsSetup, selectedProviderRow, setupIsApiKey }
}

function ModelSettingsErrorNotice({
  canRestart,
  error,
  locked,
  onRestart,
  restarting
}: {
  canRestart: boolean
  error: string
  locked: boolean
  onRestart: () => Promise<void>
  restarting: boolean
}) {
  const { t } = useI18n()
  const m = t.settings.model
  if (!error) {
    return null
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-destructive">
      <span>{error}</span>
      {canRestart && (
        <Button disabled={restarting || locked} onClick={() => void onRestart()} size="sm" variant="textStrong">
          {restarting && <Loader2 className="size-3.5 animate-spin" />}
          {restarting ? m.restartingBackend : m.restartBackend}
        </Button>
      )}
    </div>
  )
}

function MainModelSettingsSection({
  agentLayout,
  appliedModel,
  apply: { canApply, ...apply },
  catalog,
  defaults,
  notices,
  picker,
  unifiedLayout
}: {
  agentLayout?: boolean
  appliedModel?: string
  apply: Omit<MainModelApplyButtonProps, 'disabled'> & { canApply: boolean }
  catalog?: Pick<ReturnType<typeof useAgentModelCatalog>, 'hasData' | 'error' | 'retry'>
  defaults: ReactNode
  notices: ReactNode
  picker: SettingsMainModelRowsProps
  unifiedLayout?: boolean
}) {
  const { t } = useI18n()
  const m = t.settings.model
  const waitingForCatalog = !!catalog && (!catalog.hasData || picker.setup.activating)
  const applyDisabled = !canApply || apply.applying || waitingForCatalog

  if (unifiedLayout) {
    return (
      <SettingsGroup description={m.appliesDesc} title={t.settings.subpages.modelMain}>
        <SettingsCard data-slot="unified-main-model-card">
          <CatalogLoadError catalog={catalog} />
          <SettingsMainModelRows {...picker} catalogMenu={catalog ? picker.catalogMenu : undefined} unified />
          <MainModelApplyButton {...apply} className="unified-model-apply-row" disabled={applyDisabled} />
        </SettingsCard>
        {notices}
      </SettingsGroup>
    )
  }

  return (
    <section className={agentLayout ? 'agent-settings-main-model' : undefined}>
      {agentLayout && <PageSectionHeader heading="h3" title={t.settings.subpages.modelMain} />}
      <MainModelControls description={m.appliesDesc} enabled={agentLayout} label={appliedModel || m.model} title={m.model}>
        <p className="mb-3 text-xs text-muted-foreground">{m.appliesDesc}</p>
        <CatalogLoadError catalog={catalog} />
        <SettingsMainModelRows {...picker} catalogMenu={catalog ? picker.catalogMenu : undefined} />
        {!agentLayout && defaults}
        {!agentLayout && notices}
        <MainModelApplyButton {...apply} disabled={applyDisabled} />
      </MainModelControls>
      {/* A closed picker popover must not hide a load or apply failure. */}
      {agentLayout && notices}
    </section>
  )
}

function ModelAdvanced({
  children,
  enabled,
  open,
  title
}: {
  children: ReactNode
  enabled?: boolean
  open?: boolean
  title: string
}) {
  const summary = useAgentSettingsLayoutCopy().summaries.model

  return enabled ? (
    <SettingsDisclosure description={summary} open={open} title={title}>
      <div className="grid gap-6">{children}</div>
    </SettingsDisclosure>
  ) : (
    <>{children}</>
  )
}

interface ProviderSetup {
  activating: boolean
  apiKey: string
  enabled: boolean
  inline: boolean
  onActivate: () => Promise<void>
  onKeyChange: (value: string) => void
  onStart: () => void
}

interface SettingsMainModelRowsProps {
  catalogMenu?:
    | ReturnType<typeof useAgentModelMenu>
    | NonNullable<ReturnType<typeof useColdCustomEndpointModels>>['menu']
  disabled: boolean
  models: readonly string[]
  onModelChange: (model: string) => void
  onProviderChange: (provider: string) => void
  onRefreshModels: () => Promise<void>
  providers: readonly ModelOptionProvider[]
  selectedModel: string
  selectedProvider: string
  selectedProviderRow?: ModelOptionProvider
  setup: ProviderSetup
  /** Unified Models page: rows sit directly in the card, with no grid wrapper. */
  unified?: boolean
}

const MAIN_FIELD = 'w-full min-w-0 max-w-full @2xl:w-72 [&_[data-slot=select-value]]:truncate'

function SettingsMainModelRows({
  catalogMenu,
  disabled,
  models,
  onModelChange,
  onProviderChange,
  onRefreshModels,
  providers,
  selectedModel,
  selectedProvider,
  selectedProviderRow,
  setup,
  unified
}: SettingsMainModelRowsProps) {
  const { t } = useI18n()
  const m = t.settings.model

  const rows = (
    <>
      <ListRow
        action={
          <Select
            disabled={disabled}
            onValueChange={onProviderChange}
            value={selectedProviderRow?.slug ?? selectedProvider}
          >
            <SelectTrigger aria-label={m.provider} className={cn(MAIN_FIELD, CONTROL_TEXT)}>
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
      <ListRow
        action={
          setup.enabled ? (
            <MainModelProviderSetup disabled={disabled} provider={selectedProviderRow} setup={setup} />
          ) : (
            <ModelSelect
              aria-label={m.model}
              className={MAIN_FIELD}
              {...catalogMenu}
              disabled={disabled}
              models={models}
              onRefresh={onRefreshModels}
              onValueChange={onModelChange}
              provider={selectedProviderRow}
              providerSlug={selectedProvider}
              searchable={!!catalogMenu}
              value={selectedModel}
            />
          )
        }
        title={m.model}
      />
    </>
  )

  return (
    <>
      {unified ? rows : <div className="grid gap-1">{rows}</div>}
      {setup.enabled && !setup.inline && selectedProviderRow && (
        <p className="mt-2 text-xs text-muted-foreground">
          {selectedProviderRow.auth_type === 'api_key'
            ? `${selectedProviderRow.name} needs an API key — set it up to choose a model.`
            : `${selectedProviderRow.name} signs in through your browser — Hermes runs the flow for you.`}
        </p>
      )}
    </>
  )
}

interface MainModelProviderSetupProps {
  disabled: boolean
  provider?: ModelOptionProvider
  setup: ProviderSetup
}

function MainModelProviderSetup({ disabled, provider, setup }: MainModelProviderSetupProps) {
  const { t } = useI18n()
  const m = t.settings.model

  if (!setup.inline) {
    return (
      <Button disabled={disabled} onClick={setup.onStart} size="sm" variant="textStrong">
        {m.setUpProvider(provider?.name ?? m.setupProviderFallback)}
      </Button>
    )
  }

  return (
    <div className="grid w-full min-w-0 max-w-full @2xl:w-72 justify-items-end gap-2">
      <Input
        aria-label={t.settings.credentials.pasteLabelKey(provider?.name ?? m.setupProviderFallback)}
        autoComplete="off"
        className={cn('min-w-0', CONTROL_TEXT)}
        disabled={disabled}
        onChange={event => setup.onKeyChange(event.target.value)}
        onKeyDown={event => {
          if (isSubmitEnter(event)) {
            void setup.onActivate()
          }
        }}
        placeholder={`Paste ${provider?.key_env ?? 'API key'}`}
        type="password"
        value={setup.apiKey}
      />
      <Button
        disabled={disabled || !setup.apiKey.trim() || setup.activating}
        onClick={() => void setup.onActivate()}
        size="sm"
      >
        {setup.activating && <Loader2 className="size-3.5 animate-spin" />}
        {setup.activating ? 'Activating...' : 'Activate'}
      </Button>
    </div>
  )
}

interface MainModelApplyButtonProps {
  applying: boolean
  className?: string
  disabled: boolean
  onApply: () => Promise<void>
  visible: boolean
}

export function MainModelApplyButton({ applying, className, disabled, onApply, visible }: MainModelApplyButtonProps) {
  const { t } = useI18n()

  return visible ? (
    <div className={className ?? 'flex justify-end pt-1'}>
      <Button disabled={disabled} onClick={() => void onApply()} size="sm">
        {applying && <Loader2 className="size-3.5 animate-spin" />}
        {applying ? t.settings.model.applying : t.common.apply}
      </Button>
    </div>
  ) : null
}

function shouldShowMoreModelSettings(
  unifiedLayout: boolean | undefined,
  agentLayout: boolean | undefined,
  advancedOpen: boolean | undefined
): boolean {
  return Boolean(unifiedLayout || (agentLayout && !advancedOpen))
}

function renderMainModelDefaults({
  agentLayout,
  config,
  defaultsExtra,
  defaultsLabel,
  disabled,
  mainModel,
  onChange,
  providers,
  staged,
  unifiedLayout
}: {
  agentLayout?: boolean
  config: HermesConfigRecord | undefined
  defaultsExtra: ReactNode
  defaultsLabel: string
  disabled: boolean
  mainModel: { model: string; provider: string } | null | undefined
  onChange: ComponentProps<typeof MainModelDefaults>['onChange']
  providers: readonly ModelOptionProvider[]
  staged: ComponentProps<typeof MainModelDefaults>['staged']
  unifiedLayout?: boolean
}): ReactNode {
  if (config && mainModel) {
    return (
      <MainModelDefaults
        agentLayout={agentLayout}
        config={config}
        disabled={disabled}
        extraRows={unifiedLayout || agentLayout ? defaultsExtra : undefined}
        mainModel={mainModel}
        onChange={onChange}
        providers={providers}
        staged={staged}
        unifiedLayout={unifiedLayout}
      />
    )
  }

  if ((unifiedLayout || agentLayout) && defaultsExtra) {
    return (
      <SettingsGroup title={defaultsLabel}>
        <SettingsCard data-slot={unifiedLayout ? 'unified-model-defaults-card' : undefined}>
          {defaultsExtra}
        </SettingsCard>
      </SettingsGroup>
    )
  }

  return null
}

function MainModelControls({
  children,
  enabled,
  label,
  title,
  description
}: {
  children: ReactNode
  enabled?: boolean
  label: string
  title: string
  description: string
}) {
  if (!enabled) {
    return <>{children}</>
  }

  return (
    <SettingsCard>
      <ListRow
        action={
          <Popover>
            <PopoverTrigger asChild>
              <Button aria-label={title} className="max-w-full" size="lg" variant="outline">
                <span className="truncate">{label}</span>
                <ChevronDown />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-[min(28rem,calc(100vw-2rem))] max-h-[80vh] overflow-y-auto">
              {children}
            </PopoverContent>
          </Popover>
        }
        description={description}
        title={title}
      />
    </SettingsCard>
  )
}
