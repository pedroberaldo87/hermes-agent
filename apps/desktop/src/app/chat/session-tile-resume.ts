import { getSession } from '@/hermes'
import { $connectionsRegistry } from '@/store/connection-registry-state'
import { $activeGatewayRoute, $gateway, gatewayRouteState } from '@/store/gateway'
import { $gatewaySocketStates } from '@/store/gateway-socket-states'
import { $connection, $gatewayState } from '@/store/session'
import { SessionOwnerResolutionError } from '@/store/session-owner-resolution'
import type { SessionOwnerRoute } from '@/store/session-request-router'
import { $sessionTiles, type SessionTile } from '@/store/session-states'

export const WRONG_BACKEND_TILE_ERROR =
  'Wrong backend — this session lives on another connection. Reconnect to that backend to open it.'
export const MISSING_TILE_SESSION = 'Session not found on its owner.'

export function tileBackendIdentityChanged(
  ownerConnectionId: string | null | undefined,
  activeConnection: { connectionId?: string | null; mode?: string | null } | null | undefined
): boolean {
  const owner = ownerConnectionId?.trim()
  const active = activeConnection?.connectionId?.trim() || (activeConnection?.mode === 'local' ? 'local' : '')
  return Boolean(owner && active && owner !== active)
}

/** The registry, not the focused window, authorizes a connection-scoped tile. */
export function tileOwnerRouteInvalid(
  ownerConnectionId: string | undefined,
  active: { connectionId?: string | null; mode?: string | null } | null = $connection.get()
): boolean {
  const owner = ownerConnectionId?.trim()
  if (!owner) {return ownerConnectionId !== undefined}

  const registry = $connectionsRegistry.get()
  if (registry) {return !registry.connections.some(connection => connection.id === owner)}

  // Before the registry is known, retain the legacy mismatched-primary fence.
  return tileBackendIdentityChanged(owner, active)
}

export function sessionTileResumeNotFound(message: string): boolean {
  return /session not found|\b404\b/i.test(message)
}

export async function confirmTileSessionOnOwner(storedSessionId: string, owner: SessionOwnerRoute) {
  try {
    // Cached rows are not evidence of presence after an authoritative resume miss.
    await getSession(storedSessionId, { connectionId: owner.connectionId, profile: owner.targetProfile ?? owner.profile })
    return 'found' as const
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return /\b404\b/.test(message) && /session not found/i.test(message) ? 'gone' as const : 'inconclusive' as const
  }
}

function tileBindingKey(tile: SessionTile | undefined) {
  if (!tile) {return undefined}
  const route = tile.ownerRoute
  return JSON.stringify([tile.runtimeId, tile.error, route?.connectionId, route?.profile, route?.targetProfile, tile.ownerProfile])
}

/** Watch the RPC route (the Desktop profile, not its REST alias target).
 * Listen synchronously so a close/open pair cannot be coalesced by React. */
export function watchTileResumeSocket(
  owner: Pick<SessionOwnerRoute, 'connectionId' | 'profile'> | undefined,
  onOpen: (reconnected: boolean) => void
): () => void {
  const read = () => owner
    ? gatewayRouteState(owner.connectionId, owner.profile)
    : { gateway: null, open: $gatewayState.get() === 'open' }
  let previous = read()
  let hasOpened = previous.open
  const resync = () => {
    const socket = read()
    const becameOpen = socket.open && (!previous.open || socket.gateway !== previous.gateway)
    previous = socket
    if (!becameOpen) {return}
    const reconnected = hasOpened
    hasOpened = true
    onOpen(reconnected)
  }
  const subscriptions = owner
    ? [$gatewaySocketStates.listen(resync), $gateway.listen(resync), $activeGatewayRoute.listen(resync)]
    : [$gatewayState.listen(resync)]
  return () => subscriptions.forEach(off => off())
}

/** Capture a tile's binding, not its presentation object (dock/title can change).
 * Listening, rather than only comparing at completion, catches close→reopen and
 * A→B→A changes even when the final values are identical. */
export function captureTileResumeTarget(storedSessionId: string, onInvalidate?: () => void) {
  const currentTile = (tiles: readonly SessionTile[] = $sessionTiles.get()) =>
    tiles.find(tile => tile.storedSessionId === storedSessionId)
  const start = currentTile()
  const key = tileBindingKey(start)
  let current = true
  let offOwnerSocket: (() => void) | undefined
  const invalidate = () => {
    if (current) {
      current = false
      onInvalidate?.()
    }
  }
  const offTile = $sessionTiles.listen(tiles => {
    if (tileBindingKey(currentTile(tiles)) !== key) {invalidate()}
  })
  const offRegistry = $connectionsRegistry.listen(() => {
    if (start?.ownerRoute && tileOwnerRouteInvalid(start.ownerRoute.connectionId)) {invalidate()}
  })
  return {
    assertCurrent: () => {
      if (!current) {throw new Error('Session tab changed while resuming.')}
    },
    isCurrent: () => current,
    watchOwnerSocket: (owner: SessionOwnerRoute) => {
      offOwnerSocket = watchTileResumeSocket(owner, reconnected => {
        // A cold resume can dial this route itself; its first open is not a
        // reason to throw away the very runtime that the new socket returns.
        if (reconnected) {invalidate()}
      })
    },
    stop: () => {
      offTile()
      offRegistry()
      offOwnerSocket?.()
    }
  }
}

export function assertTileOwnerRouteAvailable(storedSessionId: string, owner: SessionOwnerRoute) {
  if (tileOwnerRouteInvalid(owner.connectionId)) {throw new SessionOwnerResolutionError(storedSessionId, 'session.resume')}
}
