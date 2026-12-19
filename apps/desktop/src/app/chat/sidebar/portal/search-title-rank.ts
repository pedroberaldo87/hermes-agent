import type { SessionInfo } from '@/hermes'
import { normalize } from '@/lib/text'

/** Whether a chat's own title holds the query. A hit found only in its messages or preview does not count. */
export function sessionTitleMatches(row: Pick<SessionInfo, 'title'>, query: string): boolean {
  const needle = normalize(query)

  return needle !== '' && normalize(row.title).includes(needle)
}

/** Items that pass `leads` move ahead of the rest; each group keeps the order it had. */
export function leadingFirst<T>(items: readonly T[], leads: (item: T) => boolean): T[] {
  const lead: T[] = []
  const rest: T[] = []

  for (const item of items) {
    ;(leads(item) ? lead : rest).push(item)
  }

  return [...lead, ...rest]
}

/** A search list with the chats whose title matches first. Unsent drafts stay on top and archived
 *  chats still trail every active match (HADESK-792); inside each group the sort order is kept. */
export function titleMatchesFirst<Row extends SessionInfo>(rows: readonly Row[], query: string): Row[] {
  const hit = (row: Row) => sessionTitleMatches(row, query)

  return [
    ...rows.filter(row => row.provisional),
    ...leadingFirst(rows.filter(row => !row.provisional && !row.archived), hit),
    ...leadingFirst(rows.filter(row => !row.provisional && row.archived), hit)
  ]
}
