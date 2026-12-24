import type { ToolCallMessagePartProps } from '@assistant-ui/react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { I18nProvider } from '@/i18n'

import { ClarifyToolSettled } from './settled'

afterEach(cleanup)

describe('settled clarify card', () => {
  it('keeps the offered choices when the question timed out unanswered', () => {
    const props = {
      args: { questions: [{ choices: ['Ship today', 'Wait a week'], question: 'When?' }] },
      result: { outcome: 'timed_out', responses: [{ question: 'When?', status: 'unanswered' }] }
    } as unknown as ToolCallMessagePartProps

    render(
      <I18nProvider>
        <ClarifyToolSettled {...props} />
      </I18nProvider>
    )

    expect(screen.getByText('Ship today')).toBeTruthy()
    expect(screen.getByText('Wait a week')).toBeTruthy()
    // That attribute marks the live card, which takes keys away from the composer.
    expect(document.querySelector('[data-clarify-choices]')).toBeNull()
  })

  it('lists the choices the result row says were offered', () => {
    const props = {
      args: { questions: [{ choices: ['Ship today'], question: 'When?\n' }] },
      result: {
        outcome: 'timed_out',
        responses: [{ choices_offered: ['Ship today', 'Wait a week'], question: 'When?', status: 'unanswered' }]
      }
    } as unknown as ToolCallMessagePartProps

    render(
      <I18nProvider>
        <ClarifyToolSettled {...props} />
      </I18nProvider>
    )

    expect(screen.getByText('Wait a week')).toBeTruthy()
  })
})
