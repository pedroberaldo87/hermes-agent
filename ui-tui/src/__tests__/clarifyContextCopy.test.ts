import { afterEach, expect, it, vi } from 'vitest'

import { createServerRequestHandler } from '../app/createServerRequestHandler.js'
import { openCanonicalClarify } from '../app/gatewayCanonicalEvents.js'
import { $overlayState, resetOverlayState } from '../app/overlayStore.js'
import { resetServerRequestsForTests } from '../app/serverRequestStore.js'
import { patchUiState, resetUiState } from '../app/uiStore.js'

const CONTEXT = 'Found two stale entries: 1. drop the legacy row 2. keep the live one'

afterEach(() => {
  resetOverlayState()
  resetServerRequestsForTests()
  resetUiState()
})

// The gateway puts the explanation in front of the first question for clients that do not render
// `context` (Hermes Mobile); this card shows it above the questions, so the copy is dropped.
it('drops the explanation copy in front of the first question', () => {
  patchUiState({ sid: 's1' })
  const handle = createServerRequestHandler({ ringPromptBell: () => {}, setStatus: () => {} })

  handle({
    fail: vi.fn(),
    id: 'srq-2',
    method: 'clarify',
    params: {
      context: CONTEXT,
      questions: [{ choices: ['Yes', 'No'], qid: 'q0', question: `${CONTEXT}\n\nApply?` }],
      session_id: 's1'
    },
    respond: vi.fn()
  } as never)

  expect($overlayState.get().clarify?.questions[0]?.question).toBe('Apply?')

  openCanonicalClarify(
    {
      payload: {
        choices: ['Yes', 'No'],
        context: CONTEXT,
        execution_generation: 1,
        prompt_id: 'p1',
        question: `${CONTEXT}\n\nApply now?`
      },
      session_id: 's1',
      type: 'clarify.request'
    } as never,
    () => {},
    () => {}
  )

  expect($overlayState.get().clarify?.questions[0]?.question).toBe('Apply now?')
})
