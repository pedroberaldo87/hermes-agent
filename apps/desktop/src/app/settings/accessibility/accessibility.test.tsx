// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { $legibility, LEGIBILITY_DEFAULTS } from '@/store/legibility'

import { ComboboxInput } from '../combobox-input'

import { LegibilityRows } from './accessibility-section'
import { parseScaleInput } from './scale-control'

function FontField({ stayOpen }: { stayOpen: boolean }) {
  const [value, setValue] = useState('')

  return (
    <ComboboxInput
      aria-label="Chat font"
      onChange={setValue}
      options={['Atkinson Hyperlegible', 'Lexend', 'Inter']}
      stayOpen={stayOpen}
      value={value}
    />
  )
}

beforeEach(() => {
  // cmdk scrolls the highlighted option into view.
  Element.prototype.scrollIntoView = vi.fn()
  $legibility.set({ ...LEGIBILITY_DEFAULTS })
})

afterEach(() => {
  cleanup()
  $legibility.set({ ...LEGIBILITY_DEFAULTS })
})

describe('parseScaleInput', () => {
  it('takes a whole percentage in range, with or without the % sign', () => {
    expect(parseScaleInput('137', 50, 300)).toBe(137)
    expect(parseScaleInput(' 90% ', 50, 300)).toBe(90)
    expect(parseScaleInput('300', 50, 300)).toBe(300)
  })

  it('refuses anything else', () => {
    for (const raw of ['', '49', '301', '12.5', '1e2', 'abc', '-100']) {
      expect(parseScaleInput(raw, 50, 300)).toBeNull()
    }
  })
})

describe('Font list', () => {
  it('stays open after a pick when asked, the pick marked, and closes as before otherwise', () => {
    const { unmount } = render(<FontField stayOpen />)
    const field = screen.getByRole('combobox', { name: 'Chat font' })

    fireEvent.focus(field)
    fireEvent.click(screen.getByRole('option', { name: 'Lexend' }))
    expect((field as HTMLInputElement).value).toBe('Lexend')
    // The whole list is still there, so the next font is one click away.
    expect(screen.getAllByRole('option')).toHaveLength(3)
    fireEvent.click(screen.getByRole('option', { name: 'Inter' }))
    expect((field as HTMLInputElement).value).toBe('Inter')
    expect(screen.getAllByRole('option')).toHaveLength(3)
    unmount()

    render(<FontField stayOpen={false} />)
    fireEvent.focus(screen.getByRole('combobox', { name: 'Chat font' }))
    fireEvent.click(screen.getByRole('option', { name: 'Lexend' }))
    expect(screen.queryByRole('option')).toBeNull()
  })
})

describe('Reading options', () => {
  it('keeps the list open after a pick, the pick marked, so the next one is one click away', () => {
    render(<LegibilityRows />)

    fireEvent.click(screen.getByRole('button', { name: 'Line spacing: Default' }))
    fireEvent.click(screen.getByRole('option', { name: 'Relaxed' }))
    expect($legibility.get().lineSpacing).toBe('relaxed')

    // Still open: pick another without reopening.
    const loose = screen.getByRole('option', { name: 'Loose' })
    fireEvent.click(loose)
    expect($legibility.get().lineSpacing).toBe('loose')
    expect(screen.getByRole('option', { name: 'Loose' }).getAttribute('aria-selected')).toBe('true')

    // Escape closes it; the trigger names the choice in force.
    fireEvent.keyDown(loose, { key: 'Escape' })
    expect(screen.getByRole('button', { name: 'Line spacing: Loose' })).toBeTruthy()
  })

  it('offers the System choice that follows macOS, and each group resets only its own options', () => {
    render(<LegibilityRows />)

    fireEvent.click(screen.getByRole('button', { name: 'Line spacing: Default' }))
    fireEvent.click(screen.getByRole('option', { name: 'Loose' }))
    fireEvent.keyDown(screen.getByRole('option', { name: 'Loose' }), { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Reduce motion: System' }))
    fireEvent.click(screen.getByRole('option', { name: 'On' }))
    expect($legibility.get().reduceMotion).toBe('on')
    fireEvent.keyDown(screen.getByRole('option', { name: 'On' }), { key: 'Escape' })

    fireEvent.click(screen.getByRole('button', { name: 'Reset accessibility' }))
    expect($legibility.get()).toEqual({ ...LEGIBILITY_DEFAULTS, lineSpacing: 'loose' })

    fireEvent.click(screen.getByRole('button', { name: 'Reset text options' }))
    expect($legibility.get()).toEqual(LEGIBILITY_DEFAULTS)
  })
})
