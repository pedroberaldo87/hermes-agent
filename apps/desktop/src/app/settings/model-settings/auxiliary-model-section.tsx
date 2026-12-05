import type { ModelOptionProvider } from '@hermes/shared'
import { REASONING_EFFORT_VALUES } from '@hermes/shared'
import type { Dispatch, ReactNode, SetStateAction } from 'react'

import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { AuxiliaryTaskAssignment, ModelAssignmentRequest } from '@/hermes'
import { useI18n } from '@/i18n'
import { Cpu } from '@/lib/icons'
import { findCatalogProvider } from '@/lib/model-options'
import { offeredEfforts } from '@/lib/reasoning-effort'
import { cn } from '@/lib/utils'
import { usePortalShell } from '@/store/shell-variant'

import { AUX_FOLLOW_BASE, AuxFollowBaseButton, auxMainRoute, AuxTaskRouteSummary } from '../aux-task-rows'
import type { useAuxTaskRows } from '../aux-task-rows'
import { CONTROL_TEXT } from '../constants'
import { ModelSelect } from '../model-select'
import { ListRow, Pill, SectionHeading } from '../primitives'
import { SettingsCard, SettingsGroup } from '../settings-card'
import type { MainModelRoute } from '../use-main-model-apply'

export interface AuxiliaryModelDraft {
  model: string
  provider: string
  reasoningEffort: string
}

interface AuxiliaryModelsSectionProps {
  applying: boolean
  mainModel: MainModelRoute | null
  onRefreshModels: () => Promise<void>
  onAssign: (task: string, route: Omit<ModelAssignmentRequest, 'scope' | 'task'>) => Promise<void>
  onReset: () => void
  endpointForProvider: (provider: string) => Pick<ModelAssignmentRequest, 'base_url'>
  providers: readonly ModelOptionProvider[]
  providerOptions: readonly ModelOptionProvider[]
  showHeading: boolean
  tasks?: readonly AuxiliaryTaskAssignment[]
  taskRows: ReturnType<typeof useAuxTaskRows>
  warning: ReactNode
  editor: {
    task: string | null
    draft: AuxiliaryModelDraft
    models: readonly string[]
    onApply: (task: string) => Promise<void>
    onCancel: () => void
    onChange: Dispatch<SetStateAction<AuxiliaryModelDraft>>
    onEdit: (task: string) => void
  }
}

export function AuxiliaryModelsSection({
  applying,
  mainModel,
  onAssign,
  onRefreshModels,
  onReset,
  endpointForProvider,
  providers,
  providerOptions,
  showHeading,
  tasks,
  taskRows: { auxRows, auxiliaryTaskLabel },
  warning,
  editor
}: AuxiliaryModelsSectionProps) {
  const { t } = useI18n()
  const m = t.settings.model
  const { draft, onChange } = editor
  const portal = usePortalShell()

  return (
    <SettingsGroup
      action={
        portal ? (
          <Button disabled={!mainModel || applying} onClick={onReset} size="sm" variant="secondary">
            {m.resetAllToMain}
          </Button>
        ) : undefined
      }
      description={portal ? m.auxiliaryDesc : undefined}
      title={showHeading ? m.auxiliaryTitle : undefined}
    >
      {!portal && (
        <>
          <div className={cn('mb-2.5 flex items-center', showHeading ? 'justify-between' : 'justify-end')}>
            {showHeading && <SectionHeading icon={Cpu} title={m.auxiliaryTitle} />}
            <Button disabled={!mainModel || applying} onClick={onReset} size="sm" variant="textStrong">
              {m.resetAllToMain}
            </Button>
          </div>
          <p className="mb-2 text-xs text-muted-foreground">{m.auxiliaryDesc}</p>
        </>
      )}
      {warning}
      <SettingsCard classicClassName="grid gap-1">
        {auxRows.map(meta => {
          const copy = m.tasks[meta.key] ?? { label: meta.label ?? meta.key, hint: meta.hint ?? meta.key }
          const current = tasks?.find(entry => entry.task === meta.key)
          const isAuto = !current || !current.provider || current.provider === 'auto'
          const isEditing = editor.task === meta.key

          return (
            <div className="scroll-mt-6 rounded-lg" id={`aux-task-${meta.key}`} key={meta.key}>
              <ListRow
                action={
                  !isEditing && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      {meta.inheritFrom && !isAuto && (
                        <AuxFollowBaseButton
                          baseLabel={auxiliaryTaskLabel(meta.inheritFrom)}
                          disabled={applying}
                          onFollow={() => void onAssign(meta.key, AUX_FOLLOW_BASE)}
                        />
                      )}
                      <Button
                        disabled={!mainModel || applying}
                        onClick={() => mainModel && void onAssign(meta.key, auxMainRoute(mainModel, endpointForProvider))}
                        size="sm"
                        variant={portal ? 'ghost' : 'text'}
                      >
                        {m.setToMain}
                      </Button>
                      <Button
                        disabled={!providers.length || applying}
                        onClick={() => editor.onEdit(meta.key)}
                        size="sm"
                        variant={portal ? 'secondary' : 'textStrong'}
                      >
                        {m.change}
                      </Button>
                    </div>
                  )
                }
                below={
                  isEditing && (
                    <div className="mt-2 grid gap-2 pt-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Select
                          onValueChange={value => onChange(prev => ({ ...prev, provider: value, model: '' }))}
                          value={findCatalogProvider(providers, draft.provider)?.slug ?? draft.provider}
                        >
                          <SelectTrigger aria-label={`${copy.label} provider`} className={cn('min-w-32', CONTROL_TEXT)}>
                            <SelectValue placeholder={m.provider} />
                          </SelectTrigger>
                          <SelectContent>
                            {providerOptions.map(provider => (
                              <SelectItem key={provider.slug || 'none'} value={provider.slug || 'none'}>
                                {provider.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <ModelSelect
                          aria-label={`${copy.label} model`}
                          className="min-w-48"
                          models={editor.models}
                          onRefresh={onRefreshModels}
                          onValueChange={value => onChange(prev => ({ ...prev, model: value }))}
                          provider={findCatalogProvider(providers, draft.provider)}
                          providerSlug={draft.provider}
                          value={draft.model}
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="text-muted-foreground">{m.reasoning}</span>
                        <Select
                          onValueChange={value => onChange(prev => ({ ...prev, reasoningEffort: value }))}
                          value={draft.reasoningEffort}
                        >
                          <SelectTrigger
                            aria-label={`${copy.label} reasoning effort`}
                            className={cn('min-w-32', CONTROL_TEXT)}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="__inherit__">{m.inheritMainEffort}</SelectItem>
                            {offeredEfforts(REASONING_EFFORT_VALUES, false).map(value => (
                              <SelectItem key={value} value={value}>
                                {value === 'none' ? m.reasoningOff : t.shell.modelOptions[value]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <Button onClick={editor.onCancel} size="sm" variant="ghost">
                          {t.common.cancel}
                        </Button>
                        <Button
                          disabled={!draft.provider || !draft.model || applying}
                          onClick={() => void editor.onApply(meta.key)}
                          size="sm"
                        >
                          {applying ? m.applying : t.common.apply}
                        </Button>
                      </div>
                    </div>
                  )
                }
                description={
                  <AuxTaskRouteSummary
                    current={current}
                    inheritLabel={meta.inheritFrom ? auxiliaryTaskLabel(meta.inheritFrom) : undefined}
                  />
                }
                title={
                  <span className="flex items-baseline gap-2">
                    {copy.label}
                    <Pill>{copy.hint}</Pill>
                  </span>
                }
              />
            </div>
          )
        })}
      </SettingsCard>
    </SettingsGroup>
  )
}
