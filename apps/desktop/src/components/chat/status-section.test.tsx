import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { StatusSection } from './status-section'

afterEach(cleanup)

it('ignores a row click at the spot that expanded the group until the pointer moves', () => {
  const stop = vi.fn()

  render(
    <StatusSection label="Background">
      <button onClick={stop}>Stop</button>
    </StatusSection>
  )

  const at = { clientX: 296, clientY: 807, detail: 1 }

  fireEvent.click(screen.getByRole('button', { name: 'Background' }), at)
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }), at)
  expect(stop).not.toHaveBeenCalled()

  fireEvent.mouseMove(screen.getByRole('button', { name: 'Stop' }), { clientX: 320, clientY: 807 })
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }), at)
  expect(stop).toHaveBeenCalledTimes(1)
})
