// Reads a saved SSH machine's profile list and install id into the roster caches, over the
// pooled connection when one is live: with a ControlMaster (POSIX) that costs no new login.
import { connectionInstallIds, sshRosterCache } from './connection-caches'
import * as remoteLifecycle from './remote-lifecycle'
import { findLiveSshConnection } from './ssh-connection'
import { detectRemotePlatform } from './windows-remote-lifecycle'

export async function readSshProfileInventory(
  connectionId: string,
  sshConfig: { host: string; port?: number | string; remoteHermesPath?: string; user?: string },
  pool: Iterable<{ registryConnectionId?: string; ssh?: any }>,
  log: (message: string) => void,
  createProbe: () => any
) {
  const readInventory = async (ssh: any) => {
    const platform = await detectRemotePlatform(ssh, sshConfig.remoteHermesPath || '')
    const profiles = await remoteLifecycle.listRemoteHermesProfiles(ssh, platform)

    if (profiles.length > 0) {
      sshRosterCache.set(connectionId, profiles)
    }

    // Backend identity, on the session we already have open: without it an ssh connection has no
    // install id at all, so two addresses for one machine never collapse into one roster row
    // (#88828 wired this for remote/local only, through /api/status).
    connectionInstallIds.set(connectionId, {
      id: await remoteLifecycle.readRemoteInstallId(ssh, platform),
      ts: Date.now()
    })
  }

  // Borrow the pooled connection first and never close it. A master that
  // passes `-O check` can still be wedged, so a failed read falls through to a probe.
  const live = await findLiveSshConnection(pool, connectionId, sshConfig)

  if (live) {
    try {
      await readInventory(live)

      return
    } catch (error: any) {
      log(`[ssh] pooled profile inventory failed for ${connectionId}: ${error?.message || error}`)
    }
  }

  const ssh = createProbe()

  try {
    await ssh.open()
    await readInventory(ssh)
  } catch (error: any) {
    log(`[ssh] profile inventory failed for ${connectionId}: ${error?.message || error}`)
  } finally {
    try {
      await ssh.close()
    } catch {
      void 0
    }
  }
}
