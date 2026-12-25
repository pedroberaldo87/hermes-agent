/**
 * Backend update runs the app lost track of, so "Update everything" can ask before repeating one.
 */

/** Backends whose last run the app lost track of. Outlives the dismissed error view.
 *  A failure the backend itself reported is not recorded: a re-run finishes it. */
export const unconfirmedBackendUpdateScopes = new Set<string>()

/** A run the app lost track of may still have finished, and another one takes the
 *  backend offline again: ask it (uncached) before repeating. */
export async function lostBackendRunIsNowCurrent(
  scopeKey: string,
  recheck: () => Promise<unknown>,
  isKnownCurrent: () => boolean
): Promise<boolean> {
  if (!unconfirmedBackendUpdateScopes.has(scopeKey)) {
    return false
  }

  await recheck()

  return isKnownCurrent()
}
