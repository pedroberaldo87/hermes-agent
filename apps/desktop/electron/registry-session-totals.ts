/** Which backend each side of a unified session list read, for counting each backend once.
 *  Identities are the gateway `install_id` (`hermes_cli/install_identity.py`), never a row tag:
 *  production primary rows carry no `connection_id`, so a row can't say which backend served it. */
export interface RegistryBackendIdentity {
  /** install_id of the backend the primary aggregate read; absent when unknown. */
  primaryBackendId?: null | string
  /** Registry owner of untagged primary rows, if known. */
  primaryConnectionId?: null | string
  /** Profiles whose primary-side rows came from somewhere other than the primary backend
   *  (per-profile remote overrides), so their backend is unknown. */
  unknownPrimaryProfiles?: Iterable<string>
  /** install_id per registry connection id; a connection without one is unknown. */
  backendIds?: ReadonlyMap<string, string>
}

/** Recompute each profile's total once a registry scan is spliced in, counting each backend once.
 *
 *  The fetched prefix can be shorter than the backend's total and can include pins outside the
 *  ordinary cursor, so each registry scope contributes its backend-reported total, not its rows.
 *  Per profile, every contributor (the primary side and each registry scope) is grouped by the
 *  backend it read:
 *  - contributors with the same known install_id are one backend: the larger total counts once;
 *  - distinct known backends are summed, since they are known to differ;
 *  - a contributor whose backend is unknown can't be compared with anything, so it only raises
 *    the profile to its own total (max), never adds to it. An undercount is possible there; a
 *    double count is not.
 *  The result never drops below the rows the merged list visibly holds for that profile.
 *  `primaryRows` are the merged rows BEFORE the registry splice. Returns the change to the
 *  grand total. */
export function applyRegistrySessionTotals(
  fetchedRows: unknown[],
  addedRows: unknown[],
  reportedTotals: Map<string, number>,
  profileTotals: Record<string, number>,
  primaryRows: unknown[] = [],
  identity: RegistryBackendIdentity = {}
): number {
  const connectionOf = (row: unknown) =>
    row && typeof row === 'object' && typeof (row as { connection_id?: unknown }).connection_id === 'string'
      ? (row as { connection_id: string }).connection_id
      : ''

  const profileOf = (row: unknown) => {
    const profile = row && typeof row === 'object' ? (row as { profile?: unknown }).profile : undefined

    return typeof profile === 'string' && profile ? profile : 'default'
  }

  const counts = (rows: unknown[], keyOf: (row: unknown) => string) => {
    const tally = new Map<string, number>()

    for (const row of rows) {
      if (!row || typeof row !== 'object') {
        continue
      }

      const key = keyOf(row)
      tally.set(key, (tally.get(key) || 0) + 1)
    }

    return tally
  }

  const scopeOf = (row: unknown) => `${connectionOf(row)}\0${profileOf(row)}`
  const fetched = counts(fetchedRows, scopeOf)
  const addedPerProfile = counts(addedRows, profileOf)
  const primaryVisible = counts(primaryRows, profileOf)
  // Per-profile totals as the primary/override side left them, before this scan's splice.
  const primaryTotals: Record<string, number> = { ...profileTotals }

  for (const [profile, n] of addedPerProfile) {
    primaryTotals[profile] = (primaryTotals[profile] || 0) - n
  }

  const scopes = new Map<string, Array<{ backend: null | string; total: number }>>()

  for (const key of new Set([...fetched.keys(), ...reportedTotals.keys()])) {
    const connection = key.slice(0, key.indexOf('\0'))
    const profile = key.slice(key.indexOf('\0') + 1)
    // An older aggregate without profile_totals: its fetched rows are all it vouches for.
    const total = reportedTotals.get(key) ?? fetched.get(key) ?? 0
    const list = scopes.get(profile) ?? []
    list.push({ backend: identity.backendIds?.get(connection) || null, total })
    scopes.set(profile, list)
  }

  const unknownPrimary = new Set(identity.unknownPrimaryProfiles ?? [])
  const primaryBackend = identity.primaryBackendId || null
  let contribution = 0

  for (const [profile, list] of scopes) {
    const primaryCount = Math.max(0, primaryTotals[profile] || 0)
    const known = new Map<string, number>()
    let unknownMax = 0

    const add = (backend: null | string, total: number) => {
      if (backend) {
        known.set(backend, Math.max(known.get(backend) || 0, total))
      } else {
        unknownMax = Math.max(unknownMax, total)
      }
    }

    if (primaryCount > 0) {
      add(unknownPrimary.has(profile) ? null : primaryBackend, primaryCount)
    }

    for (const { backend, total } of list) {
      add(backend, total)
    }

    let knownSum = 0

    for (const total of known.values()) {
      knownSum += total
    }

    const visible = (primaryVisible.get(profile) || 0) + (addedPerProfile.get(profile) || 0)
    const union = Math.max(primaryCount, knownSum, unknownMax, visible)
    profileTotals[profile] = union
    contribution += union - primaryCount
  }

  return contribution
}
