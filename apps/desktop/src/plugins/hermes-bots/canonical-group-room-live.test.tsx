import { useStore } from '@nanostores/react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { atom } from 'nanostores'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const request = vi.hoisted(() => vi.fn())
vi.mock('@hermes/plugin-sdk', async () => {
  const { pluginSdkMock, createGroupGateway } = await import('./group-test-utils')
  const gateway = createGroupGateway()
  const { en } = await import('@/i18n/en')
  const { CANONICAL_GROUP_LOCALES } = await import('./canonical-group-locales')
  const { ConfirmDialog } = await import('@/components/ui/confirm-dialog')

  return {
    ...(await pluginSdkMock(gateway.host)),
    atom,
    useValue: useStore,
    ConfirmDialog,
    useI18n: () => ({ t: en }),
    usePluginI18n: () => (key: string) =>
      CANONICAL_GROUP_LOCALES.en[key.replace('canonical.', '') as keyof typeof CANONICAL_GROUP_LOCALES.en] ?? key,
    Button: (p: ComponentProps<'button'>) => <button {...p} />,
    Input: (p: ComponentProps<'input'>) => <input {...p} />,
    RowButton: (p: ComponentProps<'button'>) => <button type="button" {...p} />,
    host: { ...gateway.host, requestProfile: request }
  }
})

import { $canonicalRoomLive, canonicalRoomLiveKey } from './canonical-group-details'
import { CANONICAL_GROUP_LOCALES } from './canonical-group-locales'
import { prepareCanonicalGroupSend, readCanonicalGroupSend } from './canonical-group-send'
import { CanonicalGroupWorkspace } from './canonical-group-workspace'
import { roomBox, roomSend, roomType } from './room-composer-test-utils'

const originalDesktop = window.hermesDesktop
beforeEach(() => {
  Object.defineProperty(window, 'hermesDesktop', { configurable: true, writable: true, value: undefined })
})
afterEach(() => {
  cleanup()
  request.mockReset()
  localStorage.clear()
  window.hermesDesktop = originalDesktop
  vi.unstubAllGlobals()
})

const members = [{ member_id: 'ops', profile: 'ops', handle: 'ops', display_name: 'Ops' }]

it('starts a new thread after a refused reply is cancelled', async () => {
  const binding = { connectionId: 'remote', profile: 'team', roomId: 'cancel-refused-reply' }

  const events = [
    {
      seq: 1,
      room_id: binding.roomId,
      event_id: 'm1',
      kind: 'message.member',
      actor: { kind: 'member', id: 'ops' },
      payload: { text: 'Deploy is green.', thread_id: 'thread-ops' }
    }
  ]

  let refuse = true
  request.mockImplementation(async (_route, method, params) => {
    if (method === 'groups.state') {
      return { room: { name: 'Room', members }, driver_status: {} }
    }

    if (method === 'groups.log') {
      return { events }
    }

    if (method === 'groups.send') {
      if (refuse) {
        throw Object.assign(new Error('not admitted'), { data: { admitted: false } })
      }

      return { accepted: true, client_event_id: params.event_id }
    }

    return {}
  })
  render(<CanonicalGroupWorkspace binding={binding} />)
  await waitFor(() => expect(roomBox().disabled).toBe(false))
  fireEvent.click(await screen.findByRole('button', { name: 'Reply to Ops' }))
  await waitFor(() => expect(roomBox().value).toBe('@ops '))
  await roomType('@ops ship it')
  await roomSend()
  await screen.findByText(CANONICAL_GROUP_LOCALES.en.sendRefused)
  await waitFor(() => expect(roomBox().disabled).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: 'Cancel reply' }))
  expect(screen.queryByText(/Replying to Ops/)).toBeNull()
  refuse = false
  await roomSend()
  await waitFor(() => expect(roomBox().value).toBe(''))
  const sends = request.mock.calls.filter(call => call[1] === 'groups.send')
  expect(sends).toHaveLength(2)
  expect(sends[0][2].payload.thread_id).toBe('thread-ops')
  expect(sends[1][2].payload).toMatchObject({ text: '@ops ship it', thread_id: expect.any(String) })
  expect(sends[1][2].payload.thread_id).not.toBe('thread-ops')
  expect(sends[1][2].event_id).not.toBe(sends[0][2].event_id)
})

it('puts the caret in the composer, after the seeded mention, when Reply is pressed', async () => {
  const binding = { connectionId: 'remote', profile: 'team', roomId: 'reply-focus' }

  const events = [
    {
      seq: 1,
      room_id: binding.roomId,
      event_id: 'm1',
      kind: 'message.member',
      actor: { kind: 'member', id: 'ops' },
      payload: { text: 'Deploy is green.', thread_id: 'thread-ops' }
    }
  ]

  request.mockImplementation(async (_route, method) =>
    method === 'groups.state'
      ? { room: { name: 'Room', members }, driver_status: {} }
      : method === 'groups.log'
        ? { events }
        : {}
  )
  render(<CanonicalGroupWorkspace binding={binding} />)
  const input = roomBox()
  await waitFor(() => expect(input.disabled).toBe(false))
  fireEvent.click(await screen.findByRole('button', { name: 'Reply to Ops' }))
  await waitFor(() => expect(window.document.activeElement).toBe(input.editor))
  expect(input.value).toBe('@ops ')
  const caret = window.getSelection()!.getRangeAt(0).cloneRange()
  caret.setStart(input.editor, 0)
  expect(caret.toString()).toBe('@ops ')
})

it('drops a closed room’s Bots-list state, which nothing polls any more', async () => {
  const binding = { connectionId: 'local', profile: 'team', roomId: 'closing' }
  request.mockImplementation(async (_route, method) =>
    method === 'groups.state'
      ? {
          room: { name: 'Room', members },
          driver_status: { working: true, member_activity: [{ member_id: 'ops', status: 'running' }] }
        }
      : method === 'groups.log'
        ? { events: [] }
        : {}
  )
  const view = render(<CanonicalGroupWorkspace binding={binding} />)
  const key = canonicalRoomLiveKey(binding, binding.roomId)
  await waitFor(() => expect($canonicalRoomLive.get()[key]?.working).toBe(true))

  view.unmount()
  expect($canonicalRoomLive.get()[key]).toBeUndefined()
})

it('keeps the thread this window was replying in while it sends another window’s pending intent', async () => {
  const binding = { connectionId: 'remote', profile: 'team', roomId: 'held-reply' }

  const events = [
    {
      seq: 1,
      room_id: 'held-reply',
      event_id: 'm1',
      kind: 'message.member',
      actor: { kind: 'member', id: 'ops' },
      payload: { text: 'Deploy is green.', thread_id: 'thread-ops' }
    }
  ]

  request.mockImplementation(async (_route, method, params) =>
    method === 'groups.state'
      ? { room: { name: 'Room', members }, driver_status: {} }
      : method === 'groups.log'
        ? { events }
        : method === 'groups.send'
          ? { accepted: true, client_event_id: params.event_id }
          : {}
  )
  render(<CanonicalGroupWorkspace binding={binding} />)
  await waitFor(() => expect(roomBox().disabled).toBe(false))
  fireEvent.click(await screen.findByRole('button', { name: 'Reply to Ops' }))
  await waitFor(() => expect(roomBox().value).toBe('@ops '))
  const other = await prepareCanonicalGroupSend(binding, { text: 'from the other window', attachments: [] })
  await roomType('@ops ship it')
  await roomSend()
  await waitFor(async () => expect(await readCanonicalGroupSend(binding)).toBeUndefined())
  await waitFor(() => expect(roomBox().value).toBe('@ops ship it'))
  await screen.findByText(/Replying to Ops/)
  expect(request.mock.calls.filter(call => call[1] === 'groups.send').map(call => call[2])).toEqual([
    { ...other.params, profile: 'team' }
  ])

  await roomSend()
  await waitFor(() => expect(request.mock.calls.filter(c => c[1] === 'groups.send')).toHaveLength(2))
  expect(request.mock.calls.filter(c => c[1] === 'groups.send')[1][2].payload).toMatchObject({
    text: '@ops ship it',
    thread_id: 'thread-ops'
  })
})

it('keeps a refused other-window reply in its thread, handed back together with this window’s words', async () => {
  const binding = { connectionId: 'remote', profile: 'team', roomId: 'refused-reply' }

  const events = [
    {
      seq: 1,
      room_id: binding.roomId,
      event_id: 'm1',
      kind: 'message.member',
      actor: { kind: 'member', id: 'ops' },
      payload: { text: 'Deploy is green.', thread_id: 'thread-ops' }
    }
  ]

  let refuse = true
  request.mockImplementation(async (_route, method, params) => {
    if (method === 'groups.state') {
      return { room: { name: 'Room', members }, driver_status: {} }
    }

    if (method === 'groups.log') {
      return { events }
    }

    if (method === 'groups.send') {
      if (refuse) {
        throw Object.assign(new Error('not admitted'), { data: { admitted: false } })
      }

      return { accepted: true, client_event_id: params.event_id }
    }

    return {}
  })
  render(<CanonicalGroupWorkspace binding={binding} />)
  await waitFor(() => expect(roomBox().disabled).toBe(false))
  fireEvent.click(await screen.findByRole('button', { name: 'Reply to Ops' }))
  await waitFor(() => expect(roomBox().value).toBe('@ops '))
  await prepareCanonicalGroupSend(binding, { text: 'other reply', attachments: [], thread_id: 'other-thread' })
  await roomType('@ops ship it')
  await roomSend()
  await screen.findByText(CANONICAL_GROUP_LOCALES.en.sendRefused)
  await waitFor(() => expect(roomBox().disabled).toBe(false))
  expect(screen.queryByText(/Replying to Ops/)).toBeNull()
  refuse = false
  await roomType('edited other reply')
  await roomSend()
  await waitFor(() => expect(request.mock.calls.filter(call => call[1] === 'groups.send')).toHaveLength(2))
  const sends = request.mock.calls.filter(call => call[1] === 'groups.send')
  expect(sends[1][2].payload).toMatchObject({ text: 'edited other reply', thread_id: 'other-thread' })
  expect(sends[1][2].event_id).not.toBe(sends[0][2].event_id)
})
