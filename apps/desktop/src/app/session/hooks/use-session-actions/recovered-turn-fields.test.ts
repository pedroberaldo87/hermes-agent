import { expect, it } from 'vitest'

import { recoveredTurnFields } from './resume-barrier-reread'

it('takes a running turn start from the owner over a journaled one', () => {
  const fields = recoveredTurnFields(
    { applied: true, streamId: 'a1', turnStartedAt: 1_000 } as never,
    { session_id: 'rt', turn_started_at: 5_000 },
    true,
    {},
    new Map()
  )

  expect(fields.turnStartedAt).toBe(5_000_000)
})
