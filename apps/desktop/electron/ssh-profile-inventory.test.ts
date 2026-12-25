import assert from 'node:assert/strict'

import { beforeEach, test, vi } from 'vitest'

import { connectionInstallIds, sshRosterCache } from './connection-caches'
import { SSH_ERROR } from './ssh-connection'
import { readSshProfileInventory } from './ssh-profile-inventory'

const INSTALL_ID = 'a'.repeat(32)

function fakeSsh({ wedged = false } = {}) {
  return {
    host: 'box',
    user: 'me',
    port: 22,
    isAlive: async () => true,
    open: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    exec: vi.fn(async (command: string) => {
      if (wedged) {
        throw Object.assign(new Error('wedged master'), { kind: SSH_ERROR.TIMEOUT })
      }

      if (command === 'uname -s; uname -m') {
        return 'Linux\nx86_64\n'
      }

      if (command.startsWith('echo ')) {
        return '/opt/hermes\n'
      }

      return command.includes('ls -1') ? 'work\n' : `${INSTALL_ID}\n`
    })
  }
}

const read = (pooled: ReturnType<typeof fakeSsh>, createProbe: () => ReturnType<typeof fakeSsh>) =>
  readSshProfileInventory(
    'mine',
    { host: 'box', user: 'me' },
    [{ registryConnectionId: 'mine', ssh: pooled }],
    () => {},
    createProbe
  )

beforeEach(() => {
  sshRosterCache.clear()
  connectionInstallIds.clear()
})

test('the inventory runs on the live pooled connection, without a probe, and leaves it open', async () => {
  const pooled = fakeSsh()
  const createProbe = vi.fn(() => fakeSsh())

  await read(pooled, createProbe)

  assert.equal(createProbe.mock.calls.length, 0)
  assert.equal(pooled.open.mock.calls.length, 0)
  assert.equal(pooled.close.mock.calls.length, 0)
  assert.deepEqual(sshRosterCache.get('mine'), ['default', 'work'])
  assert.equal(connectionInstallIds.get('mine')?.id, INSTALL_ID)
})

test('a failed read over the pooled connection falls back to a probe that is closed', async () => {
  const pooled = fakeSsh({ wedged: true })
  const probe = fakeSsh()

  await read(pooled, () => probe)

  assert.equal(probe.open.mock.calls.length, 1)
  assert.equal(probe.close.mock.calls.length, 1)
  assert.equal(pooled.close.mock.calls.length, 0)
  assert.deepEqual(sshRosterCache.get('mine'), ['default', 'work'])
  assert.equal(connectionInstallIds.get('mine')?.id, INSTALL_ID)
})
