import { describe, expect, it } from 'vitest'

import { limitConcurrency } from './limit-concurrency'

describe('limitConcurrency', () => {
  it('holds back tasks over the limit and frees a slot when one fails', async () => {
    const run = limitConcurrency(2)
    const started: number[] = []
    const release: ((error?: Error) => void)[] = []

    const all = [0, 1, 2].map(index =>
      run(() => {
        started.push(index)

        return new Promise<void>((resolve, reject) => {
          release[index] = error => (error ? reject(error) : resolve())
        })
      }).catch(() => undefined)
    )

    await Promise.resolve()
    expect(started).toEqual([0, 1])

    release[0]!(new Error('boom'))
    await all[0]
    expect(started).toEqual([0, 1, 2])

    release[1]!()
    release[2]!()
    await Promise.all(all)
  })
})
