/**
 * A server-queued message can be made the next turn now. Its row has a Force control: the rows
 * ahead of it are re-admitted behind it with the same words, then the running turn is stopped at
 * the generation it had, so the owner's queue runs the forced message next and never cuts it.
 *
 * Enters only through the composer's queue slot (`renderComposerQueueSlot`) and the authority
 * calls it makes; the control is found by its visible English label.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import type { HermesGateway } from '@/hermes'
import { I18nProvider } from '@/i18n/context'
import { en } from '@/i18n/en'
import { $queuedPromptsBySession, getQueuedPrompts } from '@/store/composer-queue'
import { reconcilePendingSubmissions } from '@/store/pending-submissions'

import { renderComposerQueueSlot } from './queue-slot'

afterEach(() => {
  cleanup()
  $queuedPromptsBySession.set({})
  localStorage.clear()
})

function renderSlot(request: (method: string, params: Record<string, unknown>) => Promise<unknown>) {
  const inputs = {
    activeQueueSessionKey: 'stored',
    beginQueuedEdit: vi.fn(),
    busy: true,
    drainNextQueued: vi.fn(async () => undefined),
    exitQueuedEdit: vi.fn(),
    gateway: { request } as unknown as HermesGateway,
    queueEdit: null,
    queueParked: false,
    queuedPrompts: getQueuedPrompts('stored'),
    sendQueuedNow: vi.fn(),
    sessionId: 'runtime-1',
    steerQueuedNow: vi.fn(),
    t: en
  }

  render(
    <I18nProvider configClient={{ getConfig: async () => ({}), saveConfig: async () => ({ ok: true }) }}>
      {renderComposerQueueSlot(inputs)}
    </I18nProvider>
  )
}

function row(text: string) {
  let node: HTMLElement | null = screen.getByText(text)

  while (node && !node.querySelector(`[aria-label="${en.composer.queueDelete}"]`)) {
    node = node.parentElement
  }

  return within(node as HTMLElement)
}

it('Force on a queued row runs it next: the rows ahead go behind it, then the live turn stops', async () => {
  reconcilePendingSubmissions('stored', [
    { admission_id: 'adm-run', status: 'started', user: 'running', execution_generation: 5 },
    { admission_id: 'adm-1', status: 'queued', user: 'first', controls: ['steer', 'replace'] },
    { admission_id: 'adm-2', status: 'queued', user: 'urgent', controls: ['steer', 'replace'] }
  ])

  const request = vi.fn(async (method: string, params: Record<string, unknown>) =>
    method === 'prompt.receipt' && params.admission_id === 'adm-run'
      ? { admission_id: 'adm-run', status: 'started', execution_generation: 5 }
      : { status: 'queued' }
  )

  renderSlot(request)
  fireEvent.click(await screen.findByRole('button', { name: /queued/i }))

  const force = row('urgent').queryByRole('button', { name: /^Force\b/ })

  expect(force).not.toBeNull()
  fireEvent.click(force as HTMLElement)

  await vi.waitFor(() => expect(request.mock.calls.map(([method]) => method)).toContain('session.interrupt'))

  const methods = request.mock.calls.map(([method]) => method)

  expect(methods.indexOf('prompt.replace_queued')).toBeGreaterThan(-1)
  expect(methods.indexOf('prompt.replace_queued')).toBeLessThan(methods.indexOf('session.interrupt'))
  expect(request.mock.calls.find(([method]) => method === 'prompt.replace_queued')?.[1]).toMatchObject({
    admission_id: 'adm-1',
    text: 'first'
  })
  expect(request.mock.calls.find(([method]) => method === 'session.interrupt')?.[1]).toEqual({
    execution_generation: 5,
    session_id: 'runtime-1'
  })
  expect(methods).not.toContain('prompt.cancel')
})
