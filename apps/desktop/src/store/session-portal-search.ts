import type { SessionInfo } from '@/types/hermes'

/** Evidence for an explicit Portal open only. Search hits are not Recents, RPC
 * routes, title hints or restoration candidates. Each mounted query owns its
 * entry until the query, its scope or the sidebar goes away. */
interface PortalSearchEvidence {
  rows: SessionInfo[]
  answered?: ReadonlySet<string>
}
const portalSearches = new Set<PortalSearchEvidence>()
let portalSearchRevision = 0

export function beginPortalSearch() {
  const evidence: PortalSearchEvidence = { rows: [] }
  portalSearches.add(evidence)
  portalSearchRevision++
  return {
    publish(rows: SessionInfo[], answered: ReadonlySet<string> | undefined) {
      evidence.rows = rows
      evidence.answered = answered
      portalSearchRevision++
    },
    dispose() {
      if (portalSearches.delete(evidence)) {portalSearchRevision++}
    }
  }
}

export function activePortalSearches() {
  return { revision: portalSearchRevision, active: [...portalSearches] }
}
