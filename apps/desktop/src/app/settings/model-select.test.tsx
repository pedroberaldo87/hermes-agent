import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

import { ModelSelect } from './model-select'

const MODELS = ['codex/astra', 'codex/sol-6.2']

beforeEach(() => {
  vi.useFakeTimers()
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  act(() => {
    vi.runOnlyPendingTimers()
  })
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const advance = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms)
  })
const trigger = () => screen.getByRole('combobox', { name: 'Model' })
const search = () => screen.getByRole<HTMLInputElement>('combobox', { name: 'Search models' })
const option = (name: string) => screen.queryByRole('option', { name })
const choose = (key: string) => fireEvent.keyDown(search(), { key })

it('keeps the search text immediate but filters model ids only after 150 ms of inactivity', () => {
  const onValueChange = vi.fn()
  render(
    <ModelSelect
      aria-label="Model"
      models={MODELS}
      onValueChange={onValueChange}
      providerSlug="codex"
      searchable
      value=""
    />
  )
  fireEvent.click(trigger())
  expect(search().matches(':focus')).toBe(true)
  fireEvent.change(search(), { target: { value: 's' } })
  advance(100)
  fireEvent.change(search(), { target: { value: ' SOL ' } })
  expect(search().value).toBe(' SOL ')
  advance(149)
  expect(option(MODELS[0])).toBeTruthy()
  advance(1)
  expect(option(MODELS[0])).toBeNull()
  expect(option(MODELS[1])).toBeTruthy()
  expect(onValueChange).not.toHaveBeenCalled()

  fireEvent.change(search(), { target: { value: '' } })
  expect(option(MODELS[0])).toBeTruthy()
})

it('keeps the same search and focus while the catalog loads, refreshes or fails', () => {
  const onValueChange = vi.fn()
  const onRetry = vi.fn()
  const picker = (catalogStatus: 'loading' | 'refreshing' | 'ready' | 'error', models: readonly string[]) => (
    <ModelSelect
      aria-label="Model"
      catalogStatus={catalogStatus}
      models={models}
      onRetry={onRetry}
      onValueChange={onValueChange}
      providerSlug="codex"
      searchable
      value=""
    />
  )
  const { rerender } = render(picker('loading', []))
  fireEvent.click(trigger())
  expect(screen.getByRole('status').textContent).toMatch(/Loading model catalog/)

  const input = search()
  fireEvent.change(input, { target: { value: 'sol' } })
  rerender(picker('refreshing', [MODELS[0]]))
  advance(150)
  expect(screen.getByRole('status').textContent).toBe('Updating models…')

  rerender(picker('error', [MODELS[0]]))
  expect(screen.getByRole('status').textContent).toBe('Could not load models')
  const retry = screen.getByRole('button', { name: 'Try again' })
  act(() => retry.focus())
  fireEvent.click(retry)
  expect(onRetry).toHaveBeenCalledTimes(1)
  expect(input.matches(':focus')).toBe(true)
  expect(input.value).toBe('sol')

  rerender(picker('ready', MODELS))
  expect(search()).toBe(input)
  expect(input.matches(':focus')).toBe(true)
  expect(input.value).toBe('sol')
  expect(option(MODELS[0])).toBeNull()
  expect(option(MODELS[1])).toBeTruthy()
  expect(onValueChange).not.toHaveBeenCalled()
  choose('Enter')
  expect(onValueChange).toHaveBeenCalledExactlyOnceWith(MODELS[1])
})

it('uses arrows and Enter inside a nested popover and closes only the model menu on Escape', () => {
  const onOpenChange = vi.fn()
  const onValueChange = vi.fn()
  render(
    <Popover>
      <PopoverTrigger>Open settings</PopoverTrigger>
      <PopoverContent aria-label="Agent settings">
        <ModelSelect
          aria-label="Model"
          models={MODELS}
          onOpenChange={onOpenChange}
          onValueChange={onValueChange}
          providerSlug="codex"
          searchable
          value={MODELS[0]}
        />
      </PopoverContent>
    </Popover>
  )
  fireEvent.click(screen.getByRole('button', { name: 'Open settings' }))
  fireEvent.keyDown(trigger(), { key: 'ArrowDown' })
  expect(search().matches(':focus')).toBe(true)
  expect(option(MODELS[0])?.getAttribute('aria-current')).toBe('true')
  choose('ArrowDown')
  choose('Enter')
  expect(onValueChange).toHaveBeenCalledExactlyOnceWith(MODELS[1])
  advance(0)
  expect(trigger().matches(':focus')).toBe(true)

  fireEvent.click(trigger())
  fireEvent.change(search(), { target: { value: 'sol' } })
  choose('Escape')
  advance(150)
  expect(screen.getByRole('dialog', { name: 'Agent settings' })).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: 'Model' })).toBeNull()
  expect(trigger().matches(':focus')).toBe(true)
  fireEvent.click(trigger())
  expect(search().value).toBe('')
  fireEvent.click(screen.getByRole('option', { name: MODELS[0] }))
  expect(onValueChange).toHaveBeenLastCalledWith(MODELS[0])
  expect(onOpenChange.mock.calls).toEqual([[true], [false], [true], [false], [true], [false]])
})

it('clears the query on a provider change and keeps the custom action outside the results', () => {
  const onValueChange = vi.fn()
  const picker = (providerSlug: string, models: readonly string[]) => (
    <ModelSelect
      aria-label="Model"
      models={models}
      onValueChange={onValueChange}
      providerSlug={providerSlug}
      searchable
      value=""
    />
  )
  const { rerender } = render(picker('codex', MODELS))
  fireEvent.click(trigger())
  fireEvent.change(search(), { target: { value: 'sol' } })
  advance(150)
  rerender(picker('anthropic', ['claude/opus']))
  expect(search().value).toBe('')
  expect(option('claude/opus')).toBeTruthy()

  fireEvent.change(search(), { target: { value: 'my-own-id' } })
  // Do not submit a result left over from the previous search during debounce.
  choose('Enter')
  advance(150)
  expect(screen.getByRole('status').textContent).toBe('No models found')
  choose('Enter')
  expect(onValueChange).not.toHaveBeenCalled()
  expect(screen.queryByRole('option', { name: 'Custom model…' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Custom model…' }))
  advance(0)
  const custom = screen.getByRole('textbox', { name: 'Model' })
  expect(custom.matches(':focus')).toBe(true)
  fireEvent.change(custom, { target: { value: 'my-own-id' } })
  expect(onValueChange).toHaveBeenCalledExactlyOnceWith('my-own-id')
  fireEvent.keyDown(custom, { key: 'Escape' })
  expect(trigger().matches(':focus')).toBe(true)
})

it('keeps the legacy Radix picker when search is not requested', () => {
  const onValueChange = vi.fn()
  render(<ModelSelect aria-label="Model" models={MODELS} onValueChange={onValueChange} providerSlug="codex" value="" />)
  fireEvent.click(trigger())
  expect(screen.queryByRole('combobox', { name: 'Search models' })).toBeNull()
  expect(option('Custom model…')).toBeTruthy()
  fireEvent.click(screen.getByRole('option', { name: MODELS[1] }))
  expect(onValueChange).toHaveBeenCalledExactlyOnceWith(MODELS[1])
})
