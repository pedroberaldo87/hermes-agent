// Review round 2 (RT-42): production primary rows are never tagged with a connection_id, so
// overlap must come from the BACKEND each side read (its install_id), not from row tags.
// Unknown identity takes the larger total per profile and never the sum.
export const rt42Host = (all: Array<{ id: string; profile: string; started_at: number }>) => {
  const profileTotals: Record<string, number> = {}

  for (const row of all) {
    profileTotals[row.profile] = (profileTotals[row.profile] || 0) + 1
  }

  return async (_descriptor: unknown, path: string) => {
    const params = new URL(path, 'http://x').searchParams
    const start = Number(params.get('offset'))
    const limit = Number(params.get('limit'))

    return { sessions: all.slice(start, start + limit).map(row => ({ ...row })), total: all.length, profile_totals: profileTotals }
  }
}

export const rt42Rows = Array.from({ length: 650 }, (_, i) => ({ id: `s${i}`, profile: 'default', started_at: 650 - i }))

export const rt42Source = (connectionId: string, backendId?: string) => ({
  connectionId,
  kind: 'remote',
  backends: [{ descriptor: 'r', profileLabel: null }],
  ...(backendId ? { backendId } : {})
})
