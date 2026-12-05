import { JsonRpcGatewayError, type ModelOptionsResult } from '@hermes/shared'
import { map } from 'nanostores'

import { slashMutation } from '@/api/canonical-protocol'
import { translateNow } from '@/i18n'
import { askModelSwitchConfirm } from '@/lib/guarded-model-switch'
import { modelOptionsQueryKey } from '@/lib/model-options'
import { queryClient } from '@/lib/query-client'
import { useStoreSelector } from '@/lib/use-session-slice'

import { $focusedStoredSessionId } from './session-focus'
import { isSessionOwnerRoute, type SessionOwnerScope } from './session-request-router'
import { $sessionStates, knownOwnerForSession, storedSessionIdForRuntimeId } from './session-states'

interface ModelContextGuard {
  current_model: string
  threshold: number
  tokens: number
}

interface ModelRoute {
  model: string
  provider: string
}

export interface ContextModelReceipt {
  application_id?: string
  confirm_message?: string
  confirm_required?: boolean
  model?: string
  operation?: string
  provider?: string
  revision?: number
  status?: string
}

export interface ContextModelPreflight {
  current_model: string
  decision: 'accepted'
  target_model: string
  target_provider: string
  threshold: number
}

interface ContextModelSwitch {
  key: string
  sessionId: string
  guard: ModelContextGuard
  currentProvider: string
  target: ModelRoute
}

interface PendingContextModelSwitch {
  plan: ContextModelSwitch
  applicationId?: string
  earlyTerminal: Set<string>
}

const guards = new Map<string, ModelContextGuard>()
const $contextModelSwitches = map<Record<string, PendingContextModelSwitch | undefined>>({})

export function modelContextKey(sessionId: string, owner: SessionOwnerScope = knownOwnerForSession(sessionId)): string {
  return isSessionOwnerRoute(owner)
    ? JSON.stringify([owner.connectionId, owner.targetProfile ?? owner.profile, sessionId])
    : ''
}

function eventModelContextKey(sessionId: string, source: { connectionId?: string; profile?: string }): string {
  if (!source.connectionId || !source.profile) {
    return ''
  }
  const owner = knownOwnerForSession(sessionId)

  return modelContextKey(sessionId, isSessionOwnerRoute(owner) && source.connectionId === owner.connectionId &&
    source.profile === owner.profile ? owner : { connectionId: source.connectionId, profile: source.profile })
}

export function noteModelContextGuard(key: string, payload: unknown): void {
  const guard = (payload as { model_context_guard?: ModelContextGuard | null } | undefined)?.model_context_guard

  if (!key || guard === undefined) {
    return
  }
  if (guard && typeof guard.current_model === 'string' && guard.current_model &&
      Number.isFinite(guard.tokens) && Number.isFinite(guard.threshold)) {
    guards.set(key, guard)
  } else {
    guards.delete(key)
  }
}

export function planContextModelSwitch(sessionId: string, target?: ModelRoute): ContextModelSwitch | undefined {
  if (!guards.size) {
    return
  }
  const key = modelContextKey(sessionId)
  const guard = guards.get(key)
  const state = $sessionStates.get()[sessionId]

  if (target?.model && target.provider && guard && guard.threshold > 0 && guard.tokens >= guard.threshold &&
      state?.model === guard.current_model && target.model !== guard.current_model) {
    return { key, sessionId, guard, currentProvider: state.provider, target }
  }
}

export function planContextModelSlash(sessionId: string, command: string): ContextModelSwitch | undefined {
  if (!guards.size) {
    return
  }
  const directive = slashMutation(command)
  const model = directive?.payload.model
  const provider = directive?.payload.provider
  const owner = knownOwnerForSession(sessionId)

  if (directive?.operation !== 'model' || typeof model !== 'string' || /^(reset|default)$/i.test(model) ||
      !isSessionOwnerRoute(owner) || !guards.has(modelContextKey(sessionId, owner))) {
    return
  }

  const profile = owner.targetProfile ?? owner.profile
  const catalog = queryClient.getQueryData<ModelOptionsResult>(modelOptionsQueryKey(profile, sessionId, owner.connectionId))
  const rows = catalog?.providers ?? []
  const exact = rows.filter(row => (!provider || row.slug === provider) && row.models?.includes(model))
  const prefixed = provider ? [] : rows.filter(row =>
    model.startsWith(`${row.slug}:`) && row.models?.includes(model.slice(row.slug.length + 1)))
  const match = exact.length === 1 && !prefixed.length ? { model, provider: exact[0]!.slug } :
    !exact.length && prefixed.length === 1 ? {
      model: model.slice(prefixed[0]!.slug.length + 1), provider: prefixed[0]!.slug
    } : undefined

  return planContextModelSwitch(sessionId, match)
}

export const isContextModelSwitchPending = (sessionId: string | null | undefined): boolean =>
  Boolean(sessionId && $contextModelSwitches.get()[modelContextKey(sessionId)])

export function usePendingContextModelSwitch(sessionId: string | null | undefined) {
  const key = sessionId ? modelContextKey(sessionId) : ''
  return useStoreSelector($contextModelSwitches, switches => switches[key])
}

function noteContextModelApplication(key: string, update: unknown): void {
  const receipt = update as ContextModelReceipt | undefined
  const pending = $contextModelSwitches.get()[key]
  const id = receipt?.application_id

  if (!pending || receipt?.operation !== 'model' || typeof id !== 'string' || !id ||
      !['applied', 'noop', 'refused', 'confirmation_required', 'superseded'].includes(receipt.status ?? '')) {
    return
  }
  if (pending.applicationId === id) {
    $contextModelSwitches.setKey(key, undefined)
  } else if (!pending.applicationId) {
    // A turn can settle between dispatch and the deferred RPC acknowledgement.
    pending.earlyTerminal.add(id)
  }
}

export function noteContextModelEvent(
  sessionId: string,
  event: { connectionId?: string; profile?: string; type: string },
  payload: { model_context_guard?: unknown; prompt_cache_warm_until?: number | null; session_id?: string } | undefined
): void {
  if (!sessionId) {
    return
  }
  if (event.type === 'session.usage' && payload?.model_context_guard === undefined &&
      payload?.prompt_cache_warm_until === 0) {
    // The owner's cold-cache frame (a committed model switch, a compaction, a reset) names no guard: the
    // context it measured is gone, so the warning must not outlive it. An ordinary tick carries the key.
    guards.delete(eventModelContextKey(sessionId, event))
  } else if (event.type === 'session.info' || event.type === 'session.usage') {
    noteModelContextGuard(eventModelContextKey(sessionId, event), payload)
  } else if (event.type === 'session.updated' && (!payload?.session_id || payload.session_id === sessionId)) {
    noteContextModelApplication(eventModelContextKey(sessionId, event), payload)
  }
}

function confirmsImmediateApplication(receipt: ContextModelReceipt): boolean {
  return receipt.status === 'applied' || receipt.status === 'noop' ||
    (receipt.status === undefined && receipt.operation === 'model' && receipt.revision !== undefined && Boolean(receipt.model))
}

export async function runContextModelSwitch<T extends ContextModelReceipt>(
  plan: ContextModelSwitch,
  request: (preflight: ContextModelPreflight, confirmOtherGuard: boolean) => Promise<T>,
  onApplied: (receipt: T) => void
): Promise<T | undefined> {
  const { currentProvider, guard, key, sessionId, target } = plan
  const focused = $focusedStoredSessionId.get()
  const storedId = storedSessionIdForRuntimeId(sessionId)
  const stale = () => {
    const state = $sessionStates.get()[sessionId]
    return modelContextKey(sessionId) !== key || !state || state.model !== guard.current_model ||
      state.provider !== currentProvider || focused !== $focusedStoredSessionId.get() ||
      storedSessionIdForRuntimeId(sessionId) !== storedId
  }
  if ($contextModelSwitches.get()[key] || !(await askModelSwitchConfirm({
    model: target.model,
    confirmMessage: [
      '!!! LARGE CONTEXT MODEL SWITCH !!!',
      '',
      `This session holds ~${guard.tokens.toLocaleString('en-US')} tokens of context.`,
      `Switching to ${target.model} makes the next reply re-read all of it uncached (providers key ` +
        'prompt caches per model) — a one-time full-price input cost.',
      '',
      `Threshold: model.switch_context_confirm_tokens (currently ${guard.threshold.toLocaleString('en-US')}; 0 disables this check).`,
      'Confirm only if you intend to switch now.'
    ].join('\n')
  })) || $contextModelSwitches.get()[key] || stale()) {
    return
  }

  const pending: PendingContextModelSwitch = { plan, earlyTerminal: new Set() }
  const finish = () => {
    if ($contextModelSwitches.get()[key] === pending) {
      $contextModelSwitches.setKey(key, undefined)
    }
  }
  $contextModelSwitches.setKey(key, pending)
  const preflight = {
    current_model: guard.current_model, target_model: target.model, target_provider: target.provider,
    threshold: guard.threshold, decision: 'accepted' as const
  }
  try {
    let receipt = await request(preflight, false)
    if (receipt.confirm_required) {
      if (!(await askModelSwitchConfirm({ model: target.model, confirmMessage: receipt.confirm_message })) || stale()) {
        finish()
        return
      }
      receipt = await request(preflight, true)
    }
    if (receipt.status === 'deferred') {
      if (!receipt.application_id) {
        throw new Error('The owner did not identify the deferred model application.')
      }
      pending.applicationId = receipt.application_id
      if (pending.earlyTerminal.has(receipt.application_id)) {
        finish()
      }
      return receipt
    }
    if (confirmsImmediateApplication(receipt)) {
      onApplied(receipt)
      finish()
      return receipt
    }
    if (receipt.confirm_required || receipt.status === 'refused') {
      finish()
    }
    throw new Error(receipt.confirm_message || translateNow('desktop.modelSwitchFailed'))
  } catch (error) {
    // A transport failure is not a refusal and may have lost a successful acknowledgement.
    if (error instanceof JsonRpcGatewayError) {
      finish()
    }
    throw error
  }
}
