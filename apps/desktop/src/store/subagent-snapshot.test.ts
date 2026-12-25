import { afterEach, expect, it } from 'vitest'

import { $subagentsBySession, pruneOmittedSubagents, reconcileSubagentSnapshot, upsertSubagent } from './subagents'

afterEach(() => $subagentsBySession.set({}))

it('keeps a waiting child whose call was heard from while an omitting roster was read', () => {
  const child = (index: number) => ({
    subagent_id: `sa-${index}`,
    delegation_id: 'deleg_call',
    goal: `Task ${index}`,
    task_index: index
  })

  upsertSubagent('owner', child(0), true, 'subagent.spawn_requested')
  upsertSubagent('owner', child(1), true, 'subagent.spawn_requested')
  const before = $subagentsBySession.get().owner
  upsertSubagent('owner', { ...child(0), status: 'running' }, true, 'subagent.start')
  pruneOmittedSubagents('owner', before, [])

  expect($subagentsBySession.get().owner.map(item => item.id)).toEqual(['sa-0', 'sa-1'])
})

it('hydrates last tool activity without claiming it is active and preserves stream history on refresh', () => {
  const child = {
    subagent_id: 'worker',
    goal: 'Actual worker',
    status: 'running',
    started_at: 1001,
    last_tool: 'read_file'
  }

  reconcileSubagentSnapshot('owner', [child])
  const first = $subagentsBySession.get().owner
  expect(first[0].stream).toMatchObject([{ kind: 'tool', text: 'Read File' }])
  expect(first[0].currentTool).toBeUndefined()
  expect(first[0].startedAt).toBe(child.started_at * 1000)
  reconcileSubagentSnapshot('owner', [child])
  expect($subagentsBySession.get().owner).toBe(first)
  upsertSubagent('other', { subagent_id: 'worker', goal: 'Other owner' })
  const other = $subagentsBySession.get().other
  upsertSubagent('owner', { subagent_id: 'worker', text: 'New progress' }, false, 'subagent.progress')
  const stream = $subagentsBySession.get().owner[0].stream
  reconcileSubagentSnapshot('owner', [child])
  expect($subagentsBySession.get().owner[0].stream).toBe(stream)
  reconcileSubagentSnapshot('owner', [])
  expect($subagentsBySession.get().owner).toEqual([])
  expect($subagentsBySession.get().other).toBe(other)
})
