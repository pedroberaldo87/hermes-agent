/** Returns a runner that keeps at most `limit` of its tasks in flight; the rest wait in call order. */
export function limitConcurrency(limit: number) {
  let active = 0
  const waiting: (() => void)[] = []

  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= limit) {
      await new Promise<void>(resolve => waiting.push(resolve))
    } else {
      active++
    }

    try {
      return await task()
    } finally {
      const next = waiting.shift()

      if (next) {
        next()
      } else {
        active--
      }
    }
  }
}
