import type { ModelOptionProvider } from '@hermes/shared'
import type { ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import type { MoaConfigResponse, MoaModelSlot } from '@/hermes'
import { useI18n } from '@/i18n'
import { Cpu } from '@/lib/icons'
import { findCatalogProvider } from '@/lib/model-options'
import { cn } from '@/lib/utils'

import { PanelEmpty } from '../../overlays/panel'
import { CONTROL_TEXT } from '../constants'
import { ModelSelect, withActive } from '../model-select'
import { ListRow, SectionHeading } from '../primitives'

type MoaPreset = MoaConfigResponse['presets'][string]

interface MoaPresetEditorProps {
  applying: boolean
  currentMoaPreset: MoaPreset | null
  loading: boolean
  moa: MoaConfigResponse | null
  newMoaPresetName: string
  onRefreshModels: () => Promise<void>
  providerOptions: readonly ModelOptionProvider[]
  providers: readonly ModelOptionProvider[]
  refresh: () => Promise<void>
  saveMoa: (next: MoaConfigResponse) => Promise<void>
  selectedMoaPreset: string
  setNewMoaPresetName: (name: string) => void
  setSelectedMoaPreset: (name: string) => void
  slotRow: (slot: MoaModelSlot, title: string, hint: string, model: string) => { description: ReactNode; title: ReactNode }
  subpage?: string
  updateMoaPreset: (update: (preset: MoaPreset) => MoaPreset) => void
  updateMoaSlot: (slot: MoaModelSlot, patch: Partial<MoaModelSlot>) => MoaModelSlot
}

export function MoaPresetEditor({
  applying,
  currentMoaPreset,
  loading,
  moa,
  newMoaPresetName,
  onRefreshModels,
  providerOptions,
  providers,
  refresh,
  saveMoa,
  selectedMoaPreset,
  setNewMoaPresetName,
  setSelectedMoaPreset,
  slotRow,
  subpage,
  updateMoaPreset,
  updateMoaSlot
}: MoaPresetEditorProps) {
  const { t } = useI18n()
  const m = t.settings.model
  if (!moa || !currentMoaPreset) {
    return subpage === 'moa' && !loading ? (
      <PanelEmpty
        action={
          <Button onClick={() => void refresh()} size="sm">
            {t.skills.refresh}
          </Button>
        }
        icon="error"
        title={m.loadFailed}
      />
    ) : null
  }

  // MoA's virtual provider cannot be used as a slot: it would recurse.
  const slotProviderOptions = providerOptions.filter(provider => (provider.slug || '').toLowerCase() !== 'moa')
  return (
    <section>
      {subpage === undefined && <SectionHeading icon={Cpu} title={m.moaTitle} />}
      <p className="mb-2 text-xs text-muted-foreground">{m.moaDescription}</p>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Select onValueChange={setSelectedMoaPreset} value={selectedMoaPreset || moa.default_preset}>
          <SelectTrigger className={cn('min-w-40', CONTROL_TEXT)}>
            <SelectValue placeholder={m.moaPreset} />
          </SelectTrigger>
          <SelectContent>
            {Object.keys(moa.presets).map(name => (
              <SelectItem key={name} value={name}>
                {name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <label className="flex items-center gap-2 rounded-sm border border-border px-2 py-1 text-xs">
          {m.moaEnabled}
          <Switch
            checked={currentMoaPreset.enabled !== false}
            disabled={applying}
            onCheckedChange={checked => updateMoaPreset(prev => ({ ...prev, enabled: checked }))}
            size="xs"
          />
        </label>
        <Button
          disabled={applying}
          onClick={() => {
            const next: MoaConfigResponse = {
              ...moa,
              default_preset: selectedMoaPreset || moa.default_preset
            }
            void saveMoa(next)
          }}
          size="sm"
          variant="text"
        >
          {m.moaSetDefault}
        </Button>
        <Button
          disabled={Object.keys(moa.presets).length <= 1 || applying}
          onClick={() => {
            if (Object.keys(moa.presets).length <= 1) {
              return
            }

            const presets = { ...moa.presets }
            delete presets[selectedMoaPreset]
            const fallback = Object.keys(presets)[0]
            const next: MoaConfigResponse = {
              ...moa,
              presets,
              default_preset: moa.default_preset === selectedMoaPreset ? fallback : moa.default_preset,
              active_preset: moa.active_preset === selectedMoaPreset ? '' : moa.active_preset
            }
            setSelectedMoaPreset(Object.keys(moa.presets).find(name => name !== selectedMoaPreset) || '')
            void saveMoa(next)
          }}
          size="sm"
          variant="ghost"
        >
          {t.common.delete}
        </Button>
        <Input
          className={cn('w-40', CONTROL_TEXT)}
          onChange={event => setNewMoaPresetName(event.target.value)}
          placeholder={m.moaNewPresetPlaceholder}
          value={newMoaPresetName}
        />
        <Button
          disabled={!newMoaPresetName.trim() || !!moa.presets[newMoaPresetName.trim()] || applying}
          onClick={() => {
            const name = newMoaPresetName.trim()

            const next: MoaConfigResponse = {
              ...moa,
              presets: {
                ...moa.presets,
                [name]: { ...currentMoaPreset, reference_models: [...currentMoaPreset.reference_models] }
              }
            }

            setSelectedMoaPreset(name)
            setNewMoaPresetName('')
            void saveMoa(next)
          }}
          size="sm"
          variant="textStrong"
        >
          {m.moaAddPreset}
        </Button>
      </div>
      <div className="mb-2 text-xs text-muted-foreground">
        {m.moaDefault} <span className="font-mono">{moa.default_preset}</span>
      </div>
      <div className="grid gap-1">
        {currentMoaPreset.reference_models.map((slot, index) => {
          const editSlot = (patch: Partial<MoaModelSlot>) =>
            updateMoaPreset(prev => ({
              ...prev,
              reference_models: prev.reference_models.map((item, i) =>
                i === index ? updateMoaSlot(item, patch) : item
              )
            }))
          return (
            <ListRow
              action={
                <Switch
                  aria-label={m.moaReferenceToggle(slot.enabled !== false, index + 1)}
                  checked={slot.enabled !== false}
                  disabled={applying}
                  onCheckedChange={checked => editSlot({ enabled: checked === true })}
                />
              }
              below={
                <MoaSlotFields
                  onEdit={editSlot}
                  onRefreshModels={onRefreshModels}
                  providers={providers}
                  slot={slot}
                  slotProviderOptions={slotProviderOptions}
                >
                  <Button
                    disabled={currentMoaPreset.reference_models.length <= 1 || applying}
                    onClick={() =>
                      updateMoaPreset(prev => ({
                        ...prev,
                        reference_models: prev.reference_models.filter((_, i) => i !== index)
                      }))
                    }
                    size="sm"
                    variant="ghost"
                  >
                    {t.common.remove}
                  </Button>
                </MoaSlotFields>
              }
              className={cn(slot.enabled === false && 'opacity-60')}
              {...slotRow(slot, m.moaReferenceTitle(index + 1), m.moaReferenceHint, slot.model || m.model)}
              key={`${selectedMoaPreset}-${index}`}
            />
          )
        })}
        <Button
          disabled={applying}
          onClick={() =>
            updateMoaPreset(prev => ({
              ...prev,
              reference_models: [...prev.reference_models, { ...prev.aggregator, enabled: true }]
            }))
          }
          size="sm"
          variant="textStrong"
        >
          {m.moaAddReference}
        </Button>
        <ListRow
          below={
            <MoaSlotFields
              onEdit={patch => updateMoaPreset(prev => ({ ...prev, aggregator: updateMoaSlot(prev.aggregator, patch) }))}
              onRefreshModels={onRefreshModels}
              providers={providers}
              slot={currentMoaPreset.aggregator}
              slotProviderOptions={slotProviderOptions}
            />
          }
          {...slotRow(
            currentMoaPreset.aggregator,
            m.moaAggregator,
            m.moaAggregatorBilled,
            currentMoaPreset.aggregator.model
          )}
        />
      </div>
    </section>
  )
}

function MoaSlotFields({
  children,
  onEdit,
  onRefreshModels,
  providers,
  slot,
  slotProviderOptions
}: {
  children?: ReactNode
  onEdit: (patch: Partial<MoaModelSlot>) => void
  onRefreshModels: () => Promise<void>
  providers: readonly ModelOptionProvider[]
  slot: MoaModelSlot
  slotProviderOptions: readonly ModelOptionProvider[]
}) {
  const { t } = useI18n()
  const provider = findCatalogProvider(providers, slot.provider)
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 pt-1">
      <Select onValueChange={value => onEdit({ provider: value })} value={slot.provider}>
        <SelectTrigger className={cn('min-w-32', CONTROL_TEXT)}>
          <SelectValue placeholder={t.settings.model.provider} />
        </SelectTrigger>
        <SelectContent>
          {withActive(
            slotProviderOptions.map(p => p.slug || 'none'),
            slot.provider
          ).map(slug => {
            const option = slotProviderOptions.find(p => (p.slug || 'none') === slug)

            return (
              <SelectItem key={slug} value={slug}>
                {option?.name || slug}
              </SelectItem>
            )
          })}
        </SelectContent>
      </Select>
      <ModelSelect
        className="min-w-48"
        models={provider?.models ?? []}
        onRefresh={onRefreshModels}
        onValueChange={value => onEdit({ model: value })}
        provider={provider}
        providerSlug={slot.provider}
        value={slot.model}
      />
      {children}
    </div>
  )
}
